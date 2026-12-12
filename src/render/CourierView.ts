import {
  Color3, Mesh, MeshBuilder, Scene, StandardMaterial, TransformNode,
} from './babylon';
import { CONFIG } from '../config/config';
import { clamp } from '../core/math';
import type { CourierState } from '../sim/Courier';
import { cargoWeight, type Order } from '../sim/Orders';
import { hex } from './MeshBatcher';

function mat(scene: Scene, name: string, c: Color3, emissive = 0): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = c;
  m.specularColor = new Color3(0.08, 0.08, 0.08);
  if (emissive) m.emissiveColor = c.scale(emissive);
  return m;
}

/** 大頭短身的卡通角色 */
export class Character {
  root: TransformNode;
  private legL: TransformNode;
  private legR: TransformNode;
  private armL: TransformNode;
  private armR: TransformNode;
  private body: TransformNode;

  constructor(scene: Scene, id: string, color: Color3, look: 'courier' | 'police' | 'civilian' = 'courier') {
    this.root = new TransformNode(`char-${id}`, scene);
    this.body = new TransformNode(`charBody-${id}`, scene);
    this.body.parent = this.root;
    const shirt = mat(scene, `shirt-${id}`, color);
    const pants = mat(scene, `pants-${id}`, hex(look === 'police' ? '#1c2c4c' : '#3d4a5c'));
    const skin = mat(scene, `skin-${id}`, hex('#f5c9a0'));
    const dark = mat(scene, `dark-${id}`, hex('#222222'));
    const white = mat(scene, `white-${id}`, hex('#ffffff'), 0.2);
    const blush = mat(scene, `blush-${id}`, hex('#ff8a8a'));
    const reflect = mat(scene, `reflect-${id}`, hex(look === 'police' ? '#c8f03c' : '#fff27a'), 0.35);

    const torso = MeshBuilder.CreateCylinder(`torso-${id}`, { height: 0.55, diameterTop: 0.42, diameterBottom: 0.5, tessellation: 8 }, scene);
    torso.material = shirt;
    torso.parent = this.body;
    torso.position.y = 0.75;
    if (look !== 'civilian') {
      // 反光條：送貨員是黃色、警察是螢光綠背心
      const band = MeshBuilder.CreateCylinder(`band-${id}`, { height: look === 'police' ? 0.3 : 0.08, diameterTop: 0.47, diameterBottom: 0.5, tessellation: 8 }, scene);
      band.material = reflect;
      band.parent = this.body;
      band.position.y = look === 'police' ? 0.74 : 0.82;
    }

    // 大頭：頭比身體大，卡通比例
    const head = MeshBuilder.CreateSphere(`head-${id}`, { diameter: 0.7, segments: 10 }, scene);
    head.material = skin;
    head.parent = this.body;
    head.position.y = 1.36;
    if (look === 'courier') {
      const helmet = mat(scene, `helmet-${id}`, color.scale(1.1));
      const hel = MeshBuilder.CreateSphere(`helm-${id}`, { diameter: 0.8, segments: 10, slice: 0.55 }, scene);
      hel.material = helmet;
      hel.parent = head;
      hel.position.y = 0.05;
      const visor = MeshBuilder.CreateBox(`visor-${id}`, { width: 0.56, height: 0.07, depth: 0.22 }, scene);
      visor.material = dark;
      visor.parent = head;
      visor.position.set(0, 0.16, 0.33);
    } else if (look === 'police') {
      // 警帽：深藍帽身 + 黃色帽帶 + 帽簷 + 警徽
      const capM = mat(scene, `cap-${id}`, hex('#16264a'));
      const cap = MeshBuilder.CreateCylinder(`cap-${id}`, { height: 0.24, diameterTop: 0.82, diameterBottom: 0.66, tessellation: 12 }, scene);
      cap.material = capM;
      cap.parent = head;
      cap.position.y = 0.3;
      const bandC = MeshBuilder.CreateCylinder(`capBand-${id}`, { height: 0.07, diameter: 0.68, tessellation: 12 }, scene);
      bandC.material = mat(scene, `capBandM-${id}`, hex('#e8b923'), 0.2);
      bandC.parent = head;
      bandC.position.y = 0.2;
      const brim = MeshBuilder.CreateBox(`brim-${id}`, { width: 0.5, height: 0.04, depth: 0.22 }, scene);
      brim.material = dark;
      brim.parent = head;
      brim.position.set(0, 0.18, 0.36);
      const badge = MeshBuilder.CreateSphere(`badge-${id}`, { diameter: 0.12, segments: 4 }, scene);
      badge.material = bandC.material;
      badge.parent = head;
      badge.position.set(0, 0.32, 0.38);
    } else {
      const hair = MeshBuilder.CreateSphere(`hair-${id}`, { diameter: 0.74, segments: 8, slice: 0.5 }, scene);
      hair.material = mat(scene, `hairM-${id}`, hex('#2b2118'));
      hair.parent = head;
      hair.position.set(0, 0.06, -0.03);
    }
    // 臉：白眼睛黑眼珠、腮紅、小嘴巴
    for (const sx of [-0.13, 0.13]) {
      const eye = MeshBuilder.CreateSphere(`eye-${id}-${sx}`, { diameter: 0.13, segments: 6 }, scene);
      eye.material = white;
      eye.parent = head;
      eye.position.set(sx, 0.02, 0.3);
      const pupil = MeshBuilder.CreateSphere(`pupil-${id}-${sx}`, { diameter: 0.07, segments: 4 }, scene);
      pupil.material = dark;
      pupil.parent = head;
      pupil.position.set(sx, 0.02, 0.36);
      const ck = MeshBuilder.CreateSphere(`cheek-${id}-${sx}`, { diameter: 0.1, segments: 4 }, scene);
      ck.material = blush;
      ck.parent = head;
      ck.scaling.y = 0.55;
      ck.position.set(sx * 1.5, -0.1, 0.27);
    }
    const mouth = MeshBuilder.CreateBox(`mouth-${id}`, { width: 0.12, height: 0.03, depth: 0.03 }, scene);
    mouth.material = dark;
    mouth.parent = head;
    mouth.position.set(0, -0.14, 0.33);

    const mkLimb = (name: string, x: number, y: number, len: number, w: number, m: StandardMaterial) => {
      const pivot = new TransformNode(`${name}-${id}`, scene);
      pivot.parent = this.body;
      pivot.position.set(x, y, 0);
      const limb = MeshBuilder.CreateBox(`${name}Mesh-${id}`, { width: w, height: len, depth: w }, scene);
      limb.material = m;
      limb.parent = pivot;
      limb.position.y = -len / 2;
      return pivot;
    };
    this.legL = mkLimb('legL', -0.12, 0.5, 0.48, 0.17, pants);
    this.legR = mkLimb('legR', 0.12, 0.5, 0.48, 0.17, pants);
    this.armL = mkLimb('armL', -0.28, 0.98, 0.42, 0.13, shirt);
    this.armR = mkLimb('armR', 0.28, 0.98, 0.42, 0.13, shirt);
  }

