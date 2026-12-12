import type { AiLevel } from '../config/config';
import { CONFIG } from '../config/config';
import type { Rng } from '../core/rng';
import { Surface, type MapData, type ParkingSpot } from '../map/MapData';
import { AiDriver } from './AiDriver';
import { bikeOrders, handOrders, type CourierState } from './Courier';
import type { Enforcement } from './Enforcement';
import { cargoWeight, type Order } from './Orders';
import type { Pedestrians } from './Pedestrians';
import type { DroppedCargo, Rivalry } from './Rivalry';
import type { RoadNav } from './RoadNav';
import type { PlayerInput } from './types';

/** 電腦送貨員需要知道的世界資訊（World 提供） */
export interface AiCourierWorld {
  map: MapData;
  time: number;
  phaseTime: number;
  couriers: CourierState[];
  urgent: Order | null;
  rivalry: Rivalry;
  peds: Pedestrians;
  enf: Enforcement;
}

type Task =
  | { kind: 'pickup'; order: Order }
  | { kind: 'deliver'; order: Order }
  | { kind: 'dropped'; drop: DroppedCargo };

interface Stop {
  x: number;
  z: number;
  /** 合法停車：要停進去的格子（到了會自動對正） */
  spot: { cx: number; cz: number; heading: number } | null;
}

const posOf = (c: CourierState) => (c.mode === 'ride' ? { x: c.bike.x, z: c.bike.z } : { x: c.x, z: c.z });

/**
 * 電腦送貨員：自己挑訂單、騎過去、停車（合法停格或違停）、下車拿貨走過去、按門鈴、回來騎車。
 * 依難度決定：這段路要不要飆車闖紅燈、要不要違停、會不會超載、撞貨、用道具、檢舉對手。
 * 跟真人一樣只輸出 PlayerInput（停進格子時有一點「自動對正」幫忙）。
 */
export class CourierBrain {
  private d: AiDriver;
  private task: Task | null = null;
  private stop: Stop | null = null;
  private taskSince = 0;
  private reckless = false;
  private lastToggleAt = -9;
  private overloader: boolean;
  private ramTarget: string | null = null;
  private ramUntil = 0;
  private ramDecided = new Map<string, number>();
  private reportSeen = new Map<string, number>();
  private walkSince = 0;
  /** 是自己停好車下來辦事的（摔車、被拖吊之後要先回去牽車） */
  private parkedOnPurpose = false;
  private stealTarget: string | null = null;

  constructor(private map: MapData, nav: RoadNav, private rng: Rng, private lvl: AiLevel, private startDelay = 0) {
    this.d = new AiDriver(map, nav);
    this.overloader = rng.chance(lvl.overloadChance);
  }

  think(me: CourierState, w: AiCourierWorld, dt: number): PlayerInput {
    const d = this.d;
    const t = w.time;
    if (me.mode === 'mounting' || me.mode === 'dismounting' || me.mode === 'crashed' || me.frozen > 0 || me.stun > 0) return d.base(me);
    // 開局錯開出發，不要全部擠在一起
    if (w.phaseTime < this.startDelay) return d.base(me);

    // 高難度：看到對手就在旁邊違規，檢舉他（反應 0.6 秒）
    if (this.lvl.reportRivals && me.reportsLeft > 0) {
      const p = posOf(me);
      for (const r of w.couriers) {
        if (r === me || r.role !== 'courier') continue;
        const v = w.enf.recentViolation(r.id, t);
        if (!v) continue;
        const q = posOf(r);
        if (Math.hypot(q.x - p.x, q.z - p.z) > CONFIG.rivalry.reportRange) continue;
        const seen = this.reportSeen.get(r.id);
        if (seen === undefined || seen < v.time) { this.reportSeen.set(r.id, t); continue; }
        if (t - seen >= 0.6) {
          d.reportCount++;
          this.reportSeen.set(r.id, Infinity);
          break;
        }
      }
    }

    if (me.impounded) return this.goTowYard(me);
    if (me.waiting) return d.base(me);
    if (me.mode === 'walk') return this.onFoot(me, w);
    if (me.mode !== 'ride') return d.base(me);
    // 剛上車（或摔車後牽回來）：從現在的位置重新規劃路線
    if (this.parkedOnPurpose || t - this.walkSince > 0.5) d.clear();
    this.walkSince = t;
    this.parkedOnPurpose = false;
    return this.ride(me, w, dt);
  }

