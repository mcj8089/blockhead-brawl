// src/game/input.js — 键鼠 + 触屏统一输入（玩法只读 axis / pointerX，不关心来源）
// 规则：键盘与触屏共用同一状态；指针拖动直接给设计坐标，游戏自行映射。
import { GAME } from "config/game.config.js";

const LEFT = new Set(["ArrowLeft", "a", "A"]);
const RIGHT = new Set(["ArrowRight", "d", "D"]);
const PAUSE = new Set(["Escape", "p", "P"]);

export class Input {
  constructor(stageEl, { onPause, onFirstAction } = {}) {
    this.stage = stageEl;
    this.onPause = onPause;
    this.onFirstAction = onFirstAction;
    this.keys = { left: false, right: false };
    this.pointerX = null;       // 设计坐标（0..1280），null 表示当前无拖动
    this.dragging = false;
    this.used = false;          // 玩家是否已经操作过（新手引导据此推进）
    this._bind();
  }

  get axis() {
    const v = (this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0);
    return v;
  }

  _markUsed() {
    if (this.used) return;
    this.used = true;
    if (this.onFirstAction) this.onFirstAction();
  }

  _bind() {
    this._onKeyDown = (e) => {
      if (LEFT.has(e.key)) { this.keys.left = true; this._markUsed(); e.preventDefault(); }
      else if (RIGHT.has(e.key)) { this.keys.right = true; this._markUsed(); e.preventDefault(); }
      else if (PAUSE.has(e.key)) { if (this.onPause) this.onPause(); e.preventDefault(); }
    };
    this._onKeyUp = (e) => {
      if (LEFT.has(e.key)) this.keys.left = false;
      else if (RIGHT.has(e.key)) this.keys.right = false;
    };
    this._onBlur = () => { this.keys.left = false; this.keys.right = false; this.pointerX = null; this.dragging = false; };

    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("blur", this._onBlur);

    const canvas = this.stage.querySelector("canvas") || this.stage;
    const toDesignX = (clientX) => {
      const r = canvas.getBoundingClientRect();
      return ((clientX - r.left) / Math.max(r.width, 1)) * GAME.design.width;
    };

    this._onDown = (e) => {
      if (e.target.closest && e.target.closest("button")) return;  // 不抢按钮点击
      this.dragging = true;
      this.pointerX = toDesignX(e.clientX);
      this._markUsed();
    };
    this._onMove = (e) => {
      if (!this.dragging) return;
      this.pointerX = toDesignX(e.clientX);
    };
    this._onUp = () => { this.dragging = false; this.pointerX = null; };

    canvas.addEventListener("pointerdown", this._onDown);
    window.addEventListener("pointermove", this._onMove);
    window.addEventListener("pointerup", this._onUp);
    window.addEventListener("pointercancel", this._onUp);
  }

  /** 触屏方向键（DOM 按钮）：按住生效，抬起失效 */
  bindPad(btn, dir) {
    if (!btn) return;
    const on = (e) => { e.preventDefault(); this.keys[dir] = true; this._markUsed(); btn.classList.add("is-on"); };
    const off = () => { this.keys[dir] = false; btn.classList.remove("is-on"); };
    btn.addEventListener("pointerdown", on);
    btn.addEventListener("pointerup", off);
    btn.addEventListener("pointerleave", off);
    btn.addEventListener("pointercancel", off);
  }

  destroy() {
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    window.removeEventListener("blur", this._onBlur);
    window.removeEventListener("pointermove", this._onMove);
    window.removeEventListener("pointerup", this._onUp);
    window.removeEventListener("pointercancel", this._onUp);
  }
}

/** 触摸设备才显示方向键（PC 用键盘/鼠标拖动） */
export function isTouchDevice() {
  return (navigator.maxTouchPoints || 0) > 0 || "ontouchstart" in window;
}
