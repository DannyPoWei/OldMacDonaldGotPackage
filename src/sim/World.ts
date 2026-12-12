import { CONFIG } from '../config/config';
import { Rng } from '../core/rng';
import { MapData } from '../map/MapData';
import { bikeOrders, createCourier, handOrders, setNotice, stepCourier, type CourierMode, type CourierState } from './Courier';
import { canCarryOnFoot, cargoWeight, OrderFactory, urgentLimitSec, type Order } from './Orders';
import { emptyInput, type Difficulty, type PlayerInput, type PlayerRole } from './types';
import { Pedestrians, type Pedestrian } from './Pedestrians';
import { Enforcement, type Case, type EnforcementEvent, type TowJob } from './Enforcement';
import { RoadNav } from './RoadNav';
import { PoliceBrain } from './AiBrains';
import { CourierBrain } from './AiCourier';
import { Rivalry, type Banana, type DroppedCargo, type ItemBox, type RivalryEvent } from './Rivalry';
import { VIOLATIONS, setJamCheck } from './Violations';
import { Traffic, type Jam, type Npc, type TrafficEvent } from './Traffic';
import { setTrafficGap } from './AiDriver';
import { collideVehicles } from './VehicleCollision';
import { alertLevelFor, alertSpeedMul, alertTicketRange } from './Alert';

export type Phase = 'intro' | 'countdown' | 'playing' | 'results';

/** 遊戲事件：給畫面做特效、音效、提示。連線時用「可靠通道」送。 */
export type GameEvent =
  | TrafficEvent
  | { type: 'pickup'; courierId: string; order: Order }
  | { type: 'doorbell'; courierId: string; order: Order; who: string }
  | { type: 'deliveryCancelled'; courierId: string; order: Order }
  | { type: 'delivered'; courierId: string; order: Order; points: number; onTime: boolean; rush: boolean }
  | { type: 'urgentSpawn'; order: Order }
  | { type: 'urgentExpired'; order: Order; courierId: string | null }
  | { type: 'phase'; phase: Phase }
  | { type: 'rushHour' }
  | { type: 'crash'; courierId: string }
  | { type: 'vehicleHit'; a: string; b: string; impact: number }
  | { type: 'policeFoul'; policeId: string; courierId: string; penalty: number }
  | { type: 'bikeKnocked'; policeId: string; courierId: string }
  | { type: 'alertUp'; level: number }
  | EnforcementEvent
  | RivalryEvent;

/** 世界快照：房主之後會每秒 20 次把它廣播給房客。 */
export interface WorldSnapshot {
  npcs: Npc[];
  jams: Jam[];
  tick: number;
  time: number;
  phase: Phase;
  /** 目前階段已經過幾秒 */
  phaseTime: number;
  /** 本局剩餘秒數 */
  remaining: number;
  introLine: string;
  urgent: Order | null;
  couriers: CourierState[];
  /** 待處理的報案（只有警察看得到） */
  cases: Case[];
  tows: TowJob[];
  pedestrians: Pedestrian[];
  round: number;
  /** 警戒等級 0..5 */
  alertLevel: number;
  /** 掉在地上的貨（含假包裹）、道具箱、香蕉皮 */
  dropped: DroppedCargo[];
  boxes: ItemBox[];
  bananas: Banana[];
  difficulty: Difficulty;
}

export type InteractionKind = 'pickup' | 'deliver' | 'takeFromBike' | 'needDismount';
export type Interaction =
  | { kind: InteractionKind; order: Order }
  | { kind: 'payTow' }
  | { kind: 'pickupDropped'; drop: DroppedCargo }
  | { kind: 'ticket'; target: CourierState; cases: number }
  | { kind: 'ticketNeedWalk'; target: CourierState }
  | { kind: 'ticketProtected'; target: CourierState }
  | { kind: 'clearClue'; target: CourierState };


const RECIPIENTS = ['阿嬤', '林先生', '老闆娘', '小朋友', '工讀生', '張太太', '大學生', '阿伯'];

const INTRO_LINES = [
  '今天貨很多，誰送得最多，晚上請喝珍奶！',
  '冰箱要直立載啊！……算了你們自己看著辦。',
  '聽說警察今天心情不好，騎慢一點……或不要被看到。',
  '我的西瓜要是摔破，從你薪水扣！',
  '最後一分鐘是尖峰時段，送一件抵一件半！',
  '阿嬤的電鍋等很久了，快去！',
];

