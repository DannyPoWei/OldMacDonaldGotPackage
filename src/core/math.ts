export interface Vec2 { x: number; z: number }

/** 軸對齊矩形（俯視平面，x 向東、z 向北）。 */
export interface Rect { x0: number; z0: number; x1: number; z1: number }

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function rect(x0: number, z0: number, x1: number, z1: number): Rect {
  return { x0: Math.min(x0, x1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), z1: Math.max(z0, z1) };
}
export const rectW = (r: Rect) => r.x1 - r.x0;
export const rectH = (r: Rect) => r.z1 - r.z0;
export const rectCx = (r: Rect) => (r.x0 + r.x1) / 2;
export const rectCz = (r: Rect) => (r.z0 + r.z1) / 2;
export function inset(r: Rect, d: number): Rect {
  return { x0: r.x0 + d, z0: r.z0 + d, x1: r.x1 - d, z1: r.z1 - d };
}
export function contains(r: Rect, x: number, z: number): boolean {
  return x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
}

/** 角度差，結果在 -PI..PI。 */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** 與幀率無關的平滑追隨係數。 */
export const smoothFactor = (sharpness: number, dt: number) => 1 - Math.exp(-sharpness * dt);
