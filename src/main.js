// src/main.js — 启动编排：域名锁 → 主题 → 词条 → 预载（真实百分比）→ SDK → 游戏 → 输入/UI 绑定
import { GAME } from "config/game.config.js";
import { applyTheme } from "art/theme.js";
import { enforceDomainLock, startDomainRedirect } from "core/domainlock.js";
import { applyStatic, t } from "core/i18n.js";
import { preloadArt } from "core/assets.js";
import { createViewport } from "core/viewport.js";
import { Animator } from "core/animator.js";
import { GameAudio } from "core/audio.js";
import { Ads } from "core/ads.js";
import { Assist } from "core/assist.js";
import { UI } from "ui/ui.js";
import { Game } from "game/main.js";
import { Input, isTouchDevice } from "game/input.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 视口适配：逻辑坐标固定 1280×720，映射层自适应（contain/cover + 真实像素比 + 安全区） */
let viewport = null;
function fitStage() {
  viewport = createViewport(GAME.design, {
    fit: GAME.design.fit,
    safe: GAME.design.safe,
    maxPixelRatio: GAME.design.maxPixelRatio
  });
  return viewport;
}

async function loadManifest() {
  try {
    const res = await fetch(GAME.frames.manifest, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json();
  } catch (err) {
    console.warn("[boot] 帧清单读取失败，按空清单启动：", err?.message || err);
    return { dir: GAME.frames.dir, ext: GAME.frames.ext, characters: {}, fx: {} };
  }
}

async function boot() {
  fitStage();

  applyTheme(GAME.theme);
  applyStatic(document);

  const ui = new UI();
  ui.setBoot(0);
  ui.setTitle(t("brand.name"));

  // 域名锁：未授权域名 3 秒后跳 pipygames.com，期间给可见提示（不阻断初始化）
  enforceDomainLock(() => {
    ui.toast(t("toast.redirect"), 3200);
  });

  const started = performance.now();
  const manifest = await loadManifest();
  const { images, missing } = await preloadArt(GAME, manifest, (p) => ui.setBoot(p));
  if (missing.length) console.info(`[boot] ${missing.length} 个资源未就绪（占位或未生成）`);

  // 静音开关的 key 带 slug：同一个浏览器里几个游戏不能互相串静音状态
  const audio = new GameAudio({ ...GAME.audio, slug: GAME.slug }).build();
  // 排查用开关：?nobgm=1 只停持续引擎层、保留全部音效。
  // 听不出「噪音来自哪一层」时，用这个一秒定位（不影响正常游玩）。
  try {
    if (new URLSearchParams(location.search).get("nobgm") === "1") audio.bgmBase = 0;
  } catch (_) { /* 老浏览器忽略 */ }
  const ads = new Ads(GAME.ads);
  const sdkOk = await ads.init();
  if (!sdkOk) console.info("[boot] pipysdk 未就绪，广告入口自动隐藏");

  const animator = new Animator({ images, manifest });
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-label", GAME.name);
  document.getElementById("game-root").appendChild(canvas);

  const touch = isTouchDevice();
  const game = new Game({ canvas, ui, audio, ads, animator, input: null, isTouch: touch, viewport });
  // 视口变化（含旋转、地址栏伸缩）时只重建画布后备分辨率，逻辑坐标不变
  viewport.onChange(() => game.resize());
  const input = new Input(document.getElementById("stage"), {
    onPause: () => game.togglePause(),
    onFirstAction: () => audio.unlock()
  });
  game.input = input;

  // 触屏：显示方向键并绑定到同一输入状态
  if (touch) {
    ui.setTouch(true);
    input.bindPad(document.getElementById("pad-left"), "left");
    input.bindPad(document.getElementById("pad-right"), "right");
  }

  // 解锁音频（自动播放策略）：**不摘监听**。BGM 被浏览器拦截时，
  // 每次后续交互都会重试直到真正起播——只试一次就摘监听会让游戏永远无声。
  const unlock = () => audio.unlock();
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);

  // 广告期间暂停 + 静音，结束后恢复
  ads.onStart(() => {
    audio.suspend();
    if (game.state === "play") { game.pause(); game._resumeAfterAd = true; }
  });
  ads.onEnd(() => {
    audio.restore();
    if (game._resumeAfterAd) { game._resumeAfterAd = false; game.resume(); }
  });

  const refreshShop = () => ui.setShop({
    coins: game.coins,
    up: game.up,
    costHull: game.upgradeCost("hull"),
    costRam: game.upgradeCost("ram"),
    maxLevel: GAME.play.upgrade.maxLevel
  });

  // UI → 游戏指令
  ui.on("play", () => { audio.play("click"); ui.showGarage(false); game.startRun(); });
  ui.on("resume", () => { audio.play("click"); game.resume(); });
  ui.on("pause", () => { audio.play("click"); game.pause(); });
  ui.on("home", () => {
    audio.play("click");
    ui.hideOver();
    ui.showHud(false);
    ui.keybar(false);
    ui.hint(false);
    game.state = "menu";
    ui.showMenu(true);
    refreshShop();
  });
  ui.on("retry", () => { audio.play("click"); game.startRun(); });
  ui.on("revive", () => { audio.play("click"); game.revive(); });
  ui.on("double", () => { audio.play("click"); game.doubleCoins(); });
  ui.on("assist", () => { audio.play("click"); game.assistAction(); });
  ui.on("garage", () => { audio.play("click"); ui.showMenu(false); ui.showGarage(true); refreshShop(); });
  ui.on("garageBack", () => { audio.play("click"); ui.showGarage(false); ui.showMenu(true); refreshShop(); });
  ui.on("buy:hull", () => { game.buyUpgrade("hull"); refreshShop(); });
  ui.on("buy:ram", () => { game.buyUpgrade("ram"); refreshShop(); });
  ui.on("sound", () => {
    const muted = audio.toggleMute();
    ui.setMuted(muted);
    ui.toast(muted ? t("toast.audioOff") : t("toast.audioOn"), 1200);
    if (!muted) audio.play("click");
  });
  ui.setMuted(audio.muted);
  ui.setAssist(new Assist(GAME.ads.assists).snapshot());   // 首屏按配置显示初始次数，别写死 DOM
  refreshShop();

  // 切后台自动暂停 + 临时静音（不落盘）；回到前台必须恢复静音前的状态，
  // 否则「切一次后台回来就没声音」—— suspend() 的状态被永久留下的经典坑。
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (game.state === "play") {
        game.pause();
        audio.suspend?.();
      }
    } else {
      audio.restore?.();
    }
  });

  // 主循环：performance.now 驱动（后台节流不影响状态机一致性）
  // 同时记账单帧 render 耗时（滚动 60 帧中位数）：冒烟验收的硬指标是它，
  // 不是 rAF 帧率——软件渲染/宿主机负载会把帧率压低，但那不是游戏的成本。
  const RENDER_SAMPLES = 60;
  const renderSamples = [];
  let frameCount = 0;
  let last = performance.now();

  // 持续引擎层按状态给音量：只有真在开车时才出声。
  // 菜单/车库 0（完全停播）——玩家刚进页面时页面必须是安静的，
  // 之前的「一直有噪音」就是这层在菜单里也循环。
  const BGM_SCALE = { play: 1, roundend: 0.92, pause: 0.4, clear: 0.55, over: 0.45, menu: 0 };
  let lastState = "";
  const followBgm = () => {
    const st = game.state;
    if (st === lastState) return;
    lastState = st;
    audio.fadeBgm(BGM_SCALE[st] ?? 0.3, st === "play" ? 550 : 400);
  };

  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    game.update(dt);
    followBgm();
    const t0 = performance.now();
    game.render();
    const cost = performance.now() - t0;
    if (renderSamples.length >= RENDER_SAMPLES) renderSamples.shift();
    renderSamples.push(cost);
    frameCount += 1;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // 开屏至少停留 600ms，避免 0→100 闪一下就消失
  await sleep(Math.max(0, 600 - (performance.now() - started)));
  ui.setBoot(1);
  ui.bootDone();
  // 3 秒跳转从「加载完成」起算，不能从脚本启动起算
  startDomainRedirect();
  ui.showHud(false);
  ui.showMenu(true);

  // 调试与冒烟契约：tools/smoke.cjs 只认这一份接口。
  // 别让测试去翻 game.player / game.foe 这类内部字段——换玩法时它们一定会改名。
  window.PipyGame = {
    api: 1,
    game, ui, audio, ads, input, manifest, viewport,
    debug: {
      start: () => { game.startRun(); return game.state; },
      snapshot: () => game.snapshot(),
      pause: () => { game.pause(); return game.state; },
      resume: () => { game.resume(); return game.state; },
      // 确定性制造一次「车轮砸头」：冒烟用它验证判定链路真的通，而不是只看分数（负向注入会把它换掉）
      smash: () => game.debugSmash(),
      // 直接把对手打空：验证回合 / 过关 / 广告位衔接
      finish: () => game.debugFinish(),
      /**
       * 用固定步长推进模拟（不渲染）。
       * 冒烟必须靠它：headless 软件渲染的墙钟吞吐会抖到 3~30fps，
       * 用真时间等 40 秒得到的只是宿主机负载，不是玩法行为。
       * 输入仍然来自真实按键（游戏读 input.state），这里只加速时钟。
       */
      advance: (ms) => {
        const step = 1 / 60;
        const n = Math.max(1, Math.min(2400, Math.round((Number(ms) || 0) / (1000 * step))));
        for (let i = 0; i < n; i += 1) game.update(step);
        return game.snapshot();
      },
      // 循环活性 + 渲染成本：frames 抓「彻底冻住」，renderMedianMs 抓「真的变慢」
      stats: () => {
        const a = renderSamples.slice().sort((x, y) => x - y);
        const mid = a.length ? a[a.length >> 1] : 0;
        return { frames: frameCount, renderMedianMs: Math.round(mid * 100) / 100, samples: a.length };
      }
    }
  };
}

boot().catch((err) => {
  console.error("[boot] 启动失败", err);
  const tip = document.getElementById("boot-tip");
  if (tip) tip.textContent = "Load failed";
  // 启动失败也不能把未授权域名留在原地
  startDomainRedirect();
});