  poseWalk(phase: number, amount: number, carrying: boolean) {
    const s = Math.sin(phase) * 0.7 * amount;
    this.legL.rotation.x = s;
    this.legR.rotation.x = -s;
    this.armL.rotation.x = carrying ? -1.3 : -s * 0.8;
    this.armR.rotation.x = carrying ? -1.3 : s * 0.8;
    this.armL.rotation.z = 0;
    this.armR.rotation.z = 0;
    this.legL.rotation.z = 0;
    this.legR.rotation.z = 0;
    this.body.position.y = Math.abs(Math.cos(phase)) * 0.06 * amount;
  }

  /** 摔車躺在地上：手腳張開、微微抽動 */
  poseSprawl(time: number, amount: number) {
    const w = Math.sin(time * 9) * 0.12;
    this.legL.rotation.x = -0.2 * amount;
    this.legR.rotation.x = (-0.2 + w) * amount;
    this.legL.rotation.z = -0.45 * amount;
    this.legR.rotation.z = 0.45 * amount;
    this.armL.rotation.x = 0;
    this.armR.rotation.x = 0;
    this.armL.rotation.z = (-1.7 + w) * amount;
    this.armR.rotation.z = (1.7 - w) * amount;
    this.body.position.y = 0;
  }

  poseRide() {
    this.legL.rotation.x = -1.35;
    this.legR.rotation.x = -1.35;
    this.armL.rotation.x = -1.2;
    this.armR.rotation.x = -1.2;
    this.armL.rotation.z = 0.15;
    this.armR.rotation.z = -0.15;
    this.legL.rotation.z = 0;
    this.legR.rotation.z = 0;
    this.body.position.y = 0;
  }
}

