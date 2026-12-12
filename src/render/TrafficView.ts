import '@babylonjs/core/Meshes/thinInstanceMesh';
import { Color3, DynamicTexture, Matrix, Mesh, MeshBuilder, Quaternion, Scene, StandardMaterial, Vector3 } from './babylon';
import { JAM_NAMES, type Jam, type Npc } from '../sim/Traffic';
import { MeshBatcher, hex } from './MeshBatcher';

const CAR_COLORS = ['#f4f4f2', '#b8bec6', '#d64545', '#3b6fb6', '#2b2d33', '#f5c518'];
const SCOOTER_COLORS = ['#e8e8e8', '#d64545', '#4a9be0', '#7bc47f', '#f29e38', '#9b7bd4'];
const SHIRTS = ['#4f6d8f', '#c94c4c', '#6aa86a', '#e0b050', '#8a6bb8', '#3d3d3d'];

/** 汽車（車頭朝 +z） */
function buildCar(b: MeshBatcher, color: string, yaw = 0, ox = 0, oz = 0) {
  const c = hex(color);
  const dark = hex('#24282e');
  const glass = hex('#2c3e50');
  const rot = (x: number, z: number) => ({ x: ox + x * Math.cos(yaw) + z * Math.sin(yaw), z: oz - x * Math.sin(yaw) + z * Math.cos(yaw) });
  const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, col: Color3) => {
    const p = rot(x, z);
    b.box(p.x, y, p.z, sx, sy, sz, col, yaw);
  };
  box(0, 0.62, 0, 1.8, 0.62, 4.2, c);
  box(0, 1.15, -0.25, 1.62, 0.5, 2.2, c);
  box(0, 1.15, 0.88, 1.5, 0.42, 0.06, glass); // 前擋
  box(0, 1.15, -1.38, 1.5, 0.42, 0.06, glass); // 後擋
  box(0.82, 1.15, -0.25, 0.04, 0.38, 1.9, glass);
  box(-0.82, 1.15, -0.25, 0.04, 0.38, 1.9, glass);
  for (const [x, z] of [[0.82, 1.35], [-0.82, 1.35], [0.82, -1.35], [-0.82, -1.35]]) box(x, 0.33, z, 0.28, 0.66, 0.66, dark);
  box(0.6, 0.72, 2.11, 0.4, 0.16, 0.04, hex('#fff6cf'));
  box(-0.6, 0.72, 2.11, 0.4, 0.16, 0.04, hex('#fff6cf'));
  box(0.6, 0.72, -2.11, 0.4, 0.16, 0.04, hex('#e03030'));
  box(-0.6, 0.72, -2.11, 0.4, 0.16, 0.04, hex('#e03030'));
}

function buildScooter(b: MeshBatcher, color: string, shirt: string) {
  const c = hex(color);
  const dark = hex('#24282e');
  b.box(0, 0.32, 0.62, 0.12, 0.5, 0.5, dark); // 前輪
  b.box(0, 0.32, -0.62, 0.14, 0.5, 0.5, dark); // 後輪
  b.box(0, 0.55, 0, 0.5, 0.35, 1.5, c);
  b.box(0, 0.9, 0.62, 0.42, 0.7, 0.22, c); // 車頭
  b.box(0, 1.25, 0.6, 0.6, 0.06, 0.06, dark); // 把手
  b.box(0, 0.82, -0.3, 0.42, 0.14, 0.7, dark); // 座墊
  // 騎士
  b.box(0, 1.25, -0.2, 0.44, 0.6, 0.3, hex(shirt));
  b.box(0, 0.92, 0.05, 0.38, 0.2, 0.6, hex('#3a4a66'));
  b.sphere(0, 1.72, -0.18, 0.34, 0.34, 0.36, hex('#f0c9a0'));
  b.sphere(0, 1.79, -0.2, 0.38, 0.3, 0.4, c); // 安全帽
}

interface Pool {
  mesh: Mesh;
  buf: Float32Array;
  cap: number;
  count: number;
}

/**
 * 路上的 NPC 車輛（thin instances：每種外觀一次繪製）與塞車事件的道具。
 */
export class TrafficView {
  private pools = new Map<string, Pool>();
  private props = new Map<number, Mesh[]>();
  private tmpM = new Matrix();
  private tmpQ = new Quaternion();
  private tmpS = new Vector3(1, 1, 1);
  private tmpP = new Vector3();