  // ---------------------------------------------------------------------------
  // 步行
  // ---------------------------------------------------------------------------
  private onFoot(me: CourierState, w: AiCourierWorld): PlayerInput {
    const d = this.d;
    const t = w.time;
    const pts = this.map.points;
    // 走太久（卡住）：放棄目前的工作，回去騎車
    if (t - this.walkSince > 40) { this.task = null; this.walkSince = t; }

    // 手上的貨：目的地在附近就走過去按門鈴
    const near = handOrders(me)
      .map((o) => ({ o, p: pts[o.dropoffId] }))
      .filter((x) => Math.hypot(x.p.x - me.x, x.p.z - me.z) < 90)
      .sort((a, b) => Math.hypot(a.p.x - me.x, a.p.z - me.z) - Math.hypot(b.p.x - me.x, b.p.z - me.z));
    if (near.length) return this.walkAndUse(me, near[0].p);

    const task = this.parkedOnPurpose ? this.task : null;
    if (task?.kind === 'pickup' && !me.cargo.includes(task.order) && this.orderOpen(me, task.order, w)) {
      const p = pts[task.order.pickupId];
      if (Math.hypot(p.x - me.x, p.z - me.z) < 90) return this.walkAndUse(me, p);
    }
    if (task?.kind === 'dropped' && w.rivalry.dropped.includes(task.drop)) {
      if (Math.hypot(task.drop.x - me.x, task.drop.z - me.z) < 30) return this.walkAndUse(me, task.drop, CONFIG.rivalry.droppedPickupRange);
    }
    // 要送的貨還在車上（剛剛手上拿不下）：回車上拿
    if (task?.kind === 'deliver' && bikeOrders(me).includes(task.order)) {
      const p = pts[task.order.dropoffId];
      if (Math.hypot(me.bike.x - p.x, me.bike.z - p.z) < 90) {
        const inp = d.walk(me, me.bike, 1.6);
        if (Math.hypot(me.bike.x - me.x, me.bike.z - me.z) <= CONFIG.bike.mountRange - 0.4) {
          if (handOrders(me).length === 0) inp.interactHeld = true;
          else this.task = null;
        }
        return inp;
      }
    }

    // 自己的機車很遠（被搶了）：附近有別人沒在騎的機車就搶過來
    const myBike = Math.hypot(me.bike.x - me.x, me.bike.z - me.z);
    if (myBike > 50 || me.impounded) {
      let best: CourierState | null = null, bd = 35;
      for (const r of w.couriers) {
        if (r === me || r.role !== 'courier' || r.mode !== 'walk' || r.impounded) continue;
        const dd = Math.hypot(r.bike.x - me.x, r.bike.z - me.z);
        if (dd < bd && (this.stealTarget === r.id || dd < 30)) { bd = dd; best = r; }
      }
      if (best) {
        this.stealTarget = best.id;
        const inp = d.walkRoute(me, best.bike, `steal${best.id}`, 1.2);
        inp.boost = true;
        if (bd <= CONFIG.bike.mountRange - 0.4) this.toggle(me, inp, t);
        return inp;
      }
    }
    this.stealTarget = null;

    // 回去騎車
    const inp = d.walkRoute(me, me.bike, `bike${Math.round(me.bike.x)},${Math.round(me.bike.z)}`, 1.2);
    inp.boost = myBike > 25;
    if (myBike <= CONFIG.bike.mountRange - 0.4) this.toggle(me, inp, t);
    return inp;
  }

  private walkAndUse(me: CourierState, p: { x: number; z: number }, range = CONFIG.delivery.interactRange) {
    const inp = this.d.walkRoute(me, p, `use${Math.round(p.x)},${Math.round(p.z)}`, range - 0.9);
    if (Math.hypot(p.x - me.x, p.z - me.z) <= range - 0.4) inp.interactHeld = true;
    return inp;
  }