/**
 * 整個遊戲世界的模擬（不含畫面）。
 * 單人模式在本機跑；好友房時只有房主跑這個，房客只送輸入、收快照。
 */
export class World {
  readonly map: MapData;
  tick = 0;
  time = 0;
  phase: Phase = 'intro';
  phaseTime = 0;
  introLine = INTRO_LINES[0];
  urgent: Order | null = null;
  private nextUrgentAt = 0;
  private rushAnnounced = false;
  readonly couriers: CourierState[] = [];
  readonly events: GameEvent[] = [];
  private inputs = new Map<string, PlayerInput>();
  private rng: Rng;
  private orders: OrderFactory;
  round = 0;
  private prevMode = new Map<string, CourierMode>();
  readonly peds: Pedestrians;
  readonly enf: Enforcement;
  readonly nav: RoadNav;
  private brains = new Map<string, PoliceBrain | CourierBrain>();
  readonly rivalry: Rivalry;
  readonly traffic: Traffic;
  difficulty: Difficulty = 'medium';
  private peaceAcc = 0;

  constructor(map: MapData, seed = 1) {
    this.map = map;
    this.rng = new Rng(seed);
    this.orders = new OrderFactory(map, this.rng);
    this.nav = new RoadNav(map);
    this.peds = new Pedestrians(map, new Rng(seed + 7));
    this.enf = new Enforcement(map, this.peds);
    this.rivalry = new Rivalry(map, this.nav, new Rng(seed + 13));
    this.traffic = new Traffic(map, this.nav, new Rng(seed + 21));
    this.traffic.reset();
    setJamCheck((x, z) => this.traffic.jamAt(x, z) !== null);
    setTrafficGap((c) => {
      const b = c.bike;
      const car = c.role === 'police';
      // 開警笛的警車：車子會讓路，只看正前方
      const hw = car ? (c.siren ? 0.5 : 0.9) : 0.4;
      return this.traffic.gapAhead(b.x, b.z, b.heading, hw, car ? 2.2 : 0.95, 18, this.couriers.filter((o) => o.ai && o !== c && o.mode === 'ride'), -1, c.id);
    });
  }

  addCourier(id: string, name: string, color: string, offsetIndex = 0): CourierState {
    const s = this.map.warehouseSpawn;
    const c = createCourier(id, name, color, s.x + (offsetIndex - 1) * 3, s.z, s.heading);
    this.couriers.push(c);
    this.fillBoard(c);
    return c;
  }

  get localRoleOf() {
    return (id: string) => this.couriers.find((c) => c.id === id)?.role ?? 'courier';
  }

  /**
   * 開始新的一局：所有人回到起點、清空貨物與分數。
   * localRole：真人玩家這局當送貨員還是警察；缺的角色由電腦補（第 3 階段：AI 警察或違規機車）。
   */
  startRound(roles: PlayerRole | Record<string, PlayerRole> = 'courier', difficulty: Difficulty = this.difficulty) {
    const roleOf = (id: string): PlayerRole => (typeof roles === 'string' ? roles : roles[id] ?? 'courier');
    this.difficulty = difficulty;
    const lvl = CONFIG.ai[difficulty];
    this.round++;
    this.phase = 'intro';
    this.phaseTime = 0;
    this.introLine = INTRO_LINES[(this.round - 1 + Math.floor(this.rng.next() * INTRO_LINES.length)) % INTRO_LINES.length];
    this.urgent = null;
    this.rushAnnounced = false;
    this.nextUrgentAt = CONFIG.delivery.urgentStartSec;
    const s = this.map.warehouseSpawn;
    const ps = this.map.policeSpawn;
    // 一局 4 人：1 警察 + 3 送貨員；真人不夠的由電腦補
    const humans = this.couriers.filter((c) => !c.ai);
    this.couriers.length = 0;
    this.brains.clear();
    this.couriers.push(...humans);
    for (const h of humans) h.role = roleOf(h.id);
    const ai = CONFIG.ai;
    if (!humans.some((h) => h.role === 'police')) {
      const p = createCourier('ai-police', '警察阿北', '#2f6fd6', ps.x, ps.z, ps.heading);
      p.role = 'police';
      p.ai = true;
      this.couriers.push(p);
      this.brains.set(p.id, new PoliceBrain(this.map, this.nav, new Rng(this.round * 31 + 5), lvl));
    }
    const need = 3 - humans.filter((h) => h.role === 'courier').length;
    for (let i = 0; i < need; i++) {
      const b = createCourier(`ai${i + 1}`, ai.names[i % ai.names.length], ai.colors[i % ai.colors.length], 0, 0, 0);
      b.ai = true;
      this.couriers.push(b);
      this.brains.set(b.id, new CourierBrain(this.map, this.nav, new Rng(this.round * 97 + i * 13), lvl, i * 1.8));
    }
    let ci = 0;
    this.couriers.forEach((old) => {
      const police = old.role === 'police';
      const i = police ? 0 : ci++;
      // 送貨員都從王老先生倉庫前出發，並排
      const x = police ? ps.x : s.x + (i - 1.5) * 2.6;
      const z = police ? ps.z : s.z;
      const c = createCourier(old.id, old.name, old.color, x, z, police ? ps.heading : s.heading);
      c.role = old.role;
      c.ai = old.ai;
      // 真人的按鍵計數器延續（電腦每局重新從 0 數）
      if (!old.ai) {
        c.lastToggleCount = old.lastToggleCount;
        c.lastHornCount = old.lastHornCount;
        c.lastItemCount = old.lastItemCount;
        c.lastReportCount = old.lastReportCount;
      }
      Object.assign(old, c);
      if (old.role === 'courier') this.fillBoard(old);
    });
    this.enf.reset();
    this.rivalry.reset();
    this.traffic.reset();
    this.prevMode.clear();
    this.peaceAcc = 0;
    this.events.push({ type: 'phase', phase: 'intro' });
  }