/** 機車 */
class Scooter {
  root: TransformNode;
  tilt: TransformNode;
  private wheels: TransformNode[] = [];
  private wheelSpin = 0;
  headlight: Mesh;
  boostFlame: Mesh;

  constructor(scene: Scene, id: string, color: Color3) {
    this.root = new TransformNode(`bike-${id}`, scene);
    this.tilt = new TransformNode(`bikeTilt-${id}`, scene);
    this.tilt.parent = this.root;
    const body = mat(scene, `bikeBody-${id}`, hex('#f4f4f4'));
    const accent = mat(scene, `bikeAccent-${id}`, color);
    const dark = mat(scene, `bikeDark-${id}`, hex('#2a2a2e'));
    const box = mat(scene, `bikeBox-${id}`, color.scale(0.9));

    const part = (name: string, w: number, h: number, d: number, x: number, y: number, z: number, m: StandardMaterial) => {
      const p = MeshBuilder.CreateBox(`${name}-${id}`, { width: w, height: h, depth: d }, scene);
      p.material = m;
      p.parent = this.tilt;
      p.position.set(x, y, z);
      return p;
    };
    part('deck', 0.42, 0.1, 0.7, 0, 0.36, 0.05, dark);
    part('rearBody', 0.44, 0.38, 0.8, 0, 0.6, -0.42, body);
    part('seat', 0.36, 0.1, 0.7, 0, 0.84, -0.32, dark);
    const front = part('front', 0.48, 0.85, 0.22, 0, 0.72, 0.5, body);
    front.rotation.x = -0.2;
    part('frontAccent', 0.5, 0.25, 0.24, 0, 0.98, 0.55, accent);
    part('handle', 0.78, 0.07, 0.07, 0, 1.18, 0.5, dark);
    part('mirrorL', 0.04, 0.22, 0.04, -0.34, 1.3, 0.52, dark);
    part('mirrorR', 0.04, 0.22, 0.04, 0.34, 1.3, 0.52, dark);
    // 外送箱
    part('deliveryBox', 0.62, 0.55, 0.58, 0, 1.18, -0.72, box);
    part('deliveryLid', 0.66, 0.06, 0.62, 0, 1.48, -0.72, accent);

    this.headlight = MeshBuilder.CreateBox(`headlight-${id}`, { width: 0.2, height: 0.12, depth: 0.05 }, scene);
    this.headlight.material = mat(scene, `hl-${id}`, hex('#fff6c0'), 1);
    this.headlight.parent = this.tilt;
    this.headlight.position.set(0, 1.0, 0.63);

    this.boostFlame = MeshBuilder.CreateCylinder(`flame-${id}`, { diameterTop: 0, diameterBottom: 0.25, height: 0.7, tessellation: 6 }, scene);
    const fm = mat(scene, `flameMat-${id}`, hex('#ff8a1c'), 1);
    fm.disableLighting = true;
    this.boostFlame.material = fm;
    this.boostFlame.parent = this.tilt;
    this.boostFlame.rotation.x = -Math.PI / 2;
    this.boostFlame.position.set(0.18, 0.4, -1.1);
    this.boostFlame.isVisible = false;

    for (const z of [0.62, -0.62]) {
      const w = MeshBuilder.CreateCylinder(`wheel-${id}-${z}`, { diameter: 0.56, height: 0.16, tessellation: 10 }, scene);
      w.material = dark;
      w.rotation.z = Math.PI / 2;
      const hub = new TransformNode(`wheelHub-${id}-${z}`, scene);
      hub.parent = this.tilt;
      hub.position.set(0, 0.28, z);
      w.parent = hub;
      this.wheels.push(hub);
    }
  }

