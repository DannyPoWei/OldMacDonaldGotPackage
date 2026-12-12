import { CONFIG, type ZoneKind } from '../config/config';
import { Rng } from '../core/rng';
import { type Rect, rect, inset, rectW, rectH, rectCx, rectCz } from '../core/math';

/**
 * 地圖的「純資料」：道路、路口、區塊、建築、障礙物、路面種類。
 * 不碰任何 3D 引擎，房主與房客（或之後的伺服器）都能用同一個種子產生一模一樣的地圖。
 */

export type RoadKind = 'ring' | 'main' | 'minor';

export interface Road {
  id: number;
  kind: RoadKind;
  /** 'x'：東西向（沿 x 延伸）；'z'：南北向（沿 z 延伸） */
  axis: 'x' | 'z';
  /** 道路中心線在另一軸上的座標 */
  center: number;
  from: number;
  to: number;
  width: number;
  speedLimitKmh: number;
  /** 0 = 雙向；1 = 只能往座標增加方向；-1 = 只能往座標減少方向 */
  oneWay: 0 | 1 | -1;
}

export interface Intersection {
  id: number;
  x: number;
  z: number;
  /** 路口有哪些方向的道路（環道角落只有兩個方向） */
  arms: { n: boolean; s: boolean; e: boolean; w: boolean };
  /** 紅綠燈週期的時間偏移（秒） */
  offsetSec: number;
  halfWidth: number;
}

export interface Zone {
  id: number;
  kind: ZoneKind;
  name: string;
  rect: Rect;
  col: number;
  row: number;
}

export type BuildingKind =
  | 'house' | 'shop' | 'tower' | 'factory' | 'stall' | 'warehouse' | 'police'
  | 'temple' | 'school' | 'marketHall';

export interface Building {
  rect: Rect;
  height: number;
  kind: BuildingKind;
  zone: ZoneKind;
  /** 面向道路的那一側：用來放招牌 */
  front: 'n' | 's' | 'e' | 'w';
  colorSeed: number;
}

export interface Tree { x: number; z: number; size: number }

export interface SpeedZone { rect: Rect; limitKmh: number; name: string }

export interface ParkingSpot { rect: Rect; axis: 'x' | 'z' }

/** 一排相連的機車停車格（畫面用） */
export interface ParkingRow {
  roadId: number;
  axis: 'x' | 'z';
  side: -1 | 1;
  a0: number;
  a1: number;
  /** 路緣石位置（橫跨道路方向的座標） */
  curb: number;
  /** 白色邊線位置 */
  line: number;
}

/** 取貨／送貨點（固定在人行道上，靠近路邊，騎車停在路邊就搆得到） */
export interface DeliveryPoint {
  id: number;
  name: string;
  zone: ZoneKind;
  x: number;
  z: number;
  /** 王老先生倉庫：主要出貨點 */
  hub: boolean;
}

export interface Landmark { name: string; x: number; z: number; heading: number }

/** 路面種類（用於之後的違規判定，例如騎上人行道）。 */
export enum Surface {
  Grass = 0,
  Road = 1,
  Sidewalk = 2,
  Crosswalk = 3,
  Plaza = 4,
  Park = 5,
  Water = 6,
  Building = 7,
}

export const ZONE_NAMES: Record<ZoneKind, string> = {
  industrial: '工業區',
  river: '河濱',
  residential: '住宅區',
  market: '傳統市場',
  center: '王老先生倉庫',
  school: '學校',
  nightmarket: '夜市',
  temple: '廟口',
  park: '公園',
};

export class MapData {
  readonly half = CONFIG.map.halfSize;
  readonly roads: Road[] = [];
  readonly intersections: Intersection[] = [];
  readonly zones: Zone[] = [];
  /** 抬高的街廓（含人行道），每區被次要道路切成 4 塊 */
  readonly blocks: { rect: Rect; zone: ZoneKind; special: string | null }[] = [];
  readonly buildings: Building[] = [];
  readonly trees: Tree[] = [];
  readonly water: Rect[] = [];
  readonly parks: Rect[] = [];
  readonly crosswalks: { rect: Rect; axis: 'x' | 'z' }[] = [];
  readonly stopLines: Rect[] = [];
  readonly redLines: Rect[] = [];
  readonly parking: ParkingSpot[] = [];
  readonly parkingRows: ParkingRow[] = [];
  readonly speedZones: SpeedZone[] = [];
  readonly landmarks: Landmark[] = [];
  readonly points: DeliveryPoint[] = [];
  /** 不能穿過的東西（建築、水、地圖邊界、樹幹） */
  readonly obstacles: Rect[] = [];

  warehouseSpawn = { x: 0, z: 0, heading: 0 };
  /** 拖吊場：地圖西北角（工業區）的空地，被拖走的機車放這裡 */
  towYard = { rect: rect(0, 0, 0, 0), bikeX: 0, bikeZ: 0, bikeHeading: 0 };
  policeSpawn = { x: 0, z: 0, heading: 0 };

