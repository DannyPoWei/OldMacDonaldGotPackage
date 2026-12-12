import { CONFIG } from '../config/config';
import { clamp, angleDiff } from '../core/math';
import type { MapData } from '../map/MapData';
import { resolveCircle } from './collision';
import type { PlayerInput } from './types';
import { createTracker, stepViolations, type ViolationTracker } from './Violations';
import type { PlayerRole } from './types';
import { cargoWeight, type Order } from './Orders';

export interface CourierStats {
  delivered: number;
  onTime: number;
  urgentDelivered: number;
  overloadedDeliveries: number;
  maxLoad: number;
  bestDelivery: number;
  distance: number;
  /** 摔車次數 */
  crashes: number;
  /** 違規成立次數、被路人檢舉次數、被開單次數、罰款總額、被拖吊次數 */
  violations: number;
  reported: number;
  ticketed: number;
  finesPaid: number;
  towed: number;
  /** 警察：開出的罰單（件）、治安良好得到的分數 */
  tickets: number;
  peacePoints: number;
  /** 第 4 階段：搶到別人的機車、機車被搶、撞掉別人的貨、自己的貨被撞掉、檢舉對手成功、用掉的道具 */
  steals: number;
  stolenFrom: number;
  knocks: number;
  cargoLost: number;
  rivalReports: number;
  itemsUsed: number;
}

/** 道具（一次只能拿 1 個） */
export type ItemKind = 'banana' | 'fake';

export interface InteractState {
  kind: 'pickup' | 'deliver' | 'takeFromBike' | 'ticket' | 'payTow' | 'pickupDropped' | null;
  orderId: number;
  /** 開單對象（警察） */
  targetId: string;
  progress: number;
}

export type CourierMode = 'ride' | 'walk' | 'mounting' | 'dismounting' | 'crashed';

export interface BikeState {
  x: number;
  z: number;
  heading: number;
  speed: number;
  /** 衝刺能量 0..1 */
  boostEnergy: number;
  boosting: boolean;
  /** 衝刺條用完了：要放開 Shift 再按才能再衝刺 */
  boostEmpty: boolean;
  /** 機車的顏色（被搶走的機車還是原車主的顏色） */
  color: string;
  /** 機車倒在地上：倒向哪一側（0 = 立著）；牽起來（上車）才會扶正 */
  fallen: number;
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
  /** 送貨員或警察（警察的「機車」是警車） */
  role: PlayerRole;
  /** 警戒等級給警車的極速倍率（送貨員固定 1） */
  speedBuff: number;
  /** 由電腦控制（AI 警察、第 3 階段的違規機車） */
  ai: boolean;
  /** 警笛開著（警察） */
  siren: boolean;
  lastHornCount: number;
  /** 被開罰單：原地停下的剩餘秒數 */
  frozen: number;
  /** 開單後的保護時間（秒），期間不能再被開單 */
  protectedFor: number;
  /** 還沒被開單的違規次數（開單後清 0；警戒等級用這個算） */
  strikes: number;
  /** 機車被拖到拖吊場，付錢之前不能騎 */
  impounded: boolean;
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
  /** 摔車中：機車倒向哪一側（1 右 / -1 左）與人被甩出去的方向 */
  crash: {
    side: number;
    /** 人被甩出去的方向、機車滑出去的方向 */
    dx: number; dz: number; bx: number; bz: number;
    /** 撞擊點（機車與人的起點） */
    sx: number; sz: number; rsx: number; rsz: number;
    bikeDist: number; riderDist: number;
  } | null;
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
  /** 手上的道具 */
  item: ItemKind | null;
  lastItemCount: number;
  lastReportCount: number;
  /** 本局還能檢舉對手幾次 */
  reportsLeft: number;
  /** 踩到香蕉皮：打滑旋轉的剩餘秒數 */
  spin: number;
  /** 被假包裹彈飛：暈眩的剩餘秒數 */
  stun: number;
  /** 被車撞飛（走路時）：水平速度、往上速度、離地高度 */
  knock: { vx: number; vz: number; vy: number; h: number } | null;
  /** 畫面提示（例如「太重了，背不動」）與剩餘顯示秒數 */
  notice: string;
  noticeTimer: number;
}