  setInput(playerId: string, input: PlayerInput) {
    this.inputs.set(playerId, input);
  }

  /** 已經過的遊戲秒數（從「開始」算起） */
  get roundElapsed() {
    return this.phase === 'playing' ? this.phaseTime : this.phase === 'results' ? CONFIG.round.playSec : 0;
  }

  get remaining() {
    return Math.max(0, CONFIG.round.playSec - this.roundElapsed);
  }

  get isRushHour() {
    return this.phase === 'playing' && this.remaining <= CONFIG.delivery.rushHourSec;
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.phaseTime = 0;
    this.events.push({ type: 'phase', phase: p });
  }

  step(dt: number) {
    this.tick++;
    this.time += dt;
    this.phaseTime += dt;
    const r = CONFIG.round;
    if (this.phase === 'intro' && this.phaseTime >= r.introSec) this.setPhase('countdown');
    else if (this.phase === 'countdown' && this.phaseTime >= r.countdownSec) this.setPhase('playing');
    else if (this.phase === 'playing' && this.phaseTime >= r.playSec) this.setPhase('results');

    const canMove = this.phase === 'playing';
    for (const c of this.couriers) {
      const raw = c.ai ? (canMove ? this.thinkAi(c, dt) : null) : this.inputs.get(c.id);
      const keep = { toggleBikeCount: c.lastToggleCount, hornCount: c.lastHornCount, itemCount: c.lastItemCount, reportCount: c.lastReportCount };
      const r = raw ?? { ...emptyInput(), ...keep };
      const input = canMove ? r : { ...emptyInput(), cameraYaw: r.cameraYaw, ...keep };
      if (canMove && c.role === 'courier') this.stepRivalInput(c, input);
      stepCourier(c, input, this.map, dt, this.time);
      const prev = this.prevMode.get(c.id);
      if (prev === 'dismounting' && c.mode === 'walk' && c.role === 'courier') this.grabForNearestDropoff(c);
      if (prev !== 'crashed' && c.mode === 'crashed') this.events.push({ type: 'crash', courierId: c.id });
      this.prevMode.set(c.id, c.mode);
      if (c.mode === 'ride' && cargoWeight(c.cargo) > CONFIG.cargo.bikeLegalLoad) for (const o of c.cargo) o.overloaded = true;
      if (canMove) {
        if (c.role === 'police') this.stepPoliceInteraction(c, input, dt);
        else {
          this.stepWaiting(c, dt);
          this.stepInteraction(c, input, dt);
        }
      }
    }
    if (canMove) {
      for (const h of collideVehicles(this.couriers, this.map)) {
        this.events.push({ type: 'vehicleHit', a: h.a, b: h.b, impact: h.impact });
        // 撞貨：撞上載著貨的對手，對手掉一件貨
        const att = this.couriers.find((c) => c.id === h.aggressor);
        const vic = this.couriers.find((c) => c.id === (h.aggressor === h.a ? h.b : h.a));
        if (h.parked) {
          if (att && vic) this.events.push({ type: 'bikeKnocked', policeId: att.id, courierId: vic.id });
          continue;
        }
        if (att && vic && (vic.mode === 'ride' || vic.mode === 'crashed')) this.rivalry.ram(att, vic, h.impact, this.time);
        // 警察撞倒沒有違規（沒有待處理案件）的送貨員：扣分
        if (h.downed && att && vic && att.role === 'police' && vic.role === 'courier' && this.enf.pendingFor(vic.id).length === 0) {
          const pen = CONFIG.police.hitInnocentPenalty;
          att.score -= pen;
          setNotice(att, `撞倒守法的${vic.name}！−${pen} 分`, 2.5);
          this.events.push({ type: 'policeFoul', policeId: att.id, courierId: vic.id, penalty: pen });
        }
      }
      this.traffic.collide(this.couriers);
      this.rivalry.step(this.couriers, this.time);
      this.events.push(...this.rivalry.events.splice(0));
    }
    this.peds.step(dt);
    this.pushWalkersFromPeds();
    this.traffic.step(dt, this.time, this.couriers, this.roundElapsed, this.isRushHour, canMove);
    this.events.push(...this.traffic.events.splice(0));
    if (canMove) {
      this.enf.step(this.couriers, this.time, dt);
      this.events.push(...this.enf.events.splice(0));
      // 警戒等級：送貨員違規越多，警察越強
      const couriers = this.couriers.filter((c) => c.role === 'courier');
      const lv = alertLevelFor(couriers.reduce((s, c) => s + c.strikes, 0), couriers.length);
      if (lv > this.enf.alertLevel) this.events.push({ type: 'alertUp', level: lv });
      this.enf.alertLevel = lv;
      const mul = alertSpeedMul(lv);
      for (const p of this.couriers) p.speedBuff = p.role === 'police' ? mul : 1;
      // 警察：地圖上沒有待處理案件 = 治安良好，持續加分
      if (this.enf.cases.length === 0) {
        this.peaceAcc += CONFIG.police.peacePointsPerSec * dt;
        if (this.peaceAcc >= 1) {
          const pts = Math.floor(this.peaceAcc);
          this.peaceAcc -= pts;
          for (const p of this.couriers) if (p.role === 'police') { p.score += pts; p.stats.peacePoints += pts; }
        }
      }
      this.stepOrders();
    }
  }

