import { CONFIG } from '../config/config';
import { clamp, angleDiff } from '../core/math';
import type { MapData } from '../map/MapData';
import { resolveCircle } from './collision';
import type { PlayerInput } from './types';
import { createTracker, stepViolations, type ViolationTracker } from './Violations';
import { cargoWeight, type Order } from './Orders';

export interface CourierStats {
  delivered: number;
  onTime: number;
  urgentDelivered: number;
  overloadedDeliveries: number;
  maxLoad: number;
  bestDelivery: number;
  distance: number;
}

export interface InteractState {
  kind: 'pickup' | 'deliver' | 'takeFromBike' | null;
  orderId: number;
  progress: number;
}

export type CourierMode = 'ride' | 'walk' | 'mounting' | 'dismounting';

export interface BikeState {
  x: number;
  z: number;
  heading: number;
  speed: number;
  /** 衝刺能量 0..1 */
  boostEnergy: number;
  boosting: boolean;
  /** 衝刺能量用完，回充前不能衝刺 */
  boostLocked: boolean;
  /** 轉向量 -1..1（給畫面做傾斜） */
  lean: number;
}

/**
 * 送貨員的模擬狀態（純資料，可直接序列化送給房客）。
 * heading：0 = 朝北（+z），往順時針增加；前進方向 = (sin h, cos h)。
 */
export interface CourierState {
  id: string;
  name: string;
  color: string;
  mode: CourierMode;
  /** 上下車動作的進度 0..1 */
  modeProgress: number;
  /** 人的位置（騎車時與機車相同） */
  x: number;
  z: number;
  y: number;
  heading: number;
  walkSpeed: number;
  bike: BikeState;
  /** 下車請求：先自動煞車再下車 */
  pendingDismount: boolean;
  lastToggleCount: number;
  horn: boolean;
  /** 本幀是否撞到東西（給畫面震動、音效） */
  bumped: number;
  violations: ViolationTracker;
  /** 訂單板上的個人訂單（還沒取貨） */
  board: Order[];
  /** 這位送貨員負責的所有貨（在機車外送箱或手上） */
  cargo: Order[];
  /** 拿在手上的貨（訂單 id）；其餘都在機車上 */
  hand: number[];
  /** 按了門鈴、正在等收件人 */
  waiting: { orderId: number; remaining: number; total: number; who: string } | null;
  score: number;
  stats: CourierStats;
  interact: InteractState;
  /** 畫面提示（例如「太重了，背不動」）與剩餘顯示秒數 */
  notice: string;
  noticeTimer: number;
}

export function createCourier(id: string, name: string, color: string, x: number, z: number, heading: number): CourierState {
  return {
    id, name, color,
    mode: 'ride', modeProgress: 1,
    x, z, y: 0, heading, walkSpeed: 0,
    bike: { x, z, heading, speed: 0, boostEnergy: 1, boosting: false, boostLocked: false, lean: 0 },
    pendingDismount: false,
    lastToggleCount: 0,
    horn: false,
    bumped: 0,
    violations: createTracker(),
    board: [],
    cargo: [],
    hand: [],
    waiting: null,
    score: 0,
    stats: { delivered: 0, onTime: 0, urgentDelivered: 0, overloadedDeliveries: 0, maxLoad: 0, bestDelivery: 0, distance: 0 },
    interact: { kind: null, orderId: 0, progress: 0 },
    notice: '',
    noticeTimer: 0,
  };
}

export function bikeForward(h: number) {
  return { x: Math.sin(h), z: Math.cos(h) };
}

