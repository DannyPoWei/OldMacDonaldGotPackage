import { CONFIG } from '../config/config';
import type { Rng } from '../core/rng';
import type { MapData } from '../map/MapData';
import { bikeOrders, crashCourier, setNotice, type CourierState, type ItemKind } from './Courier';
import type { Order } from './Orders';
import type { RoadNav } from './RoadNav';

/**
 * 第 4 階段：送貨員互相干擾。
 * - 掉在地上的貨（被撞掉、機車被搶時外送箱裡的貨）：任何送貨員都能撿，送達分數歸送達者。
 * - 假包裹：看起來跟掉在地上的貨一模一樣，撿的人被彈飛。
 * - 道具箱：在主要道路上，拿了 20 秒後重生；裡面是香蕉皮或假包裹。
 * - 香蕉皮：踩到的車打滑旋轉。
 */

export interface DroppedCargo {
  id: number;
  x: number;
  z: number;
  /** 真的貨（假包裹是 null） */
  order: Order | null;
  /** 看起來的樣子（假包裹也有） */
  look: { item: string; color: string; weight: number };
  /** 原車主（真貨）或放假包裹的人 */
  ownerId: string;
  placedAt: number;
  expiresAt: number;
}

export interface ItemBox {
  id: number;
  x: number;
  z: number;
  /** 被拿走後何時重生（0 = 在場上） */
  respawnAt: number;
}

export interface Banana {
  id: number;
  x: number;
  z: number;
  ownerId: string;
  placedAt: number;
  expiresAt: number;
}

export type RivalryEvent =
  | { type: 'cargoKnocked'; courierId: string; byId: string; item: string }
  | { type: 'bikeStolen'; thiefId: string; victimId: string; dropped: number }
  | { type: 'itemGot'; courierId: string; item: ItemKind }
  | { type: 'itemUsed'; courierId: string; item: ItemKind }
  | { type: 'slipped'; courierId: string; ownerId: string }
  | { type: 'fakeTrap'; courierId: string; ownerId: string }
  | { type: 'droppedPicked'; courierId: string; ownerId: string; item: string }
  | { type: 'rivalReported'; reporterId: string; offenderId: string; violation: string };

export const ITEM_NAMES: Record<ItemKind, string> = { banana: '🍌 香蕉皮', fake: '📦 假包裹' };

export class Rivalry {
  dropped: DroppedCargo[] = [];
  boxes: ItemBox[] = [];
  bananas: Banana[] = [];
  readonly events: RivalryEvent[] = [];
  private nextId = 1;
  /** 撞貨冷卻：`${攻擊者}>${被撞者}` → 可以再撞的時間 */
  private ramCooldown = new Map<string, number>();

  constructor(private map: MapData, private nav: RoadNav, private rng: Rng) {
    this.placeBoxes();
  }

  reset() {
    this.dropped = [];
    this.bananas = [];
    this.ramCooldown.clear();
    for (const b of this.boxes) b.respawnAt = 0;
  }

  /** 道具箱放在主要道路（路口之間的路段中間） */
  private placeBoxes() {
    const segs: { x: number; z: number; d: number }[] = [];
    for (const n of this.nav.nodes) {
      for (const e of n.edges) {
        if (e.to < n.id || e.dist < 40) continue;
        const m = this.nav.nodes[e.to];
        const main = e.road.width >= 12;
        segs.push({ x: (n.x + m.x) / 2, z: (n.z + m.z) / 2, d: main ? e.dist * 2 : e.dist });
      }
    }
    // 長的主要道路優先，平均撒開
    segs.sort((a, b) => b.d - a.d);
    for (const s of segs) {
      if (this.boxes.length >= CONFIG.items.boxCount) break;
      if (this.boxes.some((b) => Math.hypot(b.x - s.x, b.z - s.z) < 90)) continue;
      this.boxes.push({ id: this.nextId++, x: s.x, z: s.z, respawnAt: 0 });
    }
  }

