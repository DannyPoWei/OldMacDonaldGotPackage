import { Color3, DynamicTexture, Mesh, MeshBuilder, Scene, StandardMaterial, type InstancedMesh } from './babylon';
import type { Pedestrian } from '../sim/Pedestrians';
import { MeshBatcher, hex } from './MeshBatcher';

const SHIRTS = ['#e76f51', '#2a9d8f', '#e9c46a', '#8ab17d', '#6d597a', '#f4a261', '#457b9d', '#d62828'];
const PANTS = ['#264653', '#3d405b', '#5c5c5c', '#2b2d42'];
const HAIR = ['#2b2118', '#3b2a1e', '#111111', '#7a5c3e'];

/**
 * 路人：每種穿搭做一個合併網格，再用 instance 大量複製（幾百個路人也只要幾次繪製）。
 * 報警中的路人頭上有紅色驚嘆號、手上拿手機。
 */
export class PedestrianView {
  private sources: Mesh[] = [];
  private inst: InstancedMesh[] = [];
  private alertPool: { bang: Mesh; phone: Mesh }[] = [];
  private bangMat: StandardMaterial;
  private phoneMat: StandardMaterial;

  constructor(private scene: Scene) {
    for (let i = 0; i < SHIRTS.length; i++) {
      const b = new MeshBatcher();
      const shirt = hex(SHIRTS[i]);
      const pants = hex(PANTS[i % PANTS.length]);
      const skin = hex(i % 3 === 0 ? '#e0ac80' : '#f5c9a0');
      const hair = hex(HAIR[i % HAIR.length]);
      b.box(-0.1, 0.35, 0, 0.16, 0.7, 0.2, pants);
      b.box(0.1, 0.35, 0, 0.16, 0.7, 0.2, pants);
      b.cylinder(0, 0.98, 0, 0.48, 0.62, shirt, 8);
      b.box(-0.3, 0.95, 0, 0.12, 0.5, 0.14, shirt);
      b.box(0.3, 0.95, 0, 0.12, 0.5, 0.14, shirt);
      b.sphere(0, 1.52, 0, 0.46, 0.46, 0.46, skin);
      b.sphere(0, 1.64, -0.03, 0.48, 0.28, 0.48, hair);
      const m = b.build(`pedSrc${i}`, scene);
      m.unfreezeWorldMatrix();
      m.position.y = -60;
      this.sources.push(m);
    }
    this.bangMat = new StandardMaterial('pedBang', scene);
    const tex = new DynamicTexture('pedBangTex', { width: 128, height: 128 }, scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = '#ff3b30';
    ctx.beginPath();
    ctx.arc(64, 64, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 92px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', 64, 70);
    tex.update();
    this.bangMat.diffuseTexture = tex;
    this.bangMat.useAlphaFromDiffuseTexture = true;
    this.bangMat.emissiveColor = Color3.White();
    this.bangMat.disableLighting = true;
    this.phoneMat = new StandardMaterial('pedPhone', scene);
    this.phoneMat.diffuseColor = hex('#1d1d1f');
    this.phoneMat.emissiveColor = hex('#4fc3ff').scale(0.5);
  }

  private alertMarker(i: number) {
    while (this.alertPool.length <= i) {
      const bang = MeshBuilder.CreatePlane(`bang${this.alertPool.length}`, { size: 0.7 }, this.scene);
      bang.material = this.bangMat;
      bang.billboardMode = Mesh.BILLBOARDMODE_ALL;
      bang.isPickable = false;
      bang.renderingGroupId = 1;
      const phone = MeshBuilder.CreateBox(`phone${this.alertPool.length}`, { width: 0.1, height: 0.18, depth: 0.03 }, this.scene);
      phone.material = this.phoneMat;
      phone.isPickable = false;
      this.alertPool.push({ bang, phone });
    }
    return this.alertPool[i];
  }

  update(peds: Pedestrian[], time: number) {
    while (this.inst.length < peds.length) {
      const p = peds[this.inst.length];
      const m = this.sources[p.look % this.sources.length].createInstance(`ped${this.inst.length}`);
      m.isPickable = false;
      this.inst.push(m);
    }
    let a = 0;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      const m = this.inst[i];
      const bob = p.state === 'walk' ? Math.abs(Math.sin(time * 7 + i)) * 0.05 : 0;
      m.position.set(p.x, p.y + bob, p.z);
      m.rotation.y = p.heading;
      m.rotation.x = p.state === 'flying' ? p.spin : p.state === 'down' ? -Math.PI / 2 : 0;
      m.rotation.z = p.state === 'flying' ? p.spin * 0.6 : 0;
      if (p.state === 'down') m.position.y = p.y + 0.15;
      if (p.alert) {
        const mk = this.alertMarker(a++);
        mk.bang.setEnabled(true);
        mk.phone.setEnabled(true);
        const pulse = 1 + Math.sin(time * 10) * 0.12;
        mk.bang.scaling.setAll(pulse * (1.2 - 0.4 * (p.alert.remaining / p.alert.total)));
        mk.bang.position.set(p.x, p.y + 2.35, p.z);
        const fx = Math.sin(p.heading), fz = Math.cos(p.heading);
        mk.phone.position.set(p.x + fx * 0.32 + fz * 0.12, p.y + 1.5, p.z + fz * 0.32 - fx * 0.12);
        mk.phone.rotation.y = p.heading;
      }
    }
    for (let k = a; k < this.alertPool.length; k++) {
      this.alertPool[k].bang.setEnabled(false);
      this.alertPool[k].phone.setEnabled(false);
    }
  }
}