  spin(distance: number) {
    this.wheelSpin += distance / 0.28;
    for (const w of this.wheels) w.rotation.x = this.wheelSpin;
  }
}

/** 警車：白底藍條、車頂紅藍警示燈（開警笛時閃爍） */
class PoliceCar {
  root: TransformNode;
  tilt: TransformNode;
  boostFlame: Mesh;
  private wheels: TransformNode[] = [];
  private wheelSpin = 0;
  private red: StandardMaterial;
  private blue: StandardMaterial;

  constructor(scene: Scene, id: string) {
    this.root = new TransformNode(`car-${id}`, scene);
    this.tilt = new TransformNode(`carTilt-${id}`, scene);
    this.tilt.parent = this.root;
    const white = mat(scene, `carWhite-${id}`, hex('#f4f6f8'));
    const blueM = mat(scene, `carBlue-${id}`, hex('#1f4fa8'));
    const glass = mat(scene, `carGlass-${id}`, hex('#24313f'));
    const dark = mat(scene, `carDark-${id}`, hex('#222428'));
    this.red = mat(scene, `carRed-${id}`, hex('#ff2a2a'), 0.3);
    this.blue = mat(scene, `carLBlue-${id}`, hex('#2a7bff'), 0.3);
    const part = (name: string, w: number, h: number, d: number, x: number, y: number, z: number, m: StandardMaterial) => {
      const p = MeshBuilder.CreateBox(`${name}-${id}`, { width: w, height: h, depth: d }, scene);
      p.material = m;
      p.parent = this.tilt;
      p.position.set(x, y, z);
      p.isPickable = false;
      return p;
    };
    part('carBody', 1.86, 0.62, 4.2, 0, 0.62, 0, white);
    part('carStripe', 1.9, 0.16, 3.6, 0, 0.66, 0, blueM);
    part('carCabin', 1.62, 0.58, 2.1, 0, 1.22, -0.25, glass);
    part('carRoof', 1.66, 0.08, 1.9, 0, 1.54, -0.25, white);
    part('carBumperF', 1.9, 0.22, 0.2, 0, 0.42, 2.12, dark);
    part('carBumperR', 1.9, 0.22, 0.2, 0, 0.42, -2.12, dark);
    part('lightRed', 0.55, 0.16, 0.32, -0.32, 1.66, -0.25, this.red);
    part('lightBlue', 0.55, 0.16, 0.32, 0.32, 1.66, -0.25, this.blue);
    for (const sx of [-0.62, 0.62]) {
      const hl = part(`carHead${sx}`, 0.36, 0.14, 0.05, sx, 0.72, 2.11, mat(scene, `carHL-${id}-${sx}`, hex('#fff6c0'), 1));
      hl.isPickable = false;
    }
    for (const [x, z] of [[-0.88, 1.35], [0.88, 1.35], [-0.88, -1.35], [0.88, -1.35]]) {
      const w = MeshBuilder.CreateCylinder(`cw-${id}-${x}-${z}`, { diameter: 0.7, height: 0.26, tessellation: 12 }, scene);
      w.material = dark;
      w.rotation.z = Math.PI / 2;
      const hub = new TransformNode(`cwHub-${id}-${x}-${z}`, scene);
      hub.parent = this.tilt;
      hub.position.set(x, 0.35, z);
      w.parent = hub;
      this.wheels.push(hub);
    }
    this.boostFlame = MeshBuilder.CreateBox(`carNoFlame-${id}`, { size: 0.01 }, scene);
    this.boostFlame.parent = this.tilt;
    this.boostFlame.isVisible = false;
  }

  spin(distance: number) {
    this.wheelSpin += distance / 0.35;
    for (const w of this.wheels) w.rotation.x = this.wheelSpin;
  }

  setSiren(on: boolean, time: number) {
    const phase = Math.floor(time * 6) % 2 === 0;
    this.red.emissiveColor = hex('#ff2a2a').scale(on && phase ? 1 : 0.25);
    this.blue.emissiveColor = hex('#2a7bff').scale(on && !phase ? 1 : 0.25);
  }
}