  constructor(private scene: Scene) {
    CAR_COLORS.forEach((col, i) => {
      const b = new MeshBatcher();
      buildCar(b, col);
      this.addPool(`car${i}`, b);
    });
    SCOOTER_COLORS.forEach((col, i) => {
      const b = new MeshBatcher();
      buildScooter(b, col, SHIRTS[i]);
      this.addPool(`scooter${i}`, b);
    });
  }

  private addPool(key: string, b: MeshBatcher) {
    const mesh = b.build(`npc-${key}`, this.scene);
    mesh.alwaysSelectAsActiveMesh = true;
    const cap = 16;
    const buf = new Float32Array(cap * 16);
    mesh.thinInstanceSetBuffer('matrix', buf, 16, false);
    mesh.thinInstanceCount = 0;
    this.pools.set(key, { mesh, buf, cap, count: 0 });
  }

  update(npcs: Npc[], jams: Jam[], groundAt: (x: number, z: number) => number) {
    for (const p of this.pools.values()) p.count = 0;
    for (const n of npcs) {
      const p = this.pools.get(`${n.kind}${Math.max(0, n.look) % 6}`)!;
      if (p.count >= p.cap) {
        const cap = p.cap * 2;
        const buf = new Float32Array(cap * 16);
        buf.set(p.buf);
        p.buf = buf;
        p.cap = cap;
        p.mesh.thinInstanceSetBuffer('matrix', buf, 16, false);
      }
      const fall = n.down > 0 ? n.downSide * Math.min(1.45, (4 - n.down) * 8) : 0;
      Quaternion.RotationYawPitchRollToRef(n.heading, 0, fall, this.tmpQ);
      this.tmpP.set(n.x, groundAt(n.x, n.z) + (fall ? 0.3 : 0), n.z);
      Matrix.ComposeToRef(this.tmpS, this.tmpQ, this.tmpP, this.tmpM);
      this.tmpM.copyToArray(p.buf, p.count * 16);
      p.count++;
    }
    for (const p of this.pools.values()) {
      p.mesh.thinInstanceCount = p.count;
      p.mesh.thinInstanceBufferUpdated('matrix');
    }

    // 塞車道具
    for (const j of jams) if (!this.props.has(j.id)) this.props.set(j.id, this.buildProp(j, groundAt));
    for (const [id, ms] of this.props) {
      if (jams.some((j) => j.id === id)) continue;
      // ms[0] 用共用的頂點色材質，不能 dispose；ms[1] 是標籤，有自己的材質
      ms[0].dispose();
      ms[1].material?.dispose(true, true);
      ms[1].dispose();
      this.props.delete(id);
    }
  }

