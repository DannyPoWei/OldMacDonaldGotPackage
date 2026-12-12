import { CONFIG } from '../config/config';
import { Surface, type MapData } from '../map/MapData';
import type { CourierState } from './Courier';
import { cargoWeight } from './Orders';
import { lightStateAt } from './TrafficLights';

/**
 * 違規偵測：每個模擬步檢查送貨員「正在做」哪些違規，持續夠久就成立。
 * 第 1 階段只用來在畫面上預告；第 3 階段會把「成立」的違規交給路人報警系統。
 */

export type ViolationType =
  | 'redLight' | 'overload' | 'speeding' | 'sidewalk' | 'wrongWay' | 'hitPedestrian'
  | 'illegalParking' | 'redLineParking' | 'jaywalk' | 'laneSplit';
export type Severity = 'high' | 'medium' | 'low';

export interface ViolationInfo {
  name: string;
  severity: Severity;
  /** 持續幾秒才成立 */
  requiredSec: () => number;
}

export const VIOLATIONS: Record<ViolationType, ViolationInfo> = {
  redLight: { name: '闖紅燈', severity: 'high', requiredSec: () => 0 },
  hitPedestrian: { name: '撞到路人', severity: 'medium', requiredSec: () => 0 },
  jaywalk: { name: '亂穿越馬路', severity: 'low', requiredSec: () => CONFIG.violations.jaywalkSec },
  overload: { name: '超載', severity: 'high', requiredSec: () => 0 },
  wrongWay: { name: '逆向', severity: 'high', requiredSec: () => CONFIG.violations.wrongWaySec },
  speeding: { name: '超速', severity: 'medium', requiredSec: () => CONFIG.violations.speedingSec },
  sidewalk: { name: '騎上人行道', severity: 'medium', requiredSec: () => CONFIG.violations.sidewalkSec },
  redLineParking: { name: '紅線違停', severity: 'medium', requiredSec: () => CONFIG.violations.redLineParkingSec },
  illegalParking: { name: '違規停車', severity: 'low', requiredSec: () => CONFIG.violations.illegalParkingSec },
  laneSplit: { name: '塞車鑽車縫', severity: 'low', requiredSec: () => CONFIG.violations.laneSplitSec },
};

/** 塞車路段判斷（由世界模擬設定；這樣違規偵測不用直接依賴車流模組） */
let jamCheck: ((x: number, z: number) => boolean) | null = null;
export function setJamCheck(fn: ((x: number, z: number) => boolean) | null) {
  jamCheck = fn;
}

export interface ViolationTracker {
  /** 每種違規目前已持續的秒數（0 = 沒在違規） */
  timers: Partial<Record<ViolationType, number>>;
  /** 已成立、而且還在持續中的違規 */
  active: ViolationType[];
  /** 本步剛成立的違規（第 3 階段交給報警系統） */
  justCommitted: ViolationType[];
  /** 逆向時的說明（例如「跨越雙黃線」） */
  wrongWayDetail: string;
  /** 機車停車的狀態（給畫面提示） */
  parkingFit: 'ok' | 'none' | 'outside';
  /** 上一步的位置（判斷闖紅燈：從停止線外開進路口） */
  lastX: number;
  lastZ: number;
}

export const createTracker = (): ViolationTracker => ({ timers: {}, active: [], justCommitted: [], wrongWayDetail: '', parkingFit: 'none', lastX: NaN, lastZ: NaN });

/** 罰款（被開單時扣的分數） */
export const fineOf = (type: ViolationType) => CONFIG.fines[type] ?? 50;

/** 一次性的違規（闖紅燈、撞到路人）：直接算成立 */
export function commitViolation(c: CourierState, type: ViolationType) {
  if (!c.violations.justCommitted.includes(type)) c.violations.justCommitted.push(type);
}

/** 騎車從路口外開進路口中心時，那個方向是紅燈 = 闖紅燈 */
function checkRedLight(c: CourierState, map: MapData, time: number) {
  const t = c.violations;
  const px = t.lastX, pz = t.lastZ;
  t.lastX = c.bike.x;
  t.lastZ = c.bike.z;
  if (c.mode !== 'ride' || Number.isNaN(px)) return;
  const x = c.bike.x, z = c.bike.z;
  for (const it of map.intersections) {
    const h = it.halfWidth;
    const inNow = Math.abs(x - it.x) <= h && Math.abs(z - it.z) <= h;
    if (!inNow) continue;
    const inBefore = Math.abs(px - it.x) <= h && Math.abs(pz - it.z) <= h;
    if (inBefore) return;
    // 從南北兩側進來 = 南北向車流
    const fromNS = Math.abs(pz - it.z) > h;
    const light = lightStateAt(it, time);
    if ((fromNS ? light.ns : light.ew) === 'red') commitViolation(c, 'redLight');
    return;
  }
}

