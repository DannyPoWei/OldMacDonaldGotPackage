import { Scene, TargetCamera, Vector3 } from './babylon';
import { CONFIG } from '../config/config';
import { angleDiff, clamp, smoothFactor, type Rect } from '../core/math';
import type { MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';

/**
 * 第三人稱跟隨攝影機。
 * 只有按住滑鼠右鍵拖曳才會轉視角；騎車轉彎時視角不跟著轉。V：視角轉到後方。
 * 步行：W 永遠是「往畫面前方走」。
 * C：切換高空俯瞰。滾輪：拉近拉遠。
 */
export class CameraRig {
  readonly camera: TargetCamera;
  /** 攝影機水平朝向（也是步行時的「前方」） */
  yaw = 0;
  private zoom = 1;
  /** 設成 true：把視角轉到車子（或人）後方 */
  snapBehind = false;
  private snapTarget: number | null = null;
  topDown = false;
  private pos = new Vector3();
  private target = new Vector3();
  private initialized = false;
  /** 右鍵拖曳剛結束多久內還算在拖（拖曳時每格 dx 不一定都有值） */
  private dragHold = 0;
  /** 撞擊時鏡頭往下一頓（很短，不晃動） */
  private jolt = 0;
  private fovBoost = 0;

  /** 撞車、爆炸：鏡頭頓一下（0..1） */
  kick(amount: number) { this.jolt = Math.max(this.jolt, amount); }

  constructor(scene: Scene, private map: MapData) {
    this.camera = new TargetCamera('cam', new Vector3(0, 10, -10), scene);
    this.camera.fov = CONFIG.camera.fov;
    this.camera.minZ = 0.2;
    this.camera.maxZ = 2000;
  }

  private near: Rect[] = [];

  /** 點是否在建築物（外擴 margin）裡；只看 this.near（攝影機附近的建築） */
  private inBuilding(x: number, z: number, margin: number): boolean {
    for (const r of this.near) {
      if (x > r.x0 - margin && x < r.x1 + margin && z > r.z0 - margin && z < r.z1 + margin) return true;
    }
    return false;
  }

  private clipToBuildings(tgt: Vector3, desired: Vector3): Vector3 {
    const margin = 1.6;
    const steps = 30;
    const reach = Math.hypot(desired.x - tgt.x, desired.z - tgt.z) + margin;
    this.near.length = 0;
    for (const b of this.map.buildings) {
      const r = b.rect;
      if (r.x1 < tgt.x - reach || r.x0 > tgt.x + reach || r.z1 < tgt.z - reach || r.z0 > tgt.z + reach) continue;
      this.near.push(r);
    }
    let leftStart = !this.inBuilding(tgt.x, tgt.z, margin);
    let lastFree = 0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const px = tgt.x + (desired.x - tgt.x) * t;
      const pz = tgt.z + (desired.z - tgt.z) * t;
      const hard = this.inBuilding(px, pz, 0.3);
      const soft = this.inBuilding(px, pz, margin);
      if (hard || (soft && leftStart)) {
        // 沒空間時寧可貼近角色、從頭頂往下看，也不要卡進招牌
        const k = Math.max(lastFree, 0.6 / Math.max(0.6, reach - margin));
        // 拉近後也把攝影機降低，俯角最多 60°：太陡會看到攝影機正下方、身後的招牌
        const d = (reach - margin) * k;
        const h = Math.min(desired.y - tgt.y, Math.max(2.0, d * Math.tan(Math.PI / 3)));
        return new Vector3(tgt.x + (desired.x - tgt.x) * k, tgt.y + h, tgt.z + (desired.z - tgt.z) * k);
      }
      if (!soft) leftStart = true;
      lastFree = t;
    }
    return desired;
  }

  update(c: CourierState, dt: number, mouse: { dx: number; dy: number; wheel: number }) {
    const cc = CONFIG.camera;
    const riding = c.mode === 'ride' || c.mode === 'dismounting' || c.mode === 'crashed';

    this.zoom = clamp(this.zoom * (1 + mouse.wheel * 0.1), cc.minZoom, cc.maxZoom);
    // 視角拖曳目前只限水平（不改俯仰角）

    // 視角只跟著右鍵拖曳轉動；騎車轉彎時視角不會自己轉（按 V 可一次轉到車後方）
    this.yaw += mouse.dx * cc.rotateSpeed;
    this.dragHold = mouse.dx !== 0 ? cc.dragAvoidResumeSec : Math.max(0, this.dragHold - dt);
    if (this.snapBehind) {
      this.snapTarget = riding ? c.bike.heading : c.heading;
      this.snapBehind = false;
    }
    if (this.snapTarget !== null) {
      const d = angleDiff(this.yaw, this.snapTarget);
      this.yaw += d * smoothFactor(8, dt);
      if (Math.abs(d) < 0.01 || mouse.dx !== 0) this.snapTarget = null;
    }

    // 警車比較大，鏡頭拉遠一點
    const carK = riding && c.role === 'police' ? 1.35 : 1;
    const dist = (riding ? cc.rideDistance : cc.walkDistance) * this.zoom * carK;
    const height = (riding ? cc.rideHeight : cc.walkHeight) * this.zoom * carK;
    const tgt = new Vector3(c.x, c.y + (riding ? 1.3 : 1.2), c.z);

    let desired: Vector3;
    if (this.topDown) {
      desired = new Vector3(c.x - Math.sin(this.yaw) * 8, cc.topDownHeight * this.zoom, c.z - Math.cos(this.yaw) * 8);
    } else {
      desired = new Vector3(tgt.x - Math.sin(this.yaw) * dist, tgt.y + height, tgt.z - Math.cos(this.yaw) * dist);
      // 避免攝影機鑽進建築（含騎樓遮雨棚、直立招牌）：沿著視線往回找，停在第一個障礙物前面。
      // 招牌和遮雨棚會從牆面突出約 1.3 公尺，所以建築物外擴一圈也算擋住，
      // 不然攝影機會卡在招牌中間，畫面上出現細長的色條（v0.2.4 修正）。
      // 角色本身若站在外擴範圍裡（例如在門口按門鈴），一開始那段不算。
      // v0.5.4（Danny）：預設 never，被建築擋住也不自動拉近。改回以前的方式：camera.buildingAvoid 設成 "always"（只在拖曳時不閃："notWhileDragging"）。
      const avoid = cc.buildingAvoid === 'always' || (cc.buildingAvoid === 'notWhileDragging' && this.dragHold <= 0);
      if (avoid) desired = this.clipToBuildings(tgt, desired);
    }

    if (!this.initialized) {
      this.pos.copyFrom(desired);
      this.target.copyFrom(tgt);
      this.yaw = c.heading;
      this.initialized = true;
    }
    const k = smoothFactor(this.topDown ? 4 : 10, dt);
    this.pos.addInPlace(desired.subtract(this.pos).scale(k));
    this.target.addInPlace(tgt.subtract(this.target).scale(smoothFactor(14, dt)));

    this.camera.position.copyFrom(this.pos);
    // 撞擊：鏡頭往下沉一下再回來（不左右晃，避免頭暈）
    if (this.jolt > 0) {
      this.camera.position.y -= this.jolt * 0.5;
      this.jolt = Math.max(0, this.jolt - dt * 3);
    }
    this.camera.setTarget(this.target);
    // 衝刺：視野稍微變廣，速度感更強（平滑變化，不閃爍）
    const boosting = riding && c.bike.boosting && c.mode === 'ride';
    this.fovBoost += ((boosting ? 0.12 : 0) - this.fovBoost) * smoothFactor(4, dt);
    this.camera.fov = cc.fov + this.fovBoost;
  }
}
