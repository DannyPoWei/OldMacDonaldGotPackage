import { angleDiff, clamp } from '../core/math';
import type { MapData } from '../map/MapData';
import type { CourierState } from './Courier';
import type { RoadNav } from './RoadNav';
import { lightStateAt } from './TrafficLights';
import { emptyInput, type PlayerInput } from './types';

/**
 * 電腦開車：沿著導航路線一個點一個點開過去，卡住會倒車，可以選擇要不要停紅燈。
 * 輸出的是跟真人一樣的 PlayerInput，所以 AI 跟玩家走同一套模擬規則。
 */
/** 前方車流的距離（由世界模擬設定，回傳 Infinity = 前面沒車） */
let trafficGap: ((c: CourierState) => number) | null = null;
export function setTrafficGap(fn: ((c: CourierState) => number) | null) {
  trafficGap = fn;
}

export class AiDriver {
  private pts: { x: number; z: number }[] = [];
  private idx = 0;
  private goalKey = '';
  private stuck = 0;
  private startPt: { x: number; z: number } | null = null;
  private reverse = 0;
  private reverseSteer = 1;
  /** 闖紅燈：對每個路口只決定一次 */
  private runDecision = new Map<number, boolean>();
  /** 自己的按鍵計數器（上下車、互動、喇叭） */
  toggleCount = 0;
  interactCount = 0;
  hornCount = 0;
  itemCount = 0;
  reportCount = 0;

  constructor(private map: MapData, private nav: RoadNav) {}

  get hasRoute() {
    return this.idx < this.pts.length;
  }

  /** 規劃到某個位置的路線（同一個目標不重算，除非 force） */
  routeTo(c: CourierState, goal: { x: number; z: number }, key: string, force = false, curb?: { keepRight: boolean; legal?: boolean }) {
    if (!force && key === this.goalKey && this.hasRoute) return;
    this.goalKey = key;
    this.startPt = { x: c.bike.x, z: c.bike.z };
    const from = this.nav.nearestNode(c.bike.x, c.bike.z, Math.sin(c.bike.heading), Math.cos(c.bike.heading));
    if (curb && this.nav.sameSegment(c.bike.x, c.bike.z, goal.x, goal.z)) {
      this.pts = [{ x: goal.x, z: goal.z }];
      this.idx = 0;
      return;
    }
    const nodes = curb ? this.nav.pathToGoal(from, goal.x, goal.z, curb.keepRight, curb.legal) : this.nav.path(from, this.nav.nearestNode(goal.x, goal.z));
    this.pts = this.nav.waypoints(nodes, c.bike.x, c.bike.z, goal);
    this.idx = 0;
    // 不在路上：先開上路
    const entry = this.nav.nearestRoadPoint(c.bike.x, c.bike.z);
    if (entry) { this.pts.unshift(entry); return; }
    // 第一個點如果在身後很近，直接跳過
    if (this.pts.length > 1) {
      const p = this.pts[0];
      if (Math.hypot(p.x - c.bike.x, p.z - c.bike.z) < 8) this.idx = 1;
    }
  }

  clear() {
    this.pts = [];
    this.idx = 0;
    this.goalKey = '';
  }

  base(c: CourierState): PlayerInput {
    return { ...emptyInput(), toggleBikeCount: this.toggleCount, interactCount: this.interactCount, hornCount: this.hornCount, itemCount: this.itemCount, reportCount: this.reportCount, cameraYaw: c.heading };
  }

