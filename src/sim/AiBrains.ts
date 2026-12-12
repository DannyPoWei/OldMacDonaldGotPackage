import { alertAiDelaySec, alertAiSight, alertTicketRange } from './Alert';
import { type AiLevel } from '../config/config';
import type { Rng } from '../core/rng';
import type { MapData } from '../map/MapData';
import { AiDriver } from './AiDriver';
import type { CourierState } from './Courier';
import { lineOfSight, type Enforcement } from './Enforcement';
import type { RoadNav } from './RoadNav';
import type { PlayerInput } from './types';

const posOf = (c: CourierState) => (c.mode === 'ride' || c.mode === 'dismounting' ? { x: c.bike.x, z: c.bike.z } : { x: c.x, z: c.z });

/**
 * AI 警察：沒有報案時沿路巡邏；收到報案就開警笛過去，看到有案件的送貨員就追，
 * 追到 5 公尺內按住開單（對方在走路就下車走過去開）。
 */
export class PoliceBrain {
  private driver: AiDriver;
  private visited = new Set<number>();
  private replanAt = 0;
  private patrolKey = '';
  private seenCaseAt = new Map<number, number>();
  /** 最後一次看到通緝對象的位置（跟丟後還會追過去找 8 秒） */
  private lastSeen: { id: string; x: number; z: number; at: number } | null = null;

  constructor(private map: MapData, private nav: RoadNav, private rng: Rng, private lvl: AiLevel) {
    this.driver = new AiDriver(map, nav);
  }

  think(me: CourierState, all: CourierState[], enf: Enforcement, time: number, dt: number): PlayerInput {
    const d = this.driver;
    const my = posOf(me);
    const couriers = all.filter((c) => c.role === 'courier');
    const wanted = couriers.filter((c) => c.protectedFor <= 0 && enf.cases.some((k) => k.offenderId === c.id));

    // 看得到的通緝對象（最近的）
    let target: CourierState | null = null, td = Infinity;
    for (const c of wanted) {
      const p = posOf(c);
      const dist = Math.hypot(p.x - my.x, p.z - my.z);
      if (dist < alertAiSight(enf.alertLevel) && dist < td && lineOfSight(this.map, my.x, my.z, p.x, p.z)) { target = c; td = dist; }
    }

    if (target) {
      const p = posOf(target);
      this.lastSeen = { id: target.id, x: p.x, z: p.z, at: time };
    }

    // 步行中（下車去開單）
    if (me.mode === 'walk') {
      const range = alertTicketRange(enf.alertLevel);
      const near = target && td < 18 ? target : null;
      if (near && (near.mode !== 'ride' || Math.abs(near.bike.speed) < 3 || td < range)) {
        const inp = d.walk(me, posOf(near), 1.5);
        inp.boost = td > 3;
        inp.interactHeld = td <= range - 0.5;
        return inp;
      }
      // 回到警車上
      const inp = d.walk(me, { x: me.bike.x, z: me.bike.z }, 1.5);
      if (Math.hypot(me.bike.x - me.x, me.bike.z - me.z) < 2.5) d.toggleCount++;
      inp.toggleBikeCount = d.toggleCount;
      return inp;
    }
    if (me.mode !== 'ride') return d.base(me);

    const wantSiren = target !== null || this.activeCase(enf, time) !== null;
    if (wantSiren !== me.siren) d.hornCount++;

    if (target) {
      const tp = posOf(target);
      // 開單一定要下車：對方走路、摔車或停下來時，靠近就下車
      const stopped = target.mode !== 'ride' || Math.abs(target.bike.speed) < 2.5;
      if (stopped && td < 10 && Math.abs(me.bike.speed) < 6) {
        const inp = d.base(me);
        inp.moveY = -1;
        if (!me.pendingDismount) d.toggleCount++;
        inp.toggleBikeCount = d.toggleCount;
        return inp;
      }
      // 高難度：往對方前方堵路（預測對方 1~2.5 秒後的位置）
      let aim = tp;
      if (this.lvl.policeLead && target.mode === 'ride' && td > 8) {
        const k = Math.min(2.5, td / 15);
        aim = { x: tp.x + Math.sin(target.bike.heading) * target.bike.speed * k, z: tp.z + Math.cos(target.bike.heading) * target.bike.speed * k };
      }
      const inp = td < 35
        ? d.drive(me, time, dt, { runRedChance: 1, rnd: () => this.rng.next(), direct: aim })
        : this.routeDrive(me, tp, `t${target.id}`, time, dt);
      // 快到了、對方停著：先減速準備下車
      if (stopped && td < 16 && me.bike.speed > 5) inp.moveY = -1;
      return inp;
    }

    // 剛跟丟：開到最後看到的地方找找看
    const ls = this.lastSeen;
    if (ls && time - ls.at < 8 && wanted.some((c) => c.id === ls.id)) {
      if (Math.hypot(ls.x - my.x, ls.z - my.z) > 8) return this.routeDrive(me, ls, `ls${ls.id}`, time, dt);
    }

    // 前往報案地點
    const k = this.activeCase(enf, time);
    if (k) {
      if (Math.hypot(k.x - my.x, k.z - my.z) < 10) this.visited.add(k.id);
      return this.routeDrive(me, { x: k.x, z: k.z }, `c${k.id}`, time, dt);
    }

    // 巡邏
    if (!d.hasRoute || !this.patrolKey) {
      const n = this.rng.int(0, 9999);
      this.patrolKey = `p${n}`;
      const node = this.nav.nodes[n % this.nav.nodes.length];
      d.routeTo(me, node, this.patrolKey, true);
    }
    return d.drive(me, time, dt, { runRedChance: 0, rnd: () => this.rng.next(), maxSpeedFactor: 0.6 });
  }

  private lastGoal = { x: 0, z: 0, key: '' };

  private routeDrive(me: CourierState, goal: { x: number; z: number }, key: string, time: number, dt: number) {
    const d = this.driver;
    // 目標換了、或目標移動超過 20 公尺、或路線走完，才重新規劃（避免一直掉頭）
    const moved = Math.hypot(goal.x - this.lastGoal.x, goal.z - this.lastGoal.z) > 20;
    if (key !== this.lastGoal.key || (moved && time >= this.replanAt) || !d.hasRoute) {
      d.routeTo(me, goal, key, true);
      this.replanAt = time + 2;
      this.lastGoal = { x: goal.x, z: goal.z, key };
    }
    this.patrolKey = '';
    return d.drive(me, time, dt, { runRedChance: 1, rnd: () => this.rng.next() });
  }

  /** 最新、還沒去看過的報案（中等難度：報案 2 秒後才出發） */
  private activeCase(enf: Enforcement, time: number) {
    let best = null;
    for (const k of enf.cases) {
      if (this.visited.has(k.id)) continue;
      if (!this.seenCaseAt.has(k.id)) this.seenCaseAt.set(k.id, time);
      if (time - this.seenCaseAt.get(k.id)! < alertAiDelaySec(enf.alertLevel, this.lvl.policeDelaySec)) continue;
      if (!best || k.createdAt > best.createdAt) best = k;
    }
    return best;
  }
}
