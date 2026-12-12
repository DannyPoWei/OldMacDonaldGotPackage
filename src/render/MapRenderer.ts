import { Color3, DynamicTexture, Mesh, MeshBuilder, Scene, StandardMaterial } from './babylon';
import { CONFIG, type ZoneKind } from '../config/config';
import { Rng } from '../core/rng';
import { inset, rectCx, rectCz, rectH, rectW, type Rect } from '../core/math';
import { Surface, type Building, type MapData, type Road } from '../map/MapData';
import { MeshBatcher, hex } from './MeshBatcher';

/** 把 MapData 變成 3D 場景（低多邊形、鮮豔配色的台式小鎮）。 */

const C = {
  grass: hex('#7cc96b'),
  grassDark: hex('#5fae57'),
  asphalt: hex('#4a4d55'),
  sidewalk: hex('#c9a191'),
  curb: hex('#d8d2c8'),
  plaza: hex('#d9cfbf'),
  park: hex('#86d16f'),
  water: hex('#4aa3df'),
  white: hex('#f4f4f0'),
  yellow: hex('#f2c230'),
  red: hex('#e0473c'),
  trunk: hex('#8a5a3b'),
  window: hex('#4f6b85'),
  roofDark: hex('#6d6a73'),
  track: hex('#c8634a'),
};

const ZONE_PLAZA: Partial<Record<ZoneKind, string>> = {
  industrial: '#b7b3aa',
  nightmarket: '#d8c4a8',
  temple: '#dcc7a0',
  market: '#d6c9b2',
};

const PALETTES: Record<string, string[]> = {
  house: ['#f3e3c3', '#f7c9b6', '#cde3f0', '#d5ecd0', '#efe0f5', '#f5edd8', '#e9d3b5'],
  shop: ['#ffd07a', '#ffb5a0', '#a7d8f0', '#c3e8b0', '#f6f0e0', '#e8c6f0'],
  tower: ['#a9c3d9', '#c2cfdc', '#b6d0c8', '#d7d3e8', '#9fb6cc'],
  factory: ['#a7b3bf', '#b8b0a0', '#9cb0a8', '#c6c0b4'],
  stall: ['#f25c54', '#f7b267', '#4ea8de', '#90be6d', '#f9c74f', '#e56b9f'],
};

const SIGN_COLORS = ['#e63946', '#f4a261', '#2a9d8f', '#ffd166', '#118ab2', '#ef476f', '#ffffff', '#06d6a0'];

export class MapRenderer {
  constructor(private scene: Scene, private map: MapData) {}

  build() {
    const b = new MeshBatcher();
    this.buildGround(b);
    this.buildBlocks(b);
    this.buildMarkings(b);
    this.buildBuildings(b);
    this.buildTrees(b);
    this.buildScenery(b);
    this.buildTowYard(b);
    const neon = new MeshBatcher();
    this.buildStreetLife(b, neon);
    b.build('city', this.scene);
    const nm = new StandardMaterial('neonMat', this.scene);
    nm.disableLighting = true;
    nm.emissiveColor = Color3.White();
    neon.build('neon', this.scene, nm);
    this.flushSigns();
    this.buildLandmarkSigns();
    const y = this.map.towYard;
    const cx = (y.rect.x0 + y.rect.x1) / 2;
    this.makeSign('拖吊場', cx, CONFIG.map.blockHeight + 4.2, y.rect.z0 - 0.05, Math.PI);
    this.makeSign('拖吊場', cx, CONFIG.map.blockHeight + 4.2, y.rect.z0 + 0.05, 0);
  }

  /** 拖吊場：黃色地面、矮圍籬（南邊開口）、招牌柱 */
  private buildTowYard(b: MeshBatcher) {
    const r = this.map.towYard.rect;
    const y0 = CONFIG.map.blockHeight;
    b.boxRect(r.x0, r.z0, r.x1, r.z1, y0, 0.03, hex('#cdb98a'));
    // 停車格線
    for (let x = r.x0 + 2; x < r.x1 - 1; x += 3) b.boxRect(x, r.z0 + 6, x + 0.12, r.z1 - 1, y0 + 0.03, 0.01, hex('#fff3b0'));
    const fence = hex('#8d939b');
    const post = (x: number, z: number) => b.box(x, y0 + 0.6, z, 0.12, 1.2, 0.12, fence);
    for (let x = r.x0; x <= r.x1; x += 2) { post(x, r.z1); }
    for (let z = r.z0; z <= r.z1; z += 2) { post(r.x0, z); post(r.x1, z); }
    for (let x = r.x0; x <= r.x0 + 7; x += 2) post(x, r.z0);
    for (let x = r.x1 - 7; x <= r.x1; x += 2) post(x, r.z0);
    b.boxRect(r.x0, r.z1 - 0.05, r.x1, r.z1 + 0.05, y0 + 0.9, 0.12, fence);
    b.boxRect(r.x0 - 0.05, r.z0, r.x0 + 0.05, r.z1, y0 + 0.9, 0.12, fence);
    b.boxRect(r.x1 - 0.05, r.z0, r.x1 + 0.05, r.z1, y0 + 0.9, 0.12, fence);
    const cx = (r.x0 + r.x1) / 2;
    b.box(cx - 2.6, y0 + 2, r.z0, 0.2, 4, 0.2, fence);
    b.box(cx + 2.6, y0 + 2, r.z0, 0.2, 4, 0.2, fence);
  }

