import { CONFIG } from '../config/config';
import type { Rng } from '../core/rng';
import type { DeliveryPoint, MapData } from '../map/MapData';

/** 一筆訂單（也是一件貨物）。 */
export interface Order {
  id: number;
  /** 貨物等級索引 0..3（小件、中件、大件、重件） */
  tier: number;
  weight: number;
  base: number;
  item: string;
  pickupId: number;
  dropoffId: number;
  urgent: boolean;
  /** 這件貨的代表色：取貨光柱、送貨光柱、車上的箱子、訂單板都用同一個顏色 */
  color: string;
  /** 守法騎車從取貨點到送貨點的建議時間（秒） */
  suggestedSec: number;
  /** 取貨的遊戲時間（還沒取貨 = null） */
  pickedAt: number | null;
  /** 載著它的時候曾經超載（結算統計用） */
  overloaded: boolean;
  /** 急件：沒人取走的話何時消失（遊戲時間） */
  expiresAt: number | null;
}

const HEAVY_ZONES = new Set(['industrial', 'market']);

function pickTier(rng: Rng, from: DeliveryPoint): number {
  const d = CONFIG.delivery;
  const w = HEAVY_ZONES.has(from.zone) ? d.heavyZoneWeights : d.normalZoneWeights;
  let r = rng.next() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < w.length; i++) {
    r -= w[i];
    if (r <= 0) return i;
  }
  return 0;
}

/** 守法騎車所需時間的粗估：用曼哈頓距離（城市道路是棋盤狀） */
export function legalTripSec(map: MapData, aId: number, bId: number): number {
  const a = map.points[aId], b = map.points[bId];
  const dist = Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
  return dist / CONFIG.delivery.assumedLegalSpeed + CONFIG.delivery.suggestedOverheadSec;
}

export class OrderFactory {
  private nextId = 1;
  private colorIdx = 0;
  constructor(private map: MapData, private rng: Rng) {}

  create(urgent: boolean, now: number, avoidPickups: number[] = []): Order {
    const pts = this.map.points;
    const rng = this.rng;
    let pickup: DeliveryPoint;
    // 約 1/3 的訂單從王老先生倉庫出貨
    if (!urgent && rng.chance(0.33)) pickup = pts[0];
    else {
      let tries = 0;
      do {
        pickup = pts[1 + Math.floor(rng.next() * (pts.length - 1))];
      } while (avoidPickups.includes(pickup.id) && tries++ < 10);
    }
    let dropoff: DeliveryPoint;
    let tries = 0;
    do {
      dropoff = pts[1 + Math.floor(rng.next() * (pts.length - 1))];
      tries++;
    } while ((dropoff.id === pickup.id || Math.hypot(dropoff.x - pickup.x, dropoff.z - pickup.z) < CONFIG.delivery.minTripDistance) && tries < 50);

    const tier = urgent ? Math.min(pickTier(rng, pickup), 2) : pickTier(rng, pickup);
    const t = CONFIG.cargo.tiers[tier];
    return {
      id: this.nextId++,
      tier,
      weight: t.weight,
      base: t.base,
      item: rng.pick(t.examples),
      pickupId: pickup.id,
      dropoffId: dropoff.id,
      urgent,
      color: urgent ? CONFIG.delivery.urgentColor : CONFIG.delivery.orderColors[this.colorIdx++ % CONFIG.delivery.orderColors.length],
      suggestedSec: legalTripSec(this.map, pickup.id, dropoff.id),
      pickedAt: null,
      overloaded: false,
      expiresAt: urgent ? now + CONFIG.delivery.urgentIntervalSec : null,
    };
  }
}

/** 急件的送達期限（取貨後幾秒） */
export const urgentLimitSec = (o: Order) => o.suggestedSec * CONFIG.delivery.urgentTimeFactor;

export const cargoWeight = (cargo: Order[]) => cargo.reduce((s, o) => s + o.weight, 0);

/** 步行能不能再多拿這件：最多 3 單位，但手上空著時可以硬搬一件重件 */
export function canCarryOnFoot(handWeight: number, w: number): boolean {
  return handWeight + w <= CONFIG.cargo.walkMaxLoad || handWeight === 0;
}
