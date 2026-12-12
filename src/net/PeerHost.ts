import type { World, GameEvent } from '../sim/World';
import type { Difficulty, PlayerInput, PlayerRole } from '../sim/types';
import { LocalTransport } from './NetTransport';
import { createPeer, type DataConnection, type Peer } from './peer';
import {
  MAX_PLAYERS, PLAYER_COLORS, ROOM_PREFIX, SNAP_HZ, TIMEOUT_SEC, pack, snapshotFor,
  type ClientMsg, type HostMsg, type LobbyPlayer, type MatchInfo,
} from './Protocol';

interface Remote { conn: DataConnection; player: LobbyPlayer; events: GameEvent[]; lastSeen: number; gone: () => void }

/**
 * 好友房的房主：本機跑完整的遊戲模擬（跟單人一樣），
 * 另外把朋友的按鍵交給模擬、每秒 15 次把畫面送給每個朋友。
 */
export class PeerHostTransport extends LocalTransport {
  override readonly role = 'host' as const;
  code = '';
  players: LobbyPlayer[] = [];
  difficulty: Difficulty = 'medium';
  inGame = false;
  private peer: Peer | null = null;
  private remotes = new Map<string, Remote>();
  private snapAcc = 0;
  private nextNum = 2;
  private matchInfo: MatchInfo | null = null;
  private counted = false;
  /** 大廳名單有變（main 用來重畫） */
  onLobby: (() => void) | null = null;
  /** 有朋友在遊戲中斷線 */
  onLeft: ((name: string) => void) | null = null;

  constructor(world: World, localPlayerId: string, hostName: string) {
    super(world, localPlayerId);
    const me = world.couriers.find((c) => c.id === localPlayerId)!;
    me.name = hostName;
    me.color = PLAYER_COLORS[0];
    this.players = [{ id: localPlayerId, name: hostName, color: me.color, host: true }];
  }