  private buildGround(b: MeshBatcher) {
    const g = CONFIG.map.groundHalfSize;
    b.boxRect(-g, -g, g, g, -0.6, 0.57, C.grass);
    const lines = CONFIG.map.mainRoadLines;
    const outer = lines[lines.length - 1] + CONFIG.map.mainRoadWidth / 2;
    const sw = CONFIG.map.sidewalkWidth;
    b.boxRect(-outer, -outer, outer, outer, -0.05, 0.05, C.asphalt);
    const h = CONFIG.map.blockHeight;
    // 外環道路外側的人行道
    b.boxRect(-outer - sw, outer, outer + sw, outer + sw, 0, h, C.sidewalk);
    b.boxRect(-outer - sw, -outer - sw, outer + sw, -outer, 0, h, C.sidewalk);
    b.boxRect(-outer - sw, -outer, -outer, outer, 0, h, C.sidewalk);
    b.boxRect(outer, -outer, outer + sw, outer, 0, h, C.sidewalk);
  }

  private buildBlocks(b: MeshBatcher) {
    const h = CONFIG.map.blockHeight;
    const sw = CONFIG.map.sidewalkWidth;
    for (const blk of this.map.blocks) {
      const r = blk.rect;
      b.boxRect(r.x0, r.z0, r.x1, r.z1, 0, h, C.sidewalk);
      // 路緣石
      const t = 0.25;
      b.boxRect(r.x0, r.z0, r.x1, r.z0 + t, 0, h + 0.01, C.curb);
      b.boxRect(r.x0, r.z1 - t, r.x1, r.z1, 0, h + 0.01, C.curb);
      b.boxRect(r.x0, r.z0, r.x0 + t, r.z1, 0, h + 0.01, C.curb);
      b.boxRect(r.x1 - t, r.z0, r.x1, r.z1, 0, h + 0.01, C.curb);
      const inner = inset(r, sw);
      b.boxRect(inner.x0, inner.z0, inner.x1, inner.z1, h, 0.005, hex(ZONE_PLAZA[blk.zone] ?? '#d9cfbf'));
    }
    for (const p of this.map.parks) b.boxRect(p.x0, p.z0, p.x1, p.z1, h, 0.012, C.park);
    // 學校操場跑道
    for (const sz of this.map.speedZones) {
      const field = this.map.parks.find((p) => p.x0 > sz.rect.x0 && p.x1 < sz.rect.x1 && p.z0 > sz.rect.z0 && p.z1 < sz.rect.z1);
      if (!field) continue;
      const tr = inset(field, 6);
      const w = 2.5;
      b.boxRect(tr.x0, tr.z0, tr.x1, tr.z0 + w, h, 0.02, C.track);
      b.boxRect(tr.x0, tr.z1 - w, tr.x1, tr.z1, h, 0.02, C.track);
      b.boxRect(tr.x0, tr.z0, tr.x0 + w, tr.z1, h, 0.02, C.track);
      b.boxRect(tr.x1 - w, tr.z0, tr.x1, tr.z1, h, 0.02, C.track);
    }
    for (const w of this.map.water) {
      b.boxRect(w.x0, w.z0, w.x1, w.z1, 0, h + 0.03, C.water);
      // 水邊欄杆
      const rail = hex('#e8e8e8');
      b.boxRect(w.x0, w.z0 - 0.1, w.x1, w.z0 + 0.1, h, 1.0, rail);
    }
  }

  private freeIntervals(r: Road): [number, number][] {
    const cw = CONFIG.map.crosswalkWidth;
    const cuts: [number, number][] = [];
    for (const o of this.map.roads) {
      if (o.axis === r.axis || o.from > r.center || o.to < r.center) continue;
      const major = o.kind !== 'minor';
      if (r.kind !== 'minor' && !major) continue;
      if (r.kind === 'minor' && major) continue;
      const pad = o.width / 2 + (major ? cw + 1 : 1);
      cuts.push([o.center - pad, o.center + pad]);
    }
    cuts.sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    let a = r.from + 0.5;
    for (const [c0, c1] of cuts) {
      if (c0 > a) out.push([a, Math.min(c0, r.to - 0.5)]);
      a = Math.max(a, c1);
    }
    if (a < r.to - 0.5) out.push([a, r.to - 0.5]);
    return out;
  }

