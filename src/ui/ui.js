// src/ui/ui.js — 全部 UI 组件（双血条 HUD / 车库 / 开屏 / 覆盖层 / 引导 / 提示）
// 原则：结构在 index.html，文字全部走 t()，样式全在 styles.css；不做分享面板。
import { t, applyStatic } from "core/i18n.js";

const $ = (id) => document.getElementById(id);

export class UI {
  constructor() {
    this.el = {
      boot: $("boot"), bootFill: $("boot-fill"), bootPct: $("boot-pct"), bootTip: $("boot-tip"),
      hud: $("hud"), stage: $("hud-stage"), stageTitle: $("hud-stage-title"), foe: $("hud-foe"),
      round: $("hud-round"), rounds: $("rounds"), timer: $("hud-timer"),
      hullP: $("hull-p"), hullPN: $("hull-p-num"), hullF: $("hull-f"), hullFN: $("hull-f-num"),
      coins: $("hud-coins"), assistBadge: $("assist-badge"),
      keybar: $("keybar"), keyMove: $("keybar-move"), keyPause: $("keybar-pause"),
      hint: $("hint"), hintText: $("hint-text"),
      touch: $("touch"), padLeft: $("pad-left"), padRight: $("pad-right"),
      toast: $("toast"), banner: $("banner"),
      menu: $("ov-menu"), pause: $("ov-pause"), over: $("ov-over"), garage: $("ov-garage"),
      menuCoins: $("menu-coins"), menuTitle: $("menu-title"), garageCoins: $("garage-coins"),
      overTitle: $("over-title"), overDesc: $("over-desc"),
      overScore: $("over-score"), overBest: $("over-best"), overCoins: $("over-coins"),
      btnPlay: $("btn-play"), btnResume: $("btn-resume"), btnRetry: $("btn-retry"),
      btnHome: $("btn-home"), btnRevive: $("btn-revive"), btnDouble: $("btn-double"),
      btnAssist: $("btn-assist"), btnPause: $("btn-pause"), btnSound: $("btn-sound"),
      btnGarage: $("btn-garage"), btnGarageBack: $("btn-garage-back"),
      btnBuyHull: $("btn-buy-hull"), btnBuyRam: $("btn-buy-ram"),
      upHullLv: $("up-hull-lv"), upRamLv: $("up-ram-lv"),
      upHullCost: $("up-hull-cost"), upRamCost: $("up-ram-cost")
    };
    this._handlers = new Map();
    this._bannerTimer = 0;
    this._toastTimer = 0;
    applyStatic(document);
    this._bind();
  }

  on(name, fn) {
    if (!this._handlers.has(name)) this._handlers.set(name, []);
    this._handlers.get(name).push(fn);
  }

  _emit(name, data) {
    for (const fn of this._handlers.get(name) || []) fn(data);
  }

