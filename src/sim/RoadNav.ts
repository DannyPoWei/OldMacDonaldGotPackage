import type { MapData, Road } from '../map/MapData';

/**
 * 道路導航圖：給電腦控制的車（AI 警察、違規機車）找路用。
 * 節點 = 道路交叉點（紅綠燈路口、次要道路接主要道路的 T 字路口、次要道路十字路口），
 * 邊 = 同一條路上相鄰的兩個節點。
 */
export interface NavNode {
  id: number;
  x: number;
  z: number;
  /** 有紅綠燈的路口 id（沒有就是 -1） */
  lightId: number;
  /** legal：照單行道方向開是合法的 */
  edges: { to: number; dist: number; road: Road; legal: boolean }[];
}

export class RoadNav {
  readonly nodes: NavNode[] = [];
  /** 每條路上的節點（依座標排序） */
  private onRoad = new Map<number, number[]>();

  constructor(private map: MapData) {
    const key = (x: number, z: number) => `${Math.round(x)},${Math.round(z)}`;
    const byKey = new Map<string, number>();
    const addNode = (x: number, z: number) => {
      const k = key(x, z);
      let id = byKey.get(k);
      if (id === undefined) {
        id = this.nodes.length;
        byKey.set(k, id);
        const light = map.intersections.find((it) => Math.abs(it.x - x) < 1 && Math.abs(it.z - z) < 1);
        this.nodes.push({ id, x, z, lightId: light ? light.id : -1, edges: [] });
      }
      return id;
    };
    const roads = map.roads;
    for (let i = 0; i < roads.length; i++) {
      for (let j = i + 1; j < roads.length; j++) {
        const a = roads[i], b = roads[j];
        if (a.axis === b.axis) continue;
        const ax = a.axis === 'x' ? a : b; // 東西向
        const az = a.axis === 'x' ? b : a; // 南北向
        // 交點：x = 南北向路的 center，z = 東西向路的 center
        const x = az.center, z = ax.center;
        const tolX = az.width / 2 + 1, tolZ = ax.width / 2 + 1;
        if (x < ax.from - tolZ || x > ax.to + tolZ) continue;
        if (z < az.from - tolX || z > az.to + tolX) continue;
        const id = addNode(x, z);
        for (const r of [a, b]) {
          const list = this.onRoad.get(r.id) ?? [];
          if (!list.includes(id)) list.push(id);
          this.onRoad.set(r.id, list);
        }
      }
    }
    for (const r of roads) {
      const list = this.onRoad.get(r.id);
      if (!list) continue;
      const along = (id: number) => (r.axis === 'x' ? this.nodes[id].x : this.nodes[id].z);
      list.sort((p, q) => along(p) - along(q));
      for (let k = 0; k + 1 < list.length; k++) {
        const p = this.nodes[list[k]], q = this.nodes[list[k + 1]];
        const d = Math.hypot(p.x - q.x, p.z - q.z);
        // list 依座標遞增排序：p → q 是往座標增加的方向
        p.edges.push({ to: q.id, dist: d, road: r, legal: r.oneWay !== -1 });
        q.edges.push({ to: p.id, dist: d, road: r, legal: r.oneWay !== 1 });
      }
    }
  }

