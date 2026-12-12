import type { PlayerInput } from '../sim/types';

/** 鍵盤 + 手把 + 滑鼠 → PlayerInput。按鍵對照依規格「操作」一節。 */
export class InputManager {
  private keys = new Set<string>();
  private toggleBikeCount = 0;
  private interactCount = 0;
  private hornCount = 0;
  private itemCount = 0;
  private reportCount = 0;
  private padPrev: boolean[] = [];

  /** 滑鼠拖曳累積量（給攝影機） */
  mouseDX = 0;
  mouseDY = 0;
  wheel = 0;
  private dragging = false;

  /** UI 用的單次按鍵事件 */
  onKey: ((code: string) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      // 在輸入框打字（暱稱、房號）時不算遊戲按鍵
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (['Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === 'KeyF') this.toggleBikeCount++;
      if (e.code === 'KeyE') this.interactCount++;
      if (e.code === 'KeyH') this.hornCount++;
      if (e.code === 'KeyQ') this.itemCount++;
      if (e.code === 'KeyR') this.reportCount++;
      this.onKey?.(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    // 只有「右鍵拖曳」可以轉視角
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 2) return;
      this.dragging = true;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointerup', (e) => {
      if (e.button !== 2) return;
      this.dragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.wheel += Math.sign(e.deltaY);
    }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  get isDragging() {
    return this.dragging;
  }

  private down(...codes: string[]) {
    return codes.some((c) => this.keys.has(c));
  }

  /** 讀取目前輸入（每個模擬步呼叫一次）。 */
  read(cameraYaw: number): PlayerInput {
    let moveX = (this.down('KeyD', 'ArrowRight') ? 1 : 0) - (this.down('KeyA', 'ArrowLeft') ? 1 : 0);
    let moveY = (this.down('KeyW', 'ArrowUp') ? 1 : 0) - (this.down('KeyS', 'ArrowDown') ? 1 : 0);
    let boost = this.down('ShiftLeft', 'ShiftRight');
    let horn = this.down('KeyH');
    let interactHeld = this.down('KeyE');

    // 手把：左類比移動、RT 衝刺、A 互動、LB 上下車、B 喇叭、右類比轉攝影機
    const pads = navigator.getGamepads?.() ?? [];
    for (const p of pads) {
      if (!p) continue;
      const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : v);
      if (Math.abs(dz(p.axes[0])) > Math.abs(moveX)) moveX = dz(p.axes[0]);
      if (Math.abs(dz(p.axes[1])) > Math.abs(moveY)) moveY = -dz(p.axes[1]);
      const pressed = (i: number) => !!p.buttons[i]?.pressed;
      if (pressed(7)) boost = true;
      if (pressed(1)) horn = true;
      if (pressed(1) && !this.padPrev[1]) this.hornCount++;
      if (pressed(4) && !this.padPrev[4]) this.toggleBikeCount++;
      if (pressed(0) && !this.padPrev[0]) this.interactCount++;
      if (pressed(0)) interactHeld = true;
      if (pressed(9) && !this.padPrev[9]) this.onKey?.('Escape');
      this.mouseDX += dz(p.axes[2] ?? 0) * 12;
      this.mouseDY += dz(p.axes[3] ?? 0) * 8;
      this.padPrev = p.buttons.map((b) => b.pressed);
      break;
    }

    return {
      moveX, moveY, boost, horn,
      toggleBikeCount: this.toggleBikeCount,
      hornCount: this.hornCount,
      itemCount: this.itemCount,
      reportCount: this.reportCount,
      interactCount: this.interactCount,
      interactHeld,
      cameraYaw,
    };
  }

  consumeMouse() {
    const r = { dx: this.mouseDX, dy: this.mouseDY, wheel: this.wheel };
    this.mouseDX = 0; this.mouseDY = 0; this.wheel = 0;
    return r;
  }

  isDown(code: string) {
    return this.keys.has(code);
  }

  focus() {
    this.canvas.focus();
  }
}
