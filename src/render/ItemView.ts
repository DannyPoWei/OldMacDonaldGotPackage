import { Color3, DynamicTexture, Mesh, MeshBuilder, Scene, StandardMaterial, TransformNode } from './babylon';
import type { Banana, DroppedCargo, ItemBox } from '../sim/Rivalry';
import { hex } from './MeshBatcher';

/**
 * 第 4 階段的地上物品：道具箱（「？」箱子，會轉）、香蕉皮、掉在地上的貨（含假包裹，看起來一樣）。
 * 數量很少，每個東西一組 mesh，依 id 建立／移除。
 */
export class ItemView {
  private boxes = new Map<number, TransformNode>();
  private bananas = new Map<number, Mesh>();
  private dropped = new Map<number, TransformNode>();
  private boxMat: StandardMaterial;
  private bananaMat: StandardMaterial;
  private arrowMat: StandardMaterial;
  private cargoMats = new Map<string, StandardMaterial>();

  constructor(private scene: Scene) {
    this.boxMat = new StandardMaterial('itemBoxMat', scene);
    const tex = new DynamicTexture('itemBoxTex', { width: 128, height: 128 }, scene, true);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.fillStyle = '#ffb703';
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 118, 118);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 96px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', 64, 70);
    tex.update();
    this.boxMat.diffuseTexture = tex;
    this.boxMat.emissiveColor = new Color3(0.35, 0.25, 0.05);
    this.bananaMat = new StandardMaterial('bananaMat', scene);
    this.bananaMat.diffuseColor = hex('#ffe135');
    this.bananaMat.emissiveColor = new Color3(0.25, 0.22, 0.02);
    this.arrowMat = new StandardMaterial('dropArrowMat', scene);
    this.arrowMat.diffuseColor = hex('#ffffff');
    this.arrowMat.emissiveColor = new Color3(0.8, 0.8, 0.8);
  }

  private cargoMat(color: string) {
    let m = this.cargoMats.get(color);
    if (!m) {
      m = new StandardMaterial(`dropMat-${color}`, this.scene);
      m.diffuseColor = hex(color);
      this.cargoMats.set(color, m);
    }
    return m;
  }

  update(boxes: ItemBox[], bananas: Banana[], dropped: DroppedCargo[], time: number, groundAt: (x: number, z: number) => number) {
    // 道具箱
    for (const b of boxes) {
      let n = this.boxes.get(b.id);
      if (!n) {
        n = new TransformNode(`itemBox-${b.id}`, this.scene);
        const m = MeshBuilder.CreateBox(`itemBoxMesh-${b.id}`, { size: 0.9 }, this.scene);
        m.material = this.boxMat;
        m.parent = n;
        m.isPickable = false;
        this.boxes.set(b.id, n);
      }
      const on = b.respawnAt <= time;
      n.setEnabled(on);
      if (on) {
        n.position.set(b.x, groundAt(b.x, b.z) + 1.0 + Math.sin(time * 2 + b.id) * 0.15, b.z);
        n.rotation.y = time * 1.5 + b.id;
        n.rotation.x = 0.3;
      }
    }
    // 香蕉皮
    const seenB = new Set<number>();
    for (const b of bananas) {
      seenB.add(b.id);
      let m = this.bananas.get(b.id);
      if (!m) {
        m = MeshBuilder.CreateCylinder(`banana-${b.id}`, { diameterTop: 0.0, diameterBottom: 0.7, height: 0.18, tessellation: 5 }, this.scene);
        m.material = this.bananaMat;
        m.isPickable = false;
        m.rotation.y = b.id;
        this.bananas.set(b.id, m);
      }
      m.position.set(b.x, groundAt(b.x, b.z) + 0.09, b.z);
    }
    for (const [id, m] of this.bananas) if (!seenB.has(id)) { m.dispose(); this.bananas.delete(id); }
    // 掉在地上的貨（假包裹也長一樣）
    const seenD = new Set<number>();
    for (const d of dropped) {
      seenD.add(d.id);
      let n = this.dropped.get(d.id);
      if (!n) {
        n = new TransformNode(`drop-${d.id}`, this.scene);
        const size = 0.3 + d.look.weight * 0.13;
        const box = MeshBuilder.CreateBox(`dropBox-${d.id}`, { width: size * 1.1, height: size, depth: size }, this.scene);
        box.material = this.cargoMat(d.look.color);
        box.position.y = size / 2;
        box.rotation.y = d.id * 0.7;
        box.parent = n;
        box.isPickable = false;
        const arrow = MeshBuilder.CreateCylinder(`dropArrow-${d.id}`, { diameterTop: 0.4, diameterBottom: 0, height: 0.45, tessellation: 4 }, this.scene);
        arrow.material = this.arrowMat;
        arrow.parent = n;
        arrow.isPickable = false;
        arrow.name = 'arrow';
        this.dropped.set(d.id, n);
      }
      n.position.set(d.x, groundAt(d.x, d.z), d.z);
      const arrow = n.getChildMeshes().find((m) => m.name === 'arrow');
      if (arrow) {
        arrow.position.y = 1.4 + Math.sin(time * 4 + d.id) * 0.15;
        arrow.rotation.y = time * 2;
      }
    }
    for (const [id, n] of this.dropped) if (!seenD.has(id)) { n.dispose(false, false); this.dropped.delete(id); }
  }
}