  // ---------------------------------------------------------------------------
  // 送貨員互相干擾：搶機車（F）、道具（Q）、檢舉對手（R）
  // ---------------------------------------------------------------------------
  private stepRivalInput(c: CourierState, input: PlayerInput) {
    // 搶機車：步行時按 F，自己的機車不在旁邊、但旁邊有別人沒在騎的機車
    if (input.toggleBikeCount !== c.lastToggleCount && c.mode === 'walk') {
      const own = Math.hypot(c.bike.x - c.x, c.bike.z - c.z);
      if (own > CONFIG.bike.mountRange) {
        const v = this.stealableBikeNear(c);
        if (v) this.rivalry.stealBike(c, v, this.time);
      }
    }
    if (input.itemCount !== c.lastItemCount) {
      c.lastItemCount = input.itemCount;
      if (c.mode === 'ride' || c.mode === 'walk') this.rivalry.useItem(c, this.time);
    }
    if (input.reportCount !== c.lastReportCount) {
      c.lastReportCount = input.reportCount;
      this.reportRival(c);
    }
  }

  /** 走路的玩家不能穿過路人：被路人擋住、推開 */
  private pushWalkersFromPeds() {
    const rr = CONFIG.walk.radius + 0.3;
    for (const c of this.couriers) {
      if (c.mode !== 'walk' || c.knock) continue;
      for (const p of this.peds.list) {
        if (p.state === 'flying' || p.state === 'down') continue;
        const dx = c.x - p.x, dz = c.z - p.z;
        if (Math.abs(dx) > rr || Math.abs(dz) > rr) continue;
        const d = Math.hypot(dx, dz);
        if (d >= rr) continue;
        const nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0;
        c.x += nx * (rr - d);
        c.z += nz * (rr - d);
      }
    }
  }

  /** 本機玩家的畫面提示：可以做的動作、旁邊可搶的機車、是不是在塞車路段 */
  uiFor(id: string): { action: Interaction | null; stealable: CourierState | null; inJam: boolean } {
    const c = this.couriers.find((x) => x.id === id);
    if (!c || this.phase !== 'playing') return { action: null, stealable: null, inJam: false };
    return {
      action: this.findInteraction(c),
      stealable: c.role === 'courier' ? this.stealableBikeNear(c) : null,
      inJam: this.traffic.jamAt(c.mode === 'ride' ? c.bike.x : c.x, c.mode === 'ride' ? c.bike.z : c.z) !== null,
    };
  }

