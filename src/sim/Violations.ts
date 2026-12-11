import { CONFIG } from '../config/config';
import { Surface, type MapData } from '../map/MapData';
import type { CourierState } from './Courier';
import { cargoWeight } from './Orders';

/**
 * 違規偵測：每個模擬步檢查送貨員「正在做」哪些違規，持續夠久就成立。
 * 第 1 階段只用來在畫面上預告；第 3 階段會把「成立」的違規交給路人報警系統。
 */

export type ViolationType = 'overload' | 'speeding' | 'sidewalk' | 'wrongWay' | 'illegalParking' | 'redLineParking';
export type Severity = 'high' | 'medium' | 'low';

export interface ViolationInfo {
  name: string;
  severity: Severity;
  /** 持續幾秒才成立 */
  requiredSec: () => number;
}

export const VIOLATIONS: Record<ViolationType, ViolationInfo> = {
  overload: { name: '超載', severity: 'high', requiredSec: () => 0 },
  wrongWay: { name: '逆向', severity: 'high', requiredSec: () => CONFIG.violations.wrongWaySec },
  speeding: { name: '超速', severity: 'medium', requiredSec: () => CONFIG.violations.speedingSec },
  sidewalk: { name: '騎上人行道', severity: 'medium', requiredSec: () => CONFIG.violations.sidewalkSec },
  redLineParking: { name: '紅線違停', severity: 'medium', requiredSec: () => CONFIG.violations.redLineParkingSec },
  illegalParking: { name: '違規停車', severity: 'low', requiredSec: () => CONFIG.violations.illegalParkingSec },
};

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
}

export const createTracker = (): ViolationTracker => ({ timers: {}, active: [], justCommitted: [], wrongWayDetail: '', parkingFit: 'none' });

/** 偵測本步「正在發生」的違規條件 */
function currentConditions(c: CourierState, map: MapData, t: ViolationTracker): Set<ViolationType> {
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
  }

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

export function stepViolations(c: CourierState, map: MapData, dt: number) {
  const t = c.violations;
  const now = currentConditions(c, map, t);
  t.justCommitted.length = 0;
  t.active.length = 0;
  for (const type of Object.keys(VIOLATIONS) as ViolationType[]) {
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
