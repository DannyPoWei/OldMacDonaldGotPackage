import type { Difficulty, PlayerInput, PlayerRole } from '../sim/types';
import type { GameEvent, World, WorldSnapshot } from '../sim/World';

/**
 * 連線層介面。遊戲邏輯只跟這個介面說話，不管底下是：
 * - LocalTransport：單人模式，全部在本機（第 1~4 階段）
 * - PeerHostTransport / PeerClientTransport：好友房 P2P，房主權威（第 5 階段）
 * - 未來的伺服器版（Colyseus）
 */
export interface NetTransport {
  readonly role: 'local' | 'host' | 'client';
  readonly localPlayerId: string;
  /** 送出本機玩家的輸入 */
  sendInput(input: PlayerInput): void;
  /** 推進模擬（只有 local / host 真的會跑模擬） */
  tick(dt: number): void;
  /** 取得目前要畫在畫面上的世界狀態 */
  latest(): WorldSnapshot;
  /** 取出這段時間發生的事件（送達、急件…） */
  drainEvents(): GameEvent[];
  /** 房主／單人：開始新的一局（localRole：本機玩家這局的角色） */
  startRound(localRole?: PlayerRole, difficulty?: Difficulty): void;
}

/** 單人模式：輸入直接交給本機的世界模擬。 */
export class LocalTransport implements NetTransport {
  readonly role = 'local' as const;
  constructor(private world: World, readonly localPlayerId: string) {}
  sendInput(input: PlayerInput) {
    this.world.setInput(this.localPlayerId, input);
  }
  tick(dt: number) {
    this.world.step(dt);
  }
  latest(): WorldSnapshot {
    return this.world.snapshot();
  }
  drainEvents(): GameEvent[] {
    return this.world.drainEvents();
  }
  startRound(localRole: PlayerRole = 'courier', difficulty?: Difficulty) {
    this.world.startRound(localRole, difficulty);
  }
}