  /** 好友房：玩家離開大廳 */
  removeCourier(id: string) {
    const i = this.couriers.findIndex((c) => c.id === id);
    if (i >= 0) this.couriers.splice(i, 1);
    this.brains.delete(id);
    this.inputs.delete(id);
  }

  /** 好友房：玩家在遊戲中斷線，由電腦接手到這局結束 */
  makeAi(id: string) {
    const c = this.couriers.find((x) => x.id === id);
    if (!c || c.ai) return;
    c.ai = true;
    c.name = `${c.name}（電腦）`;
    const lvl = CONFIG.ai[this.difficulty];
    this.brains.set(id, c.role === 'police'
      ? new PoliceBrain(this.map, this.nav, new Rng(this.round * 31 + 7), lvl)
      : new CourierBrain(this.map, this.nav, new Rng(this.round * 97 + 71), lvl, 0));
    this.inputs.delete(id);
  }

  /** 旁邊別人沒在騎的機車（可以搶） */
  stealableBikeNear(c: CourierState): CourierState | null {
    let best: CourierState | null = null, bd = CONFIG.bike.mountRange;
    for (const v of this.couriers) {
      if (v === c || v.role !== 'courier' || v.mode !== 'walk' || v.impounded) continue;
      const d = Math.hypot(v.bike.x - c.x, v.bike.z - c.z);
      if (d <= bd) { bd = d; best = v; }
    }
    return best;
  }

  private reportRival(c: CourierState) {
    const rc = CONFIG.rivalry;
    if (c.reportsLeft <= 0) { setNotice(c, '這局的檢舉次數用完了', 2); return; }
    const cx = c.mode === 'ride' ? c.bike.x : c.x, cz = c.mode === 'ride' ? c.bike.z : c.z;
    for (const r of this.couriers) {
      if (r === c || r.role !== 'courier') continue;
      const rx = r.mode === 'ride' ? r.bike.x : r.x, rz = r.mode === 'ride' ? r.bike.z : r.z;
      if (Math.hypot(rx - cx, rz - cz) > rc.reportRange) continue;
      const type = this.enf.reportByRival(c, r, this.time);
      if (!type) continue;
      c.reportsLeft--;
      c.score += rc.reportReward;
      c.stats.rivalReports++;
      setNotice(c, `檢舉成功！${r.name}${VIOLATIONS[type].name} +${rc.reportReward}`, 2.5);
      this.events.push({ type: 'rivalReported', reporterId: c.id, offenderId: r.id, violation: VIOLATIONS[type].name });
      this.events.push(...this.enf.events.splice(0));
      return;
    }
    setNotice(c, `附近 ${rc.reportRange} 公尺內沒有對手剛剛違規`, 2);
  }

