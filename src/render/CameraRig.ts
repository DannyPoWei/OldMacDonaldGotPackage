import { Scene, TargetCamera, Vector3 } from './babylon';
import { CONFIG } from '../config/config';
import { angleDiff, clamp, smoothFactor } from '../core/math';
import { Surface, type MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';

/**
 * 第三人稱跟隨攝影機。
 * 騎車：自動轉到車子後方；拖曳滑鼠可暫時環顧，放開後慢慢轉回來。
 * 步行：滑鼠拖曳轉視角，W 永遠是「往畫面前方走」。
 * C：切換高空俯瞰。滾輪：拉近拉遠。
 */
export class CameraRig {
  readonly camera: TargetCamera;
  /** 攝影機水平朝向（也是步行時的「前方」） */
  yaw = 0;
  private lookOffset = 0;
  private pitch = 0;
  private zoom = 1;
  private releaseTimer = 0;
  topDown = false;
  private pos = new Vector3();
  private target = new Vector3();
  private initialized = false;
  shake = 0;

  constructor(scene: Scene, private map: MapData) {
    this.camera = new TargetCamera('cam', new Vector3(0, 10, -10), scene);
    this.camera.fov = CONFIG.camera.fov;
    this.camera.minZ = 0.2;
    this.camera.maxZ = 2000;
  }

  update(c: CourierState, dt: number, mouse: { dx: number; dy: number; wheel: number }, dragging: boolean) {
    const cc = CONFIG.camera;
    const riding = c.mode === 'ride' || c.mode === 'dismounting';

    this.zoom = clamp(this.zoom * (1 + mouse.wheel * 0.1), cc.minZoom, cc.maxZoom);
    this.pitch = clamp(this.pitch - mouse.dy * 0.004, -0.35, 0.6);

    if (riding) {
      this.lookOffset += mouse.dx * 0.006;
      if (dragging || mouse.dx !== 0) this.releaseTimer = 1.2;
      else this.releaseTimer -= dt;
      if (this.releaseTimer <= 0) this.lookOffset *= 1 - smoothFactor(3, dt);
      const desiredYaw = c.bike.heading + this.lookOffset;
      this.yaw += angleDiff(this.yaw, desiredYaw) * smoothFactor(cc.followSharpness, dt);
    } else {
      this.yaw += mouse.dx * 0.006;
      this.lookOffset = 0;
    }

    const dist = (riding ? cc.rideDistance : cc.walkDistance) * this.zoom;
    const height = (riding ? cc.rideHeight : cc.walkHeight) * this.zoom + this.pitch * dist;
    const tgt = new Vector3(c.x, c.y + (riding ? 1.3 : 1.2), c.z);

    let desired: Vector3;
    if (this.topDown) {
      desired = new Vector3(c.x - Math.sin(this.yaw) * 8, cc.topDownHeight * this.zoom, c.z - Math.cos(this.yaw) * 8);
    } else {
      desired = new Vector3(tgt.x - Math.sin(this.yaw) * dist, tgt.y + height, tgt.z - Math.cos(this.yaw) * dist);
      // 避免攝影機鑽進建築：沿著視線往回找第一個不是建築的位置
      const steps = 12;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const px = tgt.x + (desired.x - tgt.x) * t;
        const pz = tgt.z + (desired.z - tgt.z) * t;
        if (this.map.surfaceAt(px, pz) === Surface.Building) {
          const k = Math.max(0.15, (i - 1.5) / steps);
          desired = new Vector3(tgt.x + (desired.x - tgt.x) * k, desired.y, tgt.z + (desired.z - tgt.z) * k);
          break;
        }
      }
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

    this.shake = Math.max(0, this.shake - dt * 2);
    const sh = this.shake * 0.35;
    this.camera.position.set(
      this.pos.x + (Math.random() - 0.5) * sh,
      this.pos.y + (Math.random() - 0.5) * sh,
      this.pos.z + (Math.random() - 0.5) * sh,
    );
    this.camera.setTarget(this.target);

    // 速度感：騎快時視野稍微拉寬
    const speedFactor = riding ? clamp(Math.abs(c.bike.speed) / CONFIG.bike.maxSpeed, 0, 1.4) : 0;
    const fov = cc.fov + speedFactor * 0.12;
    this.camera.fov += (fov - this.camera.fov) * smoothFactor(4, dt);
  }
}