  private buildMarkings(batch: MeshBatcher) {
    // 道路標線只畫在車道上：中心點落在人行道、街廓上的標線一律不畫
    const map = this.map;
    const onRoad = (x: number, z: number) => {
      const s = map.surfaceAt(x, z);
      return s === Surface.Road || s === Surface.Crosswalk;
    };
    const b = {
      boxRect(x0: number, z0: number, x1: number, z1: number, y0: number, h: number, color: Color3) {
        // 長條標線：沿長邊切成小段，逐段檢查
        const len = Math.max(x1 - x0, z1 - z0);
        const n = Math.max(1, Math.ceil(len / 1.5));
        const alongX = x1 - x0 >= z1 - z0;
        for (let i = 0; i < n; i++) {
          const a0 = i / n, a1 = (i + 1) / n;
          const sx0 = alongX ? x0 + (x1 - x0) * a0 : x0, sx1 = alongX ? x0 + (x1 - x0) * a1 : x1;
          const sz0 = alongX ? z0 : z0 + (z1 - z0) * a0, sz1 = alongX ? z1 : z0 + (z1 - z0) * a1;
          if (onRoad((sx0 + sx1) / 2, (sz0 + sz1) / 2)) batch.boxRect(sx0, sz0, sx1, sz1, y0, h, color);
        }
      },
      box(x: number, y: number, z: number, sx: number, sy: number, sz: number, color: Color3, rotY = 0) {
        if (onRoad(x, z)) batch.box(x, y, z, sx, sy, sz, color, rotY);
      },
    } as unknown as MeshBatcher;
    const y = 0.005;
    const th = 0.02;
    const line = (r: Road, a0: number, a1: number, off: number, w: number, color: Color3) => {
      const c = r.center + off;
      if (r.axis === 'x') b.boxRect(a0, c - w / 2, a1, c + w / 2, y, th, color);
      else b.boxRect(c - w / 2, a0, c + w / 2, a1, y, th, color);
    };
    const dashed = (r: Road, a0: number, a1: number, off: number, w: number, color: Color3, dash: number, gap: number) => {
      for (let a = a0; a < a1; a += dash + gap) line(r, a, Math.min(a + dash, a1), off, w, color);
    };

    for (const r of this.map.roads) {
      const hw = r.width / 2;
      for (const [a0, a1] of this.freeIntervals(r)) {
        if (r.kind === 'minor') {
          if (r.oneWay === 0) dashed(r, a0, a1, 0, 0.15, C.yellow, 3, 3);
          else {
            for (let a = a0 + 8; a < a1 - 6; a += 24) this.arrow(b, r, a, r.oneWay);
          }
          // 白色邊線：路緣石到邊線之間是機車停車區
          const edge = hw - CONFIG.map.parkingDepth;
          line(r, a0, a1, -edge, 0.12, C.white);
          line(r, a0, a1, edge, 0.12, C.white);
        } else {
          line(r, a0, a1, -0.15, 0.12, C.yellow);
          line(r, a0, a1, 0.15, 0.12, C.yellow);
          dashed(r, a0, a1, -hw / 2, 0.12, C.white, 3, 4);
          dashed(r, a0, a1, hw / 2, 0.12, C.white, 3, 4);
        }
      }
    }

    for (const cw of this.map.crosswalks) {
      const r = cw.rect;
      if (cw.axis === 'x') {
        for (let x = r.x0 + 0.4; x < r.x1 - 0.3; x += 1.0) b.boxRect(x, r.z0 + 0.2, x + 0.5, r.z1 - 0.2, y, th, C.white);
      } else {
        for (let z = r.z0 + 0.4; z < r.z1 - 0.3; z += 1.0) b.boxRect(r.x0 + 0.2, z, r.x1 - 0.2, z + 0.5, y, th, C.white);
      }
    }
    for (const s of this.map.stopLines) b.boxRect(s.x0, s.z0, s.x1, s.z1, y, th, C.white);
    for (const s of this.map.redLines) b.boxRect(s.x0, s.z0, s.x1, s.z1, y, th + 0.005, C.red);
    // 機車停車格：短邊對齊白色邊線與路緣，長邊與相鄰格子共用
    const sw = CONFIG.map.parkingSpotWidth;
    for (const row of this.map.parkingRows) {
      const c0 = Math.min(row.curb, row.line), c1 = Math.max(row.curb, row.line);
      for (let a = row.a0; a <= row.a1 + 0.01; a += sw) {
        if (row.axis === 'x') b.boxRect(a - 0.05, c0, a + 0.05, c1, y, th, C.white);
        else b.boxRect(c0, a - 0.05, c1, a + 0.05, y, th, C.white);
      }
    }

    // 機車待轉格（台灣特色）：每個路口右前方的白框
    for (const it of this.map.intersections) {
      const hw = it.halfWidth;
      const boxes: Rect[] = [];
      if (it.arms.s && it.arms.e) boxes.push({ x0: it.x + hw - 3, z0: it.z - hw + 0.8, x1: it.x + hw - 0.6, z1: it.z - hw + 2.6 });
      if (it.arms.n && it.arms.w) boxes.push({ x0: it.x - hw + 0.6, z0: it.z + hw - 2.6, x1: it.x - hw + 3, z1: it.z + hw - 0.8 });
      if (it.arms.w && it.arms.s) boxes.push({ x0: it.x - hw + 0.8, z0: it.z - hw + 0.6, x1: it.x - hw + 2.6, z1: it.z - hw + 3 });
      if (it.arms.e && it.arms.n) boxes.push({ x0: it.x + hw - 2.6, z0: it.z + hw - 3, x1: it.x + hw - 0.8, z1: it.z + hw - 0.6 });
      for (const r of boxes) {
        const t = 0.1;
        b.boxRect(r.x0, r.z0, r.x1, r.z0 + t, y, th, C.white);
        b.boxRect(r.x0, r.z1 - t, r.x1, r.z1, y, th, C.white);
        b.boxRect(r.x0, r.z0, r.x0 + t, r.z1, y, th, C.white);
        b.boxRect(r.x1 - t, r.z0, r.x1, r.z1, y, th, C.white);
      }
    }
  }