  // ---------------------------------------------------------------------------
  // 取貨、送貨
  // ---------------------------------------------------------------------------
  private stepInteraction(c: CourierState, input: PlayerInput, dt: number) {
    const it = c.interact;
    const busy = c.mode === 'mounting' || c.mode === 'dismounting' || c.mode === 'crashed' || c.waiting !== null;
    const found = busy ? null : this.findInteraction(c);
    if (found?.kind === 'payTow') {
      if (!input.interactHeld) { it.kind = null; it.progress = 0; return; }
      it.kind = 'payTow';
      it.progress += dt / CONFIG.delivery.interactHoldSec;
      if (it.progress >= 1) { it.kind = null; it.progress = 0; this.enf.payTow(c); }
      return;
    }
    if (found?.kind === 'pickupDropped') {
      if (!input.interactHeld) { it.kind = null; it.progress = 0; return; }
      const look = found.drop.look;
      if (cargoWeight(c.cargo) + look.weight > CONFIG.cargo.bikeMaxLoad) { setNotice(c, '外送箱裝不下了！'); return; }
      if (c.mode === 'walk' && !canCarryOnFoot(cargoWeight(handOrders(c)), look.weight)) { setNotice(c, '手上拿不下了！'); return; }
      if (it.kind !== 'pickupDropped' || it.orderId !== found.drop.id) { it.kind = 'pickupDropped'; it.orderId = found.drop.id; it.progress = 0; }
      it.progress += dt / CONFIG.delivery.interactHoldSec;
      if (it.progress >= 1) { it.kind = null; it.progress = 0; this.rivalry.pickDropped(c, found.drop, this.time, this.phaseTime); }
      return;
    }
    const target = found && 'order' in found && found.kind !== 'needDismount' ? found : null;
    if (!input.interactHeld || !target || (it.kind && (it.kind !== target.kind || it.orderId !== target.order.id))) {
      it.kind = null;
      it.progress = 0;
      if (!input.interactHeld || !target) {
        if (input.interactHeld && found?.kind === 'needDismount' && c.noticeTimer <= 0) {
          setNotice(c, '要下車把貨拿過去！先把機車停好（按 F 下車）');
        }
        return;
      }
    }
    // 拿不動／載不下
    if (target.kind === 'pickup' || target.kind === 'takeFromBike') {
      const w = target.order.weight;
      if (target.kind === 'pickup' && cargoWeight(c.cargo) + w > CONFIG.cargo.bikeMaxLoad) {
        setNotice(c, `外送箱裝不下了！總共最多 ${CONFIG.cargo.bikeMaxLoad} 單位`);
        return;
      }
      if (c.mode === 'walk' && !canCarryOnFoot(cargoWeight(handOrders(c)), w)) {
        setNotice(c, `手上拿不下了！步行最多 ${CONFIG.cargo.walkMaxLoad} 單位（空手可以硬搬一件重件）`);
        return;
      }
    }
    it.kind = target.kind as 'pickup' | 'deliver' | 'takeFromBike';
    it.orderId = target.order.id;
    it.progress += dt / CONFIG.delivery.interactHoldSec;
    if (it.progress < 1) return;
    it.kind = null;
    it.progress = 0;
    if (target.kind === 'pickup') this.pickup(c, target.order);
    else if (target.kind === 'takeFromBike') {
      c.hand.push(target.order.id);
      setNotice(c, `從車上拿起：${target.order.item}`, 1.5);
    } else this.ringDoorbell(c, target.order);
  }

  private thinkAi(c: CourierState, dt: number): PlayerInput {
    const b = this.brains.get(c.id)!;
    if (b instanceof PoliceBrain) return b.think(c, this.couriers, this.enf, this.time, dt);
    return b.think(c, this, dt);
  }

  /** 警察：附近有沒有可以開單的送貨員 */
  private clueCd = new Map<string, number>();

  private findTicket(c: CourierState): Interaction | null {
    const range = alertTicketRange(this.enf.alertLevel);
    const t = this.enf.ticketTarget(c, this.couriers, range);
    if (!t) {
      // 旁邊有通緝犯但還在保護時間內：提示「無法取締」
      const px = c.mode === 'ride' ? c.bike.x : c.x, pz = c.mode === 'ride' ? c.bike.z : c.z;
      const p = this.couriers.find((o) => o.role === 'courier' && o.protectedFor > 0 && this.enf.pendingFor(o.id).length > 0 &&
        Math.hypot((o.mode === 'ride' ? o.bike.x : o.x) - px, (o.mode === 'ride' ? o.bike.z : o.z) - pz) <= range + 4);
      if (p) return { kind: 'ticketProtected', target: p };
      // 站在舊線索的圈裡：按 E 清掉
      const k = this.enf.clueAt(c, this.time);
      const who = k && this.couriers.find((o) => o.id === k.offenderId);
      return who ? { kind: 'clearClue', target: who } : null;
    }
    // 不管對方騎車或走路，警察都要下車才能開單
    if (c.mode !== 'walk') return { kind: 'ticketNeedWalk', target: t };
    return { kind: 'ticket', target: t, cases: this.enf.pendingFor(t.id).length };
  }

  private stepPoliceInteraction(c: CourierState, input: PlayerInput, _dt: number) {
    const it = c.interact;
    it.kind = null;
    it.progress = 0;
    const busy = c.mode === 'mounting' || c.mode === 'dismounting';
    const f = busy ? null : this.findTicket(c);
    if (!f || !input.interactHeld) return;
    if (f.kind === 'ticketNeedWalk') {
      if (c.noticeTimer <= 0) setNotice(c, '要先下車（按 F）才能開單');
      return;
    }
    if (f.kind === 'clearClue') {
      // 按一下清一條（按住不會連續清掉疊在一起的好幾條）
      if ((this.clueCd.get(c.id) ?? 0) > this.time) return;
      this.clueCd.set(c.id, this.time + 0.8);
      this.enf.clearClue(f.target.id);
      setNotice(c, `清掉${f.target.name}的舊線索（還在通緝名單上）`, 2.5);
      return;
    }
    if (f.kind !== 'ticket') return;
    // 下車靠近按 E：立刻開單，不用讀進度
    this.enf.issueTicket(c, f.target, (orders) => {
      if (orders.includes(this.urgent!)) this.urgent = null;
      if (!f.target.ai) this.fillBoard(f.target);
    });
  }