  /** 每個模擬步：撿道具箱、踩香蕉皮、清掉過期的東西 */
  step(couriers: CourierState[], time: number) {
    const ic = CONFIG.items;
    for (const box of this.boxes) {
      if (box.respawnAt > time) continue;
      for (const c of couriers) {
        if (c.role !== 'courier' || c.item || c.mode === 'crashed') continue;
        const x = c.mode === 'ride' ? c.bike.x : c.x, z = c.mode === 'ride' ? c.bike.z : c.z;
        if (Math.hypot(x - box.x, z - box.z) > ic.pickupRange + (c.mode === 'ride' ? 0.6 : 0)) continue;
        c.item = this.rng.chance(0.55) ? 'banana' : 'fake';
        box.respawnAt = time + ic.respawnSec;
        setNotice(c, `撿到道具：${ITEM_NAMES[c.item]}！按 Q 使用`, 2.5);
        this.events.push({ type: 'itemGot', courierId: c.id, item: c.item });
        break;
      }
    }
    // 香蕉皮：騎車（開車）壓過去就打滑；放的人 1.5 秒內不會踩到自己的
    for (const ban of [...this.bananas]) {
      if (time > ban.expiresAt) { this.bananas = this.bananas.filter((b) => b !== ban); continue; }
      for (const c of couriers) {
        if (c.mode !== 'ride' || Math.abs(c.bike.speed) < 2 || c.spin > 0) continue;
        if (c.id === ban.ownerId && time - ban.placedAt < 1.5) continue;
        const r = ic.bananaRadius + (c.role === 'police' ? 0.6 : 0);
        if (Math.hypot(c.bike.x - ban.x, c.bike.z - ban.z) > r) continue;
        c.spin = ic.bananaSpinSec;
        c.bike.boosting = false;
        c.bumped = 0.6;
        setNotice(c, '🍌 踩到香蕉皮了！', 2);
        this.bananas = this.bananas.filter((b) => b !== ban);
        this.events.push({ type: 'slipped', courierId: c.id, ownerId: ban.ownerId });
        break;
      }
    }
    this.dropped = this.dropped.filter((d) => d.expiresAt > time);
  }

  /** 按 Q：用掉手上的道具（丟在身後） */
  useItem(c: CourierState, time: number) {
    const kind = c.item;
    if (!kind) {
      if (c.noticeTimer <= 0) setNotice(c, '手上沒有道具，經過路上的「？」道具箱就能撿', 2);
      return;
    }
    const ic = CONFIG.items;
    const h = c.mode === 'ride' ? c.bike.heading : c.heading;
    const bx = c.mode === 'ride' ? c.bike.x : c.x, bz = c.mode === 'ride' ? c.bike.z : c.z;
    const back = c.mode === 'ride' ? 2.2 : 1.2;
    const x = bx - Math.sin(h) * back, z = bz - Math.cos(h) * back;
    c.item = null;
    c.stats.itemsUsed++;
    if (kind === 'banana') {
      this.bananas.push({ id: this.nextId++, x, z, ownerId: c.id, placedAt: time, expiresAt: time + ic.bananaLifeSec });
    } else {
      const t = CONFIG.cargo.tiers[this.rng.int(0, 2)];
      const look = { item: this.rng.pick(t.examples), color: this.rng.pick(CONFIG.delivery.orderColors), weight: t.weight };
      this.dropped.push({ id: this.nextId++, x, z, order: null, look, ownerId: c.id, placedAt: time, expiresAt: time + ic.fakeLifeSec });
    }
    this.events.push({ type: 'itemUsed', courierId: c.id, item: kind });
  }

  /** 把一件貨丟在地上（被撞掉、機車被搶） */
  drop(owner: CourierState, o: Order, x: number, z: number, time: number) {
    owner.cargo = owner.cargo.filter((q) => q !== o);
    owner.hand = owner.hand.filter((id) => id !== o.id);
    if (owner.waiting?.orderId === o.id) owner.waiting = null;
    owner.stats.cargoLost++;
    const p = this.freeSpot(x, z);
    this.dropped.push({
      id: this.nextId++, x: p.x, z: p.z, order: o, look: { item: o.item, color: o.color, weight: o.weight },
      ownerId: owner.id, placedAt: time, expiresAt: Infinity,
    });
  }

  /** 掉落物不要疊在一起，也不要掉進建築物 */
  private freeSpot(x: number, z: number) {
    for (let i = 0; i < 12; i++) {
      const a = i * 2.4, r = i === 0 ? 0 : 0.9 + i * 0.25;
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (this.map.surfaceAt(px, pz) === 7) continue; // Building
      if (this.dropped.some((d) => Math.hypot(d.x - px, d.z - pz) < 0.8)) continue;
      return { x: px, z: pz };
    }
    return { x, z };
  }

