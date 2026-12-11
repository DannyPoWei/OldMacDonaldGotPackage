import { CONFIG } from '../config/config';
import type { Intersection } from '../map/MapData';

export type LightColor = 'green' | 'yellow' | 'red';

export interface LightState {
  /** 南北向車流（沿 z 行駛）的燈號 */
  ns: LightColor;
  /** 東西向車流（沿 x 行駛）的燈號 */
  ew: LightColor;
  /** 目前燈號還剩幾秒 */
  remaining: number;
}

/** 一個完整週期的長度（秒）。 */
export function cycleLength(): number {
  const t = CONFIG.trafficLight;
  return 2 * (t.greenSec + t.yellowSec + t.allRedSec);
}

/**
 * 紅綠燈是「時間的純函數」：只要大家的遊戲時間一致，每台電腦看到的燈號就一致，
 * 連線時不需要同步燈號。
 */
export function lightStateAt(it: Intersection, time: number): LightState {
  const t = CONFIG.trafficLight;
  const half = t.greenSec + t.yellowSec + t.allRedSec;
  const len = half * 2;
  let p = (time + it.offsetSec) % len;
  if (p < 0) p += len;
  const phase = (q: number): { c: LightColor; rem: number } => {
    if (q < t.greenSec) return { c: 'green', rem: t.greenSec - q };
    if (q < t.greenSec + t.yellowSec) return { c: 'yellow', rem: t.greenSec + t.yellowSec - q };
    return { c: 'red', rem: half - q };
  };
  if (p < half) {
    const a = phase(p);
    return { ns: a.c, ew: 'red', remaining: a.rem };
  }
  const b = phase(p - half);
  return { ns: 'red', ew: b.c, remaining: b.rem };
}