/** 步行時在車道中間（不是斑馬線、也不是路邊停車區），或紅燈（對車流是綠燈）時走斑馬線 */
function isJaywalking(c: CourierState, map: MapData, time: number): boolean {
  const s = map.surfaceAt(c.x, c.z);
  if (s === Surface.Road) {
    if (map.inIntersection(c.x, c.z, 0)) return true;
    const r = map.roadAt(c.x, c.z);
    if (!r) return false;
    const across = r.axis === 'x' ? c.z : c.x;
    return Math.abs(across - r.center) < r.width / 2 - CONFIG.map.parkingDepth - 0.8;
  }
  if (s === Surface.Crosswalk) {
    const cw = map.crosswalks.find((k) => c.x >= k.rect.x0 && c.x <= k.rect.x1 && c.z >= k.rect.z0 && c.z <= k.rect.z1);
    if (!cw) return false;
    let best = map.intersections[0], bd = Infinity;
    for (const it of map.intersections) {
      const d = Math.hypot(it.x - c.x, it.z - c.z);
      if (d < bd) { bd = d; best = it; }
    }
    const light = lightStateAt(best, time);
    // 橫跨南北向道路的斑馬線（沿 x 排）：南北向車流不是紅燈就不能走
    return cw.axis === 'x' ? light.ns !== 'red' : light.ew !== 'red';
  }
  return false;
}

/** 偵測本步「正在發生」的違規條件 */
function currentConditions(c: CourierState, map: MapData, t: ViolationTracker, time: number): Set<ViolationType> {
  const out = new Set<ViolationType>();
  const b = c.bike;
  const riding = c.mode === 'ride';

  if (riding && Math.abs(b.speed) > 1) {
    const dir = Math.sign(b.speed);
    const fx = Math.sin(b.heading) * dir, fz = Math.cos(b.heading) * dir;
    const ww = map.wrongWayAt(b.x, b.z, fx, fz);
    if (ww?.wrong) {
      out.add('wrongWay');
      t.wrongWayDetail = ww.road.oneWay !== 0 ? '單行道' : ww.road.kind === 'minor' ? '對向車道' : '跨越雙黃線';
    }
    const surf = map.surfaceAt(b.x, b.z);
    if (surf === Surface.Sidewalk || surf === Surface.Park) out.add('sidewalk');
    const limit = map.speedLimitAt(b.x, b.z);
    if (limit !== null && Math.abs(b.speed) * 3.6 > limit * CONFIG.violations.speedingOverRatio) out.add('speeding');
    // 塞車路段：大家都在排隊，你在車道上騎得比車陣快 = 鑽車縫
    if (jamCheck && Math.abs(b.speed) > CONFIG.traffic.laneSplitSpeed && surf !== Surface.Sidewalk && jamCheck(b.x, b.z)) out.add('laneSplit');
  }

  if (c.mode === 'walk' && c.walkSpeed > 0.5 && isJaywalking(c, map, time)) out.add('jaywalk');

  // 超載是持續狀態：只要騎在超載的機車上就算
  if (riding && cargoWeight(c.cargo) > CONFIG.cargo.bikeLegalLoad) out.add('overload');

  // 機車停著沒人騎 = 停車。沒停在機車格內就是違停，停在紅線旁更快成立
  if (c.mode === 'walk' && Math.abs(b.speed) < 0.1) {
    if (map.distanceToRedLine(b.x, b.z) <= CONFIG.violations.redLineDistance) out.add('redLineParking');
    else {
      t.parkingFit = map.parkingFit(b.x, b.z, b.heading);
      if (t.parkingFit !== 'ok') out.add('illegalParking');
    }
  }
  return out;
}

export function stepViolations(c: CourierState, map: MapData, dt: number, time: number) {
  const t = c.violations;
  t.justCommitted.length = 0;
  t.active.length = 0;
  if (c.role === 'police') return;
  const now = currentConditions(c, map, t, time);
  checkRedLight(c, map, time);
  for (const type of Object.keys(VIOLATIONS) as ViolationType[]) {
    if (VIOLATIONS[type].requiredSec() === 0 && type !== 'overload') continue; // 一次性的違規另外處理
    if (!now.has(type)) {
      delete t.timers[type];
      continue;
    }
    const had = t.timers[type] !== undefined;
    const before = t.timers[type] ?? 0;
    const after = before + dt;
    t.timers[type] = after;
    const need = VIOLATIONS[type].requiredSec();
    if (after >= need) {
      t.active.push(type);
      if (!had || before < need) t.justCommitted.push(type);
    }
  }
}