  // 路面網格（1 公尺一格）
  readonly gridRes = 1;
  readonly gridHalf: number;
  readonly gridSize: number;
  readonly surface: Uint8Array;

  // 障礙物空間索引
  private obstacleCell = 16;
  private obstacleGrid = new Map<number, number[]>();

  constructor(seed = CONFIG.map.seed) {
    const rng = new Rng(seed);
    this.gridHalf = CONFIG.map.halfSize + 20;
    this.gridSize = Math.ceil((this.gridHalf * 2) / this.gridRes);
    this.surface = new Uint8Array(this.gridSize * this.gridSize);

    this.buildRoadNetwork(rng);
    this.buildZones(rng);
    this.buildTowYard();
    this.buildRoadDetails();
    this.buildDeliveryPoints(rng);
    this.buildBoundary();
    this.rasterize();
    this.buildLightPoles();
    this.indexObstacles();
  }

  // ---------------------------------------------------------------------------
  // 道路網：外環 + 主要道路 + 次要道路
  // ---------------------------------------------------------------------------
  private buildRoadNetwork(rng: Rng) {
    const m = CONFIG.map;
    const lines = m.mainRoadLines;
    const hw = m.mainRoadWidth / 2;
    const first = lines[0];
    const last = lines[lines.length - 1];
    let id = 0;

    for (let i = 0; i < lines.length; i++) {
      const isRing = i === 0 || i === lines.length - 1;
      const kind: RoadKind = isRing ? 'ring' : 'main';
      const limit = isRing ? m.speedLimitKmh.ring : m.speedLimitKmh.main;
      for (const axis of ['x', 'z'] as const) {
        this.roads.push({
          id: id++, kind, axis, center: lines[i],
          from: first - hw, to: last + hw,
          width: m.mainRoadWidth, speedLimitKmh: limit, oneWay: 0,
        });
      }
    }

    // 16 個紅綠燈路口
    let iid = 0;
    for (let xi = 0; xi < lines.length; xi++) {
      for (let zi = 0; zi < lines.length; zi++) {
        this.intersections.push({
          id: iid,
          x: lines[xi],
          z: lines[zi],
          arms: {
            n: zi < lines.length - 1,
            s: zi > 0,
            e: xi < lines.length - 1,
            w: xi > 0,
          },
          offsetSec: ((xi + zi) % 4) * CONFIG.trafficLight.offsetStepSec + (iid % 2) * 1.5,
          halfWidth: hw,
        });
        iid++;
      }
    }

    // 3 × 3 區，每區兩條次要道路（一條東西向、一條南北向）
    const [fMin, fMax] = m.minorRoadFractionRange;
    const mhw = m.minorRoadWidth / 2;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        // row 0 = 北邊（z 最大）
        const zi = 2 - row;
        const zr = rect(lines[col] + hw, lines[zi] + hw, lines[col + 1] - hw, lines[zi + 1] - hw);
        const kind = m.zones[row][col];
        const zone: Zone = { id: this.zones.length, kind, name: ZONE_NAMES[kind], rect: zr, col, row };
        this.zones.push(zone);

        const fx = rng.range(fMin, fMax);
        const fz = rng.range(fMin, fMax);
        const vx = Math.round(zr.x0 + rectW(zr) * fx);
        const hz = Math.round(zr.z0 + rectH(zr) * fz);
        const limit = kind === 'school' ? m.speedLimitKmh.school : m.speedLimitKmh.minor;
        const oneWayV: 0 | 1 | -1 = rng.chance(m.oneWayChance) ? (rng.chance(0.5) ? 1 : -1) : 0;
        const oneWayH: 0 | 1 | -1 = rng.chance(m.oneWayChance) ? (rng.chance(0.5) ? 1 : -1) : 0;
        this.roads.push({
          id: id++, kind: 'minor', axis: 'z', center: vx, from: zr.z0, to: zr.z1,
          width: m.minorRoadWidth, speedLimitKmh: limit, oneWay: oneWayV,
        });
        this.roads.push({
          id: id++, kind: 'minor', axis: 'x', center: hz, from: zr.x0, to: zr.x1,
          width: m.minorRoadWidth, speedLimitKmh: limit, oneWay: oneWayH,
        });

        // 被次要道路切成的 4 個街廓
        const subs = [
          rect(zr.x0, zr.z0, vx - mhw, hz - mhw), // 西南
          rect(vx + mhw, zr.z0, zr.x1, hz - mhw), // 東南
          rect(zr.x0, hz + mhw, vx - mhw, zr.z1), // 西北
          rect(vx + mhw, hz + mhw, zr.x1, zr.z1), // 東北
        ];
        const specials = this.pickSpecials(kind, rng);
        subs.forEach((r, k) => this.blocks.push({ rect: r, zone: kind, special: specials[k] }));
      }
    }
  }

  /** 每區 4 個街廓中，哪些放地標（倉庫、學校、廟…），其他放一般建築。 */
  private pickSpecials(kind: ZoneKind, rng: Rng): (string | null)[] {
    const s: (string | null)[] = [null, null, null, null];
    const k = rng.int(0, 3);
    switch (kind) {
      case 'center': s[1] = 'warehouse'; break;
      case 'park': s[0] = 'park'; s[1] = 'park'; s[2] = 'police'; s[3] = 'park'; break;
      case 'river': s[2] = 'river'; s[3] = 'river'; break;
      case 'school': s[k] = 'school'; break;
      case 'temple': s[k] = 'temple'; break;
      case 'market': s[k] = 'marketHall'; break;
      case 'nightmarket': s[k] = 'nightStalls'; s[(k + 2) % 4] = 'nightStalls'; break;
    }
    return s;
  }

  // ---------------------------------------------------------------------------
  // 每個街廓裡的內容
  // ---------------------------------------------------------------------------
  private buildZones(rng: Rng) {
    const sw = CONFIG.map.sidewalkWidth;
    for (const b of this.blocks) {
      const inner = inset(b.rect, sw + 0.5);
      switch (b.special) {
        case 'warehouse': this.buildWarehouse(inner, rng); break;
        case 'police': this.buildPolice(inner, rng); break;
        case 'park': this.buildPark(inner, rng); break;
        case 'river': this.buildRiver(inner, rng); break;
        case 'school': this.buildSchool(b.rect, inner, rng); break;
        case 'temple': this.buildTemple(inner, rng); break;
        case 'marketHall': this.buildMarketHall(inner, rng); break;
        case 'nightStalls': this.buildStalls(inner, rng, b.zone); break;
        default: this.buildPerimeter(inner, b.zone, rng); break;
      }
    }
  }

  /** 在最西北角的街廓清出一塊空地當拖吊場（把壓到的建築、樹拿掉） */
  private buildTowYard() {
    let blk = this.blocks[0];
    for (const b of this.blocks) if (b.rect.z1 - b.rect.x0 > blk.rect.z1 - blk.rect.x0) blk = b;
    const sw = CONFIG.map.sidewalkWidth;
    const x0 = blk.rect.x0 + sw, z1 = blk.rect.z1 - sw;
    const r = rect(x0, z1 - 16, x0 + 22, z1);
    this.towYard = { rect: r, bikeX: x0 + 11, bikeZ: z1 - 8, bikeHeading: 0 };
    const overlap = (o: Rect) => o.x0 < r.x1 + 1 && o.x1 > r.x0 - 1 && o.z0 < r.z1 + 1 && o.z1 > r.z0 - 1;
    const removed = this.buildings.filter((b) => overlap(b.rect));
    for (let i = this.buildings.length - 1; i >= 0; i--) if (overlap(this.buildings[i].rect)) this.buildings.splice(i, 1);
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i];
      if (overlap(o) && (removed.some((b) => b.rect === o) || o.x1 - o.x0 < 1)) this.obstacles.splice(i, 1);
    }
    for (let i = this.trees.length - 1; i >= 0; i--) {
      const t = this.trees[i];
      if (t.x > r.x0 - 1 && t.x < r.x1 + 1 && t.z > r.z0 - 1 && t.z < r.z1 + 1) this.trees.splice(i, 1);
    }
  }

  private addBuilding(r: Rect, height: number, kind: BuildingKind, zone: ZoneKind, front: Building['front'], rng: Rng) {
    this.buildings.push({ rect: r, height, kind, zone, front, colorSeed: rng.next() });
    this.obstacles.push(r);
  }

  /** 紅綠燈桿當成障礙物（位置與 TrafficLightView 一致）。 */
  private buildLightPoles() {
    const r = 0.2;
    for (const it of this.intersections) {
      const hw = it.halfWidth + 0.9;
      const spots: [number, number][] = [];
      if (it.arms.s) spots.push([it.x + hw, it.z + hw]);
      if (it.arms.n) spots.push([it.x - hw, it.z - hw]);
      if (it.arms.w) spots.push([it.x + hw, it.z - hw]);
      if (it.arms.e) spots.push([it.x - hw, it.z + hw]);
      for (const [x, z] of spots) this.obstacles.push(rect(x - r, z - r, x + r, z + r));
    }
  }

  private addTree(x: number, z: number, rng: Rng) {
    const size = rng.range(0.8, 1.3);
    this.trees.push({ x, z, size });
    this.obstacles.push(rect(x - 0.35, z - 0.35, x + 0.35, z + 0.35));
  }

  /** 沿街廓四邊蓋一排建築，中間留空地（之後可當停車場或捷徑）。 */
  private buildPerimeter(inner: Rect, zone: ZoneKind, rng: Rng) {
    const p = PERIMETER_STYLE[zone] ?? PERIMETER_STYLE.residential!;
    const maxDepth = p.depth[1];
    const placeRow = (from: number, to: number, place: (a: number, b: number, d: number) => void) => {
      let a = from;
      while (a < to - 4) {
        if (rng.chance(0.14)) { a += rng.range(2.5, 4); continue; } // 巷子
        let w = rng.range(p.width[0], p.width[1]);
        if (to - (a + w) < p.width[0]) w = to - a;
        const d = rng.range(p.depth[0], p.depth[1]);
        place(a, a + w, d);
        a += w + rng.range(0, 0.6);
      }
    };
    const h = () => rng.range(p.height[0], p.height[1]);
    const kind = (): BuildingKind => (p.kinds.length ? rng.pick(p.kinds) : 'house');

    placeRow(inner.x0, inner.x1, (a, b, d) =>
      this.addBuilding(rect(a, inner.z1 - d, b, inner.z1), h(), kind(), zone, 'n', rng));
    placeRow(inner.x0, inner.x1, (a, b, d) =>
      this.addBuilding(rect(a, inner.z0, b, inner.z0 + d), h(), kind(), zone, 's', rng));
    placeRow(inner.z0 + maxDepth + 1, inner.z1 - maxDepth - 1, (a, b, d) =>
      this.addBuilding(rect(inner.x0, a, inner.x0 + d, b), h(), kind(), zone, 'w', rng));
    placeRow(inner.z0 + maxDepth + 1, inner.z1 - maxDepth - 1, (a, b, d) =>
      this.addBuilding(rect(inner.x1 - d, a, inner.x1, b), h(), kind(), zone, 'e', rng));

    // 中庭種幾棵樹
    const court = inset(inner, maxDepth + 4);
    if (rectW(court) > 6 && rectH(court) > 6) {
      const n = rng.int(1, 4);
      for (let i = 0; i < n; i++) {
        this.addTree(rng.range(court.x0, court.x1), rng.range(court.z0, court.z1), rng);
      }
    }
  }

  private buildWarehouse(inner: Rect, rng: Rng) {
    const cx = rectCx(inner);
    const w = rect(cx - 22, inner.z1 - 30, cx + 22, inner.z1 - 2);
    this.addBuilding(w, 11, 'warehouse', 'center', 's', rng);
    // 倉庫前是裝卸廣場，玩家從這裡出發
    this.warehouseSpawn = { x: cx, z: w.z0 - 10, heading: Math.PI };
    this.landmarks.push({ name: '王老先生倉庫', x: cx, z: w.z0, heading: Math.PI });
    // 兩側小辦公室
    this.addBuilding(rect(inner.x0, inner.z0, inner.x0 + 14, inner.z0 + 18), 8, 'shop', 'center', 's', rng);
    this.addBuilding(rect(inner.x1 - 14, inner.z0, inner.x1, inner.z0 + 18), 8, 'shop', 'center', 's', rng);
  }

  private buildPolice(inner: Rect, rng: Rng) {
    const cx = rectCx(inner);
    const p = rect(cx - 14, inner.z1 - 22, cx + 14, inner.z1 - 2);
    this.addBuilding(p, 10, 'police', 'park', 's', rng);
    this.policeSpawn = { x: cx, z: p.z0 - 8, heading: Math.PI };
    this.landmarks.push({ name: '警察局', x: cx, z: p.z0, heading: Math.PI });
    for (let i = 0; i < 6; i++) this.addTree(inner.x0 + 4 + i * 2.8, inner.z0 + 4, rng);
  }

  private buildPark(inner: Rect, rng: Rng) {
    this.parks.push(inner);
    // 小池塘
    if (rng.chance(0.5)) {
      const cx = rectCx(inner) + rng.range(-10, 10);
      const cz = rectCz(inner) + rng.range(-10, 10);
      const pond = rect(cx - 9, cz - 6, cx + 9, cz + 6);
      this.water.push(pond);
      this.obstacles.push(pond);
    }
    for (let i = 0; i < 26; i++) {
      const x = rng.range(inner.x0 + 2, inner.x1 - 2);
      const z = rng.range(inner.z0 + 2, inner.z1 - 2);
      if (this.water.some((w) => x > w.x0 - 2 && x < w.x1 + 2 && z > w.z0 - 2 && z < w.z1 + 2)) continue;
      this.addTree(x, z, rng);
    }
  }

  private buildRiver(inner: Rect, rng: Rng) {
    // 河道在街廓北側，南側是河濱步道
    const river = rect(inner.x0 - 3.5, inner.z1 - 34, inner.x1 + 3.5, inner.z1);
    this.water.push(river);
    this.obstacles.push(river);
    const bank = rect(inner.x0, inner.z0, inner.x1, river.z0);
    this.parks.push(bank);
    for (let x = bank.x0 + 3; x < bank.x1 - 2; x += rng.range(6, 10)) this.addTree(x, river.z0 - 2, rng);
  }

  private buildSchool(block: Rect, inner: Rect, rng: Rng) {
    const s = rect(inner.x0, inner.z1 - 16, inner.x1, inner.z1);
    this.addBuilding(s, 12, 'school', 'school', 's', rng);
    // 操場
    this.parks.push(rect(inner.x0 + 4, inner.z0 + 4, inner.x1 - 4, s.z0 - 4));
    this.landmarks.push({ name: '學校', x: rectCx(s), z: s.z0, heading: Math.PI });
    // 學校周邊限速 30
    this.speedZones.push({ rect: inset(block, -12), limitKmh: CONFIG.map.speedLimitKmh.school, name: '學校' });
  }

  private buildTemple(inner: Rect, rng: Rng) {
    const cx = rectCx(inner);
    const t = rect(cx - 13, inner.z1 - 24, cx + 13, inner.z1 - 4);
    this.addBuilding(t, 9, 'temple', 'temple', 's', rng);
    this.landmarks.push({ name: '福德宮', x: cx, z: t.z0, heading: Math.PI });
    // 廟前大廣場（路人多），兩側攤販
    for (let i = 0; i < 4; i++) {
      this.addBuilding(rect(inner.x0 + 2, inner.z0 + 4 + i * 9, inner.x0 + 7, inner.z0 + 10 + i * 9), 3, 'stall', 'temple', 'e', rng);
      this.addBuilding(rect(inner.x1 - 7, inner.z0 + 4 + i * 9, inner.x1 - 2, inner.z0 + 10 + i * 9), 3, 'stall', 'temple', 'w', rng);
    }
  }

  private buildMarketHall(inner: Rect, rng: Rng) {
    // 市場：一排排攤位，中間是窄走道（之後只能步行通過）
    const rows = Math.floor((rectH(inner) - 4) / 9);
    for (let r = 0; r < rows; r++) {
      const z0 = inner.z0 + 2 + r * 9;
      let x = inner.x0 + 2;
      while (x < inner.x1 - 8) {
        const w = rng.range(5, 9);
        this.addBuilding(rect(x, z0, Math.min(x + w, inner.x1 - 2), z0 + 5.5), rng.range(3, 4.5), 'stall', 'market', 'n', rng);
        x += w + (rng.chance(0.25) ? 2.2 : 0.3);
      }
    }
    this.landmarks.push({ name: '傳統市場', x: rectCx(inner), z: inner.z0, heading: Math.PI });
  }

  private buildStalls(inner: Rect, rng: Rng, zone: ZoneKind) {
    const cols = Math.floor((rectW(inner) - 4) / 10);
    for (let c = 0; c < cols; c++) {
      const x0 = inner.x0 + 2 + c * 10;
      for (let z = inner.z0 + 2; z < inner.z1 - 5; z += rng.range(4.5, 6.5)) {
        if (rng.chance(0.15)) continue;
        this.addBuilding(rect(x0, z, x0 + 4, z + 3.8), rng.range(2.8, 3.6), 'stall', zone, 'e', rng);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 斑馬線、停止線、紅線、停車格
  // ---------------------------------------------------------------------------
  private buildRoadDetails() {
    const m = CONFIG.map;
    const cw = m.crosswalkWidth;
    for (const it of this.intersections) {
      const hw = it.halfWidth;
      const a = it.arms;
      if (a.n) {
        this.crosswalks.push({ rect: rect(it.x - hw, it.z + hw, it.x + hw, it.z + hw + cw), axis: 'x' });
        // 南下車流（在西半邊）的停止線
        this.stopLines.push(rect(it.x - hw, it.z + hw + cw + 0.3, it.x, it.z + hw + cw + 0.7));
      }
      if (a.s) {
        this.crosswalks.push({ rect: rect(it.x - hw, it.z - hw - cw, it.x + hw, it.z - hw), axis: 'x' });
        this.stopLines.push(rect(it.x, it.z - hw - cw - 0.7, it.x + hw, it.z - hw - cw - 0.3));
      }
      if (a.e) {
        this.crosswalks.push({ rect: rect(it.x + hw, it.z - hw, it.x + hw + cw, it.z + hw), axis: 'z' });
        this.stopLines.push(rect(it.x + hw + cw + 0.3, it.z, it.x + hw + cw + 0.7, it.z + hw));
      }
      if (a.w) {
        this.crosswalks.push({ rect: rect(it.x - hw - cw, it.z - hw, it.x - hw, it.z + hw), axis: 'z' });
        this.stopLines.push(rect(it.x - hw - cw - 0.7, it.z - hw, it.x - hw - cw - 0.3, it.z));
      }

      // 路口附近的紅線（禁止停車）
      const L = m.redLineLengthFromIntersection;
      const s = hw + cw;
      const t = 0.35;
      if (a.n) {
        this.redLines.push(rect(it.x - hw, it.z + s, it.x - hw + t, it.z + s + L));
        this.redLines.push(rect(it.x + hw - t, it.z + s, it.x + hw, it.z + s + L));
      }
      if (a.s) {
        this.redLines.push(rect(it.x - hw, it.z - s - L, it.x - hw + t, it.z - s));
        this.redLines.push(rect(it.x + hw - t, it.z - s - L, it.x + hw, it.z - s));
      }
      if (a.e) {
        this.redLines.push(rect(it.x + s, it.z - hw, it.x + s + L, it.z - hw + t));
        this.redLines.push(rect(it.x + s, it.z + hw - t, it.x + s + L, it.z + hw));
      }
      if (a.w) {
        this.redLines.push(rect(it.x - s - L, it.z - hw, it.x - s, it.z - hw + t));
        this.redLines.push(rect(it.x - s - L, it.z + hw - t, it.x - s, it.z + hw));
      }
    }

    // 次要道路兩側的機車停車格：路緣石到白色邊線之間，格子一格接一格相連
    const depth = m.parkingDepth;
    const sw = m.parkingSpotWidth;
    for (const r of this.roads) {
      if (r.kind !== 'minor') continue;
      const hw = r.width / 2;
      const crossers = this.roads.filter(
        (o) => o.kind === 'minor' && o.axis !== r.axis && o.from <= r.center && o.to >= r.center,
      );
      for (const side of [-1, 1] as const) {
        // 每 30 公尺一段，一段有格子、一段沒有（沒有的那段停車就算違停）
        for (let seg = r.from + 10; seg < r.to - 10; seg += 60) {
          let a0 = seg;
          let a1 = Math.min(seg + 30, r.to - 10);
          for (const c of crossers) {
            const c0 = c.center - c.width / 2 - 6, c1 = c.center + c.width / 2 + 6;
            if (c1 <= a0 || c0 >= a1) continue;
            if (c0 - a0 > a1 - c1) a1 = c0; else a0 = c1;
          }
          const n = Math.floor((a1 - a0) / sw);
          if (n < 3) continue;
          const row: ParkingRow = { roadId: r.id, axis: r.axis, side, a0, a1: a0 + n * sw, curb: r.center + side * hw, line: r.center + side * (hw - depth) };
          this.parkingRows.push(row);
          for (let i = 0; i < n; i++) {
            const s0 = a0 + i * sw, s1 = s0 + sw;
            this.parking.push({
              rect: r.axis === 'x' ? rect(s0, row.line, s1, row.curb) : rect(row.line, s0, row.curb, s1),
              axis: r.axis,
            });
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 取貨／送貨點
  // ---------------------------------------------------------------------------
  private buildDeliveryPoints(rng: Rng) {
    const sw = CONFIG.map.sidewalkWidth;
    const perZone = CONFIG.delivery.pointsPerZone;
    const used = new Map<string, number>();
    const hub = this.warehouseSpawn;
    this.points.push({ id: 0, name: '王老先生倉庫', zone: 'center', x: hub.x, z: hub.z + 4, hub: true });

    this.zones.forEach((zone, zi) => {
      const want = perZone[zi % perZone.length];
      const blocks = this.blocks.filter((b) => b.zone === zone.kind && b.special !== 'river' &&
        b.rect.x0 >= zone.rect.x0 - 1 && b.rect.x1 <= zone.rect.x1 + 1 && b.rect.z0 >= zone.rect.z0 - 1 && b.rect.z1 <= zone.rect.z1 + 1);
      const cands: { x: number; z: number }[] = [];
      for (const b of blocks) {
        const r = b.rect;
        const d = sw / 2;
        for (let k = 0; k < 2; k++) {
          const t = rng.range(0.2, 0.8);
          cands.push({ x: r.x0 + rectW(r) * t, z: r.z1 - d });
          cands.push({ x: r.x0 + rectW(r) * t, z: r.z0 + d });
          cands.push({ x: r.x0 + d, z: r.z0 + rectH(r) * t });
          cands.push({ x: r.x1 - d, z: r.z0 + rectH(r) * t });
        }
      }
      // 打亂順序後挑彼此距離夠遠、且不在路口旁的點
      for (let i = cands.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1));
        [cands[i], cands[j]] = [cands[j], cands[i]];
      }
      const names = POINT_NAMES[zone.kind];
      let picked = 0;
      for (const c of cands) {
        if (picked >= want) break;
        if (this.points.some((p) => Math.hypot(p.x - c.x, p.z - c.z) < 35)) continue;
        if (this.inIntersection(c.x, c.z, 14)) continue;
        if (this.water.some((w) => c.x > w.x0 - 2 && c.x < w.x1 + 2 && c.z > w.z0 - 2 && c.z < w.z1 + 2)) continue;
        const n = used.get(zone.kind) ?? 0;
        used.set(zone.kind, n + 1);
        this.points.push({ id: this.points.length, name: names[n % names.length], zone: zone.kind, x: c.x, z: c.z, hub: false });
        picked++;
      }
    });
  }

  private buildBoundary() {
    const h = CONFIG.map.mainRoadLines[CONFIG.map.mainRoadLines.length - 1] + CONFIG.map.mainRoadWidth / 2 + CONFIG.map.sidewalkWidth + 3;
    const t = 20;
    this.obstacles.push(rect(-h - t, -h - t, h + t, -h)); // 南
    this.obstacles.push(rect(-h - t, h, h + t, h + t)); // 北
    this.obstacles.push(rect(-h - t, -h, -h, h)); // 西
    this.obstacles.push(rect(h, -h, h + t, h)); // 東
    this.boundary = h;
  }
  boundary = 0;

  // ---------------------------------------------------------------------------
  // 路面網格
  // ---------------------------------------------------------------------------
  private fill(r: Rect, s: Surface) {
    const g = this.gridSize;
    // 只填「格子中心」落在矩形內的格子
    const i0 = Math.max(0, Math.ceil((r.x0 + this.gridHalf) / this.gridRes - 0.5));
    const i1 = Math.min(g - 1, Math.floor((r.x1 + this.gridHalf) / this.gridRes - 0.5));
    const j0 = Math.max(0, Math.ceil((r.z0 + this.gridHalf) / this.gridRes - 0.5));
    const j1 = Math.min(g - 1, Math.floor((r.z1 + this.gridHalf) / this.gridRes - 0.5));
    for (let j = j0; j <= j1; j++) {
      this.surface.fill(s, j * g + i0, j * g + i1 + 1);
    }
  }

  private rasterize() {
    const lines = CONFIG.map.mainRoadLines;
    const outer = lines[lines.length - 1] + CONFIG.map.mainRoadWidth / 2;
    const sw = CONFIG.map.sidewalkWidth;
    this.fill(rect(-outer - sw, -outer - sw, outer + sw, outer + sw), Surface.Sidewalk);
    this.fill(rect(-outer, -outer, outer, outer), Surface.Road);
    for (const b of this.blocks) {
      this.fill(b.rect, Surface.Sidewalk);
      this.fill(inset(b.rect, sw), Surface.Plaza);
    }
    for (const p of this.parks) this.fill(p, Surface.Park);
    for (const c of this.crosswalks) this.fill(c.rect, Surface.Crosswalk);
    for (const w of this.water) this.fill(w, Surface.Water);
    for (const b of this.buildings) this.fill(b.rect, Surface.Building);
  }

  surfaceAt(x: number, z: number): Surface {
    const i = Math.floor((x + this.gridHalf) / this.gridRes);
    const j = Math.floor((z + this.gridHalf) / this.gridRes);
    if (i < 0 || j < 0 || i >= this.gridSize || j >= this.gridSize) return Surface.Grass;
    return this.surface[j * this.gridSize + i] as Surface;
  }

  /** 該點的地面高度（街廓與人行道比路面高一點）。 */
  groundHeightAt(x: number, z: number): number {
    const s = this.surfaceAt(x, z);
    return s === Surface.Road || s === Surface.Crosswalk || s === Surface.Water ? 0 : CONFIG.map.blockHeight;
  }

  /** 找出所在道路（路口時回傳第一條）。 */
  roadAt(x: number, z: number): Road | null {
    let best: Road | null = null;
    for (const r of this.roads) {
      const along = r.axis === 'x' ? x : z;
      const across = r.axis === 'x' ? z : x;
      if (along < r.from || along > r.to) continue;
      if (Math.abs(across - r.center) > r.width / 2) continue;
      if (!best || r.kind !== 'minor') best = r;
    }
    return best;
  }

  /** 目前位置的速限（km/h），不在道路上回傳 null。 */
  speedLimitAt(x: number, z: number): number | null {
    for (const sz of this.speedZones) {
      if (x >= sz.rect.x0 && x <= sz.rect.x1 && z >= sz.rect.z0 && z <= sz.rect.z1) {
        if (this.roadAt(x, z)) return sz.limitKmh;
      }
    }
    return this.roadAt(x, z)?.speedLimitKmh ?? null;
  }

  /** 是否在紅綠燈路口的範圍內（含斑馬線） */
  inIntersection(x: number, z: number, pad = CONFIG.map.crosswalkWidth): boolean {
    for (const it of this.intersections) {
      const h = it.halfWidth + pad;
      if (Math.abs(x - it.x) <= h && Math.abs(z - it.z) <= h) return true;
    }
    return false;
  }

  /**
   * 這個位置、這個行進方向是不是逆向。
   * 雙向道路靠右行駛（台灣）：東行走南半邊、北上走東半邊；單行道只能往箭頭方向。
   * 回傳 null 表示不在道路上或在路口裡（不判定）。
   */
  wrongWayAt(x: number, z: number, dirX: number, dirZ: number): { wrong: boolean; road: Road } | null {
    if (this.inIntersection(x, z)) return null;
    const s = this.surfaceAt(x, z);
    if (s !== Surface.Road && s !== Surface.Crosswalk) return null;
    const r = this.roadAt(x, z);
    if (!r) return null;
    const along = r.axis === 'x' ? dirX : dirZ;
    if (Math.abs(along) < 0.3) return { wrong: false, road: r };
    const moving = Math.sign(along);
    let expected: number;
    if (r.oneWay !== 0) expected = r.oneWay;
    else {
      const side = r.axis === 'x' ? Math.sign(z - r.center) : Math.sign(x - r.center);
      if (side === 0) return { wrong: false, road: r };
      expected = r.axis === 'x' ? -side : side;
    }
    return { wrong: moving !== expected, road: r };
  }

  /**
   * 機車有沒有「好好停在單一格子裡」：車身四個角都要在同一格的格線內（嚴格判定）。
   * 回傳 'ok'、'none'（附近沒有格子）或 'outside'（壓線、斜停、跨兩格）。
   */
  parkingFit(x: number, z: number, heading: number): 'ok' | 'none' | 'outside' {
    const bc = CONFIG.bike;
    const hl = bc.footprintLength / 2, hw = bc.footprintWidth / 2, tol = bc.parkingTolerance;
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const rx = fz, rz = -fx;
    const corners = [[hl, hw], [hl, -hw], [-hl, hw], [-hl, -hw]].map(([a, b]) => [x + fx * a + rx * b, z + fz * a + rz * b]);
    let near = false;
    for (const p of this.parking) {
      const r = p.rect;
      if (x < r.x0 - 1 || x > r.x1 + 1 || z < r.z0 - 1 || z > r.z1 + 1) continue;
      near = true;
      if (corners.every(([cx, cz]) => cx >= r.x0 - tol && cx <= r.x1 + tol && cz >= r.z0 - tol && cz <= r.z1 + tol)) return 'ok';
    }
    return near ? 'outside' : 'none';
  }

  /** 與最近紅線的距離 */
  distanceToRedLine(x: number, z: number): number {
    let best = Infinity;
    for (const r of this.redLines) {
      const dx = Math.max(r.x0 - x, 0, x - r.x1);
      const dz = Math.max(r.z0 - z, 0, z - r.z1);
      const d = Math.hypot(dx, dz);
      if (d < best) best = d;
    }
    return best;
  }

  zoneAt(x: number, z: number): Zone | null {
    for (const zn of this.zones) {
      const r = zn.rect;
      if (x >= r.x0 - 8 && x <= r.x1 + 8 && z >= r.z0 - 8 && z <= r.z1 + 8) return zn;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 障礙物查詢
  // ---------------------------------------------------------------------------
  private cellKey(i: number, j: number) {
    return (i + 1000) * 4096 + (j + 1000);
  }

  private indexObstacles() {
    const c = this.obstacleCell;
    this.obstacles.forEach((o, idx) => {
      const i0 = Math.floor(o.x0 / c), i1 = Math.floor(o.x1 / c);
      const j0 = Math.floor(o.z0 / c), j1 = Math.floor(o.z1 / c);
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const k = this.cellKey(i, j);
          let list = this.obstacleGrid.get(k);
          if (!list) this.obstacleGrid.set(k, (list = []));
          list.push(idx);
        }
      }
    });
  }

  /** 回傳 (x,z) 周圍 radius 範圍內可能碰撞的障礙物。 */
  obstaclesNear(x: number, z: number, radius: number, out: Rect[]): Rect[] {
    out.length = 0;
    const c = this.obstacleCell;
    const i0 = Math.floor((x - radius) / c), i1 = Math.floor((x + radius) / c);
    const j0 = Math.floor((z - radius) / c), j1 = Math.floor((z + radius) / c);
    const seen = new Set<number>();
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const list = this.obstacleGrid.get(this.cellKey(i, j));
        if (!list) continue;
        for (const idx of list) {
          if (seen.has(idx)) continue;
          seen.add(idx);
          out.push(this.obstacles[idx]);
        }
      }
    }
    return out;
  }
}

const POINT_NAMES: Record<ZoneKind, string[]> = {
  industrial: ['鐵工廠', '塑膠工廠', '物流倉', '五金批發'],
  river: ['河濱腳踏車站', '釣具店', '河堤豆花'],
  residential: ['阿嬤家', '林太太家', '社區管理室', '公寓三樓'],
  market: ['豬肉攤', '水果攤', '南北貨行'],
  center: ['便利商店', '銀行', '補習班', '手搖飲店'],
  school: ['學校警衛室', '文具店', '早餐店'],
  nightmarket: ['雞排攤', '珍奶店', '射氣球攤', '臭豆腐'],
  temple: ['金紙店', '廟口麵攤', '香鋪'],
  park: ['警察局門口', '公園管理處', '籃球場', '土地公廟'],
};

const PERIMETER_STYLE: Partial<Record<ZoneKind, {
  width: [number, number]; depth: [number, number]; height: [number, number]; kinds: BuildingKind[];
}>> = {
  residential: { width: [7, 12], depth: [10, 15], height: [7, 16], kinds: ['house', 'house', 'shop'] },
  center: { width: [10, 18], depth: [12, 18], height: [12, 32], kinds: ['tower', 'shop'] },
  industrial: { width: [18, 30], depth: [14, 22], height: [6, 11], kinds: ['factory'] },
  market: { width: [6, 10], depth: [10, 14], height: [6, 12], kinds: ['shop', 'house'] },
  nightmarket: { width: [6, 10], depth: [10, 14], height: [6, 12], kinds: ['shop'] },
  temple: { width: [7, 11], depth: [10, 14], height: [6, 12], kinds: ['shop', 'house'] },
  school: { width: [8, 13], depth: [10, 14], height: [6, 13], kinds: ['house', 'shop'] },
  river: { width: [8, 14], depth: [10, 15], height: [6, 13], kinds: ['house'] },
  park: { width: [8, 14], depth: [10, 15], height: [6, 13], kinds: ['house'] },
};
