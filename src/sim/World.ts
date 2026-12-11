import { CONFIG } from '../config/config';
import { Rng } from '../core/rng';
import { MapData } from '../map/MapData';
import { bikeOrders, createCourier, handOrders, setNotice, stepCourier, type CourierMode, type CourierState } from './Courier';
import { canCarryOnFoot, cargoWeight, OrderFactory, urgentLimitSec, type Order } from './Orders';
import { emptyInput, type PlayerInput } from './types';

export type Phase = 'intro' | 'countdown' | 'playing' | 'results';

/** 遊戲事件：給畫面做特效、音效、提示。連線時用「可靠通道」送。 */
export type GameEvent =
  | { type: 'pickup'; courierId: string; order: Order }
  | { type: 'doorbell'; courierId: string; order: Order; who: string }
  | { type: 'deliveryCancelled'; courierId: string; order: Order }
  | { type: 'delivered'; courierId: string; order: Order; points: number; onTime: boolean; rush: boolean }
  | { type: 'urgentSpawn'; order: Order }
  | { type: 'urgentExpired'; order: Order; courierId: string | null }
  | { type: 'phase'; phase: Phase }
  | { type: 'rushHour' }
  | { type: 'crash'; courierId: string };

/** 世界快照：房主之後會每秒 20 次把它廣播給房客。 */
export interface WorldSnapshot {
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
}

export type InteractionKind = 'pickup' | 'deliver' | 'takeFromBike' | 'needDismount';
export interface Interaction { kind: InteractionKind; order: Order }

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
  private round = 0;
  private prevMode = new Map<string, CourierMode>();

  constructor(map: MapData, seed = 1) {
    this.map = map;
    this.rng = new Rng(seed);
    this.orders = new OrderFactory(map, this.rng);
  }

  addCourier(id: string, name: string, color: string, offsetIndex = 0): CourierState {
    const s = this.map.warehouseSpawn;
    const c = createCourier(id, name, color, s.x + (offsetIndex - 1) * 3, s.z, s.heading);
    this.couriers.push(c);
    this.fillBoard(c);
    return c;
  }

  /** 開始新的一局：所有人回到倉庫、清空貨物與分數 */
  startRound() {
    this.round++;
    this.phase = 'intro';
    this.phaseTime = 0;
    this.introLine = INTRO_LINES[(this.round - 1 + Math.floor(this.rng.next() * INTRO_LINES.length)) % INTRO_LINES.length];
    this.urgent = null;
    this.rushAnnounced = false;
    this.nextUrgentAt = CONFIG.delivery.urgentStartSec;
    const s = this.map.warehouseSpawn;
    this.couriers.forEach((old, i) => {
      const c = createCourier(old.id, old.name, old.color, s.x + (i - 1) * 3, s.z, s.heading);
      c.lastToggleCount = old.lastToggleCount;
      Object.assign(old, c);
      this.fillBoard(old);
    });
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
      const raw = this.inputs.get(c.id) ?? emptyInput();
      const input = canMove ? raw : { ...emptyInput(), cameraYaw: raw.cameraYaw, toggleBikeCount: c.lastToggleCount };
      stepCourier(c, input, this.map, dt);
      const prev = this.prevMode.get(c.id);
      if (prev === 'dismounting' && c.mode === 'walk') this.grabForNearestDropoff(c);
      if (prev !== 'crashed' && c.mode === 'crashed') this.events.push({ type: 'crash', courierId: c.id });
      this.prevMode.set(c.id, c.mode);
      if (c.mode === 'ride' && cargoWeight(c.cargo) > CONFIG.cargo.bikeLegalLoad) for (const o of c.cargo) o.overloaded = true;
      if (canMove) {
        this.stepWaiting(c, dt);
        this.stepInteraction(c, input, dt);
      }
    }
    if (canMove) this.stepOrders();
  }

  // ---------------------------------------------------------------------------
  // 取貨、送貨
  // ---------------------------------------------------------------------------
  private stepInteraction(c: CourierState, input: PlayerInput, dt: number) {
    const it = c.interact;
    const busy = c.mode === 'mounting' || c.mode === 'dismounting' || c.mode === 'crashed' || c.waiting !== null;
    const found = busy ? null : this.findInteraction(c);
    const target = found && found.kind !== 'needDismount' ? found : null;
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

  private nearPoint(c: CourierState, pid: number, extra = 0) {
    const p = this.map.points[pid];
    return Math.hypot(p.x - c.x, p.z - c.z) <= CONFIG.delivery.interactRange + extra;
  }

  /**
   * 找出這位送貨員現在可以做的事。
   * 送貨：一定要下車、把貨拿在手上走過去；騎車到目的地只會提示「要下車」。
   */
  findInteraction(c: CourierState): Interaction | null {
    if (c.waiting) return null;
    const walking = c.mode === 'walk';
    if (walking) {
      for (const o of handOrders(c)) if (this.nearPoint(c, o.dropoffId)) return { kind: 'deliver', order: o };
    }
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
    };
  }
}
