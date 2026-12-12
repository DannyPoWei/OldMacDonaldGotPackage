import type { CourierState } from '../sim/Courier';
import type { Pedestrian } from '../sim/Pedestrians';
import type { Npc } from '../sim/Traffic';
import type { Difficulty, PlayerInput, PlayerRole } from '../sim/types';
import type { GameEvent, Interaction, World, WorldSnapshot } from '../sim/World';

/**
 * 好友房的連線協定（PeerJS 資料通道，傳 JSON）。
 * 房主跑整個模擬；朋友只送按鍵、收畫面。
 */

/** PeerJS 公用伺服器上的 ID 前綴（6 位數房號接在後面） */
export const ROOM_PREFIX = 'omdgp-v1-';
export const MAX_PLAYERS = 4;
/** 房主每秒送幾次畫面給朋友 */
export const SNAP_HZ = 15;
/** 只送這個距離內的路人和車（看不到的不用送） */
export const NEAR_RANGE = 170;
/** 多久沒收到對方的訊息就當作斷線（秒） */
export const TIMEOUT_SEC = 8;

export const PLAYER_COLORS = ['#ff7a1a', '#2fb5c9', '#e94f8a', '#7fbf3f'];

export interface LobbyPlayer { id: string; name: string; color: string; host: boolean }

/** 本機玩家的畫面提示（房主幫朋友算好） */
export interface LocalUi {
  action: Interaction | null;
  stealable: CourierState | null;
  inJam: boolean;
}

export interface MatchInfo {
  /** 第幾局（從 1 開始）、共幾局 */
  round: number;
  rounds: number;
  /** 每局誰當警察（玩家 id） */
  police: string[];
  /** 各玩家目前總分（已結束的局） */
  totals: Record<string, number>;
}

export type ClientMsg =
  | { t: 'hello'; name: string; ver: string }
  | { t: 'in'; i: PlayerInput }
  | { t: 'ping' };

export type HostMsg =
  | { t: 'welcome'; id: string }
  | { t: 'refuse'; reason: string }
  | { t: 'lobby'; players: LobbyPlayer[]; difficulty: Difficulty; inGame: boolean }
  | { t: 'snap'; s: WorldSnapshot; ev: GameEvent[]; ui: LocalUi; match: MatchInfo }
  | { t: 'toLobby' }
  | { t: 'ping' };

export const roleLabel = (r: PlayerRole) => (r === 'police' ? '警察' : '送貨員');

/** 小數只留 2 位：資料量小很多 */
export function pack(msg: unknown): string {
  return JSON.stringify(msg, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v));
}

const slimNpc = (n: Npc) => ({ id: n.id, kind: n.kind, look: n.look, x: n.x, z: n.z, heading: n.heading, down: n.down, downSide: n.downSide, speed: n.speed }) as unknown as Npc;
const slimPed = (p: Pedestrian) => ({
  id: p.id, x: p.x, z: p.z, y: p.y, heading: p.heading, state: p.state, look: p.look, spin: p.spin,
  alert: p.alert ? { remaining: p.alert.remaining, total: p.alert.total } : null,
}) as unknown as Pedestrian;

/** 給某位朋友的畫面：只放他附近的路人和車，別人的訂單板不用送 */
export function snapshotFor(world: World, playerId: string): WorldSnapshot {
  const s = world.snapshot();
  const me = s.couriers.find((c) => c.id === playerId);
  const mx = me ? (me.mode === 'ride' ? me.bike.x : me.x) : 0;
  const mz = me ? (me.mode === 'ride' ? me.bike.z : me.z) : 0;
  const near = (x: number, z: number) => Math.abs(x - mx) < NEAR_RANGE && Math.abs(z - mz) < NEAR_RANGE;
  return {
    ...s,
    couriers: s.couriers.map((c) => (c.id === playerId ? c : { ...c, board: [] })),
    pedestrians: s.pedestrians.filter((p) => near(p.x, p.z)).map(slimPed),
    npcs: s.npcs.filter((n) => near(n.x, n.z)).map(slimNpc),
  };
}