  private toggle(_me: CourierState, inp: PlayerInput, t: number) {
    if (t - this.lastToggleAt < 1.6) return;
    this.lastToggleAt = t;
    this.d.toggleCount++;
    inp.toggleBikeCount = this.d.toggleCount;
  }

  private goTowYard(me: CourierState): PlayerInput {
    const y = this.map.towYard;
    if (me.mode !== 'walk') return this.d.base(me);
    const inp = this.d.walkRoute(me, { x: y.bikeX, z: y.bikeZ }, 'tow', 2);
    inp.boost = true;
    if (Math.hypot(y.bikeX - me.x, y.bikeZ - me.z) <= CONFIG.tow.yardRange + 1.5) inp.interactHeld = true;
    return inp;
  }

  // ---------------------------------------------------------------------------
  // 騎車
  // ---------------------------------------------------------------------------
  private ride(me: CourierState, w: AiCourierWorld, dt: number): PlayerInput {
    const d = this.d;
    const t = w.time;
    const b = me.bike;
    if (!this.task || !this.taskValid(me, w) || t - this.taskSince > 100) this.chooseTask(me, w);

    // 高難度：前方有載貨的對手 → 撞過去把貨撞掉
    if (this.lvl.ramChance > 0) {
      if (this.ramTarget && t < this.ramUntil) {
        const r = w.couriers.find((c) => c.id === this.ramTarget);
        if (r && r.mode === 'ride' && bikeOrders(r).length) {
          const inp = d.drive(me, t, dt, { runRedChance: 1, rnd: () => this.rng.next(), direct: { x: r.bike.x, z: r.bike.z } });
          inp.boost = true;
          return inp;
        }
      }
      this.ramTarget = null;
      const fx = Math.sin(b.heading), fz = Math.cos(b.heading);
      for (const r of w.couriers) {
        if (r === me || r.role !== 'courier' || r.mode !== 'ride' || !bikeOrders(r).length) continue;
        const dx = r.bike.x - b.x, dz = r.bike.z - b.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 14 || dist < 1 || (dx * fx + dz * fz) / dist < 0.8 || b.speed < 5) continue;
        if ((this.ramDecided.get(r.id) ?? 0) > t) continue;
        this.ramDecided.set(r.id, t + 15);
        if (this.rng.chance(this.lvl.ramChance)) {
          this.ramTarget = r.id;
          this.ramUntil = t + 2.5;
        }
      }
    }

