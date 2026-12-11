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
  edges: { to: number; dist: number; road: Road }[];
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
        p.edges.push({ to: q.id, dist: d, road: r });
        q.edges.push({ to: p.id, dist: d, road: r });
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
    let px = startX, pz = startZ;
    for (const id of nodes) {
      const nd = this.nodes[id];
      const dx = nd.x - px, dz = nd.z - pz;
      const len = Math.hypot(dx, dz);
      if (len > 1) {
        // 前進方向的右手邊 = (dz, -dx)
        const off = 3;
        pts.push({ x: nd.x + (dz / len) * off, z: nd.z + (-dx / len) * off });
      }
      px = nd.x; pz = nd.z;
    }
    if (goal) pts.push({ x: goal.x, z: goal.z });
    return pts;
  }

  randomNode(rnd: () => number): number {
    return Math.floor(rnd() * this.nodes.length);
  }
}
