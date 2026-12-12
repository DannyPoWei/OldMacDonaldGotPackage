import { CONFIG } from '../config/config';
import type { MapData, Road } from '../map/MapData';
import type { Rng } from '../core/rng';
import { angleDiff } from '../core/math';
import { resolveCircle } from './collision';
import { crashCourier, knockWalker, vehicleOf, type CourierState } from './Courier';
import type { RoadNav } from './RoadNav';
import { lightStateAt } from './TrafficLights';

/**
 * 路上的一般車流（NPC 汽車、機車）與塞車事件。
 *
 * 每台車沿著導航圖的「邊」開在自己的車道上（靠右），到路口前的停止線看燈號：
 * 紅燈停、黃燈來得及停就停；前方有車（或送貨員、警車）就跟車、排隊。
 * 過路口時沿一段曲線轉進下一條路。車子是「運動學」的：不會被撞開，
 * 撞上的送貨員會被推開，太快就摔車。
 * 警車開警笛靠近時，前面的車會往路邊靠、減速讓路。
 *
 * 塞車事件：某一段路（兩個路口之間）塞住，事件期間那段路的車只能開 10% 速度，
 * 開始時在那段路上排滿車；送貨員在塞車路段騎太快（鑽車縫）超過 2 秒算違規。
 */

export type NpcKind = 'car' | 'scooter';
export type JamKind = 'roadwork' | 'accident' | 'procession' | 'garbage';

export const JAM_NAMES: Record<JamKind, string> = {
  roadwork: '🚧 道路施工',
  accident: '💥 小車禍',
  procession: '🏮 廟會遶境',
  garbage: '🚛 垃圾車來了',
};

export interface Npc {
  id: number;
  kind: NpcKind;
  /** 外觀顏色編號（畫面用） */
  look: number;
  x: number;
  z: number;
  heading: number;
  speed: number;
  /** 往路邊靠（讓警車）的距離 */
  pull: number;
  /** 塞車時額外生出來的車：到下一個路口就消失 */
  temp: boolean;
  // ---- 路線 ----
  from: number;
  to: number;
  road: Road;
  pts: { x: number; z: number }[];
  cum: number[];
  s: number;
  /** 線段終點是有紅綠燈的停止線（-1 = 沒有燈） */
  lightId: number;
  /** 終點是路口（要看燈或減速） */
  endsAtNode: boolean;
  /** 卡住多久（防止互卡：太久就穿過去） */
  stuckFor: number;
  /** 進入目前這條路之前從哪個路口來（判斷路口裡誰跟誰會交叉） */
  prev: number;
  /** 下一個路口要轉去哪（進路口前就先決定，才能判斷會不會跟別人交叉） */
  nextTo: number;
  /** 黃燈時已決定衝過去 */
  goYellow: boolean;
  /** 被警車撞倒（機車）：倒地剩幾秒、倒向哪邊、滑行速度 */
  down: number;
  downSide: number;
  slideX: number;
  slideZ: number;
}

export interface Jam {
  id: number;
  kind: JamKind;
  a: number;
  b: number;
  road: Road;
  /** 塞車路段（兩條停止線之間）的兩端 */
  x0: number; z0: number; x1: number; z1: number;
  /** 事件道具的位置與朝向（畫面用；也是送貨員會撞到的障礙物） */
  propX: number;
  propZ: number;
  propHeading: number;
  startedAt: number;
  endsAt: number;
  place: string;
}

export type TrafficEvent =
  | { type: 'jamStart'; jam: Jam }
  | { type: 'jamEnd'; jamId: number }
  | { type: 'trafficHit'; courierId: string; kind: NpcKind; impact: number; crashed: boolean }
  | { type: 'npcKnocked'; byId: string };

const CAR_OFF = [-1.3, 0, 1.3];
const CAR_R = 0.95;
const SC_OFF = [-0.45, 0.45];
const SC_R = 0.45;
const HALF_W: Record<NpcKind, number> = { car: 0.95, scooter: 0.45 };
const HALF_L: Record<NpcKind, number> = { car: 2.2, scooter: 0.95 };

export class Traffic {
  npcs: Npc[] = [];
  jams: Jam[] = [];
  events: TrafficEvent[] = [];
  private nextId = 1;
  private nextJamId = 1;
  private jamCooldown = 0;
  /** 空間格子：快速找附近的車（每步重建） */
  private static CELL = 16;
  private grid = new Map<number, Npc[]>();
  private rebuildGrid() {
    this.grid.clear();
    const G = Traffic.CELL;
    for (const n of this.npcs) {
      const k = Math.floor(n.x / G) * 4096 + Math.floor(n.z / G);
      const cell = this.grid.get(k);
      if (cell) cell.push(n); else this.grid.set(k, [n]);
    }
  }

