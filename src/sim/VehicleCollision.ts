import { CONFIG } from '../config/config';
import type { MapData } from '../map/MapData';
import { resolveCircle } from './collision';
import { crashCourier, knockWalker, vehicleOf, type CourierState } from './Courier';

/**
 * 車對車碰撞：警車、玩家機車、電腦機車、停著的機車互相擋住。
 * 每台車用幾個沿車身排列的圓來近似（警車 3 個、機車 2 個）。
 * 正在騎的車可以被推開；停著的車（含倒地、被拖吊的）當成推不動的障礙物。
 * 騎機車的人撞上去的相對速度夠快就摔車（跟撞牆同一個門檻）。
 */

interface Body {
  c: CourierState;
  car: boolean;
  movable: boolean;
  invMass: number;
}

const CAR_OFFSETS = [-1.25, 0, 1.25];
const CAR_R = 0.95;
const BIKE_OFFSETS = [-0.45, 0.45];
const BIKE_R = 0.45;

function circles(b: Body): { x: number; z: number; r: number }[] {
  const k = b.c.bike;
  const fx = Math.sin(k.heading), fz = Math.cos(k.heading);
  const offs = b.car ? CAR_OFFSETS : BIKE_OFFSETS;
  const r = b.car ? CAR_R : BIKE_R;
  return offs.map((o) => ({ x: k.x + fx * o, z: k.z + fz * o, r }));
}

export interface VehicleHit {
  a: string;
  b: string;
  impact: number;
  /** 誰撞誰（往對方衝得比較快的那個）；車撞人時是車 */
  aggressor: string;
  /** 被撞的人摔車或被撞飛 */
  downed?: boolean;
  /** 撞倒的是停著的機車 */
  parked?: boolean;
}