  /**
   * 離這個位置最近、而且同一條路上走得到的節點。
   * 有給行進方向時，優先選前方的節點（不然車子會一直掉頭回去剛經過的路口）。
   */
  nearestNode(x: number, z: number, dirX = 0, dirZ = 0): number {
    const r = this.map.roadAt(x, z);
    if (r) {
      const list = this.onRoad.get(r.id);
      if (list && list.length) {
        let best = -1, bd = Infinity;
        for (const id of list) {
          const dx = this.nodes[id].x - x, dz = this.nodes[id].z - z;
          const d = Math.hypot(dx, dz);
          const ahead = dx * dirX + dz * dirZ;
          const score = (dirX || dirZ) && ahead < 2 ? d + 1000 : d;
          if (score < bd) { bd = score; best = id; }
        }
        if (best >= 0) return best;
      }
    }
    let best = 0, bd = Infinity;
    for (const n of this.nodes) {
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bd) { bd = d; best = n.id; }
    }
    return best;
  }

  /**
   * 開到路邊某個點（例如送貨點前的路邊、停車格）：
   * 終點那條路上的節點都試試看，選「開到節點 + 節點到終點」最短的；
   * keepRight：最後一段要讓終點在右手邊（守法停車，不用逆向開過去）。
   */
  pathToGoal(from: number, gx: number, gz: number, keepRight: boolean, legalOnly = false): number[] {
    const r = this.map.roadAt(gx, gz);
    const list = r ? this.onRoad.get(r.id) : undefined;
    if (!r || !list || !list.length) return this.path(from, this.nearestNode(gx, gz));
    const { dist, prev } = this.dijkstra(from, -1, legalOnly);
    let best = -1, bd = Infinity;
    for (const id of list) {
      const nd = this.nodes[id];
      let cost = dist[id] + Math.hypot(nd.x - gx, nd.z - gz);
      if (keepRight) {
        const dx = gx - nd.x, dz = gz - nd.z;
        const len = Math.hypot(dx, dz) || 1;
        // 前進方向的右手邊 = (dz, -dx)；終點偏離路中心的方向
        const offX = r.axis === 'z' ? gx - r.center : 0, offZ = r.axis === 'x' ? gz - r.center : 0;
        if ((dz / len) * offX + (-dx / len) * offZ < 0) cost += 400;
        // 單行道：最後一段也要順向
        const along = r.axis === 'x' ? dx : dz;
        if (legalOnly && r.oneWay !== 0 && Math.sign(along) !== r.oneWay) cost += 400;
      }
      if (cost < bd) { bd = cost; best = id; }
    }
    const out: number[] = [];
    for (let v = best; v >= 0; v = prev[v]) {
      out.push(v);
      if (v === from) break;
    }
    out.reverse();
    return out[0] === from ? out : [best];
  }

  /**
   * 人行道路線：沿著導航路線，每個路口走到「轉角」（離路口中心半個路寬再多 1.5 公尺），
   * 轉角的象限選靠近上一個點的那一側，這樣大多沿著同一側人行道走，只有需要時才從斑馬線過馬路。
   */
  sidewalkPath(ax: number, az: number, bx: number, bz: number): { x: number; z: number }[] {
    const from = this.nearestNode(ax, az), to = this.nearestNode(bx, bz);
    const nodes = this.path(from, to);
    const corners: { x: number; z: number; nx: number; nz: number; hx: number; hz: number; sx: number; sz: number }[] = [];
    let px = ax, pz = az;
    for (const id of nodes) {
      const nd = this.nodes[id];
      let hx = 4, hz = 4;
      for (const e of nd.edges) {
        if (e.road.axis === 'z') hx = Math.max(hx, e.road.width / 2);
        else hz = Math.max(hz, e.road.width / 2);
      }
      const sx = px - nd.x >= 0 ? 1 : -1, sz = pz - nd.z >= 0 ? 1 : -1;
      const c = { x: nd.x + sx * (hx + 1.5), z: nd.z + sz * (hz + 1.5), nx: nd.x, nz: nd.z, hx, hz, sx, sz };
      corners.push(c);
      px = c.x; pz = c.z;
    }
    // 人行道被河、建築擋住（例如過橋）：那一段改走路邊
    const pts: { x: number; z: number }[] = [];
    for (let k = 0; k < corners.length; k++) {
      const c = corners[k];
      pts.push({ x: c.x, z: c.z });
      const n = corners[k + 1];
      if (!n || !this.blocked(c.x, c.z, n.x, n.z)) continue;
      if (Math.abs(c.nx - n.nx) < 1) {
        const x = c.nx + c.sx * (c.hx - 1.2);
        pts.push({ x, z: c.z }, { x, z: n.z });
      } else {
        const z = c.nz + c.sz * (c.hz - 1.2);
        pts.push({ x: c.x, z }, { x: n.x, z });
      }
    }
    pts.push({ x: bx, z: bz });
    return pts;
  }

  blocked(ax: number, az: number, bx: number, bz: number) {
    const d = Math.hypot(bx - ax, bz - az);
    for (let t = 0; t <= d; t += 1) {
      const sf = this.map.surfaceAt(ax + ((bx - ax) * t) / d, az + ((bz - az) * t) / d);
      if (sf === 6 || sf === 7) return true;
    }
    return false;
  }

  /** 不在路上時（例如倉庫前的廣場）：先開到最近、中間沒有建築擋住的路面 */
  nearestRoadPoint(x: number, z: number): { x: number; z: number } | null {
    if (this.map.roadAt(x, z)) return null;
    let best: { x: number; z: number } | null = null, bd = Infinity;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const dx = Math.sin(a), dz = Math.cos(a);
      for (let s = 1; s < 60; s += 1) {
        const px = x + dx * s, pz = z + dz * s;
        const sf = this.map.surfaceAt(px, pz);
        if (sf === 7 || sf === 6) break; // 建築、水
        if (this.map.roadAt(px, pz)) {
          if (s < bd) { bd = s; best = { x: x + dx * (s + 3), z: z + dz * (s + 3) }; }
          break;
        }
      }
    }
    return best;
  }

  /** 兩點在同一條路上、中間沒有路口：直接開過去就好 */
  sameSegment(ax: number, az: number, bx: number, bz: number): boolean {
    const r = this.map.roadAt(ax, az);
    if (!r || this.map.roadAt(bx, bz)?.id !== r.id) return false;
    const a = r.axis === 'x' ? ax : az, b = r.axis === 'x' ? bx : bz;
    const lo = Math.min(a, b) - 4, hi = Math.max(a, b) + 4;
    for (const id of this.onRoad.get(r.id) ?? []) {
      const v = r.axis === 'x' ? this.nodes[id].x : this.nodes[id].z;
      if (v > lo && v < hi) return false;
    }
    return true;
  }

  private dijkstra(from: number, to: number, legalOnly = false) {
    const n = this.nodes.length;
    const dist = new Array<number>(n).fill(Infinity);
    const prev = new Array<number>(n).fill(-1);
    const done = new Array<boolean>(n).fill(false);
    dist[from] = 0;
    for (;;) {
      let u = -1, ud = Infinity;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < ud) { ud = dist[i]; u = i; }
      if (u < 0 || u === to) break;
      done[u] = true;
      for (const e of this.nodes[u].edges) {
        if (legalOnly && !e.legal) continue;
        const nd = ud + e.dist;
        if (nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = u; }
      }
    }
    return { dist, prev };
  }

  /** Dijkstra 最短路（節點不多，簡單版就夠） */
  path(from: number, to: number): number[] {
    const n = this.nodes.length;
    const dist = new Array<number>(n).fill(Infinity);
    const prev = new Array<number>(n).fill(-1);
    const done = new Array<boolean>(n).fill(false);
    dist[from] = 0;
    for (;;) {
      let u = -1, ud = Infinity;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < ud) { ud = dist[i]; u = i; }
      if (u < 0 || u === to) break;
      done[u] = true;
      for (const e of this.nodes[u].edges) {
        const nd = ud + e.dist;
        if (nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = u; }
      }
    }
    const out: number[] = [];
    for (let v = to; v >= 0; v = prev[v]) {
      out.push(v);
      if (v === from) break;
    }
    out.reverse();
    return out[0] === from ? out : [to];
  }

  /**
   * 把節點路徑轉成要開過去的點（靠右行駛：每段路往右偏移一個車道）。
   * 最後加上真正的目的地。
   */
  waypoints(nodes: number[], startX: number, startZ: number, goal: { x: number; z: number } | null): { x: number; z: number }[] {
    const pts: { x: number; z: number }[] = [];
    const lane = 3, hw = 8;
    let px = startX, pz = startZ;
    let first = true;
    const legs: { x: number; z: number }[] = nodes.map((id) => ({ x: this.nodes[id].x, z: this.nodes[id].z }));
    for (let k = 0; k < legs.length; k++) {
      const nd = legs[k];
      const dx = nd.x - px, dz = nd.z - pz;
      const len = Math.hypot(dx, dz);
      if (len < 1) { px = nd.x; pz = nd.z; continue; }
      const ux = dx / len, uz = dz / len;
      // 前進方向的右手邊 = (uz, -ux)：每段路都靠右邊車道騎
      const rx = uz, rz = -ux;
      if (first) {
        // 一開始先切進正確的車道（6 公尺內）
        const t = (px + ux * 6 - nd.x) * ux + (pz + uz * 6 - nd.z) * uz;
        if (t < -hw) pts.push({ x: nd.x + rx * lane + ux * t, z: nd.z + rz * lane + uz * t });
      } else if (len > hw * 2) {
        pts.push({ x: px + rx * lane + ux * hw, z: pz + rz * lane + uz * hw });
      }
      if (len > hw * 2 || first) pts.push({ x: nd.x + rx * lane - ux * hw, z: nd.z + rz * lane - uz * hw });
      else pts.push({ x: nd.x + rx * lane, z: nd.z + rz * lane });
      first = false;
      px = nd.x; pz = nd.z;
    }
    if (goal) {
      const dx = goal.x - px, dz = goal.z - pz;
      const len = Math.hypot(dx, dz);
      if (!first && len > hw + 4) {
        const ux = dx / len, uz = dz / len;
        pts.push({ x: px + uz * lane + ux * hw, z: pz - ux * lane + uz * hw });
      }
      pts.push({ x: goal.x, z: goal.z });
    }
    return pts;
  }

  randomNode(rnd: () => number): number {
    return Math.floor(rnd() * this.nodes.length);
  }
}
