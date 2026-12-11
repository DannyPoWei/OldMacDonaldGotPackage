import { Color3, Mesh, MeshBuilder, Scene, StandardMaterial, TransformNode } from './babylon';
import { CONFIG } from '../config/config';
import type { MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';
import type { Order } from '../sim/Orders';
import { MeshBatcher, hex } from './MeshBatcher';

/** 訂單板 3 個欄位的顏色（畫面、小地圖、訂單板共用） */
export const SLOT_COLORS = ['#3fa9f5', '#36c46b', '#b07cff'];
export const DROPOFF_COLOR = '#ff8a1c';
export const URGENT_COLOR = '#ff3b30';

export interface MarkerSpec {
  key: string;
  pointId: number;
  color: string;
  kind: 'pickup' | 'dropoff';
}

/** 依照本機玩家的訂單，算出要在地圖上標示哪些點 */
export function markersFor(me: CourierState, urgent: Order | null): MarkerSpec[] {
  const out: MarkerSpec[] = [];
  me.board.forEach((o, i) => out.push({ key: `p${o.id}`, pointId: o.pickupId, color: SLOT_COLORS[i % SLOT_COLORS.length], kind: 'pickup' }));
  for (const o of me.cargo) out.push({ key: `d${o.id}`, pointId: o.dropoffId, color: o.urgent ? URGENT_COLOR : DROPOFF_COLOR, kind: 'dropoff' });
  if (urgent) out.push({ key: `u${urgent.id}`, pointId: urgent.pickupId, color: URGENT_COLOR, kind: 'pickup' });
  return out;
}

interface Marker {
  root: TransformNode;
  icon: Mesh;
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

  private create(spec: MarkerSpec): Marker {
    const p = this.map.points[spec.pointId];
    const m = this.mat(spec.color);
    const root = new TransformNode(`marker-${spec.key}`, this.scene);
    root.position.set(p.x, CONFIG.map.blockHeight, p.z);
    const beam = MeshBuilder.CreateCylinder(`beam-${spec.key}`, { diameter: spec.kind === 'dropoff' ? 1.6 : 1.1, height: 26, tessellation: 12, cap: 0 }, this.scene);
    beam.material = m.beam;
    beam.parent = root;
    beam.position.y = 13;
    beam.isPickable = false;
    const ring = MeshBuilder.CreateDisc(`ring-${spec.key}`, { radius: CONFIG.delivery.interactRange, tessellation: 32 }, this.scene);
    ring.material = m.beam;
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
    return { root, icon, used: true };
  }

  update(specs: MarkerSpec[], time: number) {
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
    }
    for (const [k, mk] of this.markers) {
      if (!mk.used) {
        mk.root.dispose(false, false);
        this.markers.delete(k);
      }
    }
  }
}