export function createCourier(id: string, name: string, color: string, x: number, z: number, heading: number): CourierState {
  return {
    id, name, color,
    role: 'courier', ai: false, siren: false, lastHornCount: 0, frozen: 0, protectedFor: 0, strikes: 0, impounded: false,
    mode: 'ride', modeProgress: 1,
    x, z, y: 0, heading, walkSpeed: 0,
    bike: { x, z, heading, speed: 0, boostEnergy: 1, boosting: false, boostEmpty: false, fallen: 0, lean: 0, color },
    pendingDismount: false,
    lastToggleCount: 0,
    horn: false,
    bumped: 0,
    speedBuff: 1,
    crash: null,
    violations: createTracker(),
    board: [],
    cargo: [],
    hand: [],
    waiting: null,
    score: 0,
    stats: { delivered: 0, onTime: 0, urgentDelivered: 0, overloadedDeliveries: 0, maxLoad: 0, bestDelivery: 0, distance: 0, crashes: 0, violations: 0, reported: 0, ticketed: 0, finesPaid: 0, towed: 0, tickets: 0, peacePoints: 0, steals: 0, stolenFrom: 0, knocks: 0, cargoLost: 0, rivalReports: 0, itemsUsed: 0 },
    interact: { kind: null, orderId: 0, targetId: '', progress: 0 },
    notice: '',
    noticeTimer: 0,
    item: null,
    lastItemCount: 0,
    lastReportCount: 0,
    reportsLeft: CONFIG.rivalry.reportsPerRound,
    spin: 0,
    stun: 0,
    knock: null,
  };
}

export function bikeForward(h: number) {
  return { x: Math.sin(h), z: Math.cos(h) };
}

/** 機車或警車的性能 */
export function vehicleOf(c: CourierState) {
  const bc = CONFIG.bike;
  if (c.role !== 'police') return { maxSpeed: bc.maxSpeed, acceleration: bc.acceleration, turnRate: bc.turnRate, radius: bc.radius };
  const pc = CONFIG.police;
  return {
    maxSpeed: pc.carMaxSpeed * (c.siren ? 1 + pc.sirenSpeedBonus : 1) * c.speedBuff,
    acceleration: pc.carAcceleration,
    turnRate: pc.carTurnRate,
    radius: pc.carRadius,
  };
}

export function stepCourier(c: CourierState, rawInput: PlayerInput, map: MapData, dt: number, time = 0) {
  const bc = CONFIG.bike;
  let input = rawInput;
  c.protectedFor = Math.max(0, c.protectedFor - dt);
  if (c.frozen > 0 || c.stun > 0) {
    // 被開單／被假包裹彈飛：原地停下，期間按的鍵不算
    c.frozen = Math.max(0, c.frozen - dt);
    c.stun = Math.max(0, c.stun - dt);
    input = { ...rawInput, moveX: 0, moveY: 0, boost: false, interactHeld: false };
    c.lastToggleCount = rawInput.toggleBikeCount;
    c.bike.speed *= Math.max(0, 1 - dt * 8);
  }
  if (c.spin > 0) {
    // 踩到香蕉皮：失控打轉、慢慢停下
    c.spin = Math.max(0, c.spin - dt);
    input = { ...input, moveX: 0, moveY: 0, boost: false };
    if (c.mode === 'ride') {
      c.bike.heading += dt * 9 * (c.bike.lean >= 0 ? 1 : -1);
      c.bike.speed *= Math.max(0, 1 - dt * 1.6);
    }
  }
  if (input.hornCount !== c.lastHornCount) {
    c.lastHornCount = input.hornCount;
    if (c.role === 'police') c.siren = !c.siren;
  }
  c.horn = c.role === 'police' ? false : input.horn;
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
      if (d <= bc.mountRange && c.impounded) {
        setNotice(c, `機車被拖吊了！在拖吊場按住 E 付 ${CONFIG.tow.fee} 分才能領車`);
      } else if (d <= bc.mountRange + (c.role === 'police' ? 1 : 0)) {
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
      const out = c.role === 'police' ? 1.7 : 1.1;
      c.x = c.bike.x + side.x * out * t;
      c.z = c.bike.z + side.z * out * t;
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
        c.bike.fallen = 0; // 牽起來扶正了
        c.hand = []; // 手上的貨放回外送箱
        c.x = c.bike.x; c.z = c.bike.z; c.heading = c.bike.heading;
      }
      break;
    }
    case 'walk':
      if (c.knock) stepKnock(c, map, dt);
      else stepWalk(c, input, map, dt);
      break;
    case 'crashed':
      stepCrash(c, map, dt);
      break;
  }

  const targetY = map.groundHeightAt(c.x, c.z) + (c.knock ? c.knock.h : 0);
  c.y = c.knock ? targetY : c.y + (targetY - c.y) * Math.min(1, dt * 15);

  c.stats.distance += Math.hypot(c.x - px, c.z - pz);
  stepViolations(c, map, dt, time);
}