  private nearPoint(c: CourierState, pid: number, extra = 0) {
    const p = this.map.points[pid];
    return Math.hypot(p.x - c.x, p.z - c.z) <= CONFIG.delivery.interactRange + extra;
  }

  /**
   * 找出這位送貨員現在可以做的事。
   * 送貨：一定要下車、把貨拿在手上走過去；騎車到目的地只會提示「要下車」。
   */
  findInteraction(c: CourierState): Interaction | null {
    if (c.role === 'police') return this.findTicket(c);
    if (c.waiting) return null;
    if (c.impounded && c.mode === 'walk' && this.enf.nearTowYard(c)) return { kind: 'payTow' };
    const walking = c.mode === 'walk';
    if (walking) {
      for (const o of handOrders(c)) if (this.nearPoint(c, o.dropoffId)) return { kind: 'deliver', order: o };
    }
    const drop = this.rivalry.nearestDropped(c);
    if (drop && c.mode !== 'crashed') return { kind: 'pickupDropped', drop };
    if (this.urgent && this.nearPoint(c, this.urgent.pickupId)) return { kind: 'pickup', order: this.urgent };
    for (const o of c.board) if (this.nearPoint(c, o.pickupId)) return { kind: 'pickup', order: o };
    if (walking) {
      const onBike = bikeOrders(c);
      if (onBike.length && Math.hypot(c.bike.x - c.x, c.bike.z - c.z) <= CONFIG.bike.mountRange) {
        // 優先拿「目的地離這裡最近」的貨
        onBike.sort((a, b) => this.distTo(c, a.dropoffId) - this.distTo(c, b.dropoffId));
        return { kind: 'takeFromBike', order: onBike[0] };
      }
    } else {
      for (const o of c.cargo) if (this.nearPoint(c, o.dropoffId, 4)) return { kind: 'needDismount', order: o };
    }
    return null;
  }

  private distTo(c: CourierState, pid: number) {
    const p = this.map.points[pid];
    return Math.hypot(p.x - c.x, p.z - c.z);
  }

  /** 下車時自動拿起「目的地就在附近」的貨（拿得動的話） */
  private grabForNearestDropoff(c: CourierState) {
    const onBike = bikeOrders(c).sort((a, b) => this.distTo(c, a.dropoffId) - this.distTo(c, b.dropoffId));
    const taken: string[] = [];
    for (const o of onBike) {
      if (this.distTo(c, o.dropoffId) > CONFIG.delivery.handGrabRadius) break;
      if (!canCarryOnFoot(cargoWeight(handOrders(c)), o.weight)) continue;
      c.hand.push(o.id);
      taken.push(o.item);
    }
    if (taken.length) setNotice(c, `拿起：${taken.join('、')}，走過去送貨吧`, 2);
  }

  private pickup(c: CourierState, o: Order) {
    o.pickedAt = this.phaseTime;
    c.cargo.push(o);
    if (c.mode === 'walk') c.hand.push(o.id);
    if (o === this.urgent) {
      this.urgent = null;
      o.expiresAt = null;
    } else {
      c.board = c.board.filter((b) => b !== o);
      this.fillBoard(c);
    }
    c.stats.maxLoad = Math.max(c.stats.maxLoad, cargoWeight(c.cargo));
    this.events.push({ type: 'pickup', courierId: c.id, order: o });
  }

  /** 按門鈴：等警衛或收件人出來（隨機秒數） */
  private ringDoorbell(c: CourierState, o: Order) {
    const d = CONFIG.delivery;
    const p = this.map.points[o.dropoffId];
    const guard = this.rng.chance(d.guardChance);
    const who = guard ? `${p.name}的警衛` : this.rng.pick(RECIPIENTS);
    const total = this.rng.range(d.recipientWaitSec[0], d.recipientWaitSec[1]);
    c.waiting = { orderId: o.id, remaining: total, total, who };
    this.events.push({ type: 'doorbell', courierId: c.id, order: o, who });
  }

