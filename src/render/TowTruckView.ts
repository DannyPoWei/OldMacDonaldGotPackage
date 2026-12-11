import { Color3, MeshBuilder, Scene, StandardMaterial, TransformNode } from './babylon';
import type { TowJob } from '../sim/Enforcement';
import type { CourierState } from '../sim/Courier';
import { hex } from './MeshBatcher';

/** 拖吊車：到達前 6 秒從遠處開過來，停在機車旁邊，黃燈一直閃。 */
export class TowTruckView {
  private trucks = new Map<number, { root: TransformNode; beacon: StandardMaterial }>();
  private mats: Record<string, StandardMaterial> = {};

  constructor(private scene: Scene) {}

  private mat(name: string, color: string, emissive = 0) {
    let m = this.mats[name];
    if (!m) {
      m = new StandardMaterial(`tow-${name}`, this.scene);
      m.diffuseColor = hex(color);
      m.specularColor = new Color3(0.05, 0.05, 0.05);
      if (emissive) m.emissiveColor = hex(color).scale(emissive);
      this.mats[name] = m;
    }
    return m;
  }

  private create(id: number) {
    const root = new TransformNode(`towTruck${id}`, this.scene);
    const part = (w: number, h: number, d: number, x: number, y: number, z: number, m: StandardMaterial) => {
      const p = MeshBuilder.CreateBox(`towPart${id}`, { width: w, height: h, depth: d }, this.scene);
      p.material = m;
      p.parent = root;
      p.position.set(x, y, z);
      p.isPickable = false;
    };
    const yellow = this.mat('yellow', '#f2b705');
    const dark = this.mat('dark', '#2a2a2e');
    const glass = this.mat('glass', '#24313f');
    part(2.1, 1.3, 1.9, 0, 1.2, 2.0, yellow); // 車頭
    part(1.9, 0.6, 1.0, 0, 1.75, 2.1, glass);
    part(2.2, 0.25, 4.2, 0, 0.75, -1.0, dark); // 平台
    part(0.2, 1.8, 0.2, 0, 1.7, -2.6, yellow); // 吊臂
    part(0.18, 0.18, 1.6, 0, 2.55, -3.2, yellow);
    const beacon = new StandardMaterial(`towBeacon${id}`, this.scene);
    beacon.diffuseColor = hex('#ff9f1a');
    part(0.5, 0.2, 0.3, 0, 1.95, 2.3, beacon);
    for (const [x, z] of [[-1, 2.1], [1, 2.1], [-1, -1.6], [1, -1.6]]) {
      const w = MeshBuilder.CreateCylinder(`towW${id}`, { diameter: 0.9, height: 0.3, tessellation: 10 }, this.scene);
      w.material = dark;
      w.rotation.z = Math.PI / 2;
      w.parent = root;
      w.position.set(x, 0.45, z);
      w.isPickable = false;
    }
    const t = { root, beacon };
    this.trucks.set(id, t);
    return t;
  }

  update(tows: TowJob[], couriers: CourierState[], time: number) {
    const used = new Set<number>();
    for (const j of tows) {
      const left = j.dueAt - time;
      if (left > 6) continue;
      const c = couriers.find((x) => x.id === j.courierId);
      if (!c) continue;
      used.add(j.id);
      const t = this.trucks.get(j.id) ?? this.create(j.id);
      const h = c.bike.heading;
      const fx = Math.sin(h), fz = Math.cos(h);
      // 停在機車前方，車尾對著機車
      const px = c.bike.x + fx * 4.5 + fz * 0.8, pz = c.bike.z + fz * 4.5 - fx * 0.8;
      const k = Math.max(0, (left - 4) / 2); // 1 → 0：開過來
      t.root.position.set(px + fx * 25 * k, 0, pz + fz * 25 * k);
      t.root.rotation.y = h;
      t.beacon.emissiveColor = hex('#ff9f1a').scale(Math.floor(time * 4) % 2 ? 1 : 0.2);
    }
    for (const [id, t] of this.trucks) {
      if (!used.has(id)) {
        t.root.dispose(false, false);
        this.trucks.delete(id);
      }
    }
  }
}