/** 一位送貨員的 3D 外觀（機車 + 人），每幀依模擬狀態更新。 */
export class CourierView {
  readonly character: Character;
  scooter: Scooter | PoliceCar;
  /** 目前機車的顏色（機車被搶、對調後要換外觀） */
  private bikeColor: string;
  private id: string;
  readonly role: string;
  private car: PoliceCar | null = null;
  private shadowChar: Mesh;
  private shadowBike: Mesh;
  private walkPhase = 0;
  private cargoNode: TransformNode;
  private cargoKey = '';
  private handNode: TransformNode;
  private cargoMats = new Map<string, StandardMaterial>();
  private scene: Scene;
  private lastBikeX = 0;
  private lastBikeZ = 0;
  /** 摔車時頭上轉圈的星星 */
  private stars: TransformNode;

  constructor(scene: Scene, state: CourierState) {
    this.role = state.role;
    const police = state.role === 'police';
    const color = hex(police ? '#22407a' : state.color);
    this.character = new Character(scene, state.id, color, police ? 'police' : 'courier');
    if (police) this.scooter = this.car = new PoliceCar(scene, state.id);
    else this.scooter = new Scooter(scene, state.id, hex(state.bike.color ?? state.color));
    this.bikeColor = state.bike.color ?? state.color;
    this.id = state.id;
    const sm = new StandardMaterial(`shadow-${state.id}`, scene);
    sm.diffuseColor = Color3.Black();
    sm.alpha = 0.3;
    sm.specularColor = Color3.Black();
    sm.disableLighting = true;
    const disc = (n: string, sx: number, sz: number) => {
      const d = MeshBuilder.CreateDisc(n, { radius: 0.5, tessellation: 16 }, scene);
      d.rotation.x = Math.PI / 2;
      d.scaling.set(sx, sz, 1);
      d.material = sm;
      d.isPickable = false;
      return d;
    };
    this.shadowChar = disc(`shadowChar-${state.id}`, 0.8, 0.8);
    this.shadowBike = police ? disc(`shadowBike-${state.id}`, 2.2, 4.6) : disc(`shadowBike-${state.id}`, 0.9, 2.2);
    this.lastBikeX = state.bike.x;
    this.lastBikeZ = state.bike.z;
    this.scene = scene;
    this.cargoNode = new TransformNode(`cargo-${state.id}`, scene);
    this.handNode = new TransformNode(`hand-${state.id}`, scene);
    this.stars = new TransformNode(`stars-${state.id}`, scene);
    const starMat = mat(scene, `starMat-${state.id}`, hex('#ffe14d'), 1);
    starMat.disableLighting = true;
    for (let i = 0; i < 3; i++) {
      const st = MeshBuilder.CreateSphere(`star-${state.id}-${i}`, { diameter: 0.16, segments: 4 }, scene);
      st.material = starMat;
      st.parent = this.stars;
      const a = (i / 3) * Math.PI * 2;
      st.position.set(Math.cos(a) * 0.38, 0, Math.sin(a) * 0.38);
      st.isPickable = false;
    }
    this.stars.setEnabled(false);
  }

  dispose() {
    this.character.root.dispose(false, true);
    this.scooter.root.dispose(false, true);
    this.shadowChar.dispose();
    this.shadowBike.dispose();
    this.cargoNode.dispose(false, false);
    this.handNode.dispose(false, false);
    this.stars.dispose(false, false);
  }

  private colorMat(color: string) {
    let m = this.cargoMats.get(color);
    if (!m) this.cargoMats.set(color, (m = mat(this.scene, `cargoMat-${color}`, hex(color))));
    return m;
  }

  private buildStack(node: TransformNode, orders: Order[], idPrefix: string) {
    for (const ch of node.getChildMeshes()) ch.dispose();
    let y = 0;
    [...orders].sort((a, b) => b.weight - a.weight).forEach((o, i) => {
      const size = 0.3 + o.weight * 0.13;
      const box = MeshBuilder.CreateBox(`${idPrefix}-${o.id}`, { width: size * 1.1, height: size, depth: size }, this.scene);
      box.material = this.colorMat(o.color);
      box.parent = node;
      box.position.set(i % 2 ? 0.05 : -0.05, y + size / 2, 0);
      box.rotation.y = (i % 3) * 0.2 - 0.2;
      box.isPickable = false;
      y += size;
    });
  }