export function stepCourier(c: CourierState, input: PlayerInput, map: MapData, dt: number) {
  const bc = CONFIG.bike;
  c.horn = input.horn;
  c.bumped = Math.max(0, c.bumped - dt);
  c.noticeTimer = Math.max(0, c.noticeTimer - dt);
  const px = c.x, pz = c.z;

  // 上下車按鍵（用計數器偵測新的按壓）
  if (input.toggleBikeCount !== c.lastToggleCount) {
    c.lastToggleCount = input.toggleBikeCount;
    if (c.mode === 'ride') {
      c.pendingDismount = !c.pendingDismount;
    } else if (c.mode === 'walk') {
      const d = Math.hypot(c.bike.x - c.x, c.bike.z - c.z);
      if (d <= bc.mountRange) {
        c.mode = 'mounting';
        c.modeProgress = 0;
      }
    }
  }

  switch (c.mode) {
    case 'ride':
      stepBike(c, input, map, dt);
      if (c.pendingDismount && Math.abs(c.bike.speed) <= bc.dismountMaxSpeed) {
        c.pendingDismount = false;
        c.mode = 'dismounting';
        c.modeProgress = 0;
      }
      break;
    case 'dismounting': {
      brakeBike(c, map, dt);
      c.modeProgress += dt / bc.mountSeconds;
      // 人往機車左側移出去
      const side = { x: -Math.cos(c.bike.heading), z: Math.sin(c.bike.heading) };
      const t = clamp(c.modeProgress, 0, 1);
      c.x = c.bike.x + side.x * 1.1 * t;
      c.z = c.bike.z + side.z * 1.1 * t;
      c.heading = c.bike.heading;
      if (c.modeProgress >= 1) {
        c.mode = 'walk';
        c.bike.speed = 0;
        const r = resolveCircle(map, c.x, c.z, CONFIG.walk.radius);
        c.x = r.x; c.z = r.z;
      }
      break;
    }
    case 'mounting': {
      c.modeProgress += dt / bc.mountSeconds;
      const t = clamp(c.modeProgress, 0, 1);
      c.x += (c.bike.x - c.x) * Math.min(1, t * 1.5);
      c.z += (c.bike.z - c.z) * Math.min(1, t * 1.5);
      c.heading += angleDiff(c.heading, c.bike.heading) * Math.min(1, dt * 8);
      if (c.modeProgress >= 1) {
        c.mode = 'ride';
        c.hand = []; // 手上的貨放回外送箱
        c.x = c.bike.x; c.z = c.bike.z; c.heading = c.bike.heading;
      }
      break;
    }
    case 'walk':
      stepWalk(c, input, map, dt);
      break;
  }

  const targetY = map.groundHeightAt(c.x, c.z);
  c.y += (targetY - c.y) * Math.min(1, dt * 15);

  c.stats.distance += Math.hypot(c.x - px, c.z - pz);
  stepViolations(c, map, dt);
}

export const handOrders = (c: CourierState) => c.cargo.filter((o) => c.hand.includes(o.id));
export const bikeOrders = (c: CourierState) => c.cargo.filter((o) => !c.hand.includes(o.id));

export function setNotice(c: CourierState, text: string, sec = 2.5) {
  c.notice = text;
  c.noticeTimer = sec;
}

function brakeBike(c: CourierState, map: MapData, dt: number) {
  const b = c.bike;
  const dec = CONFIG.bike.brakeDeceleration * dt;
  b.speed = Math.abs(b.speed) <= dec ? 0 : b.speed - Math.sign(b.speed) * dec;
  moveBike(c, map, dt);
}

