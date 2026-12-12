import { Color3, DynamicTexture, Mesh, MeshBuilder, Scene, StandardMaterial, TransformNode } from './babylon';
import { CONFIG } from '../config/config';
import type { MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';
import type { Order } from '../sim/Orders';
import { lineOfSight, type Case } from '../sim/Enforcement';
import { alertAiSight } from '../sim/Alert';
import type { DroppedCargo } from '../sim/Rivalry';
import { VIOLATIONS } from '../sim/Violations';
import { MeshBatcher, hex } from './MeshBatcher';

export interface MarkerSpec {
  key: string;
  pointId: number;
  color: string;
  kind: 'pickup' | 'dropoff';
  /** 光柱上方的文字 */
  label: string;
  /** 不是取送貨點的標示（報案圈、拖吊場）：直接給位置與地上圓圈半徑 */
  pos?: { x: number; z: number };
  ringRadius?: number;
}

/** 「35 秒前」「2 分鐘前」（超過 30 秒以 5 秒為單位，標籤才不會每秒重畫） */
export function agoText(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  if (s < 30) return `${s} 秒前`;
  if (s < 60) return `${Math.floor(s / 5) * 5} 秒前`;
  return `${Math.floor(s / 60)} 分鐘前`;
}

/**
 * 警察：每個通緝犯在「最近一次報案的地點」都有光柱（圈的位置固定在報案當下），
 * 標出違規、累犯和是多久以前報的。剛報案時是紅色；超過顯示時間變成橘色的「舊線索」。
 */
export function caseMarkers(cases: Case[], couriers: CourierState[], time: number): MarkerSpec[] {
  const latest = new Map<string, Case>();
  for (const k of cases) {
    const o = latest.get(k.offenderId);
    if (!o || k.createdAt > o.createdAt) latest.set(k.offenderId, k);
  }
  const out: MarkerSpec[] = [];
  for (const k of latest.values()) {
    if (k.clueCleared) continue;
    const who = couriers.find((c) => c.id === k.offenderId)?.name ?? '?';
    const fresh = k.showUntil >= time;
    const ago = agoText(time - k.createdAt);
    const n = cases.filter((c) => c.offenderId === k.offenderId).length;
    out.push({
      key: `case${k.id}-${ago}`, pointId: -k.id, color: fresh ? (k.repeat ? '#ff2d55' : '#ff3b30') : '#ff9f1a', kind: 'dropoff',
      label: `${fresh ? '🚨' : '🔎 舊線索'}｜${who} ${VIOLATIONS[k.type].name}${n > 1 ? `（共 ${n} 件）` : ''}｜${ago}`,
      pos: { x: k.x, z: k.z }, ringRadius: k.radius,
    });
  }
  return out;
}

/** 警察：看得到（視線內、距離內）的通緝犯，頭上直接標出來 */
export function visibleWanted(me: CourierState, couriers: CourierState[], cases: Case[], alertLevel: number, map: MapData): CourierState[] {
  const range = alertAiSight(alertLevel);
  const mx = me.mode === 'ride' ? me.bike.x : me.x, mz = me.mode === 'ride' ? me.bike.z : me.z;
  return couriers.filter((c) => {
    if (c.role !== 'courier' || !cases.some((k) => k.offenderId === c.id)) return false;
    const x = c.mode === 'ride' ? c.bike.x : c.x, z = c.mode === 'ride' ? c.bike.z : c.z;
    return Math.hypot(x - mx, z - mz) < range && lineOfSight(map, mx, mz, x, z);
  });
}

export function wantedMarkers(list: CourierState[], cases: Case[]): MarkerSpec[] {
  return list.map((c) => {
    const n = cases.filter((k) => k.offenderId === c.id).length;
    const x = c.mode === 'ride' ? c.bike.x : c.x, z = c.mode === 'ride' ? c.bike.z : c.z;
    if (c.protectedFor > 0) {
      const sec = Math.ceil(c.protectedFor);
      return { key: `wanted${c.id}-${n}-p${sec}`, pointId: -100000 - list.indexOf(c), color: '#8a8f98', kind: 'dropoff', label: `🛡️ 保護中 ${sec} 秒｜${c.name}（無法取締）`, pos: { x, z }, ringRadius: 2.5 } as MarkerSpec;
    }
    return { key: `wanted${c.id}-${n}`, pointId: -100000 - list.indexOf(c), color: '#ff2d55', kind: 'dropoff', label: `🎯 通緝｜${c.name}（${n} 件）`, pos: { x, z }, ringRadius: 2.5 } as MarkerSpec;
  });
}

/** 依照本機玩家的訂單，算出要在地圖上標示哪些點。每件貨的取貨點與送貨點同一個顏色。 */
export function markersFor(me: CourierState, urgent: Order | null, map: MapData, dropped: DroppedCargo[] = []): MarkerSpec[] {
  const out: MarkerSpec[] = [];
  // 自己被撞掉的貨（假包裹不標，因為不是你的）
  for (const d of dropped) {
    if (d.ownerId !== me.id || !d.order) continue;
    out.push({ key: `x${d.id}`, pointId: -200000 - d.id, color: d.look.color, kind: 'pickup', label: `掉落｜${d.look.item}（撿回來）`, pos: { x: d.x, z: d.z }, ringRadius: 2 });
  }
  // 走遠了：標出自己的機車（摔車、被搶後換來的車都算）
  if (me.mode === 'walk' && !me.impounded && Math.hypot(me.bike.x - me.x, me.bike.z - me.z) > 25) {
    out.push({ key: 'mybike', pointId: -9997, color: '#ff7a1a', kind: 'dropoff', label: '🛵 你的機車', pos: { x: me.bike.x, z: me.bike.z }, ringRadius: 1.5 });
  }
  for (const o of me.board) out.push({ key: `p${o.id}`, pointId: o.pickupId, color: o.color, kind: 'pickup', label: `取｜${o.item}` });
  for (const o of me.cargo) {
    out.push({ key: `d${o.id}`, pointId: o.dropoffId, color: o.color, kind: 'dropoff', label: `送｜${o.item} → ${map.points[o.dropoffId].name}` });
  }
  if (urgent) out.push({ key: `u${urgent.id}`, pointId: urgent.pickupId, color: urgent.color, kind: 'pickup', label: `🚨急件｜${urgent.item}` });
  if (me.impounded) {
    const y = map.towYard;
    out.push({ key: 'towyard', pointId: -9999, color: '#f5a623', kind: 'dropoff', label: `🚚 拖吊場｜付 ${CONFIG.tow.fee} 分領車`, pos: { x: y.bikeX, z: y.bikeZ }, ringRadius: CONFIG.tow.yardRange });
  }
  return out;
}

interface Marker {
  root: TransformNode;
  icon: Mesh;
  label: Mesh;
  used: boolean;
}

/** 取貨點、送貨點的 3D 標示：光柱 + 地上光圈 + 旋轉的箱子 */
export class MarkerView {
  private markers = new Map<string, Marker>();
  private mats = new Map<string, { beam: StandardMaterial; solid: StandardMaterial }>();

  constructor(private scene: Scene, private map: MapData) {}

  /** 所有取送貨點的固定招牌（小立牌） */
  buildStatic() {
    const b = new MeshBatcher();
    const y0 = CONFIG.map.blockHeight;
    for (const p of this.map.points) {
      b.cylinder(p.x, y0 + 1.1, p.z, 0.1, 2.2, hex('#6b6b6b'), 5);
      b.box(p.x, y0 + 2.3, p.z, 0.7, 0.5, 0.7, hex(p.hub ? '#e07a3f' : '#ffd166'));
    }
    b.build('deliveryPosts', this.scene);
  }

  private mat(color: string) {
    let m = this.mats.get(color);
    if (!m) {
      const beam = new StandardMaterial(`beam-${color}`, this.scene);
      beam.emissiveColor = hex(color);
      beam.diffuseColor = Color3.Black();
      beam.specularColor = Color3.Black();
      beam.disableLighting = true;
      beam.alpha = 0.28;
      beam.backFaceCulling = false;
      const solid = new StandardMaterial(`solid-${color}`, this.scene);
      solid.emissiveColor = hex(color).scale(0.6);
      solid.diffuseColor = hex(color);
      solid.specularColor = Color3.Black();
      m = { beam, solid };
      this.mats.set(color, m);
    }
    return m;
  }

  private posOf(spec: MarkerSpec) {
    return spec.pos ?? this.map.points[spec.pointId];
  }

  /** 大範圍的報案圈：很淡，不然整片地面都變紅 */
  private faint(color: string) {
    const key = `faint-${color}`;
    let m = this.mats.get(key);
    if (!m) {
      const base = this.mat(color);
      const beam = base.beam.clone(`ringFaint-${color}`) as StandardMaterial;
      beam.alpha = 0.1;
      m = { beam, solid: base.solid };
      this.mats.set(key, m);
    }
    return m.beam;
  }

  private create(spec: MarkerSpec): Marker {
    const p = this.posOf(spec);
    const m = this.mat(spec.color);
    const root = new TransformNode(`marker-${spec.key}`, this.scene);
    root.position.set(p.x, CONFIG.map.blockHeight, p.z);
    const beam = MeshBuilder.CreateCylinder(`beam-${spec.key}`, { diameter: spec.kind === 'dropoff' ? 1.6 : 1.1, height: 26, tessellation: 12, cap: 0 }, this.scene);
    beam.material = m.beam;
    beam.parent = root;
    beam.position.y = 13;
    beam.isPickable = false;
    const ring = MeshBuilder.CreateDisc(`ring-${spec.key}`, { radius: spec.ringRadius ?? CONFIG.delivery.interactRange, tessellation: 48 }, this.scene);
    ring.material = (spec.ringRadius ?? 0) > 6 ? this.faint(spec.color) : m.beam;
    ring.rotation.x = Math.PI / 2;
    ring.parent = root;
    ring.position.y = 0.05;
    ring.isPickable = false;
    const icon = spec.kind === 'pickup'
      ? MeshBuilder.CreateBox(`icon-${spec.key}`, { size: 0.9 }, this.scene)
      : MeshBuilder.CreateCylinder(`icon-${spec.key}`, { diameterTop: 1.2, diameterBottom: 0, height: 1.2, tessellation: 4 }, this.scene);
    icon.material = m.solid;
    icon.parent = root;
    icon.position.y = 4;
    icon.isPickable = false;
    const label = this.makeLabel(spec);
    label.parent = root;
    return { root, icon, label, used: true };
  }

  /** 永遠面向鏡頭的文字牌 */
  private makeLabel(spec: MarkerSpec): Mesh {
    const font = 'bold 56px "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
    const probe = document.createElement('canvas').getContext('2d')!;
    probe.font = font;
    const w = Math.ceil(probe.measureText(spec.label).width) + 48;
    const h = 84;
    const tex = new DynamicTexture(`labelTex-${spec.key}`, { width: w, height: h }, this.scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = spec.color;
    ctx.beginPath();
    ctx.roundRect(2, 2, w - 4, h - 4, 30);
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.font = font;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 6;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText(spec.label, w / 2, h / 2 + 2);
    ctx.fillText(spec.label, w / 2, h / 2 + 2);
    tex.update();
    const m = new StandardMaterial(`labelMat-${spec.key}`, this.scene);
    m.diffuseTexture = tex;
    m.useAlphaFromDiffuseTexture = true;
    m.emissiveColor = Color3.White();
    m.disableLighting = true;
    m.backFaceCulling = false;
    const plane = MeshBuilder.CreatePlane(`label-${spec.key}`, { width: (w / h) * 1.4, height: 1.4 }, this.scene);
    plane.material = m;
    plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    plane.isPickable = false;
    plane.renderingGroupId = 1;
    return plane;
  }

  update(specs: MarkerSpec[], time: number, camX: number, camZ: number) {
    for (const mk of this.markers.values()) mk.used = false;
    // 同一點有多個標示時往旁邊錯開
    const perPoint = new Map<number, number>();
    for (const s of specs) {
      let mk = this.markers.get(s.key);
      if (!mk) this.markers.set(s.key, (mk = this.create(s)));
      mk.used = true;
      const n = perPoint.get(s.pointId) ?? 0;
      perPoint.set(s.pointId, n + 1);
      mk.icon.position.y = 4 + n * 1.5 + Math.sin(time * 3 + s.pointId) * 0.25;
      mk.icon.rotation.y = time * 2;
      // 文字牌在畫面上大小固定：遠的放大、近的縮小
      const p = this.posOf(s);
      if (s.pos) { mk.root.position.x = p.x; mk.root.position.z = p.z; }
      const dist = Math.hypot(p.x - camX, p.z - camZ);
      const sc = Math.min(4, Math.max(0.35, dist * 0.03));
      mk.label.scaling.setAll(sc);
      mk.label.position.y = 5 + sc * 0.8 + n * 1.6 * sc;
    }
    for (const [k, mk] of this.markers) {
      if (!mk.used) {
        const lm = mk.label.material as StandardMaterial;
        lm.diffuseTexture?.dispose();
        lm.dispose();
        mk.root.dispose(false, false);
        this.markers.delete(k);
      }
    }
  }
}
