/**
 * 誇張的漫畫風文字特效：
 * - shout：畫面中央跳出的大字（「你被檢舉了！」「嗶嗶！開單！」「碰！」）
 * - floatAt：從 3D 世界某個點往上飄的小字（「+210」「哎唷！」），每格依攝影機重新投影
 */
export type FxStyle = 'bad' | 'good' | 'police' | 'boom' | 'info';

interface Floater {
  el: HTMLDivElement;
  x: number; y: number; z: number;
  born: number;
  life: number;
}

export class FxLayer {
  private root: HTMLDivElement;
  private floaters: Floater[] = [];
  private lastShout = 0;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'fx-layer';
    document.body.appendChild(this.root);
  }

  /** 畫面中央的大字；sub 是下面一行小字 */
  shout(text: string, style: FxStyle, sub = '') {
    const now = performance.now();
    // 同時兩個大字會疊在一起：第二個往下排
    const stacked = now - this.lastShout < 900;
    this.lastShout = now;
    const el = document.createElement('div');
    el.className = `fx-shout fx-${style}${stacked ? ' fx-low' : ''}`;
    el.innerHTML = `<span class="fx-main">${text}</span>${sub ? `<span class="fx-sub">${sub}</span>` : ''}`;
    this.root.appendChild(el);
    setTimeout(() => el.remove(), 1700);
  }

  /** 世界座標上方飄起的字 */
  floatAt(x: number, y: number, z: number, text: string, style: FxStyle, life = 1.4) {
    const el = document.createElement('div');
    el.className = `fx-float fx-${style}`;
    el.textContent = text;
    this.root.appendChild(el);
    this.floaters.push({ el, x, y, z, born: performance.now(), life: life * 1000 });
    if (this.floaters.length > 24) this.floaters.shift()!.el.remove();
  }

  /** 每格呼叫：project 把世界座標轉成螢幕像素（看不到回傳 null） */
  update(project: (x: number, y: number, z: number) => { x: number; y: number } | null) {
    const now = performance.now();
    this.floaters = this.floaters.filter((f) => {
      const t = (now - f.born) / f.life;
      if (t >= 1) { f.el.remove(); return false; }
      const p = project(f.x, f.y + t * 1.6, f.z);
      if (!p) { f.el.style.opacity = '0'; return true; }
      const pop = t < 0.12 ? 0.6 + (t / 0.12) * 0.6 : t < 0.2 ? 1.2 - ((t - 0.12) / 0.08) * 0.2 : 1;
      f.el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(${pop})`;
      f.el.style.opacity = String(t > 0.7 ? 1 - (t - 0.7) / 0.3 : 1);
      return true;
    });
  }

  clear() {
    for (const f of this.floaters) f.el.remove();
    this.floaters = [];
  }
}