export const handOrders = (c: CourierState) => c.cargo.filter((o) => c.hand.includes(o.id));
export const bikeOrders = (c: CourierState) => c.cargo.filter((o) => !c.hand.includes(o.id));

/**
 * 走路的人被車撞飛：往 (nx, nz) 方向飛出去、落地滑一段，期間不能動。
 * speed = 撞擊速度（m/s）。
 */
export function knockWalker(c: CourierState, nx: number, nz: number, speed: number) {
  if (c.mode !== 'walk' || c.knock) return;
  const h = Math.min(14, speed * 0.9);
  c.knock = { vx: nx * h, vz: nz * h, vy: 2.5 + speed * 0.3, h: 0.01 };
  c.stun = Math.max(c.stun, 1.4 + speed * 0.06);
  c.walkSpeed = 0;
  c.bumped = 0.6;
}

function stepKnock(c: CourierState, map: MapData, dt: number) {
  const k = c.knock!;
  c.x += k.vx * dt;
  c.z += k.vz * dt;
  const r = resolveCircle(map, c.x, c.z, CONFIG.walk.radius);
  if (r.x !== c.x || r.z !== c.z) { k.vx *= -0.3; k.vz *= -0.3; }
  c.x = r.x; c.z = r.z;
  if (k.h > 0) {
    k.h += k.vy * dt;
    k.vy -= 22 * dt;
    if (k.h <= 0) k.h = 0;
  } else {
    const f = Math.max(0, 1 - dt * 7);
    k.vx *= f; k.vz *= f;
  }
  if (k.h <= 0 && Math.hypot(k.vx, k.vz) < 0.3) c.knock = null;
}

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
  const v = vehicleOf(c);
  const police = c.role === 'police';
  const b = c.bike;
  const throttle = c.pendingDismount ? 0 : clamp(input.moveY, -1, 1);
  const steer = clamp(input.moveX, -1, 1);

  // 衝刺能量
  // 衝刺條扣完就停止衝刺，要放開 Shift 再按一次才會再衝
  if (!input.boost) b.boostEmpty = false;
  const wantBoost = !police && input.boost && throttle > 0 && b.boostEnergy > 0 && !b.boostEmpty && !c.pendingDismount;
  b.boosting = wantBoost;
  if (wantBoost) {
    b.boostEnergy = Math.max(0, b.boostEnergy - dt / bc.boostSeconds);
    if (b.boostEnergy <= 0) b.boostEmpty = true;
  }
  else b.boostEnergy = Math.min(1, b.boostEnergy + dt / bc.boostRechargeSeconds);

  const cc = CONFIG.cargo;
  const w = cargoWeight(c.cargo);
  const loadFactor = Math.max(0.3, 1 - cc.bikeSlowPerUnit * w);
  const overloadTurn = Math.max(0.5, 1 - cc.overloadTurnPenaltyPerUnit * Math.max(0, w - cc.bikeLegalLoad));
  const top = v.maxSpeed * loadFactor * (b.boosting ? bc.boostMultiplier : 1);

  if (c.pendingDismount) {
    b.speed = Math.abs(b.speed) <= bc.brakeDeceleration * dt ? 0 : b.speed - Math.sign(b.speed) * bc.brakeDeceleration * dt;
  } else if (throttle > 0) {
    if (b.speed < 0) b.speed = Math.min(0, b.speed + bc.brakeDeceleration * dt);
    else if (b.speed < top * throttle) b.speed = Math.min(top * throttle, b.speed + v.acceleration * (b.boosting ? 1.6 : 1) * dt);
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
  const highFactor = 1 - bc.highSpeedTurnFactor * clamp(sp / v.maxSpeed, 0, 1);
  b.heading += steer * v.turnRate * overloadTurn * lowFactor * highFactor * Math.sign(b.speed || 1) * dt;
  b.lean += (steer * clamp(sp / v.maxSpeed, 0, 1) * (police ? 0.3 : 1) - b.lean) * Math.min(1, dt * 8);

  moveBike(c, map, dt);
}

