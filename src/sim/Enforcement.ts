import { alertCircleScale } from './Alert';
import { CONFIG } from '../config/config';
import { Surface, type MapData } from '../map/MapData';
import { setNotice, type CourierState } from './Courier';
import { cargoWeight, type Order } from './Orders';
import type { Pedestrian, Pedestrians } from './Pedestrians';
import { commitViolation, fineOf, VIOLATIONS, type Severity, type ViolationType } from './Violations';

/**
 * 違規 → 路人報警 → 報案（案件）→ 警察開單；違停報案 → 拖吊。
 * 全部是純模擬資料，房主跑、房客只看結果。
 */

/** 一件待處理的報案 */
export interface Case {
  id: number;
  offenderId: string;
  type: ViolationType;
  severity: Severity;
  fine: number;
  /** 報案位置（圓心，不會跟著違規者移動） */
  x: number;
  z: number;
  radius: number;
  createdAt: number;
  /** 小地圖顯示到這個時間 */
  showUntil: number;
  /** 案件失效時間（警察沒空） */
  expiresAt: number;
  /** 警察親眼看到（現行犯） */
  flagrant: boolean;
  /** 累犯：10 秒內被報 2 次以上，圓圈閃爍 */
  repeat: boolean;
  /** 警察到舊線索現場按 E 清掉了（光柱和小地圖圈不再顯示，人還在通緝名單上） */
  clueCleared?: boolean;
}

/** 拖吊：違停被報案後，拖吊車在 dueAt 到達；機車還停在原地就拖走 */
export interface TowJob {
  id: number;
  courierId: string;
  x: number;
  z: number;
  dispatchedAt: number;
  dueAt: number;
  redLine: boolean;
}

export type EnforcementEvent =
  | { type: 'witness'; courierId: string; pedId: number; violation: ViolationType }
  | { type: 'reported'; courierId: string; case: Case }
  | { type: 'ticketed'; courierId: string; policeId: string; fine: number; cases: number; points: number; seized: number }
  | { type: 'towDispatched'; courierId: string; eta: number }
  | { type: 'towed'; courierId: string }
  | { type: 'towPaid'; courierId: string }
  | { type: 'hitPedestrian'; courierId: string; pedId: number };

/** 兩點之間有沒有被建築擋住（每 1.5 公尺取樣一次） */
export function lineOfSight(map: MapData, ax: number, az: number, bx: number, bz: number): boolean {
  const d = Math.hypot(bx - ax, bz - az);
  const n = Math.ceil(d / 1.5);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (map.surfaceAt(ax + (bx - ax) * t, az + (bz - az) * t) === Surface.Building) return false;
  }
  return true;
}

export class Enforcement {
  cases: Case[] = [];
  /** 警戒等級（World 每步更新） */
  alertLevel = 0;
  tows: TowJob[] = [];
  readonly events: EnforcementEvent[] = [];
  private nextId = 1;
  private violId = 1;
  /** 每位送貨員最近一次違規（給「檢舉對手」用） */
  private lastViol = new Map<string, { type: ViolationType; x: number; z: number; time: number; reported: boolean }>();

  constructor(private map: MapData, private peds: Pedestrians) {}

  reset() {
    this.cases = [];
    this.tows = [];
    this.alertLevel = 0;
    this.lastViol.clear();
    for (const p of this.peds.list) {
      p.alert = null;
      p.reportedOverload = [];
      if (p.state === 'alert') p.state = 'walk';
    }
  }

  pendingFor(id: string) {
    return this.cases.filter((c) => c.offenderId === id);
  }

