// src/game/main.js — 玩法主体：方块头擂台（1v1 怪物卡车，三回合两胜）
//
// 核心规则（身份四元组的落地）：
//   1) 只有「车轮砸到对方的方块头」才造成伤害——平地上正面对撞只推不伤，必须翘头/从高处落下；
//   2) 自己翻过去就是自己头着地——自伤往往比挨打更致命；
//   3) 头碎（血量归零）或掉出场地 = 这一回合结束，先赢两回合者赢下这场。
//
// 骨架职责（换玩法时不要删）：
//   startRun / startLevel / startRound / pause / resume / gameOver / revive 生命周期
//   机制注册表 MECHANIC_HOOKS —— 每个 newMechanic 必须有真实实现入口
//   广告节点：开局 newRun、失败 revive、结算 doubleCoins、过关 levelCleared + 插屏、助攻次数耗尽 → showRewarded("assist")
//   引导推进：按键/手势提示 → 玩家照做后自动进入下一步 → 无更多引导则退出
import { GAME } from "config/game.config.js";
import { LEVELS } from "config/levels.js";
import { t } from "core/i18n.js";
import { Assist } from "core/assist.js";
import { Truck, clamp, sampleSurface } from "game/physics.js";
import { Arena } from "game/arena.js";
import { Renderer } from "game/render.js";

const W = GAME.design.width;
const H = GAME.design.height;
const BEST_KEY = "pipy:best";
const SAVE_KEY = `pipy:${GAME.slug}:v1`;
const WALL_L = 86;
const WALL_R = W - 86;
const ROUND_END_DELAY = 1.7;

// ---------------------------------------------------------------- 机制注册表
// 关卡表的 newMechanic / reuse 必须在这里有实现，否则静态检查判「换皮关卡」。
// 场地件（前 13 个）由 Arena 真正建出来；动词（后 5 个）改的是「怎么打」，落到本文件与 physics 的数值上。
const MECHANIC_HOOKS = {
  // ── 场地件 ─────────────────────────────────────────────
  slope(g) { g.mech.slope = true; },          // 台面中央起丘：上坡 → 从坡顶落下来砸头
  saws(g) { g.mech.saws = true; },            // 两侧转锯：贴近就削，把人往锯口逼
  spring(g) { g.mech.spring = true; },        // 弹板：踩上去弹半空，落点就是进攻角度
  pit(g) { g.mech.pit = true; },              // 台面缺口：掉下去直接输掉回合
  ice(g) { g.mech.ice = true; },              // 冰面：低摩擦，刹车变成赌方向
  lift(g) { g.mech.lift = true; },            // 升降机：踩准时机被送上天
  conveyor(g) { g.mech.conveyor = true; },    // 反向传送带：地面自己在走
  crusher(g) { g.mech.crusher = true; },      // 压锤：按节拍砸下来
  tilt(g) { g.mech.tilt = true; },            // 整块台面倾斜：上坡↔下坡来回翻
  bumper(g) { g.mech.bumper = true; },        // 橡皮弹柱：撞上去被弹开，角度重算
  wind(g) { g.mech.wind = true; },            // 横风：逆风爬不动，顺风一次越过坡
  firejet(g) { g.mech.firejet = true; },      // 地缝喷火：喷的时间不能站
  magnet(g) { g.mech.magnet = true; },        // 中央电磁铁：把双方吸向中心

  // ── 动词（reuse） ──────────────────────────────────────
  ram(g) { g.mech.ramBonus = 1.22; },         // 对手更爱正面冲，楔形车头给的抬升更大
  bait(g) { g.mech.bait = true; },            // 对手会绕后（侧移权重上调）
  shove(g) { g.mech.shove = 1.35; },          // 玩家推挤力上调：把对手推进洞/锯口
  ride(g) { g.mech.ride = 1.6; },             // 传送带/升降台抓地加成
  brace(g) { g.mech.brace = 0.72; }           // 横风/电磁对玩家打折
};

/** hook 只负责打开行为，数值仍然写在各关卡的字段里 */
const LEVEL_TUNING = ["hazardCount", "hazardChance", "cooldown", "arenaW"];

export function applyMechanics(game, level) {
  game.mech = {
    slope: false, saws: false, spring: false, pit: false, ice: false, lift: false,
    conveyor: false, crusher: false, tilt: false, bumper: false, wind: false,
    firejet: false, magnet: false,
    ramBonus: 1, bait: false, shove: 1, ride: 1, brace: 1
  };
  for (const k of LEVEL_TUNING) {
    if (typeof level[k] === "number") game.mech[k] = level[k];
  }
  const list = [...(level.reuse || []), level.newMechanic].filter(Boolean);
  for (const name of list) {
    const hook = MECHANIC_HOOKS[name];
    if (hook) hook(game, level);
  }
  return game.mech;
}

// ---------------------------------------------------------------- 工具
const rand = (a, b) => a + Math.random() * (b - a);