  /** 單行道箭頭 */
  private arrow(b: MeshBatcher, r: Road, a: number, dir: 1 | -1) {
    const y = 0.02;
    // 箭頭方向（俯視角度：0 = 朝北）
    const heading = r.axis === 'x' ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : (dir > 0 ? 0 : Math.PI);
    const cx = r.axis === 'x' ? a : r.center;
    const cz = r.axis === 'x' ? r.center : a;
    const fx = Math.sin(heading), fz = Math.cos(heading);
    b.box(cx, y, cz, 0.35, 0.02, 3.2, C.white, heading);
    const tipX = cx + fx * 1.6, tipZ = cz + fz * 1.6;
    for (const s of [-1, 1]) {
      const h2 = heading + s * 2.5;
      b.box(tipX + Math.sin(h2) * 0.55, y, tipZ + Math.cos(h2) * 0.55, 0.35, 0.02, 1.3, C.white, h2);
    }
  }

  private buildBuildings(b: MeshBatcher) {
    const y0 = CONFIG.map.blockHeight;
    const rng = new Rng(CONFIG.map.seed ^ 0x5eed);
    for (const bd of this.map.buildings) {
      switch (bd.kind) {
        case 'warehouse': this.warehouse(b, bd, y0); break;
        case 'police': this.police(b, bd, y0); break;
        case 'temple': this.temple(b, bd, y0); break;
        case 'school': this.school(b, bd, y0); break;
        case 'stall': this.stall(b, bd, y0, rng); break;
        default: this.genericBuilding(b, bd, y0, rng); break;
      }
    }
  }

  private colorFor(bd: Building): Color3 {
    const pal = PALETTES[bd.kind] ?? PALETTES.house;
    return hex(pal[Math.floor(bd.colorSeed * pal.length)]);
  }

  private genericBuilding(b: MeshBatcher, bd: Building, y0: number, rng: Rng) {
    const r = bd.rect;
    const col = this.colorFor(bd);
    b.boxRect(r.x0, r.z0, r.x1, r.z1, y0, bd.height, col);
    // 每層樓的窗戶帶
    const floorH = bd.kind === 'factory' ? 4 : 3;
    const floors = Math.floor(bd.height / floorH);
    const winCol = bd.kind === 'tower' ? hex('#5d7f9e') : C.window;
    for (let f = 0; f < floors; f++) {
      if (bd.kind === 'factory' && f === 0) continue;
      const wy = y0 + f * floorH + floorH * 0.38;
      const e = 0.06;
      b.boxRect(r.x0 + 0.8, r.z0 - e, r.x1 - 0.8, r.z1 + e, wy, floorH * 0.38, winCol);
      b.boxRect(r.x0 - e, r.z0 + 0.8, r.x1 + e, r.z1 - 0.8, wy, floorH * 0.38, winCol);
    }
    // 屋頂
    const roofCol = col.scale(0.82);
    b.boxRect(r.x0 - 0.15, r.z0 - 0.15, r.x1 + 0.15, r.z1 + 0.15, y0 + bd.height, 0.4, roofCol);
    if (rng.chance(0.35)) {
      // 屋頂水塔（台灣特色）
      const tx = r.x0 + 1.5 + rng.next() * Math.max(0.1, rectW(r) - 3);
      const tz = r.z0 + 1.5 + rng.next() * Math.max(0.1, rectH(r) - 3);
      b.cylinder(tx, y0 + bd.height + 1.2, tz, 1.4, 1.6, hex('#d9dde3'), 8);
      b.cylinder(tx, y0 + bd.height + 0.4, tz, 0.15, 0.8, C.roofDark, 4);
    }
    if (bd.kind === 'tower') {
      b.boxRect(rectCx(r) - 2, rectCz(r) - 2, rectCx(r) + 2, rectCz(r) + 2, y0 + bd.height + 0.4, 2.2, roofCol.scale(0.9));
    }

    // 一樓店面：遮雨棚 + 直立招牌
    if (bd.kind === 'shop' || bd.kind === 'house' || bd.kind === 'tower') {
      const awningCol = hex(SIGN_COLORS[Math.floor(rng.next() * SIGN_COLORS.length)]);
      this.facadeAccessory(b, bd, y0, awningCol, rng);
    }
  }