  _bind() {
    const click = (el, name) => {
      if (!el) return;
      el.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._emit(name);
      });
    };
    click(this.el.btnPlay, "play");
    click(this.el.btnResume, "resume");
    click(this.el.btnRetry, "retry");
    click(this.el.btnHome, "home");
    click(this.el.btnRevive, "revive");
    click(this.el.btnDouble, "double");
    click(this.el.btnAssist, "assist");
    click(this.el.btnPause, "pause");
    click(this.el.btnSound, "sound");
    click(this.el.btnGarage, "garage");
    click(this.el.btnGarageBack, "garageBack");
    click(this.el.btnBuyHull, "buy:hull");
    click(this.el.btnBuyRam, "buy:ram");
  }

  // ---------------------------------------------------------------- 开屏
  /** 真实进度：0..1 → 数字百分比 + 进度条（禁止静态假进度） */
  setBoot(p) {
    const pct = Math.max(0, Math.min(1, Number(p) || 0));
    const n = Math.round(pct * 100);
    if (this.el.bootPct) this.el.bootPct.textContent = String(n);
    if (this.el.bootFill) this.el.bootFill.style.width = `${n}%`;
  }

  bootDone() {
    if (!this.el.boot) return;
    this.el.boot.classList.add("is-done");
    setTimeout(() => { this.el.boot.hidden = true; }, 500);
  }

  // ---------------------------------------------------------------- HUD
  showHud(on = true) {
    if (this.el.hud) this.el.hud.hidden = !on;
  }

  /**
   * 双血条 HUD：左玩家 / 右对手。
   * 血条宽度用 scaleX 而不是 width —— 每帧改 width 会触发重排，改 transform 只走合成。
   */
  setHud({ stage = 1, stageTitle = "", name = "", round = 1, roundsWon = 0, roundsLost = 0,
    hp = 0, hpMax = 1, foeHp = 0, foeMax = 1, time = 0, coins = 0, boost = 0 } = {}) {
    if (this.el.stage) this.el.stage.textContent = String(stage);
    if (this.el.stageTitle && stageTitle) this.el.stageTitle.textContent = stageTitle;
    if (this.el.foe && name) this.el.foe.textContent = name;
    if (this.el.round) this.el.round.textContent = t("banner.round", { n: round });
    if (this.el.timer) this.el.timer.textContent = String(Math.max(0, Math.ceil(time)));
    if (this.el.coins) this.el.coins.textContent = String(coins);
    if (this.el.menuCoins) this.el.menuCoins.textContent = String(coins);
    if (this.el.garageCoins) this.el.garageCoins.textContent = String(coins);

    const p = Math.max(0, Math.min(1, hp / Math.max(1, hpMax)));
    const f = Math.max(0, Math.min(1, foeHp / Math.max(1, foeMax)));
    if (this.el.hullP) {
      this.el.hullP.style.transform = `scaleX(${p})`;
      this.el.hullP.classList.toggle("is-low", p < 0.3);
    }
    if (this.el.hullF) {
      this.el.hullF.style.transform = `scaleX(${f})`;
      this.el.hullF.classList.toggle("is-low", f < 0.3);
    }
    if (this.el.hullPN) this.el.hullPN.textContent = String(Math.max(0, Math.round(hp)));
    if (this.el.hullFN) this.el.hullFN.textContent = String(Math.max(0, Math.round(foeHp)));
    this._pips(roundsWon, roundsLost);
    void boost;
  }

  _pips(won = 0, lost = 0) {
    const box = this.el.rounds;
    if (!box) return;
    if (box.childElementCount !== 4) {
      box.textContent = "";
      for (let i = 0; i < 4; i += 1) {
        const s = document.createElement("span");
        s.className = "pip";
        s.dataset.i = String(i);
        box.appendChild(s);
      }
    }
    [...box.children].forEach((s, i) => {
      const isP = i < 2;
      s.classList.toggle("pip--p", isP);
      s.classList.toggle("is-on", isP ? i < won : i - 2 < lost);
    });
  }

  /**
   * 助攻按钮三态（次数常显，用光不消失）：
   *   ready  有次数 → 徽标显示剩余数，点击消耗
   *   refill 用光且还有补充额度 → 徽标显示 +N，点击走激励视频
   *   empty  本局补充额度用尽 → 禁用，徽标显示 0
   */
  setAssist({ left = 0, canRefill = false, refillSize = 3 } = {}) {
    const btn = this.el.btnAssist;
    if (!btn) return;
    const state = left > 0 ? "ready" : canRefill ? "refill" : "empty";
    btn.dataset.state = state;
    btn.disabled = state === "empty";
    if (this.el.assistBadge) this.el.assistBadge.textContent = state === "refill" ? `+${refillSize}` : String(left);
    btn.setAttribute("aria-label", t(state === "refill" ? "btn.assistRefill" : "btn.assist", { n: state === "refill" ? refillSize : left }));
  }

  // ---------------------------------------------------------------- 覆盖层
  _open(el, on) {
    if (!el) return;
    el.classList.toggle("is-open", !!on);
  }

  showMenu(on) { this._open(this.el.menu, on); }
  showPause(on) { this._open(this.el.pause, on); }
  showGarage(on) { this._open(this.el.garage, on); }

  showOver({ title = "", desc = "", score = 0, best = 0, coins = 0, canRevive = false, canDouble = false } = {}) {
    if (this.el.overTitle) this.el.overTitle.textContent = title || t("over.title");
    if (this.el.overDesc) {
      this.el.overDesc.textContent = desc || "";
      this.el.overDesc.hidden = !desc;
    }
    if (this.el.overScore) this.el.overScore.textContent = String(score);
    if (this.el.overBest) this.el.overBest.textContent = String(best);
    if (this.el.overCoins) this.el.overCoins.textContent = String(coins);
    if (this.el.btnRevive) this.el.btnRevive.hidden = !canRevive;
    if (this.el.btnDouble) this.el.btnDouble.hidden = !canDouble;
    this._open(this.el.over, true);
  }

  hideOver() { this._open(this.el.over, false); }

  hideAll() {
    this.showMenu(false);
    this.showPause(false);
    this.showGarage(false);
    this.hideOver();
  }

  /** 车库面板：等级 / 价格 / 是否买得起 */
  setShop({ coins = 0, up = { hull: 0, ram: 0 }, costHull = 0, costRam = 0, maxLevel = 12 } = {}) {
    if (this.el.menuCoins) this.el.menuCoins.textContent = String(coins);
    if (this.el.garageCoins) this.el.garageCoins.textContent = String(coins);
    const rows = [
      { kind: "hull", lv: up.hull || 0, cost: costHull, lvEl: this.el.upHullLv, costEl: this.el.upHullCost, btn: this.el.btnBuyHull },
      { kind: "ram", lv: up.ram || 0, cost: costRam, lvEl: this.el.upRamLv, costEl: this.el.upRamCost, btn: this.el.btnBuyRam }
    ];
    for (const r of rows) {
      const maxed = r.lv >= maxLevel;
      if (r.lvEl) r.lvEl.textContent = maxed ? t("garage.max") : t("garage.levelOf", { n: r.lv, max: maxLevel });
      if (r.costEl) r.costEl.textContent = maxed ? "—" : String(r.cost);
      if (r.btn) {
        r.btn.disabled = maxed || coins < r.cost;
        r.btn.dataset.maxed = maxed ? "1" : "";
      }
    }
  }

  // ---------------------------------------------------------------- 提示
  banner(text, ms = 1500) {
    if (!this.el.banner) return;
    this.el.banner.textContent = text;
    this.el.banner.classList.add("is-open");
    clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => this.el.banner.classList.remove("is-open"), ms);
  }

  toast(text, ms = 1800) {
    if (!this.el.toast) return;
    this.el.toast.textContent = text;
    this.el.toast.classList.add("is-open");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.el.toast.classList.remove("is-open"), ms);
  }

  // ---------------------------------------------------------------- 新手引导
  keybar(on, { dim = false } = {}) {
    if (!this.el.keybar) return;
    this.el.keybar.classList.toggle("is-open", !!on);
    this.el.keybar.classList.toggle("is-dim", !!dim);
    if (this.el.keyMove) this.el.keyMove.textContent = t("key.left");
    if (this.el.keyPause) this.el.keyPause.textContent = t("key.pause");
  }

  hint(on, text = "", { x = 640, y = 430 } = {}) {
    if (!this.el.hint) return;
    if (text && this.el.hintText) this.el.hintText.textContent = text;
    this.el.hint.style.left = `${x}px`;
    this.el.hint.style.top = `${y}px`;
    this.el.hint.classList.toggle("is-open", !!on);
  }

  setTouch(on) {
    if (this.el.touch) this.el.touch.classList.toggle("is-on", !!on);
  }

  setMuted(muted) {
    document.body.classList.toggle("is-muted", !!muted);
    if (this.el.btnSound) {
      this.el.btnSound.setAttribute("aria-label", muted ? t("btn.soundOn") : t("btn.soundOff"));
    }
  }

  setTitle(text) {
    if (this.el.menuTitle) this.el.menuTitle.textContent = text;
  }
}
