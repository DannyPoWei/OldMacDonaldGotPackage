/** 簡單的合成音效（不需要音檔）：引擎聲、喇叭、撞擊。 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private hornGain: GainNode | null = null;
  private master: GainNode | null = null;
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenPan: StereoPannerNode | null = null;
  muted = false;

  start() {
    if (this.ctx) return;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(ctx.destination);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 500;
    this.engineOsc = ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 50;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineOsc.connect(filter).connect(this.engineGain).connect(this.master);
    this.engineOsc.start();

    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;
    for (const f of [415, 523]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(this.hornGain);
      o.start();
    }
    const hf = ctx.createBiquadFilter();
    hf.type = 'lowpass';
    hf.frequency.value = 1800;
    this.hornGain.connect(hf).connect(this.master);

    // 警笛：兩個音高來回（wail），音量與左右聲道跟著距離與方向
    this.sirenOsc = ctx.createOscillator();
    this.sirenOsc.type = 'triangle';
    this.sirenOsc.frequency.value = 700;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.55;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 260;
    lfo.connect(lfoGain).connect(this.sirenOsc.frequency);
    lfo.start();
    this.sirenGain = ctx.createGain();
    this.sirenGain.gain.value = 0;
    this.sirenPan = ctx.createStereoPanner();
    this.sirenOsc.connect(this.sirenGain).connect(this.sirenPan).connect(this.master);
    this.sirenOsc.start();
  }

  /** 警笛音量 0..1、左右 -1..1 */
  siren(volume: number, pan: number) {
    if (!this.ctx || !this.sirenGain || !this.sirenPan) return;
    const t = this.ctx.currentTime;
    this.sirenGain.gain.setTargetAtTime(volume * 0.16, t, 0.1);
    this.sirenPan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.1);
  }

  /** 被檢舉：手機通知音 */
  reported() { this.notes([988, 1319, 988, 1319], 0.09, 'square', 0.14); }
  /** 開罰單：警察吹哨 */
  whistle() { this.notes([2093, 2349, 2093], 0.12, 'sine', 0.22); }
  /** 撞到路人：哎唷 */
  ouch() { this.notes([660, 440, 330], 0.08, 'sawtooth', 0.15); }

  update(riding: boolean, speedRatio: number, boosting: boolean, horn: boolean) {
    if (!this.ctx || !this.engineOsc || !this.engineGain || !this.hornGain || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : 0.5, t, 0.05);
    this.engineOsc.frequency.setTargetAtTime(45 + speedRatio * 75 + (boosting ? 25 : 0), t, 0.1);
    this.engineGain.gain.setTargetAtTime(riding ? 0.05 + speedRatio * 0.06 : 0, t, 0.15);
    this.hornGain.gain.setTargetAtTime(horn ? 0.08 : 0, t, 0.02);
  }

  /** 依序播放幾個音（簡單的提示音效） */
  notes(freqs: number[], dur = 0.12, type: OscillatorType = 'triangle', vol = 0.25) {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    freqs.forEach((f, i) => {
      const t0 = ctx.currentTime + i * dur;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.value = f;
      g.gain.setValueAtTime(vol, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur * 1.6);
      o.connect(g).connect(this.master!);
      o.start(t0);
      o.stop(t0 + dur * 1.7);
    });
  }

  doorbell() { this.notes([1319, 1047], 0.35, 'sine', 0.3); }
  pickup() { this.notes([660, 990], 0.08); }
  deliver() { this.notes([784, 988, 1319, 1568], 0.07, 'square', 0.15); }
  urgent() { this.notes([880, 660, 880, 660], 0.14, 'sawtooth', 0.12); }
  beep(high = false) { this.notes([high ? 1046 : 523], 0.18, 'square', 0.15); }
  fail() { this.notes([392, 330, 262], 0.14, 'triangle', 0.25); }

  /** 摔車：重重一聲 + 往下滑的「咻～」 */
  crash() {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const thud = ctx.createOscillator();
    const g1 = ctx.createGain();
    thud.type = 'square';
    thud.frequency.setValueAtTime(110, t);
    thud.frequency.exponentialRampToValueAtTime(30, t + 0.35);
    g1.gain.setValueAtTime(0.35, t);
    g1.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    thud.connect(g1).connect(this.master);
    thud.start(t);
    thud.stop(t + 0.4);
    const slide = ctx.createOscillator();
    const g2 = ctx.createGain();
    slide.type = 'sine';
    slide.frequency.setValueAtTime(1400, t + 0.15);
    slide.frequency.exponentialRampToValueAtTime(300, t + 0.85);
    g2.gain.setValueAtTime(0.0001, t);
    g2.gain.setValueAtTime(0.18, t + 0.15);
    g2.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    slide.connect(g2).connect(this.master);
    slide.start(t);
    slide.stop(t + 0.9);
  }

  bump() {
    if (!this.ctx || !this.master || this.muted) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(140, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(40, ctx.currentTime + 0.25);
    g.gain.setValueAtTime(0.4, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    o.connect(g).connect(this.master);
    o.start();
    o.stop(ctx.currentTime + 0.3);
  }
}