  /**
   * 騎車（開車）沿路線前進。
   * runRedChance：遇到紅燈時闖過去的機率（0 = 守法）。direct：直接朝 goal 開，不走路線。
   */
  drive(c: CourierState, time: number, dt: number, opts: { runRedChance: number; rnd: () => number; maxSpeedFactor?: number; direct?: { x: number; z: number } }): PlayerInput {
    const inp = this.base(c);
    const b = c.bike;
    let target: { x: number; z: number } | null = null;
    let steerAt: { x: number; z: number } | null = null;
    if (opts.direct) target = opts.direct;
    else {
      while (this.idx < this.pts.length) {
        const p = this.pts[this.idx];
        const reach = this.idx === this.pts.length - 1 ? 3 : 5;
        if (Math.hypot(p.x - b.x, p.z - b.z) < reach) this.idx++;
        else break;
      }
      target = this.pts[this.idx] ?? null;
      // 沿著「上一個點 → 這個點」的線前進（看前方 7 公尺），這樣會乖乖待在車道上，不會斜斜切過對向車道
      const prev = this.idx > 0 ? this.pts[this.idx - 1] : this.startPt;
      if (target && prev) {
        const sx = target.x - prev.x, sz = target.z - prev.z;
        const L = Math.hypot(sx, sz);
        if (L > 1) {
          const ux = sx / L, uz = sz / L;
          const s = Math.max(0, Math.min(L, (b.x - prev.x) * ux + (b.z - prev.z) * uz));
          const look = Math.min(L, s + 7);
          steerAt = { x: prev.x + ux * look, z: prev.z + uz * look };
        }
      }
    }
    if (!target) {
      inp.moveY = b.speed > 0.5 ? -1 : 0;
      return inp;
    }

    // 卡住了：倒車一下再試
    if (this.reverse > 0) {
      this.reverse -= dt;
      inp.moveY = -1;
      inp.moveX = this.reverseSteer;
      return inp;
    }
    const dist = Math.hypot(target.x - b.x, target.z - b.z);
    const aim = steerAt ?? target;
    const want = Math.atan2(aim.x - b.x, aim.z - b.z);
    const diff = angleDiff(b.heading, want);
    inp.moveX = clamp(diff * 2.2, -1, 1);
    const sharp = Math.abs(diff);
    let speedCap = (opts.maxSpeedFactor ?? 1) * 20;
    if (sharp > 0.6) speedCap = Math.min(speedCap, dist < 14 ? 5 : 9);
    if (sharp > 1.4) speedCap = Math.min(speedCap, 3.5);
    if (!opts.direct && this.idx === this.pts.length - 1 && dist < 12) speedCap = Math.min(speedCap, 4);

    // 紅燈：靠近有燈號的路口、路口還沒進去
    if (opts.runRedChance < 1) {
      for (const it of this.map.intersections) {
        const ax = Math.abs(b.x - it.x), az = Math.abs(b.z - it.z);
        const h = it.halfWidth;
        if (ax <= h && az <= h) continue;
        const fx = Math.sin(b.heading), fz = Math.cos(b.heading);
        const toX = it.x - b.x, toZ = it.z - b.z;
        const ahead = toX * fx + toZ * fz;
        if (ahead < h || ahead > h + 14) continue;
        const lateral = Math.abs(toX * fz - toZ * fx);
        if (lateral > h) continue;
        const ns = Math.abs(fz) > Math.abs(fx);
        const light = lightStateAt(it, time);
        const col = ns ? light.ns : light.ew;
        if (col === 'green') { this.runDecision.delete(it.id); continue; }
        let run = this.runDecision.get(it.id);
        if (run === undefined) {
          run = opts.rnd() < opts.runRedChance;
          this.runDecision.set(it.id, run);
        }
        if (!run) {
          const stopDist = ahead - h - 4.5;
          speedCap = Math.min(speedCap, Math.max(0, stopDist * 0.9));
        }
      }
    }

    // 前面有車：跟車、排隊
    if (trafficGap && !opts.direct) {
      const gap = trafficGap(c);
      if (gap < 18) speedCap = Math.min(speedCap, Math.max(0, (gap - 2) * 1.2));
    }

    if (b.speed > speedCap + 0.5) inp.moveY = b.speed - speedCap > 3 ? -1 : 0;
    else inp.moveY = speedCap < 0.3 ? (b.speed > 0.3 ? -1 : 0) : 1;

    // 偵測卡住（想前進但幾乎沒動）
    if (inp.moveY > 0 && Math.abs(b.speed) < 0.8) {
      this.stuck += dt;
      if (this.stuck > 1.2) {
        this.reverse = 0.9;
        this.reverseSteer = diff > 0 ? -1 : 1;
        this.stuck = 0;
      }
    } else if (Math.abs(b.speed) > 2) this.stuck = 0;
    return inp;
  }

  private walkPts: { x: number; z: number }[] = [];
  private walkIdx = 0;
  private walkKey = '';

  /**
   * 走路到比較遠的地方：沿著人行道走（在路口的轉角換方向、從斑馬線過馬路），
   * 不會直直撞進街廓裡。近的話直接走過去。
   */
  walkRoute(c: CourierState, to: { x: number; z: number }, key: string, stopAt = 1.2): PlayerInput {
    // 直線走得過去（沒有建築、河擋住）就直接走；不然沿人行道繞
    const far = Math.hypot(to.x - c.x, to.z - c.z) > 12 && this.nav.blocked(c.x, c.z, to.x, to.z);
    if (!far) { this.walkKey = ''; return this.walk(c, to, stopAt); }
    if (key !== this.walkKey) {
      this.walkKey = key;
      this.walkPts = this.nav.sidewalkPath(c.x, c.z, to.x, to.z);
      this.walkIdx = 0;
    }
    while (this.walkIdx < this.walkPts.length && Math.hypot(this.walkPts[this.walkIdx].x - c.x, this.walkPts[this.walkIdx].z - c.z) < 1.5) this.walkIdx++;
    const p = this.walkPts[this.walkIdx] ?? to;
    return this.walk(c, p, this.walkIdx >= this.walkPts.length ? stopAt : 0.3);
  }

  /** 步行走向某個點 */
  walk(c: CourierState, to: { x: number; z: number }, stopAt = 1.2): PlayerInput {
    const inp = this.base(c);
    const dx = to.x - c.x, dz = to.z - c.z;
    const d = Math.hypot(dx, dz);
    inp.cameraYaw = Math.atan2(dx, dz);
    inp.moveY = d > stopAt ? 1 : 0;
    // 被樹、燈桿、牆擋住走不動：往旁邊閃一下再走
    const moved = Math.hypot(c.x - this.lastWalk.x, c.z - this.lastWalk.z);
    this.lastWalk = { x: c.x, z: c.z };
    if (this.sidestep > 0) {
      this.sidestep -= 1 / 60;
      inp.moveX = this.sideDir;
      inp.moveY = 0.2;
      return inp;
    }
    if (inp.moveY > 0 && moved < 0.01) {
      this.walkStuck += 1 / 60;
      if (this.walkStuck > 0.4) {
        this.walkStuck = 0;
        this.sidestep = 0.7;
        this.sideDir = -this.sideDir;
      }
    } else this.walkStuck = 0;
    return inp;
  }
  private lastWalk = { x: 0, z: 0 };
  private walkStuck = 0;
  private sidestep = 0;
  private sideDir = 1;
}
