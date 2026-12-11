import { CONFIG } from '../config/config';

/**
 * 固定步長的模擬迴圈：不管螢幕是 60Hz 還是 144Hz，模擬都用同樣的 dt，
 * 這樣房主和房客算出來的結果才一致。
 */
export class FixedStepper {
  readonly dt = 1 / CONFIG.sim.tickRate;
  private acc = 0;

  /** 回傳這一幀要跑幾步模擬 */
  advance(frameSeconds: number): number {
    this.acc += Math.min(frameSeconds, 0.25);
    let steps = 0;
    while (this.acc >= this.dt && steps < CONFIG.sim.maxStepsPerFrame) {
      this.acc -= this.dt;
      steps++;
    }
    if (steps === CONFIG.sim.maxStepsPerFrame) this.acc = 0;
    return steps;
  }

  /** 距離下一步模擬還差多少（0..1），畫面用來在兩步之間內插，避免畫面一頓一頓 */
  get alpha() {
    return this.acc / this.dt;
  }
}