  /** 外送箱上的貨（每件貨用它自己的顏色）與手上的貨；超載時車上的貨會搖晃 */
  private syncCargo(s: CourierState, riding: boolean, time: number) {
    const onBike = s.cargo.filter((o) => !s.hand.includes(o.id));
    const inHand = s.cargo.filter((o) => s.hand.includes(o.id));
    const key = onBike.map((o) => o.id).join(',') + '|' + inHand.map((o) => o.id).join(',');
    if (key !== this.cargoKey) {
      this.cargoKey = key;
      this.buildStack(this.cargoNode, onBike, `cargo-${s.id}`);
      this.buildStack(this.handNode, inHand, `hand-${s.id}`);
    }
    if (this.cargoNode.parent !== this.scooter.tilt) {
      this.cargoNode.parent = this.scooter.tilt;
      this.cargoNode.position.set(0, 1.52, -0.72);
    }
    if (this.handNode.parent !== this.character.root) {
      this.handNode.parent = this.character.root;
      this.handNode.position.set(0, 0.62, 0.42);
    }
    this.handNode.setEnabled(!riding);
    const over = cargoWeight(s.cargo) - CONFIG.cargo.bikeLegalLoad;
    this.cargoNode.rotation.z = riding && over > 0 ? Math.sin(time * 7) * 0.05 * over : 0;
    this.cargoNode.rotation.x = riding && over > 0 ? Math.sin(time * 5.3) * 0.03 * over : 0;
  }