  /** 開房：隨機 6 位數房號，撞號就換一個 */
  async open(): Promise<string> {
    let lastErr: unknown = null;
    for (let i = 0; i < 4; i++) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      try {
        this.peer = await createPeer(ROOM_PREFIX + code);
        this.code = code;
        this.peer.on('connection', (conn) => this.accept(conn));
        return code;
      } catch (e) {
        lastErr = e;
        if ((e as { type?: string }).type !== 'unavailable-id') break;
      }
    }
    throw lastErr;
  }

  close() {
    clearInterval(this.lobbyTimer);
    this.peer?.destroy();
    this.peer = null;
  }

  private send(conn: DataConnection, msg: HostMsg) {
    if (conn.open) conn.send(pack(msg));
  }

  private accept(conn: DataConnection) {
    let id: string | null = null;
    conn.on('data', (raw) => {
      let msg: ClientMsg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      if (id) { const r = this.remotes.get(id); if (r) r.lastSeen = performance.now(); }
      if (msg.t === 'hello' && !id) {
        const refuse = (reason: string) => { this.send(conn, { t: 'refuse', reason }); setTimeout(() => conn.close(), 500); };
        if (msg.ver !== __APP_VERSION__) return refuse(`版本不同（房主 v${__APP_VERSION__}、你 v${msg.ver}），請兩邊都重新整理網頁`);
        if (this.inGame) return refuse('房間已經在遊戲中了，請等這場結束');
        if (this.players.length >= MAX_PLAYERS) return refuse('房間已經滿了（最多 4 人）');
        id = `p${this.nextNum++}`;
        const used = new Set(this.players.map((p) => p.color));
        const color = PLAYER_COLORS.find((c) => !used.has(c)) ?? PLAYER_COLORS[1];
        const name = (msg.name || '朋友').slice(0, 8);
        const player = { id, name, color, host: false };
        this.players.push(player);
        this.remotes.set(id, { conn, player, events: [], lastSeen: performance.now(), gone: () => gone() });
        this.world.addCourier(id, name, color, this.players.length);
        this.send(conn, { t: 'welcome', id });
        this.broadcastLobby();
      } else if (msg.t === 'in' && id) {
        this.world.setInput(id, msg.i as PlayerInput);
      }
    });
    const gone = () => {
      if (!id || !this.remotes.has(id)) return;
      const r = this.remotes.get(id)!;
      this.remotes.delete(id);
      conn.close();
      this.players = this.players.filter((p) => p.id !== id);
      if (this.inGame) {
        this.world.makeAi(id);
        this.onLeft?.(r.player.name);
      } else this.world.removeCourier(id);
      this.broadcastLobby();
    };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  private pingAcc = 0;
  /** 每 2 秒互相打招呼；太久沒聲音的朋友當作斷線 */
  private heartbeat(dt: number) {
    this.pingAcc += dt;
    if (this.pingAcc < 2) return;
    this.pingAcc = 0;
    const now = performance.now();
    for (const r of [...this.remotes.values()]) {
      if (now - r.lastSeen > TIMEOUT_SEC * 1000) r.gone();
      else this.send(r.conn, { t: 'ping' });
    }
  }

  setDifficulty(d: Difficulty) {
    this.difficulty = d;
    this.broadcastLobby();
  }

  broadcastLobby() {
    for (const r of this.remotes.values()) this.send(r.conn, { t: 'lobby', players: this.players, difficulty: this.difficulty, inGame: this.inGame });
    this.onLobby?.();
  }

  /**
   * 開始一場：幾個真人就玩幾局，每局輪一個真人當警察（只有房主一人時跟單人一樣玩 2 局）。
   */
  startMatch() {
    const humans = this.players.map((p) => p.id);
    const police = humans.length >= 2 ? humans : ['', humans[0]];
    this.matchInfo = { round: 0, rounds: police.length, police, totals: {} };
    for (const p of this.players) this.matchInfo.totals[p.id] = 0;
    this.inGame = true;
    this.broadcastLobby();
    this.nextRound();
  }

  /** 下一局；最後一局結束後回大廳。回傳 false = 已經回大廳 */
  nextRound(): boolean {
    const m = this.matchInfo;
    if (!m) return false;
    if (m.round >= m.rounds) {
      this.backToLobby();
      return false;
    }
    m.round++;
    const pol = m.police[m.round - 1];
    const roles: Record<string, PlayerRole> = {};
    for (const p of this.players) roles[p.id] = p.id === pol ? 'police' : 'courier';
    this.counted = false;
    this.world.startRound(roles, this.difficulty);
    return true;
  }

  backToLobby() {
    this.inGame = false;
    this.matchInfo = null;
    for (const r of this.remotes.values()) this.send(r.conn, { t: 'toLobby' });
    this.broadcastLobby();
  }

  override startRound(roles?: PlayerRole | Record<string, PlayerRole>, difficulty?: Difficulty) {
    super.startRound(roles, difficulty);
  }

  override match(): MatchInfo | null {
    return this.matchInfo;
  }

  override drainEvents(): GameEvent[] {
    const ev = super.drainEvents();
    if (ev.length) for (const r of this.remotes.values()) r.events.push(...ev);
    return ev;
  }

  /** 大廳時 main 不會呼叫 tick，另外用計時器維持心跳 */
  private lobbyTimer = setInterval(() => { if (!this.inGame) this.heartbeat(2); }, 2000);

  override tick(dt: number) {
    super.tick(dt);
    this.heartbeat(dt);
    const m = this.matchInfo;
    if (m && !this.counted && this.world.phase === 'results') {
      this.counted = true;
      for (const c of this.world.couriers) if (m.totals[c.id] !== undefined) m.totals[c.id] += c.score;
    }
    if (!this.inGame || !this.remotes.size) return;
    this.snapAcc += dt;
    if (this.snapAcc < 1 / SNAP_HZ) return;
    this.snapAcc = 0;
    for (const [id, r] of this.remotes) {
      this.send(r.conn, { t: 'snap', s: snapshotFor(this.world, id), ev: r.events.splice(0), ui: this.world.uiFor(id), match: m! });
    }
  }
}