  private facadeAccessory(b: MeshBatcher, bd: Building, y0: number, awningCol: Color3, rng: Rng) {
    const r = bd.rect;
    const out = 1.3;
    const ay = y0 + 2.9;
    // 沿著正面的遮雨棚
    switch (bd.front) {
      case 'n': b.boxRect(r.x0 + 0.3, r.z1, r.x1 - 0.3, r.z1 + out, ay, 0.18, awningCol); break;
      case 's': b.boxRect(r.x0 + 0.3, r.z0 - out, r.x1 - 0.3, r.z0, ay, 0.18, awningCol); break;
      case 'e': b.boxRect(r.x1, r.z0 + 0.3, r.x1 + out, r.z1 - 0.3, ay, 0.18, awningCol); break;
      case 'w': b.boxRect(r.x0 - out, r.z0 + 0.3, r.x0, r.z1 - 0.3, ay, 0.18, awningCol); break;
    }
    if (bd.kind === 'house' && rng.chance(0.5)) return;
    if (bd.height < 7) return;
    // 直立招牌（垂直於立面）
    const signs = rng.int(1, 2);
    for (let i = 0; i < signs; i++) {
      const col = hex(SIGN_COLORS[Math.floor(rng.next() * SIGN_COLORS.length)]);
      const h = Math.min(bd.height - 4, rng.range(3, 6));
      const sy = y0 + 3.6;
      const t = (i + 1) / (signs + 1);
      switch (bd.front) {
        case 'n': { const x = r.x0 + rectW(r) * t; b.boxRect(x - 0.12, r.z1, x + 0.12, r.z1 + 1.1, sy, h, col); break; }
        case 's': { const x = r.x0 + rectW(r) * t; b.boxRect(x - 0.12, r.z0 - 1.1, x + 0.12, r.z0, sy, h, col); break; }
        case 'e': { const z = r.z0 + rectH(r) * t; b.boxRect(r.x1, z - 0.12, r.x1 + 1.1, z + 0.12, sy, h, col); break; }
        case 'w': { const z = r.z0 + rectH(r) * t; b.boxRect(r.x0 - 1.1, z - 0.12, r.x0, z + 0.12, sy, h, col); break; }
      }
    }
  }

  private warehouse(b: MeshBatcher, bd: Building, y0: number) {
    const r = bd.rect;
    b.boxRect(r.x0, r.z0, r.x1, r.z1, y0, bd.height, hex('#e9e2cf'));
    // 弧形屋頂（用三層方塊疊）
    for (let i = 0; i < 3; i++) {
      const s = i * 2.2;
      b.boxRect(r.x0 - 0.3, r.z0 + s - 0.3, r.x1 + 0.3, r.z1 - s + 0.3, y0 + bd.height + i * 0.9, 0.9, hex('#d0583f'));
    }
    // 鐵捲門
    const doors = 4;
    for (let i = 0; i < doors; i++) {
      const cx = r.x0 + (rectW(r) / doors) * (i + 0.5);
      b.boxRect(cx - 3.2, r.z0 - 0.1, cx + 3.2, r.z0, y0, 5, hex('#7d8a96'));
      for (let k = 0; k < 6; k++) b.boxRect(cx - 3.2, r.z0 - 0.15, cx + 3.2, r.z0 - 0.1, y0 + 0.5 + k * 0.8, 0.12, hex('#64707b'));
    }
  }

  private police(b: MeshBatcher, bd: Building, y0: number) {
    const r = bd.rect;
    b.boxRect(r.x0, r.z0, r.x1, r.z1, y0, bd.height, hex('#f2f5f8'));
    b.boxRect(r.x0 - 0.08, r.z0 - 0.08, r.x1 + 0.08, r.z1 + 0.08, y0 + 3.4, 1.0, hex('#1f4e9c'));
    b.boxRect(r.x0 - 0.06, r.z0 - 0.06, r.x1 + 0.06, r.z1 + 0.06, y0 + 6, 1.3, C.window);
    b.boxRect(r.x0 - 0.2, r.z0 - 0.2, r.x1 + 0.2, r.z1 + 0.2, y0 + bd.height, 0.5, hex('#1f4e9c'));
    // 門口紅藍燈
    b.box(rectCx(r) - 3, y0 + 3, r.z0 - 0.3, 0.6, 0.6, 0.3, hex('#e63946'));
    b.box(rectCx(r) + 3, y0 + 3, r.z0 - 0.3, 0.6, 0.6, 0.3, hex('#118ab2'));
  }

  private temple(b: MeshBatcher, bd: Building, y0: number) {
    const r = bd.rect;
    b.boxRect(r.x0 - 1, r.z0 - 1, r.x1 + 1, r.z1 + 1, y0, 0.6, hex('#bfb3a3'));
    b.boxRect(r.x0, r.z0, r.x1, r.z1, y0 + 0.6, 5, hex('#c0392b'));
    // 層層疊起的屋頂
    let y = y0 + 5.6;
    for (let i = 0; i < 3; i++) {
      const e = 2.2 - i * 1.4;
      b.boxRect(r.x0 - e, r.z0 - e, r.x1 + e, r.z1 + e, y, 0.7, hex(i === 2 ? '#e4a33a' : '#f0b44c'));
      y += 0.7;
    }
    b.boxRect(r.x0 + 2, rectCz(r) - 0.3, r.x1 - 2, rectCz(r) + 0.3, y, 0.8, hex('#ffd700'));
    // 屋脊兩端翹起
    b.box(r.x0 + 1.5, y + 1.0, rectCz(r), 0.5, 1.6, 0.5, hex('#2a9d8f'));
    b.box(r.x1 - 1.5, y + 1.0, rectCz(r), 0.5, 1.6, 0.5, hex('#2a9d8f'));
    // 紅燈籠
    for (const dx of [-4, 4]) b.sphere(rectCx(r) + dx, y0 + 4, r.z0 - 0.8, 0.9, 1.1, 0.9, hex('#ff3b30'));
    // 香爐
    b.cylinder(rectCx(r), y0 + 0.8, r.z0 - 8, 1.6, 1.6, hex('#8d6e3f'), 8);
  }

