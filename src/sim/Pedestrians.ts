import { CONFIG } from '../config/config';
import type { Rng } from '../core/rng';
import { Surface, type MapData } from '../map/MapData';
import type { ViolationType } from './Violations';

/**
 * 路人 NPC：沿著街廓的人行道繞圈走。看到違規會掏出手機報警；被機車撞到會搞笑地飛出去。
 */
export type PedState = 'walk' | 'alert' | 'flying' | 'down';

export interface Pedestrian {
  id: number;
  /** 繞哪個街廓走、目前在周長上的位置 */
  block: number;
  t: number;
  dir: 1 | -1;
  speed: number;
  x: number;
  z: number;
  y: number;
  heading: number;
  state: PedState;
  timer: number;
  /** 飛出去的速度 */
  vx: number;
  vy: number;
  vz: number;
  spin: number;
  /** 正在報警：哪一次違規、誰、什麼違規、倒數 */
  alert: { violId: number; offenderId: string; type: ViolationType; remaining: number; total: number } | null;
  /** 已經報過「超載」的送貨員（超載每個路人只報一次） */
  reportedOverload: string[];
  /** 外觀用：衣服顏色編號 */
  look: number;
}

interface Loop { x0: number; z0: number; x1: number; z1: number; len: number }

export class Pedestrians {
  readonly list: Pedestrian[] = [];
  private loops: Loop[] = [];

  constructor(private map: MapData, rng: Rng) {
    const inset = CONFIG.map.sidewalkWidth / 2;
    map.blocks.forEach((bk) => {
      const r = bk.rect;
      const loop = { x0: r.x0 + inset, z0: r.z0 + inset, x1: r.x1 - inset, z1: r.z1 - inset, len: 0 };
      loop.len = 2 * (loop.x1 - loop.x0 + loop.z1 - loop.z0);
      this.loops.push(loop);
      const n = CONFIG.pedestrians.perBlock[bk.zone] ?? 3;
      for (let i = 0; i < n; i++) {
        const p: Pedestrian = {
          id: this.list.length,
          block: this.loops.length - 1,
          t: rng.next() * loop.len,
          dir: rng.chance(0.5) ? 1 : -1,
          speed: rng.range(CONFIG.pedestrians.speed[0], CONFIG.pedestrians.speed[1]),
          x: 0, z: 0, y: CONFIG.map.blockHeight, heading: 0,
          state: 'walk', timer: 0, vx: 0, vy: 0, vz: 0, spin: 0,
          alert: null, reportedOverload: [],
          look: rng.int(0, 7),
        };
        this.place(p);
        // 不要生在建築物裡或水裡（例如河濱）
        if (map.surfaceAt(p.x, p.z) === Surface.Building || map.surfaceAt(p.x, p.z) === Surface.Water) continue;
        this.list.push(p);
      }
    });
    this.list.forEach((p, i) => (p.id = i));
  }

  /** 依周長位置 t 算出座標與面向 */
  private place(p: Pedestrian) {
    const L = this.loops[p.block];
    const w = L.x1 - L.x0, h = L.z1 - L.z0;
    let t = ((p.t % L.len) + L.len) % L.len;
    p.t = t;
    let x: number, z: number, fx: number, fz: number;
    if (t < w) { x = L.x0 + t; z = L.z0; fx = 1; fz = 0; }
    else if ((t -= w) < h) { x = L.x1; z = L.z0 + t; fx = 0; fz = 1; }
    else if ((t -= h) < w) { x = L.x1 - t; z = L.z1; fx = -1; fz = 0; }
    else { t -= w; x = L.x0; z = L.z1 - t; fx = 0; fz = -1; }
    p.x = x;
    p.z = z;
    p.heading = Math.atan2(fx * p.dir, fz * p.dir);
  }

  step(dt: number) {
    const g = 18;
    for (const p of this.list) {
      switch (p.state) {
        case 'walk':
          p.t += p.speed * p.dir * dt;
          this.place(p);
          break;
        case 'alert':
          // 站著拿手機（倒數由報警系統處理）
          break;
        case 'flying': {
          p.x += p.vx * dt;
          p.z += p.vz * dt;
          p.vy -= g * dt;
          p.y += p.vy * dt;
          p.spin += dt * 9;
          const ground = this.map.groundHeightAt(p.x, p.z);
          if (p.y <= ground && p.vy < 0) {
            p.y = ground;
            p.state = 'down';
            p.timer = 2.2;
          }
          break;
        }
        case 'down':
          p.timer -= dt;
          if (p.timer <= 0) {
            // 爬起來，回到人行道上繼續走
            p.state = 'walk';
            p.y = CONFIG.map.blockHeight;
            p.spin = 0;
            this.place(p);
          }
          break;
      }
    }
  }

  /** 被機車撞到：往撞擊方向飛出去 */
  knock(p: Pedestrian, dirX: number, dirZ: number, speed: number) {
    p.state = 'flying';
    p.alert = null;
    const s = Math.min(14, speed * 0.7 + 3);
    p.vx = dirX * s;
    p.vz = dirZ * s;
    p.vy = 6 + speed * 0.25;
    p.spin = 0;
  }
}
