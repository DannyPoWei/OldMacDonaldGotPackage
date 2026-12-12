import { CONFIG } from '../config/config';
import { rectCx, rectCz } from '../core/math';
import type { MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';
import { lightStateAt } from '../sim/TrafficLights';
import type { MarkerSpec } from '../render/MarkerView';
import type { Jam } from '../sim/Traffic';
import type { Case } from '../sim/Enforcement';

const LIGHT_COLORS = { green: '#2ee06f', yellow: '#ffd000', red: '#ff3b30' };

/** 小地圖（右上角）與全地圖（M 鍵）。 */
export class Minimap {
  private base: HTMLCanvasElement;
  private scale = 2; // 每公尺幾像素
  private half: number;
  /** 小地圖顯示的範圍（公尺，直徑） */
  viewMeters = CONFIG.minimap.defaultMeters;

  constructor(private map: MapData, private mini: HTMLCanvasElement, private big: HTMLCanvasElement) {
    this.half = CONFIG.map.halfSize + 15;
    this.base = document.createElement('canvas');
    this.base.width = this.base.height = this.half * 2 * this.scale;
    this.drawBase();
  }

  /** 縮放小地圖：factor < 1 拉近、> 1 拉遠 */
  zoom(factor: number) {
    const mm = CONFIG.minimap;
    this.viewMeters = Math.min(mm.maxMeters, Math.max(mm.minMeters, this.viewMeters * factor));
  }

  private toPx(x: number, z: number): [number, number] {
    // 北（+z）在上
    return [(x + this.half) * this.scale, (this.half - z) * this.scale];
  }

  private fillRect(ctx: CanvasRenderingContext2D, r: { x0: number; z0: number; x1: number; z1: number }, color: string) {
    const [ax, ay] = this.toPx(r.x0, r.z1);
    const [bx, by] = this.toPx(r.x1, r.z0);
    ctx.fillStyle = color;
    ctx.fillRect(ax, ay, bx - ax, by - ay);
  }

  private drawBase() {
    const ctx = this.base.getContext('2d')!;
    const m = this.map;
    ctx.fillStyle = '#7cc96b';
    ctx.fillRect(0, 0, this.base.width, this.base.height);
    const lines = CONFIG.map.mainRoadLines;
    const outer = lines[lines.length - 1] + CONFIG.map.mainRoadWidth / 2;
    this.fillRect(ctx, { x0: -outer, z0: -outer, x1: outer, z1: outer }, '#5a5e68');
    for (const b of m.blocks) this.fillRect(ctx, b.rect, '#d8c2b6');
    for (const p of m.parks) this.fillRect(ctx, p, '#8fd67a');
    for (const w of m.water) this.fillRect(ctx, w, '#4aa3df');
    for (const b of m.buildings) this.fillRect(ctx, b.rect, b.kind === 'warehouse' ? '#e07a3f' : b.kind === 'police' ? '#3a6fd1' : '#a8a3a0');
    for (const c of m.crosswalks) this.fillRect(ctx, c.rect, '#9aa0aa');
    this.fillRect(ctx, m.towYard.rect, '#e8c35a');
    // 單行道箭頭
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    for (const r of m.roads) {
      if (r.kind !== 'minor' || r.oneWay === 0) continue;
      for (let a = r.from + 15; a < r.to - 10; a += 30) {
        const x = r.axis === 'x' ? a : r.center;
        const z = r.axis === 'x' ? r.center : a;
        const [px, py] = this.toPx(x, z);
        const ang = r.axis === 'x' ? (r.oneWay > 0 ? 0 : Math.PI) : (r.oneWay > 0 ? -Math.PI / 2 : Math.PI / 2);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(5, 0); ctx.lineTo(-3, -3.5); ctx.lineTo(-3, 3.5); ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  }

  private drawLights(ctx: CanvasRenderingContext2D, time: number, sc: number) {
    for (const it of this.map.intersections) {
      const st = lightStateAt(it, time);
      const [px, py] = this.toPx(it.x, it.z);
      const s = 3 * sc;
      ctx.fillStyle = LIGHT_COLORS[st.ns];
      ctx.fillRect(px - s * 0.5, py - s * 2, s, s * 4);
      ctx.fillStyle = LIGHT_COLORS[st.ew];
      ctx.fillRect(px - s * 2, py - s * 0.5, s * 4, s);
    }
  }

  /** 警察：報案圓圈（固定在報案位置；累犯會閃）。過了顯示時間，每人最近一次報案改畫橘色虛線圈（舊線索） */
  private drawCases(ctx: CanvasRenderingContext2D, cases: Case[], time: number, lw: number) {
    const latest = new Map<string, Case>();
    for (const k of cases) {
      const o = latest.get(k.offenderId);
      if (!o || k.createdAt > o.createdAt) latest.set(k.offenderId, k);
    }
    for (const k of cases) {
      const [x, y] = this.toPx(k.x, k.z);
      const r = Math.max(k.radius * this.scale, 6 * lw);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (k.showUntil >= time) {
        const blink = k.repeat ? 0.35 + 0.35 * (Math.sin(time * 10) > 0 ? 1 : 0) : 0.3;
        ctx.fillStyle = `rgba(255,59,48,${blink})`;
        ctx.strokeStyle = '#ff3b30';
        ctx.lineWidth = lw;
        ctx.fill();
        ctx.stroke();
      } else if (latest.get(k.offenderId) === k && !k.clueCleared) {
        ctx.fillStyle = 'rgba(255,159,26,0.15)';
        ctx.strokeStyle = '#ff9f1a';
        ctx.lineWidth = lw;
        ctx.setLineDash([4 * lw, 3 * lw]);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  /** 塞車路段：紅色粗線（所有人都看得到） */
  jams: Jam[] = [];
  private drawJams(ctx: CanvasRenderingContext2D, time: number) {
    for (const j of this.jams) {
      const [x0, y0] = this.toPx(j.x0, j.z0);
      const [x1, y1] = this.toPx(j.x1, j.z1);
      ctx.strokeStyle = `rgba(255,40,40,${0.65 + 0.3 * Math.sin(time * 5)})`;
      ctx.lineWidth = j.road.width * this.scale * 0.9;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }

  private drawCourier(ctx: CanvasRenderingContext2D, c: CourierState, size: number, self: boolean) {
    if (c.mode === 'walk') {
      const [bx, by] = this.toPx(c.bike.x, c.bike.z);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(bx, by, size * 0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.font = `bold ${size}px sans-serif`;
      ctx.fillStyle = '#333';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.role === 'police' ? '🚓' : '🛵', bx, by - size * 1.2);
    }
    const [px, py] = this.toPx(c.x, c.z);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(c.heading);
    ctx.fillStyle = c.color;
    ctx.strokeStyle = self ? '#ffffff' : '#222';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -size);
    ctx.lineTo(size * 0.7, size * 0.8);
    ctx.lineTo(0, size * 0.4);
    ctx.lineTo(-size * 0.7, size * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  drawMini(me: CourierState, all: CourierState[], time: number, markers: MarkerSpec[] = [], cases: Case[] = []) {
    const cv = this.mini;
    const ctx = cv.getContext('2d')!;
    const W = cv.width;
    const k = W / (this.viewMeters * this.scale);
    ctx.clearRect(0, 0, W, W);
    ctx.save();
    ctx.beginPath();
    ctx.arc(W / 2, W / 2, W / 2 - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#7cc96b';
    ctx.fillRect(0, 0, W, W);
    const [px, py] = this.toPx(me.x, me.z);
    ctx.translate(W / 2, W / 2);
    ctx.scale(k, k);
    ctx.translate(-px, -py);
    ctx.drawImage(this.base, 0, 0);
    this.drawLights(ctx, time, 1);
    this.drawJams(ctx, time);
    if (me.role === 'police') this.drawCases(ctx, cases, time, 2 / k);
    for (const c of all) this.drawCourier(ctx, c, 9 / k, c === me);
    ctx.restore();
    // 任務點：在範圍內畫圖釘，超出範圍就在邊緣畫箭頭
    const R = W / 2 - 10;
    for (const m of markers) {
      if (m.key.startsWith('case')) continue;
      const p = m.pos ?? this.map.points[m.pointId];
      const [mx, my] = this.toPx(p.x, p.z);
      let sx = (mx - px) * k, sy = (my - py) * k;
      const d = Math.hypot(sx, sy);
      ctx.fillStyle = m.color;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      if (d <= R) {
        this.pin(ctx, W / 2 + sx, W / 2 + sy, m.kind);
      } else {
        sx = (sx / d) * R; sy = (sy / d) * R;
        ctx.save();
        ctx.translate(W / 2 + sx, W / 2 + sy);
        ctx.rotate(Math.atan2(sy, sx));
        ctx.beginPath();
        ctx.moveTo(8, 0); ctx.lineTo(-6, -6); ctx.lineTo(-6, 6); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(W / 2, W / 2, W / 2 - 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', W / 2, 16);
    ctx.font = '11px sans-serif';
    ctx.fillText(`${Math.round(this.viewMeters)} m`, W / 2, W - 10);
  }

  private pin(ctx: CanvasRenderingContext2D, x: number, y: number, kind: 'pickup' | 'dropoff', size = 7) {
    ctx.beginPath();
    if (kind === 'pickup') ctx.rect(x - size, y - size, size * 2, size * 2);
    else { ctx.moveTo(x, y + size * 1.3); ctx.lineTo(x - size, y - size * 0.6); ctx.lineTo(x + size, y - size * 0.6); ctx.closePath(); }
    ctx.fill();
    ctx.stroke();
  }

  drawBig(me: CourierState, all: CourierState[], time: number, markers: MarkerSpec[] = [], cases: Case[] = []) {
    const cv = this.big;
    const ctx = cv.getContext('2d')!;
    const W = cv.width;
    const k = W / this.base.width;
    ctx.clearRect(0, 0, W, W);
    ctx.save();
    ctx.scale(k, k);
    ctx.drawImage(this.base, 0, 0);
    this.drawLights(ctx, time, 1.5);
    this.drawJams(ctx, time);
    ctx.font = `bold ${16 / k}px "Noto Sans TC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const z of this.map.zones) {
      const [x, y] = this.toPx(rectCx(z.rect), rectCz(z.rect));
      ctx.lineWidth = 5 / k;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.strokeText(z.name, x, y);
      ctx.fillStyle = '#fff';
      ctx.fillText(z.name, x, y);
    }
    for (const p of this.map.points) {
      const [x, y] = this.toPx(p.x, p.z);
      ctx.fillStyle = p.hub ? '#e07a3f' : '#ffd166';
      ctx.beginPath();
      ctx.arc(x, y, 3 / k, 0, Math.PI * 2);
      ctx.fill();
    }
    if (me.role === 'police') this.drawCases(ctx, cases, time, 2 / k);
    // 拖吊場
    {
      const ty = this.map.towYard;
      const [x, y] = this.toPx(ty.bikeX, ty.bikeZ);
      ctx.font = `bold ${13 / k}px "Noto Sans TC", sans-serif`;
      ctx.lineWidth = 4 / k;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.strokeText('🚚 拖吊場', x, y);
      ctx.fillStyle = '#ffd166';
      ctx.fillText('🚚 拖吊場', x, y);
    }
    for (const m of markers) {
      if (m.key.startsWith('case')) continue;
      const p = m.pos ?? this.map.points[m.pointId];
      const [x, y] = this.toPx(p.x, p.z);
      ctx.fillStyle = m.color;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 / k;
      this.pin(ctx, x, y, m.kind, 7 / k);
    }
    for (const c of all) this.drawCourier(ctx, c, 9 / k, c === me);
    ctx.restore();
  }
}