    // 高難度：後面有對手追上來就丟香蕉皮
    if (this.lvl.useItems && me.item === 'banana') {
      const fx = Math.sin(b.heading), fz = Math.cos(b.heading);
      for (const r of w.couriers) {
        if (r === me || r.mode !== 'ride') continue;
        const dx = r.bike.x - b.x, dz = r.bike.z - b.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 4 && dist < 22 && (dx * fx + dz * fz) / dist < -0.85) { d.itemCount++; break; }
      }
    }

    const task = this.task;
    const stop = this.stop;
    if (!task || !stop) {
      const inp = d.base(me);
      inp.moveY = b.speed > 0.3 ? -1 : 0;
      return inp;
    }

    // 到了：撿掉在路上的貨（騎車就能撿），或停好車下車
    const dist = Math.hypot(stop.x - b.x, stop.z - b.z);
    if (task.kind === 'dropped' && dist < 2.4) {
      const inp = d.base(me);
      inp.moveY = b.speed > 0.3 ? -1 : 0;
      inp.interactHeld = Math.abs(b.speed) < 1.5;
      if (t - this.taskSince > 60) this.task = null;
      return inp;
    }
    if (task.kind !== 'dropped' && (dist < 3.5 || (me.pendingDismount && dist < 7))) {
      const inp = d.base(me);
      inp.moveY = -1;
      if (stop.spot && Math.abs(b.speed) < 3) {
        // 停進格子：自動對正（電腦的小小停車輔助）
        b.x = stop.spot.cx;
        b.z = stop.spot.cz;
        b.heading = stop.spot.heading;
        b.speed = 0;
        me.x = b.x; me.z = b.z; me.heading = b.heading;
      }
      if (!me.pendingDismount) {
        if (this.lvl.useItems && me.item === 'fake') d.itemCount++;
        this.toggle(me, inp, t);
      }
      this.parkedOnPurpose = true;
      this.walkSince = t;
      return inp;
    }

    d.routeTo(me, stop, `${task.kind}-${task.kind === 'dropped' ? task.drop.id : task.order.id}`, false, { keepRight: !this.reckless, legal: !this.reckless });
    // 這段路守不守法：守法就照速限、停紅燈；高難度在路人多的地方也會收斂
    const crowded = this.lvl.avoidCrowd && this.pedsNear(w, b.x, b.z, 25) > CONFIG.ai.crowdLimit;
    // 聽到附近有警笛就乖乖騎
    const cops = w.couriers.some((p) => p.role === 'police' && p.siren && Math.hypot(p.bike.x - b.x, p.bike.z - b.z) < 90);
    const wild = this.reckless && !crowded && !cops;
    const lim = (this.map.speedLimitAt(b.x, b.z) ?? 50) / 3.6;
    const inp = d.drive(me, t, dt, {
      runRedChance: wild ? 0.75 : 0,
      rnd: () => this.rng.next(),
      maxSpeedFactor: wild ? 1 : (lim * 0.92) / 20,
    });
    inp.boost = wild && dist > 40 && Math.abs(inp.moveX) < 0.3 && inp.moveY > 0;
    return inp;
  }

  private pedsNear(w: AiCourierWorld, x: number, z: number, r: number) {
    let n = 0;
    for (const p of w.peds.list) {
      if (Math.abs(p.x - x) < r && Math.abs(p.z - z) < r && Math.hypot(p.x - x, p.z - z) < r) n++;
    }
    return n;
  }

  private orderOpen(me: CourierState, o: Order, w: AiCourierWorld) {
    return me.board.includes(o) || w.urgent === o;
  }

  private taskValid(me: CourierState, w: AiCourierWorld) {
    const k = this.task;
    if (!k) return false;
    if (k.kind === 'pickup') return this.orderOpen(me, k.order, w);
    if (k.kind === 'deliver') return me.cargo.includes(k.order);
    return w.rivalry.dropped.includes(k.drop);
  }

  /** 挑下一件事：送最近的貨、取最近的訂單、撿路上掉的貨（包括假包裹，電腦分不出來） */
  private chooseTask(me: CourierState, w: AiCourierWorld) {
    const pts = this.map.points;
    const b = me.bike;
    const load = cargoWeight(me.cargo);
    const cap = this.overloader ? CONFIG.cargo.bikeMaxLoad - 2 : CONFIG.cargo.bikeLegalLoad;
    let best: { task: Task; cost: number; x: number; z: number } | null = null;
    const consider = (task: Task, x: number, z: number, factor: number) => {
      const cost = Math.hypot(x - b.x, z - b.z) * factor;
      if (!best || cost < best.cost) best = { task, cost, x, z };
    };
    const full = load >= cap * 0.75;
    for (const o of me.cargo) consider({ kind: 'deliver', order: o }, pts[o.dropoffId].x, pts[o.dropoffId].z, full ? 0.4 : 0.8);
    for (const o of me.board) if (load + o.weight <= cap) consider({ kind: 'pickup', order: o }, pts[o.pickupId].x, pts[o.pickupId].z, 1);
    const u = w.urgent;
    if (u && load + u.weight <= cap) consider({ kind: 'pickup', order: u }, pts[u.pickupId].x, pts[u.pickupId].z, 0.55);
    for (const dr of w.rivalry.dropped) {
      if (dr.ownerId === me.id && !dr.order) continue; // 自己放的假包裹不撿
      if (load + dr.look.weight > cap) continue;
      if (Math.hypot(dr.x - b.x, dr.z - b.z) > 120) continue;
      if (this.map.surfaceAt(dr.x, dr.z) !== Surface.Road) continue;
      consider({ kind: 'dropped', drop: dr }, dr.x, dr.z, 0.5);
    }
    this.d.clear();
    this.taskSince = w.time;
    const pick = best as { task: Task; cost: number; x: number; z: number } | null;
    if (!pick) { this.task = null; this.stop = null; return; }
    this.task = pick.task;
    this.reckless = this.rng.chance(this.lvl.speedyChance);
    if (pick.task.kind === 'dropped') { this.stop = { x: pick.x, z: pick.z, spot: null }; return; }
    // 違停：拖吊車幾秒就到，所以電腦只在「附近沒有路人會報警」時才敢違停
    let illegal = this.rng.chance(this.lvl.violateChance);
    if (illegal && this.pedsNear(w, pick.x, pick.z, CONFIG.report.witnessRange) > (this.lvl.avoidCrowd ? 0 : 1)) illegal = false;
    this.stop = this.planStop(pick.x, pick.z, illegal, w);
  }

  /** 送貨點（人行道上）前面的路邊；守法的話找同一條路、同一側最近的空停車格 */
  private planStop(px: number, pz: number, illegal: boolean, w: AiCourierWorld): Stop {
    const m = this.map;
    // 送貨點前最近的路面（中間不能隔著建築）；倉庫前有廣場，所以找遠一點
    let curb: { x: number; z: number } | null = null, cd = Infinity;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const dx = Math.sin(a), dz = Math.cos(a);
      for (let s = 0.5; s < 60; s += 0.5) {
        const x = px + dx * s, z = pz + dz * s;
        const sf = m.surfaceAt(x, z);
        if (sf === Surface.Building || sf === Surface.Water) break;
        if (sf === Surface.Road) {
          if (s < cd) { cd = s; curb = { x: px + dx * (s + 0.9), z: pz + dz * (s + 0.9) }; }
          break;
        }
      }
    }
    if (!curb) curb = { x: px, z: pz };
    if (illegal) return { ...curb, spot: null };
    const road = m.roadAt(curb.x, curb.z);
    if (!road) return { ...curb, spot: null };
    const side = Math.sign(road.axis === 'x' ? curb.z - road.center : curb.x - road.center);
    let best: ParkingSpot | null = null, bd = CONFIG.ai.legalParkSearch;
    for (const sp of m.parking) {
      const cx = (sp.rect.x0 + sp.rect.x1) / 2, cz = (sp.rect.z0 + sp.rect.z1) / 2;
      const dd = Math.hypot(cx - px, cz - pz);
      if (dd >= bd) continue;
      if (m.roadAt(cx, cz)?.id !== road.id) continue;
      if (Math.sign(road.axis === 'x' ? cz - road.center : cx - road.center) !== side) continue;
      if (w.couriers.some((c) => Math.hypot(c.bike.x - cx, c.bike.z - cz) < 1.3)) continue;
      bd = dd;
      best = sp;
    }
    if (!best) {
      // 同一側沒有空格：附近其他路上的停車格也可以（走遠一點）
      let bd2 = 80;
      for (const sp of m.parking) {
        const cx = (sp.rect.x0 + sp.rect.x1) / 2, cz = (sp.rect.z0 + sp.rect.z1) / 2;
        const dd = Math.hypot(cx - px, cz - pz);
        if (dd >= bd2 || w.couriers.some((c) => Math.hypot(c.bike.x - cx, c.bike.z - cz) < 1.3)) continue;
        bd2 = dd;
        best = sp;
      }
    }
    if (!best) return { ...curb, spot: null };
    const r = best.rect;
    const road2 = m.roadAt((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2) ?? road;
    const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
    // 車頭朝路中間（比較好騎出去）
    const alongZ = r.z1 - r.z0 > r.x1 - r.x0;
    const heading = alongZ ? (road2.center > cz ? 0 : Math.PI) : (road2.center > cx ? Math.PI / 2 : -Math.PI / 2);
    // 先騎到格子外面一點的路上，再對正停進去
    const ox = road2.axis === 'z' ? Math.sign(road2.center - cx) * 1.5 : 0;
    const oz = road2.axis === 'x' ? Math.sign(road2.center - cz) * 1.5 : 0;
    return { x: cx + ox, z: cz + oz, spot: { cx, cz, heading } };
  }
}