  /**
   * 每個模擬步：撞路人、新違規找目擊者、報警倒數、案件失效、拖吊。
   * time：本局已進行秒數。
   */
  step(couriers: CourierState[], time: number, dt: number) {
    const police = couriers.filter((c) => c.role === 'police');
    const couriersOnly = couriers.filter((c) => c.role === 'courier');

    // 撞到路人
    const pc = CONFIG.pedestrians;
    for (const c of couriers) {
      if (c.mode !== 'ride' || Math.abs(c.bike.speed) < pc.hitSpeed) continue;
      for (const p of this.peds.list) {
        if (p.state === 'flying' || p.state === 'down') continue;
        const dx = p.x - c.bike.x, dz = p.z - c.bike.z;
        if (Math.abs(dx) > 3 || Math.abs(dz) > 3) continue;
        if (Math.hypot(dx, dz) > pc.hitRadius + (c.role === 'police' ? 0.6 : 0)) continue;
        const f = { x: Math.sin(c.bike.heading), z: Math.cos(c.bike.heading) };
        this.cancelAlertsOf(p);
        this.peds.knock(p, f.x, f.z, Math.abs(c.bike.speed));
        c.bike.speed *= 0.7;
        if (c.role === 'courier') {
          commitViolation(c, 'hitPedestrian');
          this.events.push({ type: 'hitPedestrian', courierId: c.id, pedId: p.id });
        }
      }
    }

    // 新成立的違規
    for (const c of couriersOnly) {
      // 剛被開過單的保護時間內：違規不算、也不會成案（違規次數從 0 重新算）
      if (c.protectedFor > 0) continue;
      for (const v of c.violations.justCommitted) {
        c.stats.violations++;
        c.strikes++;
        this.onViolation(c, v, police, time);
      }
      // 超載是持續狀態：每遇到新的路人都可能再被報
      if (c.violations.active.includes('overload')) this.onViolation(c, 'overload', police, time, true);
    }

    // 報警倒數
    for (const p of this.peds.list) {
      const a = p.alert;
      if (!a) continue;
      const off = couriers.find((c) => c.id === a.offenderId);
      if (!off) { p.alert = null; p.state = 'walk'; continue; }
      const ox = off.mode === 'ride' ? off.bike.x : off.x, oz = off.mode === 'ride' ? off.bike.z : off.z;
      const d = Math.hypot(ox - p.x, oz - p.z);
      // 違規者跑出視線（被建築擋住、或離開目擊範圍再遠 15 公尺）就報不成
      const tooFar = d > CONFIG.report.witnessRange + CONFIG.report.cancelExtraRange;
      if (tooFar || ((Math.floor(time * 4) + p.id) % 4 === 0 && !lineOfSight(this.map, p.x, p.z, ox, oz))) {
        p.alert = null;
        p.state = 'walk';
        continue;
      }
      a.remaining -= dt;
      if (a.remaining <= 0) {
        const vid = a.violId;
        this.createCase(off, a.type, p.x, p.z, time, false);
        // 同一次違規的其他目擊者不用再報
        for (const q of this.peds.list) {
          if (q.alert && q.alert.violId === vid) { q.alert = null; q.state = 'walk'; }
        }
      }
    }

    // 案件失效（警察沒空）
    this.cases = this.cases.filter((k) => k.expiresAt > time);

    // 拖吊
    for (const job of [...this.tows]) {
      const c = couriers.find((x) => x.id === job.courierId);
      if (!c) { this.tows = this.tows.filter((j) => j !== job); continue; }
      const b = c.bike;
      const moved = Math.hypot(b.x - job.x, b.z - job.z) > 3 || c.mode === 'ride' || c.mode === 'mounting';
      if (moved) {
        // 在拖吊車到之前騎走了：沒事
        this.tows = this.tows.filter((j) => j !== job);
        continue;
      }
      if (time >= job.dueAt) {
        this.tows = this.tows.filter((j) => j !== job);
        const y = this.map.towYard;
        b.x = y.bikeX;
        b.z = y.bikeZ;
        b.heading = y.bikeHeading;
        b.speed = 0;
        b.fallen = 0;
        c.impounded = true;
        c.stats.towed++;
        // 正在等收件人時，人還在原地；之後要走去拖吊場
        setNotice(c, `你的機車被拖吊了！到拖吊場付 ${CONFIG.tow.fee} 分領車`, 4);
        this.events.push({ type: 'towed', courierId: c.id });
        // 違停案件一併結案
        this.cases = this.cases.filter((k) => !(k.offenderId === c.id && (k.type === 'illegalParking' || k.type === 'redLineParking')));
      }
    }
  }