  constructor(private map: MapData, private nav: RoadNav, private rng: Rng) {}

  // ---------------------------------------------------------------------------
  // 幾何：車道位置、停止線
  // ---------------------------------------------------------------------------

  /** 車道中心離道路中心線多遠（往行進方向的右邊） */
  private laneOffset(r: Road, kind: NpcKind) {
    const hw = r.width / 2;
    const usable = hw - (r.kind === 'minor' ? CONFIG.map.parkingDepth : 0.5);
    // 機車道在汽車道外側，兩者之間留空隙（汽車半寬 0.95 + 機車半寬 0.45 + 0.1），並排也不會重疊
    const car = r.oneWay !== 0 ? 0.4 : usable * 0.42;
    if (kind === 'car') return car;
    return Math.min(hw - 0.5, car + HALF_W.car + HALF_W.scooter + 0.1);
  }

  /** 從節點中心往後退多少是停止線（有燈：跟紅綠燈判定一樣；沒燈：橫向道路半寬 + 1） */
  private stopBack(node: number, road: Road) {
    const nd = this.nav.nodes[node];
    if (nd.lightId >= 0) return this.map.intersections[nd.lightId].halfWidth + 4.5;
    let hw = 0;
    for (const e of nd.edges) if (e.road.axis !== road.axis) hw = Math.max(hw, e.road.width / 2);
    return hw + 1;
  }

  private dir(a: number, b: number) {
    const A = this.nav.nodes[a], B = this.nav.nodes[b];
    const dx = B.x - A.x, dz = B.z - A.z;
    const L = Math.hypot(dx, dz) || 1;
    return { x: dx / L, z: dz / L, len: L };
  }

  /** 邊 a→b 上的車道：起點（離開 a 的路口）與終點（b 的停止線） */
  private laneEnds(a: number, b: number, road: Road, kind: NpcKind) {
    const A = this.nav.nodes[a], B = this.nav.nodes[b];
    const d = this.dir(a, b);
    const off = this.laneOffset(road, kind);
    // 右手邊 = (dz, -dx)
    const rx = d.z * off, rz = -d.x * off;
    const startBack = this.stopBack(a, road) - 3.5;
    const endBack = this.stopBack(b, road);
    const room = d.len - startBack - endBack;
    const sb = room < 2 ? d.len / 2 - 1 : startBack;
    const eb = room < 2 ? d.len / 2 - 1 : endBack;
    return {
      sx: A.x + d.x * sb + rx, sz: A.z + d.z * sb + rz,
      ex: B.x - d.x * eb + rx, ez: B.z - d.z * eb + rz,
      d,
    };
  }

  private legalEdges(node: number, cameFrom: number) {
    const nd = this.nav.nodes[node];
    const ok = nd.edges.filter((e) => e.legal);
    const noU = ok.filter((e) => e.to !== cameFrom);
    return noU.length ? noU : ok;
  }

