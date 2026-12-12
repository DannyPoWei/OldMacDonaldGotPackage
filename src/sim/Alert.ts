import { CONFIG } from '../config/config';

/**
 * 警戒等級（0..maxLevel）：送貨員違規越多，警察越強。
 * 用「本局送貨員平均違規次數」算，這樣 1 個真人和 3 個電腦違規者的局一樣公平。
 */
export function alertLevelFor(totalViolations: number, courierCount: number) {
  const a = CONFIG.alert;
  const avg = totalViolations / Math.max(1, courierCount);
  return Math.min(a.maxLevel, Math.floor(avg / a.violationsPerLevel));
}

export const alertSpeedMul = (lv: number) => 1 + CONFIG.alert.speedPerLevel * lv;
export const alertTicketHoldSec = (lv: number) => Math.max(0.6, CONFIG.police.ticketHoldSec - CONFIG.alert.ticketHoldReducePerLevel * lv);
export const alertCircleScale = (lv: number) => Math.max(0.3, 1 - CONFIG.alert.circleShrinkPerLevel * lv);
export const alertAiDelaySec = (lv: number) => Math.max(0, CONFIG.police.aiStartDelaySec - CONFIG.alert.aiDelayReducePerLevel * lv);
export const alertAiSight = (lv: number) => CONFIG.police.aiSightRange + CONFIG.alert.aiSightPerLevel * lv;