  private onViolation(c: CourierState, type: ViolationType, police: CourierState[], time: number, continuous = false) {
    const ox = c.mode === 'ride' ? c.bike.x : c.x, oz = c.mode === 'ride' ? c.bike.z : c.z;
    // 停車類的違規，位置是機車
    const parking = type === 'illegalParking' || type === 'redLineParking';
    const vx = parking ? c.bike.x : ox, vz = parking ? c.bike.z : oz;

    if (!continuous) this.lastViol.set(c.id, { type, x: vx, z: vz, time, reported: false });
    // 現行犯：警察 15 公尺內親眼看到
    if (!continuous) {
      for (const p of police) {
        const px = p.mode === 'ride' ? p.bike.x : p.x, pz = p.mode === 'ride' ? p.bike.z : p.z;
        if (Math.hypot(px - vx, pz - vz) <= CONFIG.police.flagrantRange && lineOfSight(this.map, px, pz, vx, vz)) {
          this.createCase(c, type, vx, vz, time, true);
          return;
        }
      }
    }

    // 找目擊者
    const R = CONFIG.report.witnessRange;
    const cands: { p: Pedestrian; d: number }[] = [];
    for (const p of this.peds.list) {
      if (p.state !== 'walk') continue;
      if (continuous && p.reportedOverload.includes(c.id)) continue;
      const dx = p.x - vx, dz = p.z - vz;
      if (Math.abs(dx) > R || Math.abs(dz) > R) continue;
      const d = Math.hypot(dx, dz);
      if (d > R) continue;
      if (!lineOfSight(this.map, p.x, p.z, vx, vz)) continue;
      cands.push({ p, d });
    }
    if (!cands.length) return;
    cands.sort((a, b) => a.d - b.d);
    const vid = this.violId++;
    const delay = CONFIG.report.delaySec[VIOLATIONS[type].severity];
    for (const { p } of cands.slice(0, CONFIG.report.maxWitnesses)) {
      p.state = 'alert';
      p.heading = Math.atan2(vx - p.x, vz - p.z);
      p.alert = { violId: vid, offenderId: c.id, type, remaining: delay, total: delay };
      if (continuous) p.reportedOverload.push(c.id);
    }
    if (!continuous) this.events.push({ type: 'witness', courierId: c.id, pedId: cands[0].p.id, violation: type });
  }

  private cancelAlertsOf(p: Pedestrian) {
    p.alert = null;
  }

  private createCase(c: CourierState, type: ViolationType, x: number, z: number, time: number, flagrant: boolean) {
    const rc = CONFIG.report;
    const sev = VIOLATIONS[type].severity;
    const recent = this.cases.filter((k) => k.offenderId === c.id && time - k.createdAt <= rc.repeatWindowSec);
    const k: Case = {
      id: this.nextId++,
      offenderId: c.id,
      type,
      severity: sev,
      fine: fineOf(type),
      x, z,
      radius: flagrant ? 6 : rc.circleRadius[sev] * alertCircleScale(this.alertLevel),
      createdAt: time,
      showUntil: time + rc.showSec[sev],
      expiresAt: time + rc.caseExpireSec,
      flagrant,
      repeat: recent.length > 0,
    };
    if (k.repeat) for (const r of recent) r.repeat = true;
    this.cases.push(k);
    c.stats.reported++;
    const lv = this.lastViol.get(c.id);
    if (lv && lv.type === type && Math.abs(time - lv.time) < 12) lv.reported = true;
    this.events.push({ type: 'reported', courierId: c.id, case: k });

    // 違停被報案：拖吊車出發
    if ((type === 'illegalParking' || type === 'redLineParking') && !c.impounded && !this.tows.some((j) => j.courierId === c.id)) {
      const red = type === 'redLineParking';
      const surf = this.map.surfaceAt(c.bike.x, c.bike.z);
      const onWalk = surf === Surface.Sidewalk || surf === Surface.Crosswalk;
      const eta = red ? CONFIG.tow.redLineDelaySec : onWalk ? CONFIG.tow.sidewalkDelaySec : CONFIG.tow.normalDelaySec;
      this.tows.push({ id: this.nextId++, courierId: c.id, x: c.bike.x, z: c.bike.z, dispatchedAt: time, dueAt: time + eta, redLine: red });
      this.events.push({ type: 'towDispatched', courierId: c.id, eta });
    }
  }

  /** 警察可以開單的對象：有待處理案件、不在保護時間內、在範圍內（步行的送貨員要警察也下車） */
  ticketTarget(police: CourierState, couriers: CourierState[], range: number): CourierState | null {
    let best: CourierState | null = null, bd = Infinity;
    const px = police.mode === 'ride' ? police.bike.x : police.x, pz = police.mode === 'ride' ? police.bike.z : police.z;
    for (const c of couriers) {
      if (c.role !== 'courier' || c.protectedFor > 0) continue;
      if (!this.cases.some((k) => k.offenderId === c.id)) continue;
      const cx = c.mode === 'ride' ? c.bike.x : c.x, cz = c.mode === 'ride' ? c.bike.z : c.z;
      const d = Math.hypot(cx - px, cz - pz);
      if (d > range || d >= bd) continue;
      best = c;
      bd = d;
    }
    return best;
  }

  /** 對手最近幾秒內、還沒被報案的違規（可以被檢舉） */
  recentViolation(id: string, time: number) {
    const v = this.lastViol.get(id);
    if (!v || v.reported || time - v.time > CONFIG.rivalry.reportWindowSec) return null;
    return v;
  }