  private stepWaiting(c: CourierState, dt: number) {
    const w = c.waiting;
    if (!w) return;
    const o = c.cargo.find((x) => x.id === w.orderId);
    if (!o || !c.hand.includes(o.id) || c.mode !== 'walk' || !this.nearPoint(c, o.dropoffId, 1.5)) {
      c.waiting = null;
      if (o) {
        setNotice(c, `${w.who}出來沒看到人……要在原地等喔！`, 3);
        this.events.push({ type: 'deliveryCancelled', courierId: c.id, order: o });
      }
      return;
    }
    w.remaining -= dt;
    if (w.remaining <= 0) {
      c.waiting = null;
      this.deliver(c, o);
    }
  }

  private deliver(c: CourierState, o: Order) {
    const d = CONFIG.delivery;
    const elapsed = this.phaseTime - (o.pickedAt ?? this.phaseTime);
    let points = o.base;
    let onTime = false;
    if (o.urgent) {
      points *= d.urgentMultiplier;
      onTime = true;
    } else {
      const ratio = Math.max(0, Math.min(1, (o.suggestedSec - elapsed) / o.suggestedSec));
      onTime = elapsed <= o.suggestedSec;
      points += o.base * d.onTimeBonusMax * ratio;
    }
    const rush = this.isRushHour;
    if (rush) points *= d.rushHourMultiplier;
    points = Math.round(points);
    c.cargo = c.cargo.filter((x) => x !== o);
    c.hand = c.hand.filter((id) => id !== o.id);
    c.score += points;
    c.stats.delivered++;
    if (onTime) c.stats.onTime++;
    if (o.urgent) c.stats.urgentDelivered++;
    if (o.overloaded) c.stats.overloadedDeliveries++;
    c.stats.bestDelivery = Math.max(c.stats.bestDelivery, points);
    this.events.push({ type: 'delivered', courierId: c.id, order: o, points, onTime, rush });
  }

  private fillBoard(c: CourierState) {
    while (c.board.length < CONFIG.delivery.boardSize) {
      const avoid = c.board.map((o) => o.pickupId).filter((id) => id !== 0);
      const o = this.orders.create(false, this.phaseTime, avoid);
      // 顏色不要跟身上的貨、其他訂單重複
      const used = new Set([...c.board, ...c.cargo].map((x) => x.color));
      o.color = CONFIG.delivery.orderColors.find((col) => !used.has(col)) ?? o.color;
      c.board.push(o);
    }
  }

  private stepOrders() {
    const d = CONFIG.delivery;
    const t = this.phaseTime;
    // 急件：第 2 分鐘起每 45 秒一筆，大家搶
    if (t >= this.nextUrgentAt) {
      this.nextUrgentAt += d.urgentIntervalSec;
      if (this.urgent) this.events.push({ type: 'urgentExpired', order: this.urgent, courierId: null });
      this.urgent = this.orders.create(true, t);
      this.events.push({ type: 'urgentSpawn', order: this.urgent });
    }
    // 取了急件卻逾時：訂單取消，0 分
    for (const c of this.couriers) {
      for (const o of c.cargo) {
        if (o.urgent && o.pickedAt !== null && t - o.pickedAt > urgentLimitSec(o)) {
          c.cargo = c.cargo.filter((x) => x !== o);
          c.hand = c.hand.filter((id) => id !== o.id);
          if (c.waiting?.orderId === o.id) c.waiting = null;
          setNotice(c, `急件「${o.item}」逾時，訂單取消了…`, 3);
          this.events.push({ type: 'urgentExpired', order: o, courierId: c.id });
        }
      }
    }
    if (this.isRushHour && !this.rushAnnounced) {
      this.rushAnnounced = true;
      this.events.push({ type: 'rushHour' });
    }
  }

  /** 取出並清空事件（畫面每幀呼叫） */
  drainEvents(): GameEvent[] {
    return this.events.splice(0, this.events.length);
  }

  snapshot(): WorldSnapshot {
    return {
      tick: this.tick,
      time: this.time,
      phase: this.phase,
      phaseTime: this.phaseTime,
      remaining: this.remaining,
      introLine: this.introLine,
      urgent: this.urgent,
      couriers: this.couriers,
      cases: this.enf.cases,
      tows: this.enf.tows,
      pedestrians: this.peds.list,
      round: this.round,
      alertLevel: this.enf.alertLevel,
      dropped: this.rivalry.dropped,
      boxes: this.rivalry.boxes,
      bananas: this.rivalry.bananas,
      difficulty: this.difficulty,
      npcs: this.traffic.npcs,
      jams: this.traffic.jams,
    };
  }
}