  nearestDropped(c: CourierState): DroppedCargo | null {
    const x = c.mode === 'ride' ? c.bike.x : c.x, z = c.mode === 'ride' ? c.bike.z : c.z;
    let best: DroppedCargo | null = null, bd = CONFIG.rivalry.droppedPickupRange;
    for (const d of this.dropped) {
      const dist = Math.hypot(d.x - x, d.z - z);
      if (dist <= bd) { bd = dist; best = d; }
    }
    return best;
  }

  /**
   * 撿起掉在地上的東西：真的貨進外送箱（步行時拿在手上）；假包裹當場彈飛。
   * 回傳 false = 撿不起來（例如裝不下）。
   */
  pickDropped(c: CourierState, d: DroppedCargo, time: number, now: number): boolean {
    this.dropped = this.dropped.filter((x) => x !== d);
    if (!d.order) {
      const ic = CONFIG.items;
      const x = c.mode === 'ride' ? c.bike.x : c.x, z = c.mode === 'ride' ? c.bike.z : c.z;
      let nx = x - d.x, nz = z - d.z;
      const len = Math.hypot(nx, nz) || 1;
      nx /= len; nz /= len;
      if (c.mode === 'ride') crashCourier(c, nx, nz, 10);
      else {
        c.stun = ic.fakeStunSec;
        c.x += nx * ic.fakeBounce;
        c.z += nz * ic.fakeBounce;
        c.bumped = 0.8;
      }
      setNotice(c, '💥 是假包裹！被彈飛了', 2.5);
      this.events.push({ type: 'fakeTrap', courierId: c.id, ownerId: d.ownerId });
      return true;
    }
    const o = d.order;
    if (o.pickedAt === null) o.pickedAt = now;
    c.cargo.push(o);
    if (c.mode === 'walk') c.hand.push(o.id);
    setNotice(c, d.ownerId === c.id ? `撿回自己的貨：${o.item}` : `撿到別人掉的貨：${o.item}，送到就是你的分數！`, 2.5);
    this.events.push({ type: 'droppedPicked', courierId: c.id, ownerId: d.ownerId, item: o.item });
    void time;
    return true;
  }

  /**
   * 撞貨：騎車撞上載著貨的對手（撞擊夠大），對手外送箱裡的一件貨掉在地上。
   * 同一個人撞同一個對手 10 秒內只算一次。
   */
  ram(attacker: CourierState, victim: CourierState, impact: number, time: number) {
    const rc = CONFIG.rivalry;
    if (impact < rc.ramImpact || attacker.role !== 'courier' || victim.role !== 'courier') return;
    const key = `${attacker.id}>${victim.id}`;
    if ((this.ramCooldown.get(key) ?? 0) > time) return;
    const box = bikeOrders(victim);
    if (!box.length) return;
    this.ramCooldown.set(key, time + rc.ramCooldownSec);
    // 掉最上面（最輕）的那件，比較合理也比較不傷
    const o = [...box].sort((a, b) => a.weight - b.weight)[0];
    const side = Math.cos(victim.bike.heading), sideZ = -Math.sin(victim.bike.heading);
    this.drop(victim, o, victim.bike.x + side * 1.4, victim.bike.z + sideZ * 1.4, time);
    attacker.stats.knocks++;
    setNotice(victim, `被${attacker.name}撞掉一件貨：${o.item}！快回頭撿`, 3);
    this.events.push({ type: 'cargoKnocked', courierId: victim.id, byId: attacker.id, item: o.item });
  }

  /**
   * 搶機車：小偷走到別人沒在騎的機車旁按 F。兩人的機車對調；
   * 原車主外送箱裡的貨掉在原地，小偷自己的貨跟著小偷走。
   */
  stealBike(thief: CourierState, victim: CourierState, time: number) {
    const box = bikeOrders(victim);
    for (const o of box) this.drop(victim, o, victim.bike.x, victim.bike.z, time);
    const tmp = thief.bike;
    thief.bike = victim.bike;
    victim.bike = tmp;
    // 小偷的機車如果在拖吊場，那台現在是原車主的了
    const imp = thief.impounded;
    thief.impounded = victim.impounded;
    victim.impounded = imp;
    thief.bike.speed = 0;
    thief.stats.steals++;
    victim.stats.stolenFrom++;
    setNotice(thief, `搶到${victim.name}的機車！`, 2.5);
    setNotice(victim, `你的機車被${thief.name}騎走了！${box.length ? '箱子裡的貨掉在原地，' : ''}去騎他留下的機車（小地圖有標）`, 4);
    this.events.push({ type: 'bikeStolen', thiefId: thief.id, victimId: victim.id, dropped: box.length });
  }
}
