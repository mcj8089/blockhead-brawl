// src/core/audio.js — 音频：BGM 循环 + 短音效，首次交互解锁，静音持久化
// 素材按 references/游戏音效合成提示词手册.md 生成，归档到 local/audio/AI_GEN（见 SKILL Step 4）。
export class GameAudio {
  constructor(cfg) {
    this.cfg = cfg || {};
    this.dir = this.cfg.dir || "assets/audio/";
    this.files = this.cfg.files || {};
    this.master = typeof this.cfg.master === "number" ? this.cfg.master : 0.8;
    this.muted = false;
    this.unlocked = false;
    this.bgmEl = null;
    this.pool = new Map();
    // 静音偏好按游戏隔离：同一浏览器里几个 pipy 游戏不能互相串静音
    this.muteKey = this.cfg.slug ? `pipy:${this.cfg.slug}:muted` : "pipy:muted";
    try { this.muted = localStorage.getItem(this.muteKey) === "1"; } catch (_) { /* 忽略 */ }

    // —— 音效节流 ——
    // 持续伤害类场地件（喷火口/锯片/压锤）会每帧调 play()，而 play() 每次都会把
    // currentTime 归零重放：0.14s 的音效被每秒重置十几次，听感就是「一直滋滋」。
    // 同一音名在 minGap 内只放一次，剩下的自然衰减。
    this.minGap = { saw: 0.18, hit: 0.09, boost: 0.12, headpop: 0.08 };
    this._lastAt = new Map();

    // —— BGM 分层音量 ——
    // 引擎底噪是持续音层：菜单里也用对局音量循环就是纯噪音。按状态给不同比例，
    // 变化走 30ms 步进的线性淡变（<audio>.volume 直接跳变会「咔」一下）。
    this.bgmBase = typeof this.cfg.bgmBase === "number" ? this.cfg.bgmBase : 0.34;
    this._bgmScale = 1;     // 目标比例（1 = 对局全量）
    this._bgmVol = 0;       // 当前比例（从 0 淡入）
    this._bgmTimer = null;
  }

  /** 建立音频元素（不 await，不挡开屏：浏览器自动播放策略下它本就不会先播） */
  build() {
    const mk = (file, loop) => {
      if (!file) return null;
      const el = document.createElement("audio");
      el.src = this.dir + file;
      el.preload = "auto";
      el.loop = !!loop;
      el.volume = this.master;
      el.muted = this.muted;
      return el;
    };
    this.bgmEl = mk(this.cfg.bgm, true);
    for (const [name, file] of Object.entries(this.files)) {
      this.pool.set(name, mk(file, false));
    }
    return this;
  }

  /** 用户交互后调用（幂等：BGM 没真正起播前每次交互都会重试，见 music()） */
  unlock() {
    this.unlocked = true;
    this.music();
  }

  music() {
    if (!this.bgmEl || this.muted) return;
    this.bgmEl.muted = false;
    this._syncBgmVolume();
    const p = this.bgmEl.play();
    if (p && p.then) {
      p.then(() => {
        this._bgmStarted = true;
        // 首次起播从静音淡入，避免开屏刚结束就「轰」一声
        if (this._bgmVol < 0.02 && this._bgmScale > 0.02) this.fadeBgm(this._bgmScale, 700);
      }).catch(() => {
        // 自动播放策略拦截：登记待重试，下次任意交互（unlock）再起。
        // 禁止「只试一次就摘监听」——那会导致进游戏永远无声。
        if (!this._bgmStarted) this._retryStart = true;
      });
    }
  }

  /** 把当前比例写到元素音量上（唯一写 bgmEl.volume 的地方） */
  _syncBgmVolume() {
    if (this.bgmEl) this.bgmEl.volume = Math.max(0, Math.min(1, this.master * this.bgmBase * this._bgmVol));
  }

  /**
   * 持续音层的状态比例：对局 1、暂停 0.4、菜单 **0（完全停播）**。
   * 只改目标值，实际音量走 30ms 步进的淡变；淡到 0 就真正 pause，
   * 别让 <audio> 在静音下继续空转解码。
   */
  fadeBgm(scale, ms = 450) {
    const target = Math.max(0, Math.min(1, Number(scale) || 0));
    if (Math.abs(target - this._bgmScale) < 0.005 && !this._bgmTimer) { this._bgmScale = target; return; }
    this._bgmScale = target;
    if (!this.bgmEl) return;
    // 从完全静音回到可听：先把元素播起来，否则起音的头几帧被吞掉
    if (target > 0.005 && this._bgmVol <= 0.005 && !this.muted) {
      const p = this.bgmEl.play();
      if (p && p.catch) p.catch(() => { /* 自动播放拦截：下次交互再起 */ });
    }
    if (this._bgmTimer) { clearInterval(this._bgmTimer); this._bgmTimer = null; }
    const from = this._bgmVol;
    const steps = Math.max(1, Math.round(ms / 30));
    let i = 0;
    this._bgmTimer = setInterval(() => {
      i += 1;
      const k = Math.min(1, i / steps);
      this._bgmVol = from + (target - from) * k;
      this._syncBgmVolume();
      if (k >= 1) {
        clearInterval(this._bgmTimer);
        this._bgmTimer = null;
        if (target <= 0.005) this.bgmEl.pause();
      }
    }, 30);
  }

  play(name, opts = {}) {
    const el = this.pool.get(name);
    if (!el || this.muted) return;
    // 节流：同一音名在 minGap 内不重复触发（见表里注释）
    const gap = this.minGap[name] || 0;
    if (gap > 0) {
      const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
      const last = this._lastAt.get(name) || 0;
      if (now - last < gap * 1000) return;
      this._lastAt.set(name, now);
    }
    try {
      el.pause();
      el.currentTime = 0;
      el.volume = Math.min(1, this.master * (opts.volume ?? 1));
      const p = el.play();
      if (p && p.catch) p.catch(() => { /* 静默失败：音效缺失不阻断玩法 */ });
    } catch (_) { /* 忽略 */ }
  }

  /**
   * 静音开关。persist=false 用于「广告/失焦」这种临时静音——临时状态绝不能落盘，
   * 否则玩家关掉广告回来会发现声音永久没了。
   */
  setMuted(next, persist = true) {
    this.muted = !!next;
    if (persist) {
      try { localStorage.setItem(this.muteKey, this.muted ? "1" : "0"); } catch (_) { /* 忽略 */ }
    }
    for (const el of this.pool.values()) el.muted = this.muted;
    if (this.bgmEl) {
      this.bgmEl.muted = this.muted;
      if (this.muted) this.bgmEl.pause();
      else this.music();
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** 广告/失焦时统一静音（不落盘），结束后恢复原状态 */
  suspend() { this._wasMuted = this.muted; this.setMuted(true, false); }
  restore() { this.setMuted(this._wasMuted ?? false, false); }
}
