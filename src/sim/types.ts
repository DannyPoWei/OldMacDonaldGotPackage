/**
 * 玩家的操作輸入。這是連線時房客要送給房主的唯一資料，所以只放「按了什麼」，
 * 不放任何結果。按一下就觸發的動作用「計數器」表示，封包遺失也不會漏掉。
 */
export interface PlayerInput {
  /** 左右（-1 左、1 右）：騎車時是轉向，步行時是橫移 */
  moveX: number;
  /** 前後（-1 後、1 前）：騎車時是油門／煞車，步行時是前進後退 */
  moveY: number;
  boost: boolean;
  horn: boolean;
  /** 上下機車：每按一次 +1 */
  toggleBikeCount: number;
  /** 喇叭／警笛鍵：每按一次 +1（警察用來開關警笛） */
  hornCount: number;
  /** 使用道具（Q）：每按一次 +1 */
  itemCount: number;
  /** 檢舉對手（R）：每按一次 +1 */
  reportCount: number;
  /** 互動鍵（取貨、送貨、開單）：每按一次 +1 */
  interactCount: number;
  /** 互動鍵是否按住（取貨、送貨要按住 1 秒） */
  interactHeld: boolean;
  /** 攝影機朝向（步行時「往前」就是往攝影機看的方向） */
  cameraYaw: number;
}

export const emptyInput = (): PlayerInput => ({
  moveX: 0, moveY: 0, boost: false, horn: false, toggleBikeCount: 0, hornCount: 0, itemCount: 0, reportCount: 0, interactCount: 0, interactHeld: false, cameraYaw: 0,
});

export type PlayerRole = 'courier' | 'police';

/** 電腦難度（規格：只有中、高兩級） */
export type Difficulty = 'medium' | 'high';