  private buildProp(j: Jam, groundAt: (x: number, z: number) => number): Mesh[] {
    const b = new MeshBatcher();
    const yaw = j.propHeading;
    const y0 = groundAt(j.propX, j.propZ);
    const at = (lx: number, lz: number) => ({ x: j.propX + lx * Math.cos(yaw) + lz * Math.sin(yaw), z: j.propZ - lx * Math.sin(yaw) + lz * Math.cos(yaw) });
    const orange = hex('#ff7a1a'), white = hex('#ffffff');
    switch (j.kind) {
      case 'roadwork': {
        for (let i = -2; i <= 2; i++) {
          const p = at(0, i * 1.6);
          b.cylinder(p.x, y0 + 0.4, p.z, 0.45, 0.8, orange, 8);
          b.cylinder(p.x, y0 + 0.5, p.z, 0.4, 0.12, white, 8);
        }
        const p = at(-0.2, 0);
        b.box(p.x, y0 + 0.9, p.z, 0.25, 0.5, 4.6, orange, yaw);
        b.box(p.x, y0 + 0.9, p.z, 0.27, 0.16, 4.6, white, yaw);
        const h = at(0.3, 2.6);
        b.box(h.x, y0 + 0.25, h.z, 1.2, 0.5, 1.2, hex('#8a6d3b'), yaw); // 挖開的洞旁土堆
        break;
      }
      case 'accident': {
        buildCar(b, '#d64545', yaw + 0.5, j.propX, j.propZ - 0);
        const q = at(0.6, -3.4);
        buildCar(b, '#3b6fb6', yaw - 0.7, q.x, q.z);
        const t = at(-0.6, 3.2);
        b.cylinder(t.x, y0 + 0.4, t.z, 0.4, 0.8, orange, 8); // 三角錐
        break;
      }
      case 'procession': {
        // 神轎 + 扛轎的人 + 旗子
        const p = at(0, 0);
        b.box(p.x, y0 + 1.5, p.z, 1.4, 1.2, 1.6, hex('#d4202c'), yaw);
        b.box(p.x, y0 + 2.25, p.z, 1.6, 0.25, 1.8, hex('#f2c230'), yaw);
        b.box(p.x, y0 + 1.0, p.z, 0.15, 0.15, 4.2, hex('#7a4a1e'), yaw);
        for (const [lx, lz] of [[0.5, 1.6], [-0.5, 1.6], [0.5, -1.6], [-0.5, -1.6], [0, 3.2], [0.8, -3.0], [-0.8, -3.2]]) {
          const q = at(lx, lz);
          b.box(q.x, y0 + 0.75, q.z, 0.42, 1.0, 0.3, hex('#f2c230'), yaw);
          b.sphere(q.x, y0 + 1.45, q.z, 0.32, 0.32, 0.32, hex('#f0c9a0'));
        }
        for (const lz of [4.4, -4.4]) {
          const q = at(0.9, lz);
          b.cylinder(q.x, y0 + 1.6, q.z, 0.06, 3.2, hex('#5a3a1a'), 5);
          b.box(q.x, y0 + 2.7, q.z, 0.05, 0.9, 0.7, hex('#2f8f4e'), yaw);
        }
        break;
      }
      case 'garbage': {
        const p = at(0, 0);
        b.box(p.x, y0 + 1.4, p.z, 2.3, 2.2, 6.2, hex('#f2c230'), yaw);
        const cab = at(0, 3.7);
        b.box(cab.x, y0 + 1.2, cab.z, 2.2, 1.8, 1.6, hex('#e8e8e8'), yaw);
        for (const [lx, lz] of [[1.1, 2.6], [-1.1, 2.6], [1.1, -2.0], [-1.1, -2.0]]) {
          const q = at(lx, lz);
          b.box(q.x, y0 + 0.45, q.z, 0.35, 0.9, 0.9, hex('#24282e'), yaw);
        }
        // 排隊倒垃圾的人
        for (let i = 0; i < 4; i++) {
          const q = at(-2.2, -3.5 - i * 0.9);
          b.box(q.x, y0 + 0.7, q.z, 0.4, 0.95, 0.3, hex(SHIRTS[i]), yaw);
          b.sphere(q.x, y0 + 1.35, q.z, 0.3, 0.3, 0.3, hex('#f0c9a0'));
          b.box(q.x + 0.3, y0 + 0.5, q.z, 0.35, 0.4, 0.35, hex('#2b2d33'), yaw);
        }
        break;
      }
    }
    const mesh = b.build(`jamProp${j.id}`, this.scene);
    return [mesh, this.label(j, y0)];
  }

  private label(j: Jam, y0: number): Mesh {
    const text = JAM_NAMES[j.kind] + '｜塞車';
    const font = 'bold 56px "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
    const probe = document.createElement('canvas').getContext('2d')!;
    probe.font = font;
    const w = Math.ceil(probe.measureText(text).width) + 48, h = 84;
    const tex = new DynamicTexture(`jamLabelTex${j.id}`, { width: w, height: h }, this.scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = '#e53935';
    ctx.beginPath();
    ctx.roundRect(2, 2, w - 4, h - 4, 30);
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.font = font;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2 + 2);
    tex.update();
    const m = new StandardMaterial(`jamLabelMat${j.id}`, this.scene);
    m.diffuseTexture = tex;
    m.useAlphaFromDiffuseTexture = true;
    m.emissiveColor = Color3.White();
    m.disableLighting = true;
    m.backFaceCulling = false;
    const plane = MeshBuilder.CreatePlane(`jamLabel${j.id}`, { width: (w / h) * 1.6, height: 1.6 }, this.scene);
    plane.material = m;
    plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    plane.isPickable = false;
    plane.position.set(j.propX, y0 + 5, j.propZ);
    return plane;
  }
}
