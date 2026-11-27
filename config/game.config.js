// config/game.config.js — 全局配置：所有数值的唯一来源（代码里禁止再散落魔法数）
export const GAME = {
  id: "blockhead-brawl",
  name: "Blockhead Brawl",
  nameZh: "方块头大乱斗",
  slug: "blockhead-brawl",
  version: "1.0.0",

  // 1280×720 是「逻辑坐标系」：碰撞 / 摆位 / 生成范围都在这里算，
  // 真实视口由 src/core/viewport.js 等比映射（4:3 / 20:9 / 21:9 都不留黑边）
  design: {
    width: 1280,
    height: 720,
    fit: "bleed",
    safe: 0.05,
    maxPixelRatio: 3
  },

  // 美术：3D 卡通（逐帧条带落地，物理旋转由刚体驱动，不引三维引擎）
  art: {
    style: "3d-cartoon",
    framing: "strip",
    styleLock: "consistent 3D cartoon render, glossy painted tin-toy material, chunky exaggerated proportions, soft studio three-point light from upper left, side orthographic view, single unified light rig, identical character rig, toy product photography"
  },

  // 类别与身份（Step 1.5 产出，genre_guard.py 机械判定）
  identity: {
    genre: "arcade",
    hook: "只有车轮砸中对方的方块头才算伤害——可一旦自己翻过去，先被砸烂的是自己的头",
    verb: "ram",
    world: "toy",
    signature: "方块头是唯一受击点：撞头掉血、头着地自伤、头碎了回合就结束",
    tone: "诙谐 / 笨重 / 硬碰硬",
    worldRule: "儿童房地毯上的发条玩具擂台：积木与书本围成围墙，台面是折起来的纸箱和垒起来的积木坡"
  },

  theme: { world: "toy", hue: 174 },

  // 逐帧资产：manifest 是产图 / 运行时 / 校验三方唯一事实来源
  frames: {
    dir: "assets/images/frames/",
    manifest: "assets/images/frame-manifest.json",
    canvas: 512,
    baseline: 18,
    ext: "webp"
  },

  // 章节背景（4 章各一张，靠 tint 出变体）
  images: {
    dir: "assets/images/",
    backgrounds: ["bg_chapter1.webp", "bg_chapter2.webp", "bg_chapter3.webp", "bg_chapter4.webp"]
  },

  audio: {
    dir: "assets/audio/",
    master: 0.8,
    // BGM 基准音量（再乘状态比例：对局 1 / 暂停 0.4 / 菜单 0 全停）。
    // 菜单里不放 BGM：玩家刚进页面时必须是安静的。
    bgmBase: 0.3,
    bgmStyle: "arcade",
    bpm: 142,
    bgm: "bgm_main.wav",
    files: {
      click: "sfx_click.wav",
      hit: "sfx_hit.wav",
      headpop: "sfx_headpop.wav",
      win: "sfx_win.wav",
      lose: "sfx_lose.wav",
      boost: "sfx_boost.wav",
      round: "sfx_round.wav",
      saw: "sfx_saw.wav"
    }
  },

  // 广告位（placement 名必须与 pipysdk-developer-guide.md 第 2 节一致）
  ads: {
    revive: "revive",
    doubleCoins: "doubleCoins",
    assist: "assist",
    stageClear: "stageClear",

    // Boost（助攻）次数经济：每局 3 次，看一次广告补 3 次，每局最多补 2 次
    assists: {
      perRun: 3,
      refill: 3,
      maxRefillPerRun: 2
    },

    interstitial: { skipFirstLevels: 3 }
  },

  // 玩法数值基线：来自参考游戏事实表（150 HP / 单次撞击 ≈50 伤害 / 平地 ≈360 px/s）
  play: {
    gravity: 2150,
    hpMax: 150,
    baseDamage: 50,          // 满速正面撞头的伤害
    roundsToWin: 2,          // 三回合两胜
    roundTimeLimit: 45,      // 单回合上限秒数（超时按剩余血量判定）
    coinsPerWin: 40,         // 参考游戏实测 40 金币
    coinsPerRound: 8,
    coinsPerHit: 1,

    truck: {
      bodyW: 104,
      bodyH: 44,
      wheelR: 36,            // 怪物卡车的大轮子：轮顶高于车顶，正面撞上去才够得到对方的头
      wheelFrontX: 34,
      wheelBackX: -34,
      wheelY: 10,            // 轮轴相对车心的纵向偏移（接地最低点 = 10 + 36 = 46）
      headX: 8,              // 方块头前挂：正面顶上去，车轮正好压到头
      headY: -30,
      headR: 36,             // 头部受击半径（比车身还显眼，它是唯一受击点）
      driveAccel: 1750,      // 触地驱动加速度
      maxSpeed: 380,         // 参考游戏实测 ≈360 px/s，留 5% 余量
      airTorque: 3.2,
      friction: 0.86
    },

    // 车库升级（金币出口）：两级都是线性加成，数值小步走，不破坏关卡数值曲线
    upgrade: { hp: 6, damage: 2, maxLevel: 12, baseCost: 60, costStep: 45 }
  }
};