export class Game {
  constructor({ canvas, ui, audio, ads, animator, input, isTouch = false, viewport = null }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.ui = ui;
    this.audio = audio;
    this.ads = ads;
    this.animator = animator;
    this.input = input;
    this.viewport = viewport;
    this.isTouch = !!isTouch;
    this.renderer = new Renderer({ animator });
    // 前庭敏感用户：不震屏（无障碍，冒烟会检查该分支存在）
    this.reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    this.state = "menu";                 // menu | play | roundend | clear | over | pause
    this.levelIndex = 0;
    this.score = 0;
    this.time = 0;
    this.saved = this.loadSave();
    this.best = this.saved.best;
    this.coins = this.saved.coins;
    this.up = this.saved.up;             // 车库等级：{ hull, ram }
    this.assist = new Assist(GAME.ads.assists);

    this.arena = null;
    this.player = null;
    this.foe = null;
    this.mech = applyMechanics(this, LEVELS[0]);

    this.round = 1;
    this.playerRounds = 0;
    this.foeRounds = 0;
    this.roundTimer = GAME.play.roundTimeLimit;
    this.roundIntro = 0;
    this.roundEndTimer = 0;
    this.overtime = false;
    this.hits = 0;              // 所有打在对手身上的伤害次数（含陷阱）
    this.headHits = 0;          // 真正的「车轮砸头」次数：冒烟与引导只认这个
    this.dealt = 0;
    this.fx = [];
    this.pops = [];
    this.puffs = [];
    this.shake = 0;
    this.guide = { stage: 0, moved: false, hit: false };
    this.aiTimer = 0;
    this.aiTarget = 0;
    this.aiAxis = 0;
    this.aiMistake = false;
    this.playerArmor = 0;
    this._pollOver = 0;
    this._afterTimer = 0;

    this.resize();
    if (!this.viewport) window.addEventListener("resize", () => this.resize());
  }

  get level() { return LEVELS[Math.min(this.levelIndex, LEVELS.length - 1)]; }
  get hpMax() { return GAME.play.hpMax + (this.up.hull || 0) * GAME.play.upgrade.hp; }
  get ramPower() { return GAME.play.baseDamage + (this.up.ram || 0) * GAME.play.upgrade.damage; }