  private school(b: MeshBatcher, bd: Building, y0: number) {
    const r = bd.rect;
    b.boxRect(r.x0, r.z0, r.x1, r.z1, y0, bd.height, hex('#e9c49a'));
    for (let f = 0; f < 4; f++) {
      b.boxRect(r.x0 + 1, r.z0 - 0.08, r.x1 - 1, r.z1 + 0.08, y0 + f * 3 + 1.1, 1.2, C.window);
    }
    b.boxRect(r.x0 - 0.2, r.z0 - 0.2, r.x1 + 0.2, r.z1 + 0.2, y0 + bd.height, 0.5, hex('#c0563f'));
    // 升旗台
    b.cylinder(rectCx(r), y0 + 5, r.z0 - 10, 0.15, 10, hex('#dddddd'), 5);
    b.box(rectCx(r) + 0.7, y0 + 9.3, r.z0 - 10, 1.2, 0.8, 0.05, hex('#e63946'));
  }

  private stall(b: MeshBatcher, bd: Building, y0: number, rng: Rng) {
    const r = bd.rect;
    const col = this.colorFor(bd);
    b.boxRect(r.x0 + 0.2, r.z0 + 0.2, r.x1 - 0.2, r.z1 - 0.2, y0, 1.0, hex('#e7dccb'));
    for (const [x, z] of [[r.x0 + 0.3, r.z0 + 0.3], [r.x1 - 0.3, r.z0 + 0.3], [r.x0 + 0.3, r.z1 - 0.3], [r.x1 - 0.3, r.z1 - 0.3]]) {
      b.box(x, y0 + bd.height / 2, z, 0.12, bd.height, 0.12, C.roofDark);
    }
    b.boxRect(r.x0 - 0.3, r.z0 - 0.3, r.x1 + 0.3, r.z1 + 0.3, y0 + bd.height, 0.25, col);
    if (bd.zone === 'nightmarket' && rng.chance(0.6)) {
      b.sphere(rectCx(r), y0 + bd.height - 0.5, rectCz(r), 0.5, 0.6, 0.5, hex('#ff5a36'));
    }
  }

  private buildTrees(b: MeshBatcher) {
    const y0 = CONFIG.map.blockHeight;
    for (const t of this.map.trees) {
      b.cylinder(t.x, y0 + 1.1 * t.size, t.z, 0.35 * t.size, 2.2 * t.size, C.trunk, 5);
      const green = (Math.abs(t.x * 13 + t.z * 7) % 3) < 1 ? C.grassDark : hex('#4f9a4a');
      b.sphere(t.x, y0 + 3.1 * t.size, t.z, 3.0 * t.size, 2.8 * t.size, 3.0 * t.size, green);
    }
    // 外環道旁的行道樹
    const lines = CONFIG.map.mainRoadLines;
    const edge = lines[lines.length - 1] + CONFIG.map.mainRoadWidth / 2 + CONFIG.map.sidewalkWidth + 2.5;
    for (let a = -edge; a <= edge; a += 14) {
      for (const [x, z] of [[a, edge], [a, -edge], [edge, a], [-edge, a]]) {
        b.cylinder(x, 1.1, z, 0.4, 2.2, C.trunk, 5);
        b.sphere(x, 3.2, z, 3.2, 3, 3.2, C.grassDark);
      }
    }
  }

  /** 地圖外的遠景：山和稻田，讓世界不像飄在空中。 */
  private buildScenery(b: MeshBatcher) {
    const rng = new Rng(77);
    const g = CONFIG.map.groundHalfSize;
    for (let i = 0; i < 40; i++) {
      const ang = (i / 40) * Math.PI * 2 + rng.range(-0.05, 0.05);
      const d = g + rng.range(40, 110);
      const s = rng.range(60, 130);
      b.sphere(Math.sin(ang) * d, 0, Math.cos(ang) * d, s, rng.range(40, 90), s, hex(rng.pick(['#6fb46a', '#5ea35c', '#7fbf74', '#8ccf80'])));
    }
    const field = hex('#a8d977');
    for (let i = 0; i < 12; i++) {
      const ang = rng.range(0, Math.PI * 2);
      const d = rng.range(340, 400);
      const cx = Math.sin(ang) * d, cz = Math.cos(ang) * d;
      b.boxRect(cx - 20, cz - 15, cx + 20, cz + 15, 0, 0.05, field);
    }
  }

  // ---------------------------------------------------------------------------
  // 台灣街景小物（第 6 階段）：便利商店、檳榔攤、小吃攤招牌、電線桿、郵筒
  // 全部只是畫面，不影響碰撞
  // ---------------------------------------------------------------------------
  private signBatches = new Map<string, Mesh[]>();
  private signMats = new Map<string, StandardMaterial>();