  private setPts(n: Npc, pts: { x: number; z: number }[]) {
    n.pts = pts;
    n.cum = [0];
    for (let i = 1; i < pts.length; i++) n.cum.push(n.cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
    n.s = 0;
  }

  private setEdgeEnd(n: Npc) {
    const nd = this.nav.nodes[n.to];
    n.lightId = nd.lightId;
    n.endsAtNode = true;
    n.goYellow = false;
  }

  /** 決定到了下一個路口要往哪條路（直走機率高一點） */
  private chooseNext(n: Npc) {
    const opts = this.legalEdges(n.to, n.from);
    if (!opts.length) { n.nextTo = -1; return; }
    const din = this.dir(n.from, n.to);
    const straight = opts.find((e) => {
      const d = this.dir(n.to, e.to);
      return d.x * din.x + d.z * din.z > 0.9;
    });
    const e = straight && this.rng.next() < 0.55 ? straight : opts[Math.floor(this.rng.next() * opts.length)];
    n.nextTo = e.to;
  }

  /** 轉彎方向：1 = 左轉、-1 = 右轉、0 = 直走（a→b→c） */
  private turnOf(a: number, b: number, c: number) {
    const d1 = this.dir(a, b), d2 = this.dir(b, c);
    const cross = d1.x * d2.z - d1.z * d2.x;
    return cross > 0.5 ? 1 : cross < -0.5 ? -1 : 0;
  }

  /** 正在路口 node 裡面（轉彎曲線上）的車 */
  private inBox(o: Npc, node: number) {
    return o.from === node && o.prev >= 0 && this.segIndex(o) < o.pts.length - 2;
  }

  /** 路口裡有別的車，而且路線會跟我交叉：先等它過 */
  private boxConflict(n: Npc): boolean {
    if (n.nextTo < 0) return false;
    const node = this.nav.nodes[n.to];
    const myTurn = this.turnOf(n.from, n.to, n.nextTo);
    const din = this.dir(n.from, n.to);
    const G = Traffic.CELL;
    const cx = Math.floor(node.x / G), cz = Math.floor(node.z / G);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        const cell = this.grid.get(i * 4096 + j);
        if (!cell) continue;
        for (const o of cell) {
          if (o === n || o.down > 0 || !this.inBox(o, n.to)) continue;
          if (o.prev === n.from) continue; // 同一個方向進來的：靠跟車就好
          const oin = this.dir(o.prev, o.from);
          const opposite = oin.x * din.x + oin.z * din.z < -0.9;
          const oTurn = this.turnOf(o.prev, o.from, o.to);
          // 對向來車：兩邊都不左轉就不會交叉
          if (opposite && myTurn !== 1 && oTurn !== 1) continue;
          return true;
        }
      }
    }
    return false;
  }

  /** 到了停止線：沿事先決定的方向產生「轉彎曲線 + 下一段車道」 */
  private advanceEdge(n: Npc): boolean {
    if (n.nextTo < 0) this.chooseNext(n);
    if (n.nextTo < 0) return false;
    const e = this.nav.nodes[n.to].edges.find((x) => x.to === n.nextTo);
    if (!e) { this.chooseNext(n); return false; }
    const din = this.dir(n.from, n.to);
    const next = this.laneEnds(n.to, e.to, e.road, n.kind);
    const p0 = { x: n.x, z: n.z };
    const p2 = { x: next.sx, z: next.sz };
    // 曲線控制點：入口沿原方向、出口沿新方向的兩條線交點（直走就用中點）
    const dout = next.d;
    const cross = din.x * dout.z - din.z * dout.x;
    let c = { x: (p0.x + p2.x) / 2, z: (p0.z + p2.z) / 2 };
    if (Math.abs(cross) > 0.3) {
      const t = ((p2.x - p0.x) * dout.z - (p2.z - p0.z) * dout.x) / cross;
      c = { x: p0.x + din.x * t, z: p0.z + din.z * t };
    }
    const pts: { x: number; z: number }[] = [];
    for (let i = 0; i <= 6; i++) {
      const t = i / 6, u = 1 - t;
      pts.push({ x: u * u * p0.x + 2 * u * t * c.x + t * t * p2.x, z: u * u * p0.z + 2 * u * t * c.z + t * t * p2.z });
    }
    pts.push({ x: next.ex, z: next.ez });
    n.prev = n.from;
    n.from = n.to;
    n.to = e.to;
    n.road = e.road;
    this.setPts(n, pts);
    this.setEdgeEnd(n);
    this.chooseNext(n);
    return true;
  }

  // ---------------------------------------------------------------------------
  // 生成
  // ---------------------------------------------------------------------------

  /** 目前要維持的車輛數（每隔一段時間隨機換一次，慢慢增減） */
  private target = { car: 0, scooter: 0 };
  private retargetAt = 0;
  private spawnAcc = 0;

  private pickTargets() {
    const tc = CONFIG.traffic;
    const r = (a: [number, number]) => Math.round(a[0] + this.rng.next() * (a[1] - a[0]));
    this.target = { car: r(tc.carRange), scooter: r(tc.scooterRange) };
  }

  reset() {
    this.npcs = [];
    this.jams = [];
    this.events = [];
    this.jamCooldown = 0;
    this.retargetAt = 0;
    this.pickTargets();
    const ws = this.map.warehouseSpawn;
    for (const kind of ['car', 'scooter'] as NpcKind[]) {
      let made = 0, guard = 0;
      while (made < this.target[kind] && guard++ < 4000) {
        const a = this.nav.randomNode(() => this.rng.next());
        const es = this.nav.nodes[a].edges.filter((e) => e.legal);
        if (!es.length) continue;
        const e = es[Math.floor(this.rng.next() * es.length)];
        const n = this.spawnOnEdge(a, e.to, e.road, kind, this.rng.next(), false);
        if (!n) continue;
        if (Math.hypot(n.x - ws.x, n.z - ws.z) < 35) { this.npcs.pop(); continue; }
        made++;
      }
    }
  }

  /** 車輛數慢慢往目標值增減：在離所有人夠遠的地方生出或收掉 */
  private balance(dt: number, time: number, couriers: CourierState[]) {
    const tc = CONFIG.traffic;
    if (time >= this.retargetAt) { this.retargetAt = time + tc.retargetSec; this.pickTargets(); }
    this.spawnAcc += dt;
    if (this.spawnAcc < tc.spawnEverySec) return;
    this.spawnAcc = 0;
    const far = (x: number, z: number) => !couriers.some((c) => Math.hypot(c.x - x, c.z - z) < tc.spawnAwayFrom);
    for (const kind of ['car', 'scooter'] as NpcKind[]) {
      const have = this.npcs.filter((n) => n.kind === kind && !n.temp).length;
      if (have < this.target[kind]) this.respawnFar(couriers, kind);
      else if (have > this.target[kind]) {
        const victim = this.npcs.find((n) => n.kind === kind && !n.temp && n.down <= 0 && far(n.x, n.z));
        if (victim) victim.look = -1;
      }
    }
  }

  /** 在邊 a→b 的車道上、比例 t 的位置放一台車（太擠就放棄） */
  private spawnOnEdge(a: number, b: number, road: Road, kind: NpcKind, t: number, temp: boolean): Npc | null {
    const le = this.laneEnds(a, b, road, kind);
    const L = Math.hypot(le.ex - le.sx, le.ez - le.sz);
    if (L < 6) return null;
    const x = le.sx + (le.ex - le.sx) * t, z = le.sz + (le.ez - le.sz) * t;
    for (const o of this.npcs) if (Math.abs(o.x - x) < 5 && Math.abs(o.z - z) < 5 && Math.hypot(o.x - x, o.z - z) < HALF_L[o.kind] + HALF_L[kind] + 0.6) return null;
    const n: Npc = {
      id: this.nextId++, kind, look: Math.floor(this.rng.next() * 6),
      x, z, heading: Math.atan2(le.d.x, le.d.z), speed: 0, pull: 0, temp,
      from: a, to: b, road, pts: [], cum: [], s: 0, lightId: -1, endsAtNode: true, stuckFor: 0, prev: -1, nextTo: -1, goYellow: false, down: 0, downSide: 1, slideX: 0, slideZ: 0,
    };
    this.setPts(n, [{ x, z }, { x: le.ex, z: le.ez }]);
    this.setEdgeEnd(n);
    this.chooseNext(n);
    this.npcs.push(n);
    return n;
  }

  // ---------------------------------------------------------------------------
  // 每一步
  // ---------------------------------------------------------------------------

  private jamOn(a: number, b: number): Jam | undefined {
    return this.jams.find((j) => (j.a === a && j.b === b) || (j.a === b && j.b === a));
  }

  /** 前方最近障礙物的距離（車頭到對方車尾）；沒有就回傳 Infinity */
  gapAhead(x: number, z: number, heading: number, halfW: number, halfL: number, look: number, couriers: CourierState[], skipNpc = -1, skipCourier = ''): number {
    const fx = Math.sin(heading), fz = Math.cos(heading);
    let best = Infinity;
    const test = (ox: number, oz: number, ow: number, ol: number) => {
      const rx = ox - x, rz = oz - z;
      if (Math.abs(rx) > look + 3 || Math.abs(rz) > look + 3) return;
      const f = rx * fx + rz * fz;
      if (f <= 0 || f > look + ol) return;
      const lat = Math.abs(rx * fz - rz * fx);
      // 很近的時候判斷寬一點（轉彎時車頭斜斜的也看得到）
      if (lat > halfW + ow + (f < 5 ? 0.6 : 0)) return;
      const g = f - halfL - ol;
      if (g < best) best = g;
    };
    const G = Traffic.CELL;
    const r = Math.ceil((look + 3) / G);
    const cx = Math.floor(x / G), cz = Math.floor(z / G);
    for (let i = cx - r; i <= cx + r; i++) {
      for (let j = cz - r; j <= cz + r; j++) {
        const cell = this.grid.get(i * 4096 + j);
        if (!cell) continue;
        for (const o of cell) if (o.id !== skipNpc) test(o.x, o.z, HALF_W[o.kind], HALF_L[o.kind]);
      }
    }
    for (const c of couriers) {
      if (c.id === skipCourier) continue;
      const car = c.role === 'police';
      if (c.mode === 'walk') test(c.x, c.z, 0.35, 0.35);
      else test(c.bike.x, c.bike.z, car ? 0.95 : 0.45, car ? 2.2 : 0.95);
    }
    return best;
  }

  step(dt: number, time: number, couriers: CourierState[], playTime: number, rush: boolean, playing: boolean) {
    const tc = CONFIG.traffic;
    if (playing) this.stepJams(time, playTime, rush);

    this.rebuildGrid();
    const sirens = couriers.filter((c) => c.role === 'police' && c.mode === 'ride' && c.siren);
    let respawn = 0;
    for (const n of this.npcs) {
      if (n.down > 0) {
        // 倒在地上滑一段，時間到就「牽車離開」（換到遠處重新出現）
        n.down -= dt;
        n.x += n.slideX * dt; n.z += n.slideZ * dt;
        const f = Math.max(0, 1 - dt * 3);
        n.slideX *= f; n.slideZ *= f;
        const r = resolveCircle(this.map, n.x, n.z, 0.5);
        n.x = r.x; n.z = r.z;
        n.speed = 0;
        if (n.down <= 0) { n.look = -1; if (!n.temp) respawn++; }
        continue;
      }
      const vmaxRoad = (n.road.speedLimitKmh / 3.6) * (n.kind === 'car' ? tc.carSpeedMul : tc.scooterSpeedMul);
      const jam = this.jamOn(n.from, n.to);
      let vt = jam ? (n.road.speedLimitKmh / 3.6) * tc.jamSpeedRatio : vmaxRoad;
      // 轉彎中慢一點
      const seg = this.segIndex(n);
      if (seg < n.pts.length - 2) vt = Math.min(vt, tc.turnSpeed);

      // 路口：看燈號
      const total = n.cum[n.cum.length - 1];
      const dEnd = total - n.s;
      let mustStop = false;
      if (n.endsAtNode && n.lightId >= 0) {
        const it = this.map.intersections[n.lightId];
        const st = lightStateAt(it, time);
        const ns = n.road.axis === 'z';
        const col = ns ? st.ns : st.ew;
        if (col === 'red') mustStop = true;
        else if (col === 'yellow') {
          if (!n.goYellow && dEnd > Math.max(4, n.speed * 0.9)) mustStop = true;
          else n.goYellow = true;
        } else n.goYellow = false;
      } else if (n.endsAtNode && dEnd < 10) vt = Math.min(vt, 6);
      // 下一段車道口塞住了：先別進路口（免得卡在路口中間）
      if (!mustStop && n.endsAtNode && dEnd < 3 && (this.exitBlocked(n) || this.boxConflict(n))) mustStop = true;
      if (mustStop) vt = Math.min(vt, Math.max(0, (dEnd - 0.3) * 1.1));

      // 跟車
      let maxAdvance = Infinity;
      {
        const gap = this.gapAhead(n.x, n.z, n.heading, HALF_W[n.kind] * 0.9, HALF_L[n.kind], tc.lookAhead, couriers, n.id);
        const minGap = n.kind === 'car' ? tc.carGap : tc.scooterGap;
        if (gap < Infinity) {
          vt = Math.min(vt, Math.max(0, (gap - minGap) * 1.3));
          // 硬限制：這一步最多只能前進到前車後面 0.3 公尺，絕不追撞進去
          maxAdvance = Math.max(0, gap - 0.3);
        }
      }

      // 讓警車：開警笛的警車在後方 30 公尺內，靠邊減速
      let wantPull = 0;
      const fx = Math.sin(n.heading), fz = Math.cos(n.heading);
      for (const p of sirens) {
        const rx = p.bike.x - n.x, rz = p.bike.z - n.z;
        const d = Math.hypot(rx, rz);
        if (d > tc.yieldRange) continue;
        const behind = rx * fx + rz * fz < 2;
        const pf = Math.sin(p.bike.heading) * fx + Math.cos(p.bike.heading) * fz;
        if (behind && pf > 0.3) {
          wantPull = n.kind === 'scooter' ? 0.5 : this.sideFree(n) ? tc.yieldPull : n.pull;
          vt = Math.min(vt, vmaxRoad * 0.3);
        }
      }
      n.pull += Math.sign(wantPull - n.pull) * Math.min(Math.abs(wantPull - n.pull), 1.8 * dt);

      // 速度
      if (vt < n.speed) n.speed = Math.max(vt, n.speed - tc.brake * dt * (vt < 0.5 ? 2 : 1));
      else n.speed = Math.min(vt, n.speed + tc.accel * dt);

      // 卡住太久（不是在等紅燈）：沒人看得到就悄悄收掉（之後會在遠處補車），絕不穿過別的車
      if (n.speed < 0.1) {
        n.stuckFor += dt;
        const seen = couriers.some((c) => Math.hypot(c.x - n.x, c.z - n.z) < 70);
        if ((n.stuckFor > tc.unstickSec && !seen && !mustStop) || n.stuckFor > 45) n.look = -1;
      } else n.stuckFor = 0;

      let ds = n.speed * dt;
      if (ds > maxAdvance) { ds = maxAdvance; n.speed = ds / dt; }
      n.s += ds;
      if (mustStop) n.s = Math.min(n.s, total);
      if (n.s >= total) {
        // 塞車臨時加的車：開到路口就消失
        if (n.temp) n.look = -1;
        else if (!this.advanceEdge(n)) n.s = total;
      }
      this.place(n, dt);
    }
    // 塞車臨時加的車，到路口就消失（look = -1 做記號）
    if (this.npcs.some((n) => n.look < 0)) this.npcs = this.npcs.filter((n) => n.look >= 0);
    for (let i = 0; i < respawn; i++) this.respawnFar(couriers);
    this.balance(dt, time, couriers);
  }

  /** 在離所有人 80 公尺以外的地方補一台機車 */
  private respawnFar(couriers: CourierState[], kind: NpcKind = 'scooter') {
    for (let tries = 0; tries < 30; tries++) {
      const a = this.nav.randomNode(() => this.rng.next());
      const es = this.nav.nodes[a].edges.filter((e) => e.legal);
      if (!es.length) continue;
      const e = es[Math.floor(this.rng.next() * es.length)];
      const nd = this.nav.nodes[a];
      if (couriers.some((c) => Math.hypot(c.x - nd.x, c.z - nd.z) < CONFIG.traffic.spawnAwayFrom)) continue;
      if (this.spawnOnEdge(a, e.to, e.road, kind, this.rng.next(), false)) return;
    }
  }

  /** 右手邊（靠路邊那側）旁邊沒有別的車，才可以往路邊靠 */
  private sideFree(n: Npc) {
    const fx = Math.sin(n.heading), fz = Math.cos(n.heading);
    const G = Traffic.CELL;
    const cx = Math.floor(n.x / G), cz = Math.floor(n.z / G);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        for (const o of this.grid.get(i * 4096 + j) ?? []) {
          if (o === n) continue;
          const rx = o.x - n.x, rz = o.z - n.z;
          const along = rx * fx + rz * fz;
          const right = rx * fz - rz * fx;
          if (Math.abs(along) < HALF_L[n.kind] + HALF_L[o.kind] + 1 && right > 0.3 && right < 3.5) return false;
        }
      }
    }
    return true;
  }

  private segIndex(n: Npc) {
    let i = 0;
    while (i < n.cum.length - 2 && n.cum[i + 1] <= n.s) i++;
    return i;
  }

  private place(n: Npc, dt: number) {
    const i = this.segIndex(n);
    const a = n.pts[i], b = n.pts[Math.min(i + 1, n.pts.length - 1)];
    const L = n.cum[i + 1] - n.cum[i] || 1;
    const t = Math.max(0, Math.min(1, (n.s - n.cum[i]) / L));
    const dx = b.x - a.x, dz = b.z - a.z;
    const want = Math.atan2(dx, dz);
    if (Math.hypot(dx, dz) > 0.01) n.heading += angleDiff(n.heading, want) * Math.min(1, dt * 10);
    const ux = Math.sin(n.heading), uz = Math.cos(n.heading);
    n.x = a.x + dx * t + uz * n.pull;
    n.z = a.z + dz * t - ux * n.pull;
  }

  /** 下一段車道入口附近有停著的車 */
  private exitBlocked(n: Npc) {
    if (n.nextTo < 0) return false;
    const e = this.nav.nodes[n.to].edges.find((x) => x.to === n.nextTo);
    if (!e) return false;
    const le = this.laneEnds(n.to, e.to, e.road, n.kind);
    const G = Traffic.CELL;
    const cx = Math.floor(le.sx / G), cz = Math.floor(le.sz / G);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cz - 1; j <= cz + 1; j++) {
        for (const o of this.grid.get(i * 4096 + j) ?? []) {
          if (o === n || o.speed > 1.5) continue;
          if (Math.hypot(o.x - le.sx, o.z - le.sz) < HALF_L[o.kind] + HALF_L[n.kind] + 1.5) return true;
        }
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // 塞車事件
  // ---------------------------------------------------------------------------

  private stepJams(time: number, playTime: number, rush: boolean) {
    const tc = CONFIG.traffic;
    for (const j of this.jams) if (time >= j.endsAt) this.events.push({ type: 'jamEnd', jamId: j.id });
    this.jams = this.jams.filter((j) => time < j.endsAt);
    if (playTime < tc.jamStartSec) return;
    const want = rush ? tc.jamRushCount : tc.jamCount;
    if (this.jams.length >= want || time < this.jamCooldown) return;
    this.jamCooldown = time + 1.5;
    this.startJam(time);
  }

  private startJam(time: number) {
    const tc = CONFIG.traffic;
    const ws = this.map.warehouseSpawn;
    for (let tries = 0; tries < 40; tries++) {
      const a = this.nav.randomNode(() => this.rng.next());
      const es = this.nav.nodes[a].edges.filter((e) => e.road.kind !== 'ring' && e.dist >= tc.jamMinLength);
      if (!es.length) continue;
      const e = es[Math.floor(this.rng.next() * es.length)];
      if (this.jamOn(a, e.to)) continue;
      const A = this.nav.nodes[a], B = this.nav.nodes[e.to];
      const mx = (A.x + B.x) / 2, mz = (A.z + B.z) / 2;
      if (Math.hypot(mx - ws.x, mz - ws.z) < 60) continue;
      // 離其他塞車太近也不要
      if (this.jams.some((j) => Math.hypot((j.x0 + j.x1) / 2 - mx, (j.z0 + j.z1) / 2 - mz) < tc.jamSpacing)) continue;
      const kinds: JamKind[] = ['roadwork', 'accident', 'procession', 'garbage'];
      const kind = kinds[Math.floor(this.rng.next() * kinds.length)];
      const d = this.dir(a, e.to);
      const ba = this.stopBack(a, e.road), bb = this.stopBack(e.to, e.road);
      const zone = this.map.zoneAt(mx, mz);
      const jam: Jam = {
        id: this.nextJamId++, kind, a, b: e.to, road: e.road,
        x0: A.x + d.x * ba, z0: A.z + d.z * ba, x1: B.x - d.x * bb, z1: B.z - d.z * bb,
        propX: 0, propZ: 0, propHeading: Math.atan2(d.x, d.z),
        startedAt: time, endsAt: time + tc.jamMinSec + this.rng.next() * (tc.jamMaxSec - tc.jamMinSec),
        place: zone ? zone.name : '外環道路',
      };
      // 事件道具放在路段前端、靠路邊（停車格那一側），不會整條路堵死
      const hw = e.road.width / 2;
      const side = e.road.oneWay === -1 ? -1 : 1;
      const off = (hw - 1.4) * side;
      const t = 0.7;
      jam.propX = jam.x0 + (jam.x1 - jam.x0) * t + d.z * off;
      jam.propZ = jam.z0 + (jam.z1 - jam.z0) * t - d.x * off;
      this.jams.push(jam);
      // 這段路排滿車
      for (const [p, q] of [[a, e.to], [e.to, a]] as [number, number][]) {
        const edge = this.nav.nodes[p].edges.find((x) => x.to === q);
        if (!edge || !edge.legal) continue;
        const le = this.laneEnds(p, q, e.road, 'car');
        const L = Math.hypot(le.ex - le.sx, le.ez - le.sz);
        const n = Math.floor(L / tc.jamQueueSpacing);
        for (let k = 0; k < n; k++) {
          const kind: NpcKind = this.rng.next() < 0.35 ? 'scooter' : 'car';
          this.spawnOnEdge(p, q, e.road, kind, (k + 0.5) / n, true);
        }
      }
      this.events.push({ type: 'jamStart', jam });
      return;
    }
  }

  /** 這個位置在哪個塞車路段上（路面範圍內） */
  jamAt(x: number, z: number): Jam | null {
    for (const j of this.jams) {
      const hw = j.road.width / 2;
      if (j.road.axis === 'x') {
        if (Math.abs(z - j.road.center) <= hw && x >= Math.min(j.x0, j.x1) && x <= Math.max(j.x0, j.x1)) return j;
      } else if (Math.abs(x - j.road.center) <= hw && z >= Math.min(j.z0, j.z1) && z <= Math.max(j.z0, j.z1)) return j;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 碰撞：NPC 車推開送貨員；騎車撞太快就摔車
  // ---------------------------------------------------------------------------

  collide(couriers: CourierState[]) {
    const th = CONFIG.bike.crashImpactSpeed;
    const wr = CONFIG.walk.radius;
    for (const c of couriers) {
      if (c.mode === 'crashed') continue;
      const riding = c.mode === 'ride';
      const walking = c.mode === 'walk';
      if (!riding && !walking) continue;
      const car = c.role === 'police';
      const k = c.bike;
      const px = riding ? k.x : c.x, pz = riding ? k.z : c.z;
      for (const n of this.npcs) {
        if (Math.abs(n.x - px) > 5 || Math.abs(n.z - pz) > 5) continue;
        const nf = { x: Math.sin(n.heading), z: Math.cos(n.heading) };
        const nOff = n.kind === 'car' ? CAR_OFF : SC_OFF, nR = n.kind === 'car' ? CAR_R : SC_R;
        const mine = riding
          ? (car ? CAR_OFF : SC_OFF).map((o) => ({ x: k.x + Math.sin(k.heading) * o, z: k.z + Math.cos(k.heading) * o, r: car ? CAR_R : SC_R }))
          : [{ x: c.x, z: c.z, r: wr }];
        let best = 0, nx = 0, nz = 0;
        for (const o of nOff) {
          const ox = n.x + nf.x * o, oz = n.z + nf.z * o;
          for (const m of mine) {
            const dx = m.x - ox, dz = m.z - oz;
            const d = Math.hypot(dx, dz);
            const pen = m.r + nR - d;
            if (pen > best) { best = pen; if (d > 1e-4) { nx = dx / d; nz = dz / d; } else { nx = nf.z; nz = -nf.x; } }
          }
        }
        if (best <= 0) continue;
        if (n.down > 0) {
          // 倒地的機車：被推開
          n.x -= nx * best; n.z -= nz * best;
          continue;
        }
        if (walking && n.speed > CONFIG.knock.npcSpeed) {
          knockWalker(c, nf.x * 0.7 + nx * 0.5, nf.z * 0.7 + nz * 0.5, n.speed);
          n.speed *= 0.5;
          this.events.push({ type: 'trafficHit', courierId: c.id, kind: n.kind, impact: n.speed, crashed: true });
          continue;
        }
        if (walking) {
          c.x += nx * best; c.z += nz * best;
          const r = resolveCircle(this.map, c.x, c.z, wr);
          c.x = r.x; c.z = r.z;
          if (n.speed > 2) n.speed *= 0.5;
          continue;
        }
        // 警車撞路上的機車：機車被撞飛倒地（警車不受影響）
        if (car && n.kind === 'scooter') {
          const vRel = (Math.sin(k.heading) * k.speed - nf.x * n.speed) * -nx + (Math.cos(k.heading) * k.speed - nf.z * n.speed) * -nz;
          if (vRel > CONFIG.knock.npcScooterByPolice) {
            n.down = 4;
            n.downSide = (nf.x * nz - nf.z * nx) > 0 ? 1 : -1;
            n.slideX = -nx * vRel * 0.9; n.slideZ = -nz * vRel * 0.9;
            n.x -= nx * best; n.z -= nz * best;
            k.speed *= 0.9;
            this.events.push({ type: 'npcKnocked', byId: c.id });
            continue;
          }
        }
        k.x += nx * best; k.z += nz * best;
        const r = resolveCircle(this.map, k.x, k.z, vehicleOf(c).radius);
        k.x = r.x; k.z = r.z;
        c.x = k.x; c.z = k.z;
        const va = { x: Math.sin(k.heading) * k.speed, z: Math.cos(k.heading) * k.speed };
        const vb = { x: nf.x * n.speed, z: nf.z * n.speed };
        const rel = (va.x - vb.x) * nx + (va.z - vb.z) * nz;
        if (rel >= 0) continue;
        const impact = -rel;
        if (va.x * nx + va.z * nz < 0) k.speed *= car ? 0.85 : 0.4;
        n.speed *= 0.3;
        if (impact > 3) c.bumped = Math.max(c.bumped, 0.4);
        const lim = n.kind === 'car' ? th * 0.8 : th;
        const crashed = !car && impact >= lim;
        if (crashed) crashCourier(c, nx, nz, impact);
        if (crashed || impact > 3) this.events.push({ type: 'trafficHit', courierId: c.id, kind: n.kind, impact, crashed });
      }
      // 塞車事件的道具也會擋路
      for (const j of this.jams) {
        const dx = px - j.propX, dz = pz - j.propZ;
        const d = Math.hypot(dx, dz);
        const pr = 1.3 + (riding ? (car ? CAR_R : SC_R) : wr);
        if (d >= pr || d < 1e-4) continue;
        const push = pr - d;
        if (riding) {
          k.x += (dx / d) * push; k.z += (dz / d) * push; c.x = k.x; c.z = k.z;
          const vn = -(Math.sin(k.heading) * dx + Math.cos(k.heading) * dz) / d * k.speed;
          if (vn > 0) {
            k.speed *= 0.4;
            if (!car && vn >= th) crashCourier(c, dx / d, dz / d, vn);
          }
        } else { c.x += (dx / d) * push; c.z += (dz / d) * push; }
      }
    }
  }
}