  // ---------------------------------------------------------------- 存档
  loadSave() {
    const out = { best: 0, level: 0, coins: 0, up: { hull: 0, ram: 0 } };
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) {
        const v = JSON.parse(raw);
        out.best = Number(v.best) || 0;
        out.level = Math.max(0, Number(v.level) || 0);
        out.coins = Math.max(0, Number(v.coins) || 0);
        out.up.hull = clamp(Number(v.up?.hull) || 0, 0, GAME.play.upgrade.maxLevel);
        out.up.ram = clamp(Number(v.up?.ram) || 0, 0, GAME.play.upgrade.maxLevel);
      } else {
        out.best = Number(localStorage.getItem(BEST_KEY) || 0);
      }
    } catch (_) { /* 隐私模式 / 坏档：按新档处理，不能因为读档失败卡在开屏 */ }
    return out;
  }

  save() {
    this.saved = { best: this.best, level: this.levelIndex, coins: this.coins, up: { ...this.up } };
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(this.saved)); } catch (_) { /* 配额满：静默降级 */ }
  }

  /** 调试与冒烟契约（tools/smoke.cjs 只认这一份，不许测试去翻内部字段） */
  snapshot() {
    const lv = this.level || {};
    const foeMax = this.foeMax || Number(lv.goal) || 1;
    return {
      state: this.state,
      level: lv.id ?? 0,
      levelIndex: this.levelIndex,
      round: this.round,
      roundsWon: this.playerRounds,
      roundsLost: this.foeRounds,
      score: this.score,
      best: this.best,
      coins: this.coins,
      hp: Math.round(this.player?.hp ?? 0),
      hpMax: this.hpMax,
      foeHp: Math.round(this.foe?.hp ?? 0),
      foeMax,
      goal: foeMax,
      // 「对手被打掉多少血」= 本关唯一推进量：撞头才算伤害，所以它同时也是玩家真的打到了的证据
      progress: clamp(this.dealt / Math.max(1, foeMax), 0, 1),
      caught: this.headHits,      // 冒烟与新手引导认「真的撞到头」
      hits: this.hits,
      time: Math.round(this.roundTimer * 10) / 10,
      lives: GAME.play.roundsToWin - this.foeRounds,
      player: {
        x: Math.round(this.player?.x ?? 0),
        y: Math.round(this.player?.y ?? 0),
        vx: Math.round(this.player?.vx ?? 0),
        angle: Math.round((this.player?.angle ?? 0) * 100) / 100,
        flipped: !!this.player?.flipped
      },
      foe: {
        x: Math.round(this.foe?.x ?? 0),
        y: Math.round(this.foe?.y ?? 0),
        vx: Math.round(this.foe?.vx ?? 0),
        flipped: !!this.foe?.flipped
      },
      // 场上的「危险件」清单（冒烟用它确认机制真的建出来了，而不是只在关卡表写了名字）
      items: this.arena ? this.arena.hazardList() : []
    };
  }

  resize() {
    const vp = this.viewport;
    const px = vp ? vp.pixelRatio : (window.devicePixelRatio || 1);
    const vw = vp ? vp.state.vw : W;
    const vh = vp ? vp.state.vh : H;
    const bw = Math.round(vw * px);
    const bh = Math.round(vh * px);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    this.px = px;
    this.vw = vw;
    this.vh = vh;
    if (this.renderer) this.renderer.resize(bw, bh, px);
  }

  // ---------------------------------------------------------------- 生命周期
  startRun() {
    this.score = 0;
    this.hits = 0;
    this.headHits = 0;
    this.dealt = 0;
    this.revived = false;
    this.levelIndex = clamp(this.saved.level || 0, 0, LEVELS.length - 1);
    this.assist.reset();
    this.ui.setAssist(this.assist.snapshot());
    this.ads.newRun();                        // 重置按局频控（revive / doubleCoins / assist）
    this.ui.hideAll();
    this.ui.showHud(true);
    this.startLevel(this.levelIndex);
  }

  startLevel(index) {
    this.levelIndex = clamp(index, 0, LEVELS.length - 1);
    const lv = this.level;
    this.levelStartAt = performance.now();
    this.dealt = 0;
    this.hits = 0;
    this.headHits = 0;
    this.round = 1;
    this.playerRounds = 0;
    this.foeRounds = 0;
    this.fx = [];
    this.pops = [];
    this.puffs = [];
    this.mech = applyMechanics(this, lv);
    this.arena = new Arena(lv);

    const halfW = (lv.arenaW || 860) / 2;
    const px = 640 - halfW * 0.62;
    const fx = 640 + halfW * 0.62;
    // 对手极速来自关卡表：enemySpeed 是「AI 的胆量」，比它更快的 AI 只会一直撞墙
    const foeCfg = { ...GAME.play.truck, maxSpeed: clamp(lv.enemySpeed * 1.32, 180, GAME.play.truck.maxSpeed) };

    this.player = new Truck(GAME.play.truck, { x: px, y: this.arena.floorY(px) - 90, facing: 1, isPlayer: true });
    this.foe = new Truck(foeCfg, { x: fx, y: this.arena.floorY(fx) - 90, facing: -1, isPlayer: false });
    this.player.hp = this.hpMax;
    this.foeMax = Number(lv.goal) || 150;
    this.foe.hp = this.foeMax;
    this.player.sprite = this.renderer.makeSprite("truck", "idle");
    this.foe.sprite = this.renderer.makeSprite("truck", "idle");

    this.ui.showHud(true);
    this.ui.setAssist(this.assist.snapshot());
    this.ui.banner(`${t("banner.stage", { n: lv.id })} · ${t(lv.titleKey)}`, 2000);
    this.startRound(1);

    // 新手引导：触摸设备给游戏内手势，PC 给底部按键图例
    if (lv.tutorial) {
      this.guide = { stage: 1, moved: false, hit: false };
      if (this.isTouch) {
        this.ui.keybar(false);
        this.ui.hint(true, t("guide.drag"), { x: 640, y: 430 });
      } else {
        this.ui.hint(false);
        this.ui.keybar(true);
      }
    } else {
      this.ui.keybar(false);
      this.ui.hint(false);
    }
  }

  startRound(n) {
    this.round = n;
    this.overtime = false;
    this.state = "play";
    this.roundTimer = GAME.play.roundTimeLimit;
    this.roundIntro = 1.15;
    this.playerArmor = 0;
    this.fx = [];
    this.pops = [];
    this.puffs = [];
    const halfW = (this.level.arenaW || 860) / 2;
    const px = 640 - halfW * 0.62;
    const fx = 640 + halfW * 0.62;
    this.player.reset(px, this.arena.floorY(px) - 90, 1);
    this.foe.reset(fx, this.arena.floorY(fx) - 90, -1);
    this.arena.reset();
    this.player.hp = this.hpMax;
    this.player.hpMaxShown = this.hpMax;
    this.foe.hp = this.foeMax;
    this.foe.hpMaxShown = this.foeMax;
    this.aiTimer = 0.4;
    this.aiAxis = 0;
    this.ui.showHud(true);
    this.ui.banner(t("banner.round", { n }), 1100);
    this._hud();
  }

  pause() {
    if (this.state !== "play" && this.state !== "roundend") return;
    this._stateBeforePause = this.state;
    this.state = "pause";
    this.ui.showPause(true);
  }

  resume() {
    if (this.state !== "pause") return;
    this.state = this._stateBeforePause || "play";
    this.ui.showPause(false);
  }

  togglePause() {
    if (this.state === "play" || this.state === "roundend") this.pause();
    else if (this.state === "pause") this.resume();
  }

  /** 结算埋点 payload：运营漏斗靠 durationMs / progress / revived 分析，别只报 level+score */
  _funnelPayload() {
    return {
      level: this.level.id,
      score: this.score,
      coins: this.coins,
      durationMs: Math.round(performance.now() - (this.levelStartAt || performance.now())),
      progress: Math.round(clamp(this.dealt / Math.max(1, this.foeMax), 0, 1) * 100) / 100,
      revived: !!this.revived
    };
  }

  gameOver() {
    if (this.state === "over") return;
    this.state = "over";
    this.best = Math.max(this.best, this.score);
    this.save();
    this.audio.play("lose");
    this.ads.gameOver(this._funnelPayload());
    this.ui.keybar(false);
    this.ui.hint(false);
    // 激励按钮显隐（红线：同一断点只出一个激励入口——revive 优先，double 让位）
    const refresh = () => {
      const canRevive = this.ads.canShow(GAME.ads.revive);
      const canDouble = !canRevive && this.ads.canShow(GAME.ads.doubleCoins);
      this.ui.showOver({
        title: t("over.title"), desc: t("over.reviveHint"),
        score: this.score, best: this.best, coins: this.coins, canRevive, canDouble
      });
      return canRevive || canDouble;
    };
    refresh();
    // canShowAd 是异步到位的：面板刚打开时常查不到，最高转化位不能就这么消失
    let polls = 0;
    this._pollOver = setInterval(() => {
      polls += 1;
      if (this.state !== "over" || polls > 5 || refresh()) clearInterval(this._pollOver);
    }, 900);
  }

  /** 复活（激励视频）：只回到「差一回合」而不是直接判赢，避免复活=白送 */
  async revive() {
    const ok = await this.ads.rewarded(GAME.ads.revive);
    if (!ok) { this.ui.toast(t("toast.adFail")); return; }
    this.revived = true;
    this.foeRounds = Math.max(0, GAME.play.roundsToWin - 1);
    this.ads.track("revive_used", this._funnelPayload());
    this.ui.hideOver();
    this.ui.showHud(true);
    this.startRound(this.round);
    this.ui.banner(t("ad.revive.title"), 1200);
    this.audio.play("round");
  }

  /** 结算金币翻倍（激励视频）：翻倍对象必须是可消费的 coins（车库升级用它） */
  async doubleCoins() {
    const ok = await this.ads.rewarded(GAME.ads.doubleCoins);
    if (!ok) { this.ui.toast(t("toast.adFail")); return; }
    this.coins *= 2;
    this.save();
    this.ads.track("coins_doubled", { coins: this.coins, level: this.level.id });
    this.ui.showOver({
      title: this.state === "over" ? t("over.title") : t("result.title"),
      desc: "", score: this.score, best: this.best, coins: this.coins,
      canRevive: false, canDouble: false
    });
    this._hud();
  }

  /**
   * 助攻按钮统一入口（次数经济，见 references/ads-design.md §2）。
   * 顺序不能反：先判「还有次数」，再判「能否看广告补」——否则等于逼有次数的玩家先看广告。
   */
  async assistAction() {
    if (this.state !== "play") return;
    if (this.assist.canUse) { this.useAssist(); return; }
    if (!this.assist.canRefill) { this.ui.toast(t("assist.empty")); return; }
    const ok = await this.ads.rewarded(GAME.ads.assist);
    if (!ok) { this.ui.toast(t("toast.adFail")); return; }
    this.assist.refill();
    const snap = this.assist.snapshot();
    this.ui.setAssist(snap);
    this.ads.track("assist_refill", { level: this.level.id, refills: snap.refills });
    this.ui.banner(t("assist.refill", { n: snap.refillSize }), 1200);
    this.audio.play("win");
  }

  /** 消耗 1 次助攻：立刻解围——修车体 + 短时护板 + 把对手震开 */
  useAssist() {
    if (!this.assist.use()) return false;
    const p = this.player, f = this.foe;
    if (!p || !f) return false;
    p.hp = Math.min(this.hpMax, p.hp + 45);
    this.playerArmor = 2.6;
    const dir = Math.sign(f.x - p.x) || 1;
    f.vx += dir * 460;
    f.vy = Math.min(f.vy, -210);
    f.av += dir * 2.2;
    p.vy = Math.min(p.vy, -150);
    this.audio.play("boost");
    this._burst(p.x, p.y - 30, "#7ad1ff", 16);
    this.ui.setAssist(this.assist.snapshot());
    this.ui.banner(t("assist.used"), 1000);
    this._hud();
    return true;
  }

  // ---------------------------------------------------------------- 车库（金币出口）
  upgradeCost(kind) {
    const lv = (this.up[kind] || 0);
    return GAME.play.upgrade.baseCost + lv * GAME.play.upgrade.costStep;
  }

  buyUpgrade(kind) {
    if (kind !== "hull" && kind !== "ram") return false;
    const lv = this.up[kind] || 0;
    if (lv >= GAME.play.upgrade.maxLevel) { this.ui.toast(t("garage.max")); return false; }
    const cost = this.upgradeCost(kind);
    if (this.coins < cost) { this.ui.toast(t("toast.locked")); return false; }
    this.coins -= cost;
    this.up[kind] = lv + 1;
    this.save();
    this.audio.play("click");
    this.ads.track("upgrade_bought", { kind, level: this.up[kind], coins: this.coins });
    this._hud();
    return true;
  }

  // ---------------------------------------------------------------- 主循环
  update(dt) {
    this.time += dt;
    this._updateFx(dt);
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 2.4);

    if (this.state === "roundend") {
      this.roundEndTimer -= dt;
      if (this.roundEndTimer <= 0) this._afterRound();
      return;
    }
    if (this.state !== "play") return;

    const lv = this.level;
    const p = this.player;
    const f = this.foe;
    if (!p || !f || !this.arena) return;

    if (this.roundIntro > 0) this.roundIntro -= dt;
    if (this.playerArmor > 0) this.playerArmor = Math.max(0, this.playerArmor - dt);

    // 场地先动：倾斜/升降/压锤的位置写进 surfaces，物理才能踩对地方
    this.arena.update(dt, [p, f]);
    if (this.mech.tilt) this.arena.rebuildSurfaces();

    this._aiUpdate(dt);

    const introLock = this.roundIntro > 0;
    const env = {
      gravity: GAME.play.gravity,
      axis: introLock ? 0 : this._axis(),
      trucks: [p, f],
      surfaces: this.arena.surfaces,
      climbBoost: 520 * (this.mech.ramBonus || 1)
    };
    p.step(dt, env);
    f.step(dt, { ...env, axis: introLock ? 0 : this.aiAxis });
    p.wheelSpin = (p.wheelSpin || 0) + (p.vx * dt) / p.cfg.wheelR;
    f.wheelSpin = (f.wheelSpin || 0) + (f.vx * dt) / f.cfg.wheelR;

    this._land(p);
    this._land(f);
    this._walls(p);
    this._walls(f);
    this._combat(dt);
    this._hazardTick(dt);
    this._selfRight(dt);
    this._sprites(dt);

    this._guide(dt);
    this._hud();

    // 回合计时
    if (!introLock) {
      this.roundTimer -= dt;
      if (this.roundTimer <= 0) this._timeout();
    }

    // 掉出场地的判定（缺口 / 被弹飞）
    if (this.state === "play") {
      if (this.arena.outOfBounds(p) || p.y > 760) this._endRound("foe", "fall");
      else if (this.arena.outOfBounds(f) || f.y > 760) this._endRound("player", "fall");
    }
  }

  _axis() {
    const a = this.input ? this.input.axis : 0;
    if (a !== 0) return a;
    return 0;
  }

  _walls(tr) {
    if (tr.x < WALL_L) { tr.x = WALL_L; tr.vx = Math.abs(tr.vx) * 0.35; }
    if (tr.x > WALL_R) { tr.x = WALL_R; tr.vx = -Math.abs(tr.vx) * 0.35; }
  }

  // ---------------------------------------------------------------- 对手 AI
  _aiUpdate(dt) {
    const f = this.foe, p = this.player, lv = this.level;
    const tier = clamp((lv.tier || 0) / 8, 0, 1);
    this.aiTimer -= dt;
    if (this.aiTimer <= 0) {
      this.aiTimer = Math.max(0.12, (lv.spawnMs || 700) / 1000) * rand(0.85, 1.25);
      this.aiTarget = this._aiTarget(tier);
      // 低阶对手会「反应错一次」：这正是玩家能赢的地方
      this.aiMistake = Math.random() < (0.3 - tier * 0.28);
    }

    let axis = 0;
    const dx = this.aiTarget - f.x;
    if (this.aiMistake) {
      axis = -Math.sign(dx || 1);
    } else if (Math.abs(dx) < 26) {
      axis = Math.abs(f.vx) > 90 ? -Math.sign(f.vx) : 0;
    } else {
      axis = Math.sign(dx);
    }

    // 危险规避：锯口 / 缺口 / 热喷口前面不打直
    const avoid = this._aiAvoid();
    if (avoid !== null) axis = avoid;
    // 翻车自救：朝头的反方向给油，靠空中力矩把自己翻回来
    if (f.flipped && !f.onGround) axis = Math.sign(f.x - 640) || 1;

    this.aiAxis = axis;
  }

  _aiTarget(tier) {
    const p = this.player, f = this.foe, lv = this.level;
    // ① 对方翻车 / 头朝下 → 直接冲头
    if (p.flipped) return p.x;
    // ② 自己站得比对方高 → 保持高度差冲过去（这就是「从上面砸」的窗口）
    if (f.y < p.y - 40) return p.x + rand(-24, 24);
    // ③ 找一块比玩家高的落脚地，从那儿发起
    const high = this._aiHighGround();
    if (high !== null && Math.random() < 0.32 + tier * 0.45) return high;
    // ④ 侧向包夹（bait 让对手更爱绕后）
    const side = f.x < p.x ? -1 : 1;
    const off = this.mech.bait ? 210 - tier * 60 : 120 - tier * 40;
    return clamp(p.x + side * off, WALL_L + 40, WALL_R - 40);
  }

  /** 场地最高点（比玩家脚下更靠近对方的那块高地） */
  _aiHighGround() {
    const p = this.player, f = this.foe;
    let best = null;
    let bestY = p.y - 56;
    for (let x = WALL_L + 60; x <= WALL_R - 60; x += 40) {
      const y = this.arena.floorY(x);
      if (y > 700) continue;                     // 缺口
      if (Math.abs(x - p.x) < 120) continue;     // 别站在对方头顶正上方
      if (y < bestY) { bestY = y; best = x; }
    }
    if (best === null) return null;
    // 站在高地上、且站在玩家的哪一边就继续往那边压
    return f.x < p.x ? best - 30 : best + 30;
  }

  /** 危险物规避：返回建议的 axis，null = 不干预 */
  _aiAvoid() {
    const f = this.foe;
    const dir = Math.sign(f.vx) || (f.x < 640 ? 1 : -1);
    const ahead = f.x + dir * 90;
    if (ahead < WALL_L + 20 || ahead > WALL_R - 20) return -dir;
    for (const s of this.arena.saws) {
      if (Math.abs(ahead - s.x) < s.r + 60 && Math.abs(f.x - s.x) < 150) return Math.sign(f.x - s.x) || 1;
    }
    for (const c of this.arena.crushers) {
      if (Math.abs(ahead - c.x) < c.w / 2 + 30) return -dir;
    }
    for (const v of this.arena.vents) {
      if (v.hot && Math.abs(ahead - v.x) < v.w / 2 + 40) return -dir;
    }
    if (this.arena.gapRange && ahead > this.arena.gapRange[0] - 40 && ahead < this.arena.gapRange[1] + 40) {
      return this.arena.gapRange[0] - f.x > 0 ? -1 : 1;
    }
    return null;
  }

  // ---------------------------------------------------------------- 战斗判定
  _combat(dt) {
    const p = this.player, f = this.foe;
    if (!p || !f || p.dead || f.dead) return;
    this._headHit(p, f);
    this._headHit(f, p);
    this._headClash();
    this._selfHead();
  }

  /**
   * 车轮砸头：判定窗口 = 轮圆与头圆相交 + 头相对轮胎沿法线的靠近速度（距离/方向/窗口三条件同时满足）
   * 平地上单纯推车身不掉血——只有「对方的头」被车轮碰到才算伤害。
   * 从上往下砸（车轮向下速度占主导）比侧面撞上去更狠。
   */
  _headHit(att, def) {
    if (att.dead || def.dead) return;
    const head = def.headWorld();
    const rr = att.cfg.wheelR + def.cfg.headR;
    for (let i = 0; i < 2; i += 1) {
      const w = att.wheelWorld(i);
      const dx = w.x - head.x;
      const dy = w.y - head.y;
      const d = Math.hypot(dx, dy);
      if (d > rr) continue;
      const nx = dx / (d || 1);
      const ny = dy / (d || 1);
      const va = att.pointVel(w.x, w.y);
      const vb = def.pointVel(head.x, head.y);
      const closing = (vb.x - va.x) * nx + (vb.y - va.y) * ny;
      if (closing < 140) continue;                      // 蹭一下不算
      const cdKey = att === this.player ? "_pCd" : "_fCd";
      if ((this[cdKey] || 0) > 0) continue;
      this[cdKey] = 0.34;

      const power = att === this.player ? this.ramPower : GAME.play.baseDamage;
      const down = clamp((att.vy - def.vy) / Math.max(60, closing), -1, 1);
      const mult = 0.62 + Math.max(0, down) * 0.58;     // 侧撞 ≈0.62，从头顶砸下去 ≈1.2
      const dmg = power * clamp(closing / 420, 0.45, 1.3) * mult;
      this._damage(def, dmg, att);
      if (att === this.player) this.headHits += 1;
      // 撞完弹开：进攻方弹起，防守方被压下去，避免贴住连击
      att.vy = -190;
      def.vy = Math.max(def.vy, 150);
      def.av += Math.sign(att.x - def.x || 1) * 2.6;
      if (this.audio) this.audio.play("headpop", { volume: 0.75 });
      return;
    }
  }

  /** 头撞头：两边都在空中时对撞，互相弹开 + 小伤害 */
  _headClash() {
    const p = this.player, f = this.foe;
    if (p.dead || f.dead) return;
    const a = p.headWorld(), b = f.headWorld();
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (d > p.cfg.headR + f.cfg.headR) return;
    if ((this._clashCd || 0) > 0) return;
    this._clashCd = 0.5;
    const nx = (a.x - b.x) / (d || 1);
    const ny = (a.y - b.y) / (d || 1);
    p.vx += nx * 180; p.vy += ny * 180;
    f.vx -= nx * 180; f.vy -= ny * 180;
    p.av += nx * 1.6; f.av -= nx * 1.6;
    this._burst((a.x + b.x) / 2, (a.y + b.y) / 2, "#ffe6a8", 10);
    this.audio.play("hit", { volume: 0.6 });
    this.shake = this.reduced ? 0 : Math.max(this.shake, 0.35);
  }

  /** 自己的头砸到地面：翻车的代价（本作的招牌自伤） */
  _selfHead() {    for (const tr of [this.player, this.foe]) {
      if (tr.dead) continue;
      const h = tr.headWorld();
      const g = sampleSurface(this.arena.surfaces, h.x, h.y + tr.cfg.headR, 40);
      if (!g) continue;
      if (h.y + tr.cfg.headR < g.y - 6) continue;
      if (!tr.flipped) continue;                     // 头还在车心上方 = 没翻
      const key = tr === this.player ? "_pSelfCd" : "_fSelfCd";
      if ((this[key] || 0) > 0) continue;
      this[key] = 0.55;
      this._damage(tr, 14 + Math.min(14, Math.abs(tr.vy) * 0.03), tr === this.player ? this.foe : this.player);
      tr.vy = -Math.abs(tr.vy) * 0.32 - 60;
      this._burst(h.x, h.y, "#8b96a5", 8);
    }
  }

  /**
   * 自行扶正：翻过去且躺够 1.1s 就自己滚回来。
   * 没有这条，一台车被撞翻后轮子朝天，整局都动不了——那不是难度，是卡死。
   */
  _selfRight(dt) {
    for (const tr of [this.player, this.foe]) {
      if (!tr || tr.dead) continue;
      if (tr.flipped && tr.onGround) tr.flipT = (tr.flipT || 0) + dt;
      else { tr.flipT = 0; continue; }
      if (tr.flipT < 1.1) continue;
      tr.flipT = 0;
      const a = Math.atan2(Math.sin(tr.angle), Math.cos(tr.angle));
      tr.av = Math.sign(a || 1) * 9.5;
      tr.vy = -330;
      this._puff(tr.x, tr.y + 26, "dust", 150);
      this.audio.play("boost", { volume: 0.45 });
    }
  }

  _hazardTick(dt) {    if (this._pCd > 0) this._pCd -= dt;
    if (this._fCd > 0) this._fCd -= dt;
    if (this._pSelfCd > 0) this._pSelfCd -= dt;
    if (this._fSelfCd > 0) this._fSelfCd -= dt;
    if (this._clashCd > 0) this._clashCd -= dt;

    for (const tr of [this.player, this.foe]) {
      if (tr.dead) continue;
      // 环境持续伤害（喷火/压锤）走 pendingDamage
      if (tr.pendingDamage) {
        const dmg = tr.pendingDamage;
        tr.pendingDamage = 0;
        this._damage(tr, dmg, tr === this.player ? this.foe : this.player);
      }
      const hit = this.arena.hazardDamage(tr);
      if (hit > 0) {
        this._damage(tr, hit, tr === this.player ? this.foe : this.player);
        this.audio.play("saw", { volume: 0.7 });
      }
    }
    // 横风 / 电磁对玩家打折（brace）
    const braceP = this.mech.brace || 1;
    if (this.mech.brace && this.arena.wind) this.player.vx -= this.arena.wind * 0.016 * (1 - braceP);
  }

  _damage(target, amount, from) {
    if (!target || target.dead || this.state !== "play") return 0;
    let dmg = amount;
    if (target === this.player && this.playerArmor > 0) dmg *= 0.35;
    dmg = Math.max(1, Math.round(dmg));
    target.hp = Math.max(0, (target.hp || 0) - dmg);
    target.hitFlash = 1;
    this.shake = this.reduced ? 0 : Math.min(1.1, this.shake + 0.3);
    this.pops.push({
      x: target.x + rand(-16, 16), y: target.headWorld().y - 26,
      text: `-${dmg}`, life: 0.9, max: 0.9,
      color: target === this.player ? "#ff8f6b" : "#ffe6a8"
    });
    if (target === this.foe) {
      this.dealt += dmg;
      this.hits += 1;
      this.score += dmg * 2;
      this.coins += GAME.play.coinsPerHit;
      this.ads.track("head_hit", { level: this.level.id, dmg, combo: this.hits });
    }
    this._burst(target.headWorld().x, target.headWorld().y, target === this.player ? "#ff8f6b" : "#ffd166", 12);
    this._puff(target.headWorld().x, target.headWorld().y, "spark", 150);
    if (target.hp <= 0) this._breakHead(target);
    return dmg;
  }

  _breakHead(target) {
    if (target.dead) return;
    target.dead = true;
    target.headBroken = true;
    this.audio.play("headpop");
    this.shake = this.reduced ? 0 : 1.2;
    this._burst(target.headWorld().x, target.headWorld().y, "#f2f4f8", 26);
    this._puff(target.headWorld().x, target.headWorld().y, "headpop", 240);
    this._endRound(target === this.foe ? "player" : "foe", "ko");
  }

  /** 回合结算的唯一出口：头碎(ko) / 掉出场地(fall) / 超时(time) 都从这里计数 */
  _endRound(winner, reason) {
    if (this.state !== "play") return;
    if (winner === "player") {
      this.playerRounds += 1;
      this.coins += GAME.play.coinsPerRound;
      this.score += 250;
    } else {
      this.foeRounds += 1;
    }
    this.state = "roundend";
    this.roundEndTimer = ROUND_END_DELAY;
    this.lastRound = { winner, reason };
    this.ui.banner(t(winner === "player" ? "banner.win" : "banner.lose"), 1200);
    this.audio.play(winner === "player" ? "win" : "lose", { volume: 0.8 });
    this.save();
    this._hud();
  }

  _afterRound() {
    if (this.playerRounds >= GAME.play.roundsToWin) { this.levelClear(); return; }
    if (this.foeRounds >= GAME.play.roundsToWin) { this.gameOver(); return; }
    this.startRound(this.round + 1);
  }

  _timeout() {
    const pr = this.player.hp / this.hpMax;
    const fr = this.foe.hp / Math.max(1, this.foeMax);
    if (Math.abs(pr - fr) < 0.03 && !this.overtime) {
      this.overtime = true;
      this.roundTimer = 12;
      this.ui.banner(t("banner.overtime"), 1400);
      return;
    }
    this._endRound(pr > fr ? "player" : "foe", "time");
  }

  levelClear() {
    if (this.state === "clear") return;
    this.state = "clear";
    this.audio.play("win");
    this.coins += GAME.play.coinsPerWin;
    this.score += 400;
    this.best = Math.max(this.best, this.score);   // 过关即刷新最佳分，别等到整轮结束才记
    this.save();                                   // 过关立刻落盘：插屏 / 切关的等待期崩了也不丢
    this.ads.levelCleared(this._funnelPayload());
    this.ui.banner(t("banner.clear"), 1200);
    this.ui.keybar(false);
    this.ui.hint(false);
    const isLast = this.levelIndex >= LEVELS.length - 1;
    const next = () => {
      if (isLast) {
        // 打完最后一关：给一个真正的结算面板（只有翻倍位，没有复活位）
        this.state = "over";
        this.best = Math.max(this.best, this.score);
        this.save();
        this.ui.showOver({
          title: t("over.win"), desc: t("result.stars", { n: this.playerRounds }),
          score: this.score, best: this.best, coins: this.coins,
          canRevive: false, canDouble: this.ads.canShow(GAME.ads.doubleCoins)
        });
        return;
      }
      const n = this.levelIndex + 1;
      this.levelIndex = n;
      this.save();                       // 过关即落盘：刷新/崩溃后能接着打
      this.startLevel(n);
    };
    // 前 N 关不弹插屏（第 1 关是教学关，绝不能有广告）；频控不满足时 SDK 内部也会自动跳过。
    // 插屏只在过关之后，绝不在玩法中途弹（判定会失效，玩家判定为卡死）。
    const skip = GAME.ads.interstitial?.skipFirstLevels ?? 3;
    if (this.level.id <= skip) { setTimeout(next, 900); return; }
    this.ads.interstitial(GAME.ads.stageClear).then(next);
  }

  // ---------------------------------------------------------------- 引导
  _guide(dt) {
    const g = this.guide;
    if (!g || g.stage === 0) return;
    const axis = this.input ? this.input.axis : 0;
    if (g.stage === 1 && axis !== 0) {
      g.stage = 2;
      if (!this.isTouch) this.ui.keybar(true, { dim: true });
      this.ui.hint(true, t("guide.smash"), { x: 640, y: 430 });
    }
    if (g.stage === 2 && this.headHits > 0) {
      g.stage = 3;
      this.ui.keybar(false);
      this.ui.hint(false);
      this.ui.toast(t("guide.boost"), 2200);
    }
  }

  // ---------------------------------------------------------------- 特效
  /** 逐帧播放统一走 animator 的 Sprite：动作按「死亡 > 受击 > 常态」优先级切，且不每帧重设 */
  _sprites(dt) {
    for (const tr of [this.player, this.foe]) {
      if (!tr || !tr.sprite) continue;
      const act = tr.dead ? "wreck" : tr.hitFlash > 0.55 ? "hit" : "idle";
      if (tr.sprite.action !== act) tr.sprite.set(act);
      tr.sprite.update(dt);
    }
  }

  _burst(x, y, color, n = 10) {
    for (let i = 0; i < n; i += 1) {
      const a = rand(0, Math.PI * 2);
      const s = rand(70, 320);
      this.fx.push({
        x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 80,
        life: rand(0.25, 0.6), max: 0.6, color, r: rand(2, 5)
      });
    }
  }

  _updateFx(dt) {
    for (let i = this.fx.length - 1; i >= 0; i -= 1) {
      const p = this.fx[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 1100 * dt;
      p.life -= dt;
      if (p.life <= 0) this.fx.splice(i, 1);
    }
    for (let i = this.pops.length - 1; i >= 0; i -= 1) {
      const p = this.pops[i];
      p.y -= 46 * dt;
      p.life -= dt;
      if (p.life <= 0) this.pops.splice(i, 1);
    }
    for (let i = this.puffs.length - 1; i >= 0; i -= 1) {
      const p = this.puffs[i];
      p.t += dt;
      if (p.t >= p.dur) this.puffs.splice(i, 1);
    }
  }

  /** 播一组逐帧特效（dust / spark / headpop），帧数与 fps 来自 frame-manifest */
  _puff(x, y, kind, size = 150) {
    const fx = (this.animator && this.animator.manifest && this.animator.manifest.fx) || {};
    const frames = Number(fx[kind] && fx[kind].frames) || 5;
    const fps = (this.animator && this.animator.fxFps && this.animator.fxFps(kind)) || 18;
    this.puffs.push({ x, y, kind, t: 0, dur: frames / fps, size });
  }

  /** 落地扬尘：靠「上一帧还在空中、这一帧着地」的边沿触发，不能按速度每帧刷 */
  _land(tr) {
    if (!tr) return;
    if (!tr.onGround) { tr.airVy = tr.vy; return; }
    if ((tr.airVy || 0) > 430) this._puff(tr.x, tr.y + tr.cfg.wheelR + tr.cfg.wheelY, "dust", 150);
    tr.airVy = 0;
  }

  // ---------------------------------------------------------------- HUD
  _hud() {
    if (!this.ui || !this.ui.setHud) return;
    this.ui.setHud({
      stage: this.level.id,
      name: t(this.level.foeKey),
      stageTitle: t(this.level.titleKey),
      round: this.round,
      roundsWon: this.playerRounds,
      roundsLost: this.foeRounds,
      hp: this.player ? Math.round(this.player.hp) : this.hpMax,
      hpMax: this.hpMax,
      foeHp: this.foe ? Math.round(this.foe.hp) : (this.foeMax || 0),
      foeMax: this.foeMax || 0,
      time: Math.max(0, this.roundTimer),
      coins: this.coins,
      score: this.score,
      boost: this.assist.left
    });
  }

  // ---------------------------------------------------------------- 调试钩子（只给冒烟用，正常玩法不调用）
  /** 确定性的一次「车轮砸中对方方块头」：把玩家举到对手头顶正上方再落下去 */
  debugSmash() {
    if (this.state !== "play" || !this.player || !this.foe || !this.arena) return false;
    const h = this.foe.headWorld();
    const before = this.dealt;
    this.player.reset(h.x - 4, h.y - 130, 1);
    this.player.vy = 640;
    this._pCd = 0;
    const env = {
      gravity: GAME.play.gravity, axis: 0,
      trucks: [this.player, this.foe], surfaces: this.arena.surfaces, climbBoost: 520
    };
    for (let i = 0; i < 30; i += 1) {
      this.player.step(1 / 60, env);
      this._combat(1 / 60);
    }
    return this.dealt > before;
  }

  /** 直接把对手打空，验证回合 → 过关 → 广告位的衔接 */
  debugFinish() {
    if (!this.foe) return false;
    this.foe.hp = 1;
    this._damage(this.foe, 99, this.player);
    return true;
  }

  // ---------------------------------------------------------------- 渲染
  render() {
    const ctx = this.ctx;
    const px = this.px || 1;
    ctx.setTransform(px, 0, 0, px, 0, 0);
    ctx.clearRect(0, 0, this.vw || W, this.vh || H);
    ctx.save();
    if (this.viewport) ctx.translate(this.viewport.state.ox, this.viewport.state.oy);
    const s = this.viewport ? this.viewport.scale : 1;
    ctx.scale(s, s);
    this.renderer.draw(this, ctx);
    ctx.restore();
  }
}
