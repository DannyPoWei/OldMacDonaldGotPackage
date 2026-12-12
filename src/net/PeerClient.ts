import { angleDiff } from '../core/math';
import type { CourierState } from '../sim/Courier';
import type { Pedestrian } from '../sim/Pedestrians';
import type { Npc } from '../sim/Traffic';
import type { PlayerInput } from '../sim/types';
import type { GameEvent, World, WorldSnapshot } from '../sim/World';
import type { NetTransport } from './NetTransport';
import { createPeer, peerErrorText, type DataConnection, type Peer } from './peer';
import { ROOM_PREFIX, TIMEOUT_SEC, pack, type ClientMsg, type HostMsg, type LobbyPlayer, type LocalUi, type MatchInfo } from './Protocol';

const NO_UI: LocalUi = { action: null, stealable: null, inJam: false };

/** 平滑移動：每秒往目標靠近（數字越大越快跟上） */
const FOLLOW = 18;
const lerpTo = (a: number, b: number, k: number) => a + (b - a) * k;

/**
 * 好友房的朋友端：不跑模擬，只把按鍵送給房主，收房主送來的畫面。
 * 房主每秒送 15 次，這裡每一步把畫面上的人、車慢慢移到最新位置，看起來才順。
 */
export class PeerClientTransport implements NetTransport {
  readonly role = 'client' as const;
  localPlayerId = '';
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private target: WorldSnapshot | null = null;
  private shown: WorldSnapshot | null = null;
  private events: GameEvent[] = [];
  private uiState: LocalUi = NO_UI;
  private matchInfo: MatchInfo | null = null;
  private lastSend = 0;
  private lastInputKey = '';
  players: LobbyPlayer[] = [];
  difficulty = 'medium';
  onLobby: (() => void) | null = null;
  onToLobby: (() => void) | null = null;
  onGameStart: (() => void) | null = null;
  onHostGone: (() => void) | null = null;

  constructor(private idleWorld: World) {}