  /** 送貨員檢舉對手：立刻成案（跳過路人報警的延遲） */
  reportByRival(reporter: CourierState, offender: CourierState, time: number): ViolationType | null {
    const v = this.recentViolation(offender.id, time);
    if (!v) return null;
    for (const p of this.peds.list) {
      if (p.alert && p.alert.offenderId === offender.id && p.alert.type === v.type) { p.alert = null; p.state = 'walk'; }
    }
    this.createCase(offender, v.type, v.x, v.z, time, false);
    v.reported = true;
    void reporter;
    return v.type;
  }

  /** 每個通緝犯最近一次的案件 */
  latestCases() {
    const latest = new Map<string, Case>();
    for (const k of this.cases) {
      const o = latest.get(k.offenderId);
      if (!o || k.createdAt > o.createdAt) latest.set(k.offenderId, k);
    }
    return latest;
  }

  /** 警察站在某個舊線索（已過顯示時間、還沒清掉）的圈裡：回傳那個案件 */
  clueAt(police: CourierState, time: number): Case | null {
    const px = police.mode === 'ride' ? police.bike.x : police.x, pz = police.mode === 'ride' ? police.bike.z : police.z;
    let best: Case | null = null, bd = Infinity;
    for (const k of this.latestCases().values()) {
      if (k.clueCleared || k.showUntil >= time) continue;
      const d = Math.hypot(k.x - px, k.z - pz);
      if (d <= k.radius && d < bd) { best = k; bd = d; }
    }
    return best;
  }

  /** 清掉某人的舊線索（之後有新的報案才會再出現光柱） */
  clearClue(offenderId: string) {
    for (const k of this.cases) if (k.offenderId === offenderId) k.clueCleared = true;
  }

  /** 開罰單：結清所有案件，扣分、扣押貨物、保護時間 */
  issueTicket(police: CourierState, c: CourierState, onSeized: (orders: Order[]) => void) {
    const pcfg = CONFIG.police;
    const mine = this.pendingFor(c.id);
    if (!mine.length) return;
    const fine = mine.reduce((s, k) => s + k.fine, 0);
    let points = 0;
    for (const k of mine) {
      points += pcfg.pointsPerCase;
      if (k.flagrant) points += pcfg.flagrantBonus;
      if (k.repeat) points += pcfg.repeatBonus;
    }
    // 貨物扣押：身上的貨全部退回倉庫（訂單重新派發）；超載的話警察每單位超出 +20
    const w = cargoWeight(c.cargo);
    const seized = c.cargo.length;
    if (mine.some((k) => k.type === 'overload') && w > CONFIG.cargo.bikeLegalLoad) points += (w - CONFIG.cargo.bikeLegalLoad) * pcfg.overloadUnitPoints;
    if (seized) {
      const orders = c.cargo;
      c.cargo = [];
      c.hand = [];
      c.waiting = null;
      onSeized(orders);
    }
    const paid = Math.min(c.score, fine);
    c.score -= paid;
    c.stats.ticketed++;
    c.stats.finesPaid += paid;
    c.frozen = pcfg.ticketFreezeSec;
    c.protectedFor = pcfg.protectionSec;
    c.strikes = 0;
    this.lastViol.delete(c.id);
    c.pendingDismount = false;
    police.score += points;
    police.stats.tickets += mine.length;
    this.cases = this.cases.filter((k) => k.offenderId !== c.id);
    setNotice(c, `被開罰單！罰 ${fine} 分${seized ? '，貨物被扣押退回倉庫' : ''}`, 3.5);
    setNotice(police, `開單成功！${mine.length} 件 +${points} 分`, 2.5);
    this.events.push({ type: 'ticketed', courierId: c.id, policeId: police.id, fine, cases: mine.length, points, seized });
  }

  /** 在拖吊場付錢領車 */
  payTow(c: CourierState) {
    const fee = CONFIG.tow.fee;
    c.score = Math.max(0, c.score - fee);
    c.stats.finesPaid += fee;
    c.impounded = false;
    setNotice(c, `付了 ${fee} 分，機車領回來了（按 F 上車）`, 3);
    this.events.push({ type: 'towPaid', courierId: c.id });
  }

  nearTowYard(c: CourierState) {
    const y = this.map.towYard;
    return Math.hypot(c.x - y.bikeX, c.z - y.bikeZ) <= CONFIG.tow.yardRange + 2;
  }
}