  /** 共用材質的招牌：同一種字只做一張貼圖，最後合併成一個網格 */
  private sharedSign(key: string, text: string, bg: string, fg: string, x: number, y: number, z: number, rotY: number, h = 1.2, border = '') {
    let m = this.signMats.get(key);
    const w = 128 * text.length + 64;
    if (!m) {
      const tex = new DynamicTexture(`ssign-${key}`, { width: w, height: 160 }, this.scene, true);
      const ctx = tex.getContext() as CanvasRenderingContext2D;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, 160);
      if (border) { ctx.strokeStyle = border; ctx.lineWidth = 12; ctx.strokeRect(6, 6, w - 12, 148); }
      ctx.font = 'bold 108px "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
      ctx.fillStyle = fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, w / 2, 86);
      tex.update();
      m = new StandardMaterial(`ssignMat-${key}`, this.scene);
      m.diffuseTexture = tex;
      m.emissiveColor = new Color3(0.55, 0.55, 0.55);
      m.specularColor = Color3.Black();
      this.signMats.set(key, m);
    }
    const plane = MeshBuilder.CreatePlane(`ssp-${key}`, { width: (w / 160) * h, height: h }, this.scene);
    plane.position.set(x, y, z);
    plane.rotation.y = rotY;
    const list = this.signBatches.get(key) ?? [];
    list.push(plane);
    this.signBatches.set(key, list);
  }

  private flushSigns() {
    for (const [key, list] of this.signBatches) {
      const merged = Mesh.MergeMeshes(list, true, true);
      if (!merged) continue;
      merged.material = this.signMats.get(key)!;
      merged.isPickable = false;
      merged.freezeWorldMatrix();
    }
    this.signBatches.clear();
  }

  /** 立面正面：回傳沿立面的方向、朝外的法線、立面上的點 */
  private facade(bd: Building) {
    const r = bd.rect;
    switch (bd.front) {
      case 'n': return { len: rectW(r), at: (t: number, out: number) => ({ x: r.x0 + rectW(r) * t, z: r.z1 + out }), rot: 0 };
      case 's': return { len: rectW(r), at: (t: number, out: number) => ({ x: r.x1 - rectW(r) * t, z: r.z0 - out }), rot: Math.PI };
      case 'e': return { len: rectH(r), at: (t: number, out: number) => ({ x: r.x1 + out, z: r.z1 - rectH(r) * t }), rot: Math.PI / 2 };
      default: return { len: rectH(r), at: (t: number, out: number) => ({ x: r.x0 - out, z: r.z0 + rectH(r) * t }), rot: -Math.PI / 2 };
    }
  }

  /** 沿立面畫一條方塊帶（t0..t1、離牆 out、厚 depth） */
  private facadeBand(b: MeshBatcher, bd: Building, t0: number, t1: number, y0: number, h: number, out: number, depth: number, col: Color3) {
    const f = this.facade(bd);
    const a = f.at(t0, out), c = f.at(t1, out + depth);
    b.boxRect(Math.min(a.x, c.x), Math.min(a.z, c.z), Math.max(a.x, c.x), Math.max(a.z, c.z), y0, h, col);
  }

  private buildStreetLife(b: MeshBatcher, neon: MeshBatcher) {
    const y0 = CONFIG.map.blockHeight;
    const rng = new Rng(CONFIG.map.seed ^ 0x7a1);
    const SNACKS = ['雞排', '珍奶', '滷味', '蚵仔煎', '臭豆腐', '剉冰', '鹽酥雞', '水煎包'];
    let stores = 0;
    for (const bd of this.map.buildings) {
      const f = this.facade(bd);
      // 便利商店（原創品牌「好鄰居」）：白色店面、大片亮玻璃、藍綠＋黃條紋
      if ((bd.kind === 'shop' || bd.kind === 'tower') && f.len >= 9 && rng.chance(bd.zone === 'center' ? 0.22 : 0.14)) {
        stores++;
        this.facadeBand(b, bd, 0.05, 0.95, y0, 3.4, 0, 0.12, hex('#f7f7f2'));
        this.facadeBand(neon, bd, 0.12, 0.88, y0 + 0.3, 2.0, 0.12, 0.03, hex('#d8f3ff'));
        this.facadeBand(b, bd, 0.05, 0.95, y0 + 2.55, 0.22, 0.14, 0.06, hex('#14a8a0'));
        this.facadeBand(b, bd, 0.05, 0.95, y0 + 2.77, 0.16, 0.14, 0.06, hex('#ffcf33'));
        const p = f.at(0.5, 0.24);
        this.sharedSign('cvs', '好鄰居', '#14a8a0', '#ffffff', p.x, y0 + 3.15, p.z, f.rot + Math.PI, 0.7);
        continue;
      }
      // 檳榔攤：一樓小玻璃櫃 + 粉紅、綠色霓虹燈管
      if ((bd.kind === 'house' || bd.kind === 'shop') && f.len >= 6 && bd.zone !== 'center' && rng.chance(0.1)) {
        const t0 = 0.1, t1 = Math.min(0.9, t0 + 3.2 / f.len);
        this.facadeBand(b, bd, t0, t1, y0, 1.1, 0, 1.0, hex('#8a6a4a'));
        this.facadeBand(neon, bd, t0, t1, y0 + 1.1, 1.0, 0.2, 0.8, hex('#bfe9ff'));
        this.facadeBand(neon, bd, t0, t1, y0 + 2.15, 0.08, 0, 1.05, hex('#ff3fa4'));
        this.facadeBand(neon, bd, t0, t1, y0 + 2.3, 0.08, 0, 1.05, hex('#3dff7a'));
        const p = f.at((t0 + t1) / 2, 1.07);
        this.sharedSign('betel', '檳榔', '#ff3fa4', '#fff36b', p.x, y0 + 2.75, p.z, f.rot + Math.PI, 0.6);
      }
    }
    void stores;
    // 小吃攤：攤位上方紅白遮陽傘 + 品項招牌
    for (const bd of this.map.buildings) {
      if (bd.kind !== 'stall') continue;
      const r = bd.rect;
      const cx = rectCx(r), cz = rectCz(r);
      const top = y0 + bd.height + 0.25;
      if (rng.chance(0.5)) {
        b.cylinder(cx, top + 0.6, cz, 0.08, 1.2, hex('#dddddd'), 5);
        b.cone(cx, top + 1.45, cz, Math.min(rectW(r), rectH(r)) + 1.2, 0.7, hex(rng.pick(['#e63946', '#ffffff', '#2a9d8f', '#f4a261'])), 8);
      }
      const name = SNACKS[Math.floor(rng.next() * SNACKS.length)];
      const f = this.facade(bd);
      const p = f.at(0.5, 0.35);
      this.sharedSign(`snack-${name}`, name, '#fff3c4', '#c0392b', p.x, y0 + bd.height - 0.35, p.z, f.rot + Math.PI, 0.55, '#c0392b');
      // 夜市燈泡串
      if (bd.zone === 'nightmarket') for (let i = 0; i < 4; i++) {
        const q = f.at(0.15 + i * 0.23, 0.6);
        neon.sphere(q.x, y0 + bd.height - 0.05, q.z, 0.16, 0.16, 0.16, hex(i % 2 ? '#ffd23f' : '#ff7a59'));
      }
    }
    // 電線桿（住宅、市場、廟口、學校區）與郵筒
    const pole = hex('#9a9a92'), wire = hex('#2b2b2b');
    for (const blk of this.map.blocks) {
      if (blk.zone === 'center' || blk.zone === 'industrial' || blk.special) continue;
      const r = blk.rect;
      const inset0 = 0.55;
      const sides: [number, number, number, number][] = [
        [r.x0 + 4, r.z0 + inset0, r.x1 - 4, r.z0 + inset0],
        [r.x0 + 4, r.z1 - inset0, r.x1 - 4, r.z1 - inset0],
      ];
      for (const [ax, az, bx, bz] of sides) {
        const len = Math.hypot(bx - ax, bz - az);
        const n = Math.max(1, Math.round(len / 26));
        let prev: { x: number; z: number } | null = null;
        for (let i = 0; i <= n; i++) {
          const x = ax + ((bx - ax) * i) / n, z = az + ((bz - az) * i) / n;
          b.cylinder(x, y0 + 3.8, z, 0.24, 7.6, pole, 6);
          b.box(x, y0 + 7.0, z, 1.4, 0.12, 0.12, pole);
          if (rng.chance(0.3)) b.cylinder(x + 0.35, y0 + 6.3, z, 0.4, 0.6, hex('#6f7a6a'), 6); // 變壓器
          if (prev) {
            for (const dy of [6.95, 7.15]) b.boxRect(prev.x, z - 0.02, x, z + 0.02, y0 + dy - 0.01, 0.02, wire);
          }
          prev = { x, z };
        }
      }
      // 郵筒：紅色（限時）+ 綠色（普通），每個街廓一組
      if (rng.chance(0.5)) {
        const x = r.x0 + 6 + rng.next() * Math.max(1, rectW(r) - 12), z = r.z0 + 0.9;
        b.boxRect(x - 0.25, z - 0.2, x + 0.25, z + 0.2, y0, 1.0, hex('#d62828'));
        b.boxRect(x + 0.35, z - 0.2, x + 0.85, z + 0.2, y0, 1.0, hex('#2a9d4a'));
        b.box(x, y0 + 1.05, z, 0.56, 0.12, 0.46, hex('#b51f1f'));
        b.box(x + 0.6, y0 + 1.05, z, 0.56, 0.12, 0.46, hex('#1f7a39'));
      }
    }
  }

  private buildLandmarkSigns() {
    for (const lm of this.map.landmarks) {
      const bd = this.map.buildings.find((b) => Math.abs(rectCx(b.rect) - lm.x) < 0.1 && Math.abs(b.rect.z0 - lm.z) < 0.1);
      const height = bd ? Math.min(bd.height - 1.2, 7) : 4;
      this.makeSign(lm.name, lm.x, height + CONFIG.map.blockHeight, lm.z - 0.4, lm.heading - Math.PI);
    }
  }

  makeSign(text: string, x: number, y: number, z: number, rotY: number): Mesh {
    const scene = this.scene;
    const w = 128 * text.length + 64;
    const tex = new DynamicTexture(`sign-${text}`, { width: w, height: 160 }, scene, true);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = '#b3261e';
    ctx.fillRect(0, 0, w, 160);
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, w - 10, 150);
    ctx.font = 'bold 110px "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
    ctx.fillStyle = '#fff6d5';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, 86);
    tex.update();
    const mat = new StandardMaterial(`signMat-${text}`, scene);
    mat.diffuseTexture = tex;
    mat.emissiveColor = new Color3(0.45, 0.45, 0.45);
    mat.specularColor = Color3.Black();
    const pw = (w / 160) * 1.6;
    const plane = MeshBuilder.CreatePlane(`signPlane-${text}`, { width: pw, height: 1.6 }, scene);
    plane.material = mat;
    plane.position.set(x, y, z);
    plane.rotation.y = rotY;
    plane.isPickable = false;
    plane.freezeWorldMatrix();
    return plane;
  }
}