  /** 用房號加入房間；成功時回傳，失敗丟出給玩家看的錯誤訊息 */
  async join(code: string, name: string): Promise<void> {
    try {
      this.peer = await createPeer();
    } catch (e) {
      throw new Error(peerErrorText(e));
    }
    const peer = this.peer;
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const fail = (msg: string) => { if (!done) { done = true; reject(new Error(msg)); } };
      const timer = setTimeout(() => fail('連不到房主（可能房號錯了，或網路擋住了點對點連線）'), 15000);
      peer.on('error', (e) => fail(peerErrorText(e)));
      const conn = peer.connect(ROOM_PREFIX + code, { reliable: true });
      this.conn = conn;
      conn.on('open', () => this.sendMsg({ t: 'hello', name, ver: __APP_VERSION__ }));
      conn.on('data', (raw) => {
        let msg: HostMsg;
        try { msg = JSON.parse(String(raw)); } catch { return; }
        this.lastSeen = performance.now();
        if (msg.t === 'welcome') {
          this.localPlayerId = msg.id;
          if (!done) { done = true; clearTimeout(timer); resolve(); this.startHeartbeat(); }
        } else if (msg.t === 'refuse') {
          clearTimeout(timer);
          fail(msg.reason);
        } else this.onMsg(msg);
      });
      conn.on('close', () => { if (done) { if (!this.gone) { this.gone = true; this.onHostGone?.(); } } else fail('房主關閉了連線'); });
    });
  }

  private lastSeen = 0;
  private hb: ReturnType<typeof setInterval> | null = null;
  private gone = false;
  private startHeartbeat() {
    this.lastSeen = performance.now();
    this.hb = setInterval(() => {
      this.sendMsg({ t: 'ping' });
      if (!this.gone && performance.now() - this.lastSeen > TIMEOUT_SEC * 1000) {
        this.gone = true;
        this.onHostGone?.();
      }
    }, 2000);
  }

  leave() {
    if (this.hb) clearInterval(this.hb);
    this.conn?.close();
    this.peer?.destroy();
  }

  private sendMsg(msg: ClientMsg) {
    if (this.conn?.open) this.conn.send(pack(msg));
  }

  private onMsg(msg: HostMsg) {
    switch (msg.t) {
      case 'lobby':
        this.players = msg.players;
        this.difficulty = msg.difficulty;
        this.onLobby?.();
        break;
      case 'toLobby':
        this.target = null;
        this.shown = null;
        this.matchInfo = null;
        this.onToLobby?.();
        break;
      case 'snap': {
        const first = !this.target;
        this.target = msg.s;
        this.events.push(...msg.ev);
        this.uiState = msg.ui;
        this.matchInfo = msg.match;
        this.merge();
        if (first) this.onGameStart?.();
        break;
      }
    }
  }

  /** 新畫面到了：位置以外的資料直接換新，位置留著慢慢追 */
  private merge() {
    const t = this.target!;
    if (!this.shown) {
      this.shown = structuredClone(t);
      return;
    }
    const old = this.shown;
    const couriers = t.couriers.map((c) => {
      const o = old.couriers.find((x) => x.id === c.id);
      const n = structuredClone(c);
      if (o && Math.hypot(o.x - c.x, o.z - c.z) < 8 && Math.hypot(o.bike.x - c.bike.x, o.bike.z - c.bike.z) < 8) {
        n.x = o.x; n.z = o.z; n.y = o.y; n.heading = o.heading;
        n.bike.x = o.bike.x; n.bike.z = o.bike.z; n.bike.heading = o.bike.heading;
      }
      return n;
    });
    const keepPos = <T extends { id: number; x: number; z: number; heading: number }>(list: T[], prev: T[]) => {
      const byId = new Map(prev.map((p) => [p.id, p]));
      return list.map((p) => {
        const o = byId.get(p.id);
        const n = { ...p };
        if (o && Math.hypot(o.x - p.x, o.z - p.z) < 8) { n.x = o.x; n.z = o.z; n.heading = o.heading; }
        return n;
      });
    };
    this.shown = {
      ...t,
      couriers,
      npcs: keepPos<Npc>(t.npcs, old.npcs),
      pedestrians: keepPos<Pedestrian>(t.pedestrians, old.pedestrians),
    };
  }

  sendInput(input: PlayerInput) {
    // 每秒約 30 次；按鍵計數器有變（按了 E、F…）就馬上送
    const now = performance.now();
    const key = `${input.toggleBikeCount},${input.hornCount},${input.itemCount},${input.reportCount},${input.interactHeld}`;
    if (now - this.lastSend < 33 && key === this.lastInputKey) return;
    this.lastSend = now;
    this.lastInputKey = key;
    this.sendMsg({ t: 'in', i: input });
  }

  tick(dt: number) {
    const s = this.shown, t = this.target;
    if (!s || !t) return;
    const k = 1 - Math.exp(-FOLLOW * dt);
    for (const c of s.couriers) {
      const g = t.couriers.find((x) => x.id === c.id);
      if (!g) continue;
      follow(c, g, k);
    }
    const npcT = new Map(t.npcs.map((n) => [n.id, n]));
    for (const n of s.npcs) {
      const g = npcT.get(n.id);
      if (!g) continue;
      n.x = lerpTo(n.x, g.x, k); n.z = lerpTo(n.z, g.z, k); n.heading += angleDiff(n.heading, g.heading) * k;
    }
    const pedT = new Map(t.pedestrians.map((p) => [p.id, p]));
    for (const p of s.pedestrians) {
      const g = pedT.get(p.id);
      if (!g) continue;
      p.x = lerpTo(p.x, g.x, k); p.z = lerpTo(p.z, g.z, k); p.heading += angleDiff(p.heading, g.heading) * k;
    }
    s.time += dt;
  }

  latest(): WorldSnapshot {
    return this.shown ?? this.idleWorld.snapshot();
  }

  drainEvents(): GameEvent[] {
    return this.events.splice(0);
  }

  ui(): LocalUi {
    return this.uiState;
  }

  match(): MatchInfo | null {
    return this.matchInfo;
  }

  startRound() {
    // 只有房主能開始
  }
}

function follow(c: CourierState, g: CourierState, k: number) {
  c.x = lerpTo(c.x, g.x, k);
  c.z = lerpTo(c.z, g.z, k);
  c.y = lerpTo(c.y, g.y, k);
  c.heading += angleDiff(c.heading, g.heading) * k;
  c.bike.x = lerpTo(c.bike.x, g.bike.x, k);
  c.bike.z = lerpTo(c.bike.z, g.bike.z, k);
  c.bike.heading += angleDiff(c.bike.heading, g.bike.heading) * k;
}
