import type { Rect } from '../core/math';
import type { MapData } from '../map/MapData';

const scratch: Rect[] = [];

export interface CollisionResult {
  x: number;
  z: number;
  /** 撞到東西時的平均法向量（沒撞到為 0） */
  nx: number;
  nz: number;
  hit: boolean;
}

/** 圓形對軸對齊矩形的推出（多次迭代處理牆角）。 */
export function resolveCircle(map: MapData, x: number, z: number, r: number): CollisionResult {
  let nx = 0, nz = 0, hit = false;
  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    for (const o of map.obstaclesNear(x, z, r + 1, scratch)) {
      const cx = x < o.x0 ? o.x0 : x > o.x1 ? o.x1 : x;
      const cz = z < o.z0 ? o.z0 : z > o.z1 ? o.z1 : z;
      let dx = x - cx, dz = z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      let d = Math.sqrt(d2);
      if (d < 1e-5) {
        // 圓心在矩形裡：從最近的邊推出去
        const left = x - o.x0, right = o.x1 - x, down = z - o.z0, up = o.z1 - z;
        const m = Math.min(left, right, down, up);
        if (m === left) { dx = -1; dz = 0; d = left; x = o.x0 - r; }
        else if (m === right) { dx = 1; dz = 0; d = right; x = o.x1 + r; }
        else if (m === down) { dx = 0; dz = -1; d = down; z = o.z0 - r; }
        else { dx = 0; dz = 1; d = up; z = o.z1 + r; }
        nx += dx; nz += dz;
      } else {
        const push = r - d;
        dx /= d; dz /= d;
        x += dx * push; z += dz * push;
        nx += dx; nz += dz;
      }
      hit = true;
      moved = true;
    }
    if (!moved) break;
  }
  const nl = Math.hypot(nx, nz);
  if (nl > 0) { nx /= nl; nz /= nl; }
  return { x, z, nx, nz, hit };
}
