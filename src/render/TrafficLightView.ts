import { Color3, Mesh, MeshBuilder, Scene, StandardMaterial } from './babylon';
import { CONFIG } from '../config/config';
import type { MapData } from '../map/MapData';
import { lightStateAt, type LightColor } from '../sim/TrafficLights';
import { MeshBatcher, hex } from './MeshBatcher';

interface Head {
  intersection: number;
  axis: 'ns' | 'ew';
  bulbs: Record<LightColor, Mesh>;
  shown: LightColor | null;
}

const ORDER: LightColor[] = ['red', 'yellow', 'green'];

/** 16 個路口的紅綠燈：燈桿合併成一個網格，燈泡依時間切換材質。 */
export class TrafficLightView {
  private heads: Head[] = [];
  private onMat: Record<LightColor, StandardMaterial>;
  private offMat: StandardMaterial;

  constructor(private scene: Scene, private map: MapData) {
    const mk = (name: string, c: Color3, emissive: boolean) => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = c;
      m.emissiveColor = emissive ? c : Color3.Black();
      m.specularColor = Color3.Black();
      m.disableLighting = emissive;
      return m;
    };
    this.onMat = {
      red: mk('tlRed', hex('#ff3b30'), true),
      yellow: mk('tlYellow', hex('#ffcc00'), true),
      green: mk('tlGreen', hex('#34e07a'), true),
    };
    this.offMat = mk('tlOff', hex('#2b2b2b'), false);
  }

  build() {
    const poles = new MeshBatcher();
    const y0 = CONFIG.map.blockHeight;
    const poleCol = hex('#5b6470');
    const headCol = hex('#262a30');
    const template = MeshBuilder.CreateSphere('bulb', { diameter: 0.32, segments: 6 }, this.scene);
    template.isVisible = false;

    for (const it of this.map.intersections) {
      const hw = it.halfWidth + 0.9;
      // [燈桿位置, 燈頭朝向（俯視角度）, 管制哪個方向的車流]
      const spots: [number, number, number, 'ns' | 'ew'][] = [];
      if (it.arms.s) spots.push([it.x + hw, it.z + hw, Math.PI, 'ns']); // 北上車流看的燈
      if (it.arms.n) spots.push([it.x - hw, it.z - hw, 0, 'ns']); // 南下
      if (it.arms.w) spots.push([it.x + hw, it.z - hw, -Math.PI / 2, 'ew']); // 東行
      if (it.arms.e) spots.push([it.x - hw, it.z + hw, Math.PI / 2, 'ew']); // 西行

      for (const [px, pz, face, axis] of spots) {
        poles.cylinder(px, y0 + 2.4, pz, 0.18, 4.8, poleCol, 6);
        // 橫桿伸向車道
        const fx = Math.sin(face), fz = Math.cos(face);
        // 往車道中間（燈頭面向來車，車道在燈桿的左手邊）
        const lx = fz, lz = -fx;
        const armLen = 2.6;
        poles.box(px + lx * armLen / 2, y0 + 4.7, pz + lz * armLen / 2, armLen, 0.12, 0.12, poleCol, face);
        const hx = px + lx * armLen, hz = pz + lz * armLen;
        poles.box(hx, y0 + 4.4, hz, 0.45, 1.3, 0.35, headCol, face);
        const bulbs = {} as Record<LightColor, Mesh>;
        ORDER.forEach((c, i) => {
          const b = template.clone(`bulb-${it.id}-${axis}-${c}`) as Mesh;
          b.isVisible = true;
          b.position.set(hx + fx * 0.2, y0 + 4.8 - i * 0.4, hz + fz * 0.2);
          b.material = this.offMat;
          b.isPickable = false;
          b.freezeWorldMatrix();
          bulbs[c] = b;
        });
        this.heads.push({ intersection: it.id, axis, bulbs, shown: null });
      }
    }
    poles.build('trafficPoles', this.scene);
  }

  update(time: number) {
    for (const h of this.heads) {
      const it = this.map.intersections[h.intersection];
      const st = lightStateAt(it, time);
      const c = h.axis === 'ns' ? st.ns : st.ew;
      if (c === h.shown) continue;
      for (const k of ORDER) h.bulbs[k].material = k === c ? this.onMat[k] : this.offMat;
      h.shown = c;
    }
  }
}
