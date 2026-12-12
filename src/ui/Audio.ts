/**
 * 遊戲音效與背景音樂：全部用 Web Audio 即時合成，不用任何音檔（沒有授權問題）。
 * 三個音量：總音量、音樂、音效，存在 localStorage。
 */

export interface AudioSettings { master: number; music: number; sfx: number }
const STORE_KEY = 'omdgp-audio-v1';
const DEFAULTS: AudioSettings = { master: 0.8, music: 0.45, sfx: 0.8 };

export function loadAudioSettings(): AudioSettings {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
    if (s && typeof s.master === 'number') return { ...DEFAULTS, ...s };
  } catch { /* 沒存過 */ }
  return { ...DEFAULTS };
}

// ---- 背景音樂：改編自民謠《王老先生有塊地》（Old MacDonald Had a Farm，公版曲調），自己編曲 ----
// 136 BPM 的輕快波卡節奏：跳躍的貝斯、反拍和弦、主旋律，中段插一段間奏，
// 「這裡叭叭、那裡叭叭」的地方用機車喇叭當動物叫聲。一輪 24 小節。
const BPM = 136;
const STEP = 60 / BPM / 4; // 16 分音符
const N: Record<string, number> = { G3: 55, A3: 57, B3: 59, C4: 60, D4: 62, E4: 64, F4: 65, G4: 67, A4: 69, B4: 71, C5: 72, D5: 74, E5: 76, F5: 77, G5: 79, A5: 81, C6: 84 };
/** 每小節 8 個八分音符：音名、'-' 延長、'.' 休止 */
const TUNE: string[] = [
  'C5 - C5 - C5 - G4 -', 'A4 - A4 - G4 - - -', 'E5 - E5 - D5 - D5 -', 'C5 - - - . . G4 -',
  'C5 - C5 - C5 - G4 -', 'A4 - A4 - G4 - - -', 'E5 - E5 - D5 - D5 -', 'C5 - - - . . G4 G4',
  'C5 - C5 - C5 - G4 G4', 'C5 - C5 - C5 - . .', 'C5 C5 C5 - C5 C5 C5 -', 'C5 C5 C5 C5 C5 - C5 -',
  'C5 - C5 - C5 - G4 -', 'A4 - A4 - G4 - - -', 'E5 - E5 - D5 - D5 -', 'C5 - - - . . . .',
];
/** 間奏：8 小節沒有主旋律，琶音 + 喇叭 */
const BREAK_BARS = 8;
const TUNE_CHORDS = ['C', 'F', 'G', 'C', 'C', 'F', 'G', 'C', 'C', 'C', 'F', 'C', 'C', 'F', 'G', 'C'];
const BREAK_CHORDS = ['Am', 'F', 'G', 'C', 'Am', 'F', 'G', 'G'];
const CHORD_NOTES: Record<string, { root: number; tones: number[] }> = {
  C: { root: 36, tones: [60, 64, 67] }, F: { root: 41, tones: [60, 65, 69] },
  G: { root: 43, tones: [59, 62, 67] }, Am: { root: 45, tones: [60, 64, 69] },
};
const BARS = TUNE.length + BREAK_BARS;
/** 主旋律展開成 16 分音符格：每格 [MIDI, 長度（格數）] 或 null */
const LEAD16: ([number, number] | null)[][] = TUNE.map((bar) => {
  const t = bar.split(' ');
  const out: ([number, number] | null)[] = new Array(16).fill(null);
  t.forEach((tok, i) => {
    if (tok === '-' || tok === '.') return;
    let len = 1;
    while (i + len < t.length && t[i + len] === '-') len++;
    out[i * 2] = [N[tok], len * 2];
  });
  return out;
});
const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  // 引擎
  private engOsc: OscillatorNode | null = null;
  private engOsc2: OscillatorNode | null = null;
  private engAm: GainNode | null = null;
  private engLfo: OscillatorNode | null = null;
  private engGain: GainNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  // 喇叭、警笛、環境
  private hornGain: GainNode | null = null;
  private sirenOsc: OscillatorNode | null = null;
  private sirenGain: GainNode | null = null;
  private sirenPan: StereoPannerNode | null = null;
  private ambGain: GainNode | null = null;
  // 音樂排程
  private musicOn = false;
  private nextStepAt = 0;
  private step = 0;
  private timer: number | null = null;
  /** 0 一般、1 緊張（最後一分鐘／被通緝），節奏加上鼓點 */
  intensity = 0;
  muted = false;
  settings: AudioSettings = loadAudioSettings();

  start() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.connect(comp);
    this.sfxBus = ctx.createGain();
    this.sfxBus.connect(this.master);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.master);
    this.applySettings();

    // 白噪音（撞擊、刷刷聲、城市環境音共用）
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // 機車引擎：兩個略為走音的鋸齒波 + 依轉速「噗噗」的音量起伏（二行程的感覺）
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.frequency.value = 600;
    this.engFilter.Q.value = 3;
    this.engAm = ctx.createGain();
    this.engAm.gain.value = 0.6;
    this.engLfo = ctx.createOscillator();
    this.engLfo.frequency.value = 18;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.4;
    this.engLfo.connect(lfoDepth).connect(this.engAm.gain);
    this.engLfo.start();
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.engOsc = ctx.createOscillator();
    this.engOsc.type = 'sawtooth';
    this.engOsc.frequency.value = 55;
    this.engOsc2 = ctx.createOscillator();
    this.engOsc2.type = 'square';
    this.engOsc2.frequency.value = 27.7;
    const o2g = ctx.createGain();
    o2g.gain.value = 0.5;
    this.engOsc.connect(this.engFilter);
    this.engOsc2.connect(o2g).connect(this.engFilter);
    this.engFilter.connect(this.engAm).connect(this.engGain).connect(this.sfxBus);
    this.engOsc.start();
    this.engOsc2.start();

    // 喇叭：機車那種「叭叭」的雙音
    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;
    const hf = ctx.createBiquadFilter();
    hf.type = 'bandpass';
    hf.frequency.value = 900;
    hf.Q.value = 1.2;
    for (const f of [440, 554]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(this.hornGain);
      o.start();
    }
    this.hornGain.connect(hf).connect(this.sfxBus);

    // 警笛：音高來回（wail），音量與左右聲道跟著距離與方向
    this.sirenOsc = ctx.createOscillator();
    this.sirenOsc.type = 'sawtooth';
    this.sirenOsc.frequency.value = 760;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.5;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 280;
    lfo.connect(lfoGain).connect(this.sirenOsc.frequency);
    lfo.start();
    const sf = ctx.createBiquadFilter();
    sf.type = 'lowpass';
    sf.frequency.value = 2200;
    this.sirenGain = ctx.createGain();
    this.sirenGain.gain.value = 0;
    this.sirenPan = ctx.createStereoPanner();
    this.sirenOsc.connect(sf).connect(this.sirenGain).connect(this.sirenPan).connect(this.sfxBus);
    this.sirenOsc.start();

    // 城市環境音：很小聲的低頻車流噪音
    const amb = ctx.createBufferSource();
    amb.buffer = this.noiseBuf;
    amb.loop = true;
    const af = ctx.createBiquadFilter();
    af.type = 'lowpass';
    af.frequency.value = 380;
    this.ambGain = ctx.createGain();
    this.ambGain.gain.value = 0;
    amb.connect(af).connect(this.ambGain).connect(this.sfxBus);
    amb.start();
  }

  /** 改音量並存起來 */
  setSettings(s: Partial<AudioSettings>) {
    this.settings = { ...this.settings, ...s };
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.settings)); } catch { /* 無痕模式 */ }
    this.applySettings();
  }

  private applySettings() {
    if (!this.ctx || !this.master || !this.sfxBus || !this.musicBus) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.settings.master, t, 0.05);
    this.sfxBus.gain.setTargetAtTime(this.settings.sfx, t, 0.05);
    this.musicBus.gain.setTargetAtTime(this.settings.music * 0.55, t, 0.05);
  }

  toggleMute() {
    this.muted = !this.muted;
    this.applySettings();
  }

  // ------------------------------------------------------------------ 音樂
  startMusic() {
    if (!this.ctx || this.musicOn) return;
    this.musicOn = true;
    this.step = 0;
    this.nextStepAt = this.ctx.currentTime + 0.1;
    this.timer = window.setInterval(() => this.schedule(), 50);
  }

  stopMusic() {
    this.musicOn = false;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private schedule() {
    if (!this.ctx || !this.musicOn) return;
    while (this.nextStepAt < this.ctx.currentTime + 0.2) {
      this.playStep(this.step, this.nextStepAt);
      this.step = (this.step + 1) % (16 * BARS);
      this.nextStepAt += STEP;
    }
  }

  private playStep(step: number, t: number) {
    const bus = this.musicBus!;
    const bar = Math.floor(step / 16) % BARS;
    const s = step % 16;
    const inBreak = bar >= TUNE.length;
    const chName = inBreak ? BREAK_CHORDS[bar - TUNE.length] : TUNE_CHORDS[bar];
    const ch = CHORD_NOTES[chName];
    // 貝斯：波卡式「根音、五度」跳躍，最後一拍加個八度
    const bassAt: Record<number, number> = { 0: 0, 4: 7, 8: 0, 12: 7, 14: 12 };
    if (s in bassAt) this.tone(midi(ch.root + bassAt[s]), t, STEP * (s === 14 ? 1.5 : 3), 'triangle', 0.3, bus);
    // 和弦：反拍短促地刷
    if (s % 4 === 2) for (const n of ch.tones) this.tone(midi(n), t, STEP * 1.2, 'square', 0.03, bus, 1700);
    if (!inBreak) {
      // 主旋律（方波 + 高八度的細細泛音，比較亮）
      const n = LEAD16[bar][s];
      if (n) {
        this.tone(midi(n[0]), t, STEP * n[1] * 0.92, 'square', 0.065, bus, 2800);
        this.tone(midi(n[0] + 12), t, STEP * n[1] * 0.6, 'triangle', 0.025, bus);
      }
      // 「這裡叭叭、那裡叭叭」：第 10 小節空出來的地方用機車喇叭回應
      if (bar === 9 && (s === 12 || s === 14)) this.musicHorn(t);
    } else {
      // 間奏：16 分音符的和弦琶音，偶爾叭兩聲
      const arp = [0, 1, 2, 1];
      const k = bar - TUNE.length;
      this.tone(midi(ch.tones[arp[s % 4]] + 12 + (s >= 8 ? 12 : 0)), t, STEP * 0.9, 'triangle', 0.05, bus);
      if (k % 2 === 1 && (s === 12 || s === 14)) this.musicHorn(t);
    }
    // 打擊：大鼓 1、3 拍，小鼓 2、4 拍，hi-hat 八分音符；緊張時加倍
    const tense = this.intensity > 0;
    if (s === 0 || s === 8 || (tense && (s === 6 || s === 14))) this.kick(t);
    if (s === 4 || s === 12) this.noise(t, 0.1, 1900, tense ? 0.2 : 0.13, bus, 'bandpass');
    if (s % 2 === 0 || tense) this.noise(t, 0.025, 7500, s % 4 === 2 ? 0.06 : 0.035, bus, 'highpass');
  }

  /** 音樂裡的機車喇叭「叭」 */
  private musicHorn(t: number) {
    for (const f of [440, 554]) this.tone(f, t, STEP * 0.9, 'square', 0.05, this.musicBus!, 1400);
  }

  private kick(t: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.15);
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g).connect(this.musicBus!);
    o.start(t);
    o.stop(t + 0.25);
  }

  // ------------------------------------------------------------------ 小工具
  private tone(freq: number, t0: number, dur: number, type: OscillatorType, vol: number, bus: AudioNode, lp = 0, slideTo = 0) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    let node: AudioNode = o;
    if (lp) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lp;
      node = o.connect(f);
    }
    node.connect(g).connect(bus);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  }

  private noise(t0: number, dur: number, freq: number, vol: number, bus: AudioNode, type: BiquadFilterType = 'lowpass') {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(f).connect(g).connect(bus);
    src.start(t0, Math.random() * 1.5);
    src.stop(t0 + dur + 0.05);
  }

  private get ready() { return !!(this.ctx && this.sfxBus); }

  /** 依序播放幾個音（簡單的提示音效） */
  notes(freqs: number[], dur = 0.12, type: OscillatorType = 'triangle', vol = 0.25) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    freqs.forEach((f, i) => this.tone(f, t + i * dur, dur * 1.6, type, vol, this.sfxBus!));
  }

  // ------------------------------------------------------------------ 持續的聲音
  /** 警笛音量 0..1、左右 -1..1 */
  siren(volume: number, pan: number) {
    if (!this.ctx || !this.sirenGain || !this.sirenPan) return;
    const t = this.ctx.currentTime;
    this.sirenGain.gain.setTargetAtTime(volume * 0.13, t, 0.1);
    this.sirenPan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.1);
  }

  update(riding: boolean, speedRatio: number, boosting: boolean, horn: boolean, playing = true) {
    if (!this.ctx || !this.engOsc || !this.engOsc2 || !this.engGain || !this.hornGain || !this.engLfo || !this.engFilter || !this.ambGain) return;
    const t = this.ctx.currentTime;
    const rpm = 0.15 + speedRatio * 0.85 + (boosting ? 0.25 : 0);
    this.engOsc.frequency.setTargetAtTime(48 + rpm * 90, t, 0.12);
    this.engOsc2.frequency.setTargetAtTime(24 + rpm * 45, t, 0.12);
    this.engLfo.frequency.setTargetAtTime(12 + rpm * 30, t, 0.12);
    this.engFilter.frequency.setTargetAtTime(450 + rpm * 900, t, 0.12);
    this.engGain.gain.setTargetAtTime(riding ? 0.05 + speedRatio * 0.05 : 0, t, 0.15);
    this.hornGain.gain.setTargetAtTime(horn ? 0.07 : 0, t, 0.02);
    this.ambGain.gain.setTargetAtTime(playing ? 0.05 : 0, t, 0.5);
  }

  // ------------------------------------------------------------------ 一次性的音效
  /** 被檢舉：手機通知音連發 */
  reported() { this.notes([988, 1319, 988, 1319, 1760], 0.08, 'square', 0.13); }
  /** 開罰單：警察吹哨「嗶——嗶！」+ 蓋章 */
  whistle() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    for (const [s, d] of [[0, 0.35], [0.45, 0.18]] as const) {
      this.tone(2950, t + s, d, 'sine', 0.2, this.sfxBus!);
      this.tone(3010, t + s, d, 'sine', 0.12, this.sfxBus!);
      this.noise(t + s, d, 3000, 0.05, this.sfxBus!, 'bandpass');
    }
    this.stamp(0.75);
  }
  /** 蓋章「碰」 */
  stamp(delay = 0) {
    if (!this.ready) return;
    const t = this.ctx!.currentTime + delay;
    this.tone(180, t, 0.18, 'square', 0.25, this.sfxBus!, 900, 60);
    this.noise(t, 0.08, 1200, 0.25, this.sfxBus!);
  }
  /** 撞到路人：哎唷 */
  ouch() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(700, t, 0.25, 'sawtooth', 0.12, this.sfxBus!, 1500, 380);
    this.noise(t, 0.08, 900, 0.2, this.sfxBus!);
  }
  doorbell() { this.notes([988, 784], 0.4, 'sine', 0.28); }
  pickup() { this.notes([660, 990], 0.07, 'triangle', 0.25); }
  /** 送達：收銀機「叮！」+ 上升音階 */
  deliver() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    [784, 988, 1175, 1568].forEach((f, i) => this.tone(f, t + i * 0.06, 0.15, 'square', 0.1, this.sfxBus!, 3000));
    this.tone(2637, t + 0.28, 0.6, 'sine', 0.18, this.sfxBus!);
    this.tone(3951, t + 0.28, 0.4, 'sine', 0.08, this.sfxBus!);
    this.noise(t + 0.26, 0.05, 6000, 0.08, this.sfxBus!, 'highpass');
  }
  urgent() { this.notes([880, 660, 880, 660], 0.13, 'sawtooth', 0.1); }
  beep(high = false) { this.notes([high ? 1046 : 523], 0.18, 'square', 0.14); }
  fail() { this.notes([392, 330, 262], 0.14, 'triangle', 0.25); }
  /** 介面按鈕 */
  click() { this.notes([1200], 0.03, 'square', 0.06); }
  /** 偷車成功／被偷 */
  steal() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(400, t, 0.3, 'square', 0.1, this.sfxBus!, 2000, 1200);
    this.tone(1200, t + 0.3, 0.15, 'square', 0.08, this.sfxBus!, 2000);
  }
  /** 踩到香蕉皮：滑～ */
  slip() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(500, t, 0.45, 'sine', 0.2, this.sfxBus!, 0, 1600);
    this.tone(1600, t + 0.45, 0.4, 'sine', 0.15, this.sfxBus!, 0, 200);
  }
  /** 用道具 */
  item() { this.notes([523, 784, 1046], 0.05, 'square', 0.1); }

  /** 摔車：碰撞噪音 + 重低音 + 往下滑的「咻～」 */
  crash() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.noise(t, 0.35, 1500, 0.45, this.sfxBus!);
    this.noise(t + 0.05, 0.6, 4000, 0.12, this.sfxBus!, 'highpass');
    this.tone(110, t, 0.4, 'square', 0.3, this.sfxBus!, 500, 30);
    this.tone(1400, t + 0.15, 0.7, 'sine', 0.14, this.sfxBus!, 0, 300);
  }

  bump() {
    if (!this.ready) return;
    const t = this.ctx!.currentTime;
    this.tone(140, t, 0.3, 'triangle', 0.35, this.sfxBus!, 0, 40);
    this.noise(t, 0.1, 800, 0.2, this.sfxBus!);
  }

  /** 遠方的路人喇叭（塞車時） */
  distantHonk(pan: number) {
    if (!this.ctx || !this.sfxBus) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    p.connect(this.sfxBus);
    const base = 380 + Math.random() * 160;
    const n = Math.random() < 0.5 ? 1 : 2;
    for (let i = 0; i < n; i++) {
      this.tone(base, t + i * 0.22, 0.16, 'square', 0.035, p, 1200);
      this.tone(base * 1.26, t + i * 0.22, 0.16, 'square', 0.025, p, 1200);
    }
  }
}