  sync(s: CourierState, groundAt: (x: number, z: number) => number, dt: number, time: number) {
    const b = s.bike;
    if (!this.car && b.color && b.color !== this.bikeColor) {
      // 機車換了（搶來的／被搶後騎別人留下的）：換成那台機車的顏色
      this.character.root.parent = null;
      this.cargoNode.parent = null;
      this.scooter.root.dispose(false, true);
      this.bikeColor = b.color;
      this.scooter = new Scooter(this.scene, `${this.id}-${b.color}`, hex(b.color));
    }
    const bikeY = groundAt(b.x, b.z);
    const crash = s.mode === 'crashed' ? s.crash : null;
    const cp = crash ? clamp(s.modeProgress, 0, 1) : 0;
    // 摔車：0~0.12 倒下（彈一下）之後就一直倒在地上，直到有人把車牽起來（上車時扶正）
    let fall = 0;
    if (crash) fall = cp < 0.12 ? Math.sin((cp / 0.12) * Math.PI / 2) : cp < 0.22 ? 1 - Math.sin(((cp - 0.12) / 0.1) * Math.PI) * 0.12 : 1;
    else if (b.fallen !== 0) fall = s.mode === 'mounting' ? Math.max(0, 1 - s.modeProgress / 0.6) : s.mode === 'ride' ? 0 : 1;
    const fallSide = crash ? crash.side : b.fallen;
    const hop = crash && cp < 0.12 ? Math.sin((cp / 0.12) * Math.PI) * 0.25 : 0;
    this.scooter.root.position.set(b.x, bikeY + fall * 0.36 + hop, b.z);
    this.scooter.root.rotation.y = b.heading;
    this.scooter.tilt.rotation.z = fall > 0 ? fallSide * fall * 1.45 : -b.lean * 0.4;
    this.car?.setSiren(s.siren, time);
    const moved = Math.hypot(b.x - this.lastBikeX, b.z - this.lastBikeZ) * Math.sign(b.speed || 1);
    this.scooter.spin(moved);
    this.lastBikeX = b.x;
    this.lastBikeZ = b.z;
    this.scooter.boostFlame.isVisible = b.boosting;
    if (b.boosting) this.scooter.boostFlame.scaling.y = 1 + Math.sin(time * 30) * 0.15;
    this.shadowBike.position.set(b.x, bikeY + 0.03, b.z);
    this.shadowBike.rotation.y = b.heading;

    const ch = this.character;
    const riding = s.mode === 'ride' || (s.mode === 'mounting' && s.modeProgress > 0.6) || (s.mode === 'dismounting' && s.modeProgress < 0.4);
    this.stars.setEnabled(false);
    if (crash) {
      // 人被甩出去：飛起來轉一圈、仰躺、冒星星，最後爬起來（之後要自己走去牽車）
      if (ch.root.parent) ch.root.parent = null;
      const fly = cp < 0.15 ? cp / 0.15 : 1;
      const lie = cp < 0.15 ? fly : cp < 0.75 ? 1 : cp < 0.9 ? 1 - (cp - 0.75) / 0.15 : 0;
      const arc = cp < 0.15 ? Math.sin(fly * Math.PI) * 0.9 : 0;
      ch.root.position.set(s.x, s.y + arc + lie * 0.12, s.z);
      const away = Math.atan2(crash.dx, crash.dz);
      // 頭朝撞到的反方向躺（腳朝機車）
      ch.root.rotation.set(-lie * Math.PI / 2, cp < 0.75 ? away + Math.PI + (1 - fly) * Math.PI * 2 : Math.atan2(b.x - s.x, b.z - s.z), 0);
      if (lie > 0) ch.poseSprawl(time, lie);
      else ch.poseWalk(0, 0, false);
      if (cp > 0.15 && cp < 0.9) {
        // 星星在頭的位置轉圈（仰躺時頭在腳的「後面」= 甩出去的方向）
        this.stars.setEnabled(true);
        const hx = s.x + crash.dx * 1.25 * lie, hz = s.z + crash.dz * 1.25 * lie;
        this.stars.position.set(hx, s.y + 0.55 + (1 - lie) * 1.1, hz);
        this.stars.rotation.y = time * 6;
      }
      this.shadowChar.isVisible = true;
      this.shadowChar.position.set(s.x + crash.dx * 0.6 * lie, s.y + 0.03, s.z + crash.dz * 0.6 * lie);
    } else if (riding) {
      if (ch.root.parent !== this.scooter.tilt) {
        ch.root.parent = this.scooter.tilt;
        ch.root.position.set(0, 0.45, -0.25);
        ch.root.rotation.set(0, 0, 0);
      }
      ch.poseRide();
      // 坐在警車裡就看不到人
      ch.root.setEnabled(!this.car);
      this.shadowChar.isVisible = false;
    } else {
      ch.root.setEnabled(true);
      if (ch.root.parent) ch.root.parent = null;
      ch.root.position.set(s.x, s.y, s.z);
      ch.root.rotation.y = s.heading;
      if (s.knock) {
        // 被撞飛：在空中翻滾，落地後趴著滑
        const k = s.knock;
        ch.root.rotation.y = Math.atan2(-k.vx, -k.vz);
        ch.root.rotation.x = k.h > 0 ? -time * 12 : -Math.PI / 2;
        ch.root.position.y = s.y + (k.h > 0 ? 0.4 : 0.15);
        ch.poseSprawl(time, 1);
        this.shadowChar.isVisible = true;
        this.shadowChar.position.set(s.x, s.y - k.h + 0.03, s.z);
        this.syncCargo(s, false, time);
        this.stars.setEnabled(true);
        this.stars.position.set(s.x, s.y + 1.2, s.z);
        this.stars.rotation.y = time * 6;
        return;
      }
      ch.root.rotation.x = 0;
      const speed = s.mode === 'walk' ? s.walkSpeed : 2;
      this.walkPhase += speed * dt * 2.2;
      ch.poseWalk(this.walkPhase, clamp(speed / CONFIG.walk.speed, 0, 1.2), s.hand.length > 0);
      this.shadowChar.isVisible = true;
      this.shadowChar.position.set(s.x, s.y + 0.03, s.z);
    }
    this.syncCargo(s, riding, time);
    // 被假包裹彈飛、踩到香蕉皮：頭上冒星星
    if (!crash && (s.stun > 0 || s.spin > 0)) {
      this.stars.setEnabled(true);
      const rx = riding ? b.x : s.x, rz = riding ? b.z : s.z;
      this.stars.position.set(rx, (riding ? bikeY : s.y) + 2.0, rz);
      this.stars.rotation.y = time * 6;
    }
  }
}