function stepBike(c: CourierState, input: PlayerInput, map: MapData, dt: number) {
  const bc = CONFIG.bike;
  const b = c.bike;
  const throttle = c.pendingDismount ? 0 : clamp(input.moveY, -1, 1);
  const steer = clamp(input.moveX, -1, 1);

  // 衝刺能量
  // 能量用完後要回充到一定程度才能再衝刺（避免衝刺一開一關造成閃爍）
  if (b.boostEnergy <= 0) b.boostLocked = true;
  else if (b.boostEnergy >= bc.boostUnlockEnergy) b.boostLocked = false;
  const wantBoost = input.boost && throttle > 0 && !b.boostLocked && b.boostEnergy > 0 && !c.pendingDismount;
  b.boosting = wantBoost;
  if (wantBoost) b.boostEnergy = Math.max(0, b.boostEnergy - dt / bc.boostSeconds);
  else b.boostEnergy = Math.min(1, b.boostEnergy + dt / bc.boostRechargeSeconds);

  const cc = CONFIG.cargo;
  const w = cargoWeight(c.cargo);
  const loadFactor = Math.max(0.3, 1 - cc.bikeSlowPerUnit * w);
  const overloadTurn = Math.max(0.5, 1 - cc.overloadTurnPenaltyPerUnit * Math.max(0, w - cc.bikeLegalLoad));
  const top = bc.maxSpeed * loadFactor * (b.boosting ? bc.boostMultiplier : 1);

  if (c.pendingDismount) {
    b.speed = Math.abs(b.speed) <= bc.brakeDeceleration * dt ? 0 : b.speed - Math.sign(b.speed) * bc.brakeDeceleration * dt;
  } else if (throttle > 0) {
    if (b.speed < 0) b.speed = Math.min(0, b.speed + bc.brakeDeceleration * dt);
    else if (b.speed < top * throttle) b.speed = Math.min(top * throttle, b.speed + bc.acceleration * (b.boosting ? 1.6 : 1) * dt);
    else b.speed = Math.max(top * throttle, b.speed - bc.coastDeceleration * 2 * dt);
  } else if (throttle < 0) {
    if (b.speed > 0) b.speed = Math.max(0, b.speed - bc.brakeDeceleration * dt);
    else b.speed = Math.max(-bc.reverseMaxSpeed, b.speed - bc.acceleration * 0.5 * dt);
  } else {
    const dec = bc.coastDeceleration * dt;
    b.speed = Math.abs(b.speed) <= dec ? 0 : b.speed - Math.sign(b.speed) * dec;
  }

  // 轉向：速度越快轉越小（街機手感），倒車時方向相反
  const sp = Math.abs(b.speed);
  const lowFactor = clamp(sp / 3, 0, 1);
  const highFactor = 1 - bc.highSpeedTurnFactor * clamp(sp / bc.maxSpeed, 0, 1);
  b.heading += steer * bc.turnRate * overloadTurn * lowFactor * highFactor * Math.sign(b.speed || 1) * dt;
  b.lean += (steer * clamp(sp / bc.maxSpeed, 0, 1) - b.lean) * Math.min(1, dt * 8);

  moveBike(c, map, dt);
}

function moveBike(c: CourierState, map: MapData, dt: number) {
  const b = c.bike;
  const f = bikeForward(b.heading);
  const nx = b.x + f.x * b.speed * dt;
  const nz = b.z + f.z * b.speed * dt;
  const r = resolveCircle(map, nx, nz, CONFIG.bike.radius);
  b.x = r.x; b.z = r.z;
  if (r.hit) {
    // 撞牆：去掉往牆裡的速度分量，保留沿牆滑動
    const vx = f.x * b.speed, vz = f.z * b.speed;
    const vn = vx * r.nx + vz * r.nz;
    if (vn < 0) {
      const tx = vx - r.nx * vn, tz = vz - r.nz * vn;
      const newSpeed = tx * f.x + tz * f.z;
      if (Math.abs(b.speed) > 6 && Math.abs(vn) > 4) c.bumped = 0.4;
      b.speed = newSpeed * 0.92;
    }
  }
  c.x = b.x; c.z = b.z; c.heading = b.heading;
}

function stepWalk(c: CourierState, input: PlayerInput, map: MapData, dt: number) {
  const wc = CONFIG.walk;
  const mx = clamp(input.moveX, -1, 1);
  const my = clamp(input.moveY, -1, 1);
  const len = Math.hypot(mx, my);
  // 以攝影機方向為準：前 = 攝影機看的方向
  const yaw = input.cameraYaw;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  let dx = fx * my + rx * mx;
  let dz = fz * my + rz * mx;
  if (len > 1) { dx /= len; dz /= len; }
  const load = Math.max(0.3, 1 - CONFIG.cargo.walkSlowPerUnit * cargoWeight(handOrders(c)));
  const target = wc.speed * load * (input.boost ? wc.sprintMultiplier : 1);

  const tvx = dx * target, tvz = dz * target;
  // 用 walkSpeed 與 heading 存速度
  const cvx = Math.sin(c.heading) * c.walkSpeed;
  const cvz = Math.cos(c.heading) * c.walkSpeed;
  const k = Math.min(1, wc.acceleration * dt / Math.max(target, 0.01));
  const vx = cvx + (tvx - cvx) * k;
  const vz = cvz + (tvz - cvz) * k;
  const sp = Math.hypot(vx, vz);
  if (sp > 0.05) c.heading = Math.atan2(vx, vz);
  c.walkSpeed = sp < 0.05 ? 0 : sp;

  const r = resolveCircle(map, c.x + vx * dt, c.z + vz * dt, wc.radius);
  c.x = r.x; c.z = r.z;
}
