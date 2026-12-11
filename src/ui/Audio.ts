/** 簡單的合成音效（不需要音檔）：引擎聲、喇叭、撞擊。 */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private hornGain: GainNode | null = null;
  private master: GainNode | null = null;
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
  }

  update(riding: boolean, speedRatio: number, boosting: boolean, horn: boolean) {
    if (!this.ctx || !this.engineOsc || !this.engineGain || !this.hornGain || !this.master) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : 0.5, t, 0.05);
    this.engineOsc.frequency.setTargetAtTime(45 + speedRatio * 75 + (boosting ? 25 : 0), t, 0.1);
    this.engineGain.gain.setTargetAtTime(riding ? 0.05 + speedRatio * 0.06 : 0, t, 0.15);
    this.hornGain.gain.setTargetAtTime(horn ? 0.08 : 0, t, 0.02);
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