function moveBike(c: CourierState, map: MapData, dt: number) {
  const b = c.bike;
  const f = bikeForward(b.heading);
  const nx = b.x + f.x * b.speed * dt;
  const nz = b.z + f.z * b.speed * dt;
  const r = resolveCircle(map, nx, nz, vehicleOf(c).radius);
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
      if (c.mode === 'ride' && c.role !== 'police' && -vn >= CONFIG.bike.crashImpactSpeed) crashCourier(c, r.nx, r.nz, Math.hypot(vx, vz));
    }
  }
  c.x = b.x; c.z = b.z; c.heading = b.heading;
}

/**
 * 摔車：機車和人一起被噴出去（越快噴越遠），機車倒在地上，人躺一下冒星星再爬起來。
 * 爬起來後變成步行，要自己走過去把車牽起來（按 F 上車）。之後其他玩家可以趁這時候搶車。
 * nx, nz：撞到的東西表面往外的方向。impact：撞擊前的速度（m/s）。
 * 之後 NPC 車輛、其他玩家相撞也呼叫這個。
 */
export function crashCourier(c: CourierState, nx: number, nz: number, impact: number) {
  const b = c.bike;
  const bc = CONFIG.bike;
  const side = b.lean > 0.05 ? 1 : b.lean < -0.05 ? -1 : (Math.floor(c.stats.distance) % 2 ? 1 : -1);
  // 反彈方向：撞到的面往外，加上沿著牆原本的速度
  const f = bikeForward(b.heading);
  const along = f.x * -nz + f.z * nx; // 沿牆分量（正負代表方向）
  let bx = nx + -nz * along * 0.8, bz = nz + nx * along * 0.8;
  let len = Math.hypot(bx, bz) || 1;
  bx /= len; bz /= len;
  // 人往機車倒下那一側偏一點
  const rx = Math.cos(b.heading) * side, rz = -Math.sin(b.heading) * side;
  let dx = bx + rx * 0.6, dz = bz + rz * 0.6;
  len = Math.hypot(dx, dz) || 1;
  dx /= len; dz /= len;
  const k = clamp(impact / bc.maxSpeed, 0, 1.6);
  c.mode = 'crashed';
  c.modeProgress = 0;
  c.pendingDismount = false;
  c.crash = {
    side, dx, dz, bx, bz,
    sx: b.x, sz: b.z, rsx: b.x, rsz: b.z,
    bikeDist: bc.crashBikeThrow * k,
    riderDist: Math.max(1.2, bc.crashThrow * k),
  };
  b.speed = 0;
  b.boosting = false;
  b.lean = 0;
  b.fallen = side;
  c.bumped = 0.6;
  c.stats.crashes++;
  setNotice(c, '摔車了！爬起來後走去把車牽回來（按 F）', CONFIG.bike.crashSeconds + 1.5);
}

function stepCrash(c: CourierState, map: MapData, dt: number) {
  const b = c.bike;
  const k = c.crash!;
  const prev = c.modeProgress;
  c.modeProgress += dt / CONFIG.bike.crashSeconds;
  const p = clamp(c.modeProgress, 0, 1);
  b.speed = 0;
  // 機車滑出去（前 35% 的時間），人飛出去（前 15%），都會被牆擋住
  const ease = (t: number) => 1 - (1 - clamp(t, 0, 1)) ** 2;
  if (prev < 0.35) {
    const d = k.bikeDist * ease(p / 0.35);
    const r = resolveCircle(map, k.sx + k.bx * d, k.sz + k.bz * d, CONFIG.bike.radius);
    b.x = r.x; b.z = r.z;
    b.heading += k.side * (k.bikeDist / 3) * (1 - p / 0.35) * dt * 3; // 邊滑邊打轉
  }
  if (prev < 0.15) {
    const d = k.riderDist * ease(p / 0.15);
    const r = resolveCircle(map, k.rsx + k.dx * d, k.rsz + k.dz * d, CONFIG.walk.radius);
    c.x = r.x; c.z = r.z;
  }
  if (c.modeProgress >= 1) {
    // 爬起來，面向機車，之後自己走過去牽車
    c.mode = 'walk';
    c.walkSpeed = 0;
    c.heading = Math.atan2(b.x - c.x, b.z - c.z);
    c.crash = null;
  }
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
  const target = wc.speed * load * (input.boost ? wc.sprintMultiplier : 1) * (c.role === 'police' ? CONFIG.police.walkSpeedMul : 1);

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