export function collideVehicles(couriers: CourierState[], map: MapData): VehicleHit[] {
  const bodies: Body[] = [];
  for (const c of couriers) {
    if (c.mode === 'crashed') continue; // 機車正在地上滑，動畫結束再算
    const car = c.role === 'police';
    const movable = c.mode === 'ride';
    bodies.push({ c, car, movable, invMass: movable ? (car ? 1 / 3 : 1) : 0 });
  }
  const hits: VehicleHit[] = [];
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const A = bodies[i], B = bodies[j];
      if (!A.movable && !B.movable) continue;
      const ka = A.c.bike, kb = B.c.bike;
      if (Math.abs(ka.x - kb.x) > 6 || Math.abs(ka.z - kb.z) > 6) continue;
      // 找重疊最深的一對圓
      let best = 0, nx = 0, nz = 0;
      for (const ca of circles(A)) {
        for (const cb of circles(B)) {
          const dx = ca.x - cb.x, dz = ca.z - cb.z;
          const d = Math.hypot(dx, dz);
          const pen = ca.r + cb.r - d;
          if (pen > best) {
            best = pen;
            if (d > 1e-4) { nx = dx / d; nz = dz / d; }
            else { nx = Math.sin(ka.heading + 1.57); nz = Math.cos(ka.heading + 1.57); }
          }
        }
      }
      if (best <= 0) continue;
      // 警車撞停好的機車（車主在走路）：機車被撞倒、推開
      {
        const [car, bike, sgn] = A.car && A.movable && !B.movable && !B.car ? [A, B, 1] : B.car && B.movable && !A.movable && !A.car ? [B, A, -1] : [null, null, 0];
        if (car && bike && bike.c.mode === 'walk' && !bike.c.impounded) {
          // n 從 B 指向 A；機車要往「遠離警車」的方向推
          const ux = -nx * sgn, uz = -nz * sgn;
          const ck = car.c.bike, bk = bike.c.bike;
          const vn = (Math.sin(ck.heading) * ux + Math.cos(ck.heading) * uz) * ck.speed;
          bk.x += ux * (best + 0.05); bk.z += uz * (best + 0.05);
          const r = resolveCircle(map, bk.x, bk.z, 0.5);
          bk.x = r.x; bk.z = r.z;
          if (vn > CONFIG.knock.parkedBikeByPolice) {
            if (bk.fallen === 0) {
              bk.fallen = (Math.sin(bk.heading) * uz - Math.cos(bk.heading) * ux) > 0 ? 1 : -1;
              hits.push({ a: car.c.id, b: bike.c.id, impact: vn, aggressor: car.c.id, parked: true });
            }
            ck.speed *= 0.9;
          }
          continue;
        }
      }
      // 推開（按質量分配）
      const wsum = A.invMass + B.invMass;
      const pa = best * (A.invMass / wsum), pb = best * (B.invMass / wsum);
      ka.x += nx * pa; ka.z += nz * pa;
      kb.x -= nx * pb; kb.z -= nz * pb;
      // 速度：n 是從 B 指向 A
      const va = { x: Math.sin(ka.heading) * ka.speed, z: Math.cos(ka.heading) * ka.speed };
      const vb = { x: Math.sin(kb.heading) * kb.speed, z: Math.cos(kb.heading) * kb.speed };
      const rel = (va.x - vb.x) * nx + (va.z - vb.z) * nz; // < 0 = 正在互相靠近
      if (rel < 0) {
        const impact = -rel;
        // 誰往對方衝，誰的速度就被吃掉
        if (A.movable && va.x * nx + va.z * nz < 0) ka.speed *= A.car ? 0.85 : 0.4;
        if (B.movable && vb.x * -nx + vb.z * -nz < 0) kb.speed *= B.car ? 0.85 : 0.4;
        if (impact > 3) {
          if (A.movable) A.c.bumped = Math.max(A.c.bumped, 0.4);
          if (B.movable) B.c.bumped = Math.max(B.c.bumped, 0.4);
        }
        const th = CONFIG.bike.crashImpactSpeed;
        // 被警車撞，門檻低一點（車子比較重）
        const thA = B.car ? th * 0.8 : th;
        const thB = A.car ? th * 0.8 : th;
        let crashed = false;
        if (A.movable && !A.car && impact >= thA) { crashCourier(A.c, nx, nz, impact); crashed = true; }
        if (B.movable && !B.car && impact >= thB) { crashCourier(B.c, -nx, -nz, impact); crashed = true; }
        const appA = -(va.x * nx + va.z * nz), appB = vb.x * nx + vb.z * nz;
        if (crashed || impact > 3) hits.push({ a: A.c.id, b: B.c.id, impact, aggressor: appA >= appB ? A.c.id : B.c.id, downed: crashed });
      }
    }
  }
  // 車（警車、騎著的機車）對走路的人：人被推開；車速夠快就把人撞飛
  const wr = CONFIG.walk.radius;
  for (const car of bodies) {
    if (!car.car && !car.movable) continue;
    if (car.c.mode !== 'ride') continue;
    const ck = car.c.bike;
    for (const w of couriers) {
      if (w === car.c || w.mode !== 'walk' || w.knock) continue;
      if (Math.abs(w.x - ck.x) > 5 || Math.abs(w.z - ck.z) > 5) continue;
      let moved = false;
      for (let iter = 0; iter < 2; iter++) {
        for (const cc of circles(car)) {
          const dx = w.x - cc.x, dz = w.z - cc.z;
          const d = Math.hypot(dx, dz);
          const pen = cc.r + wr - d;
          if (pen <= 0) continue;
          const nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0;
          w.x += nx * pen; w.z += nz * pen;
          moved = true;
          const vn = (Math.sin(ck.heading) * nx + Math.cos(ck.heading) * nz) * ck.speed;
          if (vn > (car.car ? CONFIG.knock.carSpeed : CONFIG.knock.bikeSpeed)) {
            // 撞飛：沿車子前進方向偏向被撞的那一側
            const fx = Math.sin(ck.heading), fz = Math.cos(ck.heading);
            const kx = fx * 0.7 + nx * 0.5, kz = fz * 0.7 + nz * 0.5;
            const kl = Math.hypot(kx, kz) || 1;
            knockWalker(w, kx / kl, kz / kl, Math.abs(ck.speed));
            ck.speed *= car.car ? 0.85 : 0.6;
            hits.push({ a: car.c.id, b: w.id, impact: vn, aggressor: car.c.id, downed: true });
            break;
          }
          if (vn > 2 && w.bumped <= 0) w.bumped = 0.5;
          if (vn > 0) ck.speed *= 0.9;
        }
        if (w.knock) break;
      }
      if (moved) {
        const r = resolveCircle(map, w.x, w.z, wr);
        w.x = r.x; w.z = r.z;
      }
    }
  }
  // 被推開之後別卡進牆裡
  for (const b of bodies) {
    if (!b.movable || b.c.mode !== 'ride') continue;
    const k = b.c.bike;
    const r = resolveCircle(map, k.x, k.z, vehicleOf(b.c).radius);
    k.x = r.x; k.z = r.z;
    b.c.x = k.x; b.c.z = k.z;
  }
  return hits;
}
