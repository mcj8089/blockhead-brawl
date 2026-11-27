// src/game/render.js — 全部画面绘制（背景 / 场地 / 危险件 / 卡车 / 特效）
//
// 性能口径（见项目约定）：不用 shadowBlur 画大面积阴影，改用「宽描边打底 + 细描边提亮」；
// 静态的章节背景一次性烘焙到离屏画布再等比贴图，逐帧只做一次 drawImage。
import { Sprite } from "core/animator.js";
import { GAME } from "config/game.config.js";

const W = GAME.design.width;
const H = GAME.design.height;

/** 4 章的场地配色（第 1 章纸箱 / 第 2 章积木 / 第 3 章沙坑 / 第 4 章电池厂） */
const CHAPTER = {
  1: { sky0: "#1b2a33", sky1: "#0e1519", rug: "#2c3f4a", floor: "#d9b382", floorDark: "#a1794d", edge: "#7a5636", wall0: "#3a4d59", wall1: "#22323b" },
  2: { sky0: "#22243a", sky1: "#101018", rug: "#31405c", floor: "#cfc6b4", floorDark: "#948a78", edge: "#635b4e", wall0: "#454a63", wall1: "#252a3d" },
  3: { sky0: "#2a2118", sky1: "#12100c", rug: "#4a3a28", floor: "#e0bd8c", floorDark: "#b3905f", edge: "#7d5f3b", wall0: "#5a4632", wall1: "#31261a" },
  4: { sky0: "#16262c", sky1: "#0a1216", rug: "#1f333a", floor: "#9fb0b8", floorDark: "#6d7d86", edge: "#48565e", wall0: "#2f444e", wall1: "#18262d" }
};

const TRUCK_SKIN = {
  player: { body: "#2fb3a6", bodyDark: "#17786f", trim: "#ffd166", head: "#f4ead8", headShade: "#d9c9ac", eye: "#25313a" },
  foe: { body: "#f2a53c", bodyDark: "#a9691c", trim: "#ffe6a8", head: "#efe0c8", headShade: "#cbb894", eye: "#2c2218" }
};

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export class Renderer {
  constructor({ animator } = {}) {
    this.animator = animator || null;
    this.bgCache = new Map();     // chapter → OffscreenCanvas（烘焙后的房间背景）
    this.px = 1;
    this.bw = W;
    this.bh = H;
  }

  resize(bw, bh, px) {
    this.bw = bw;
    this.bh = bh;
    this.px = px;
    this.bgCache.clear();          // 分辨率变了，烘焙图按新的像素比重做
  }

  /** 有逐帧资产就用资产，没有就回落到程序化造型（两条路都必须是原创美术） */
  makeSprite(name, action) {
    if (!this.animator || !this.animator.has(name, action)) return null;
    return new Sprite(this.animator, name, action, { scale: 1 });
  }

  // ---------------------------------------------------------------- 入口
  draw(g, ctx) {
    const vis = (g.viewport && g.viewport.vis) || { x0: 0, y0: 0, x1: W, y1: H };
    const level = g.level || {};
    const chapter = level.chapter || 1;

    ctx.save();
    const sh = g.shake || 0;
    if (sh > 0) ctx.translate((Math.random() - 0.5) * 14 * sh, (Math.random() - 0.5) * 14 * sh);

    this.drawBackground(ctx, chapter, vis);
    // 玩法层严格裁在出血矩形内：宽屏两侧多出来的部分不能看见场地边缘的接缝
    ctx.save();
    ctx.beginPath();
    ctx.rect(vis.x0, vis.y0, vis.x1 - vis.x0, Math.max(H, vis.y1) - vis.y0);
    ctx.clip();
    if (g.arena) this.drawArena(ctx, g, chapter);
    if (g.player) this.drawTruck(ctx, g.player, "player");
    if (g.foe) this.drawTruck(ctx, g.foe, "foe");
    if (g.arena) this.drawFront(ctx, g);
    this.drawPuffs(ctx, g);
    this.drawFx(ctx, g);
    ctx.restore();

    this.drawRoundIntro(ctx, g);
    ctx.restore();
  }

  // ---------------------------------------------------------------- 背景
  drawBackground(ctx, chapter, vis) {
    const pal = CHAPTER[chapter] || CHAPTER[1];
    const img = this.chapterImage(chapter);
    const w = vis.x1 - vis.x0;
    const h = Math.max(H, vis.y1) - vis.y0;
    if (img) {
      // 等比 cover：不让 21:9 把画压扁
      const s = Math.max(w / img.width, h / img.height);
      const dw = img.width * s;
      const dh = img.height * s;
      ctx.drawImage(img, vis.x0 + (w - dw) / 2, vis.y0 + (h - dh) / 2, dw, dh);
      // 背景是「房间」，玩法的台面是另画的：把图片下半段压暗，接缝才不会像两个台子叠在一起
      const fade = ctx.createLinearGradient(0, 340, 0, 640);
      fade.addColorStop(0, "rgba(8,14,18,0)");
      fade.addColorStop(1, "rgba(8,14,18,.94)");
      ctx.fillStyle = fade;
      ctx.fillRect(vis.x0, 340, w, Math.max(H, vis.y1) - 340);
      // 上半段也压一点（顶部更暗）：用渐变过渡，别用实心矩形——实心会在 340 处留一道横线
      const top = ctx.createLinearGradient(0, vis.y0, 0, 340);
      top.addColorStop(0, "rgba(8,14,18,.46)");
      top.addColorStop(1, "rgba(8,14,18,0)");
      ctx.fillStyle = top;
      ctx.fillRect(vis.x0, vis.y0, w, 340 - vis.y0);
      return;
    }
    const bg = this.bakedRoom(chapter, pal);
    ctx.drawImage(bg, vis.x0, vis.y0, w, h);
  }

  chapterImage(chapter) {
    if (!this.animator || !this.animator.images) return null;
    const name = (GAME.images.backgrounds || [])[chapter - 1];
    if (!name) return null;
    const img = this.animator.images.get(`${GAME.images.dir}${name}`) || null;
    if (!img) return null;
    // 背景是「景深外」：半分辨率 + 一次性模糊后缓存。
    // 好处有三：① 前景的台面/车才读得出来（第 3/4 章的 AI 背景细节太抢）；
    // ② 半分辨率上采样比 1024 原图更省填充；③ 只算一次，不进逐帧预算。
    if (!this._bgBlur) this._bgBlur = new Map();
    if (this._bgBlur.has(chapter)) return this._bgBlur.get(chapter);
    const c = document.createElement("canvas");
    c.width = Math.max(2, Math.round(img.width * 0.5));
    c.height = Math.max(2, Math.round(img.height * 0.5));
    const x = c.getContext("2d");
    x.filter = "blur(3px)";
    x.drawImage(img, 0, 0, c.width, c.height);
    this._bgBlur.set(chapter, c);
    return c;
  }

  /** 房间背景烘焙：壁纸 + 墙裙 + 玩具架 + 地毯 + 顶灯光斑，静态一次画好 */
  bakedRoom(chapter, pal) {
    if (this.bgCache.has(chapter)) return this.bgCache.get(chapter);
    const c = document.createElement("canvas");
    c.width = 1280;
    c.height = 720;
    const x = c.getContext("2d");

    const sky = x.createLinearGradient(0, 0, 0, 720);
    sky.addColorStop(0, pal.sky0);
    sky.addColorStop(1, pal.sky1);
    x.fillStyle = sky;
    x.fillRect(0, 0, 1280, 720);

    // 壁纸：竖条纹 + 腰线，比一整片纯色更像房间
    x.fillStyle = pal.wall0;
    x.fillRect(0, 0, 1280, 430);
    x.fillStyle = "rgba(255,255,255,.035)";
    for (let i = 0; i < 1280; i += 64) x.fillRect(i, 0, 26, 430);
    x.fillStyle = "rgba(0,0,0,.22)";
    x.fillRect(0, 380, 1280, 50);          // 墙裙
    x.fillStyle = "rgba(255,255,255,.06)";
    x.fillRect(0, 378, 1280, 4);

    // 玩具架剪影（第 2/4 章换成积木塔/电池架，靠色调区分）
    for (let i = 0; i < 6; i += 1) {
      const w = 110 + ((i * 43) % 80);
      const h = 78 + ((i * 61) % 70);
      const bx = 70 + i * 200;
      x.fillStyle = "rgba(0,0,0,.20)";
      x.fillRect(bx, 372 - h, w, h);
      x.fillStyle = "rgba(255,255,255,.05)";
      x.fillRect(bx, 372 - h, w, 7);
    }

    // 顶灯光斑
    const glow = x.createRadialGradient(640, -40, 40, 640, -40, 700);
    glow.addColorStop(0, "rgba(255,240,200,.34)");
    glow.addColorStop(0.6, "rgba(255,240,200,.10)");
    glow.addColorStop(1, "rgba(255,240,200,0)");
    x.fillStyle = glow;
    x.fillRect(0, 0, 1280, 620);

    // 地毯：从墙脚一直铺到画面底
    const rug = x.createLinearGradient(0, 430, 0, 720);
    rug.addColorStop(0, pal.rug);
    rug.addColorStop(1, "#070b0e");
    x.fillStyle = rug;
    x.fillRect(0, 430, 1280, 290);
    x.strokeStyle = "rgba(255,255,255,.05)";
    x.lineWidth = 2;
    for (let i = 0; i < 16; i += 1) {
      x.beginPath();
      x.moveTo(0, 442 + i * 18);
      x.lineTo(1280, 442 + i * 18);
      x.stroke();
    }

    // 四角压暗，把视线收到中间
    const vig = x.createRadialGradient(640, 380, 240, 640, 380, 900);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, "rgba(0,0,0,.55)");
    x.fillStyle = vig;
    x.fillRect(0, 0, 1280, 720);

    this.bgCache.set(chapter, c);
    return c;
  }

  // ---------------------------------------------------------------- 场地
  drawArena(ctx, g, chapter) {
    const pal = CHAPTER[chapter] || CHAPTER[1];
    const arena = g.arena;
    const pts = arena.floorPts;

    // 场地底座（台面下方的体积）：一段段画，缺口处断开。
    // 用向下变暗的渐变而不是纯色，台面才有「厚度」而不是一整块沙堆。
    const traceBase = () => {
      ctx.beginPath();
      let o = false;
      for (let i = 0; i < pts.length; i += 1) {
        const p = pts[i];
        if (p.gap) {
          if (o) { ctx.lineTo(pts[i - 1].x, 780); ctx.closePath(); o = false; }
          continue;
        }
        if (!o) { ctx.moveTo(p.x, p.y); o = true; }
        else ctx.lineTo(p.x, p.y);
      }
      if (o) { ctx.lineTo(pts[pts.length - 1].x, 780); ctx.closePath(); }
    };
    const deep = ctx.createLinearGradient(0, 420, 0, 760);
    deep.addColorStop(0, pal.floorDark);
    deep.addColorStop(0.45, pal.edge);
    deep.addColorStop(1, "#0a0d10");
    ctx.fillStyle = deep;
    traceBase();
    ctx.fill();

    // 底座就是纸箱的「箱壁」：竖向瓦楞 + 底部暗带，别让它读成一堆泥土
    ctx.save();
    traceBase();
    ctx.clip();
    for (let x = -80; x < W + 80; x += 22) {
      ctx.fillStyle = "rgba(255,255,255,.030)";
      ctx.fillRect(x, 380, 9, 420);
      ctx.fillStyle = "rgba(0,0,0,.055)";
      ctx.fillRect(x + 10, 380, 4, 420);
    }
    const bottom = ctx.createLinearGradient(0, 640, 0, 790);
    bottom.addColorStop(0, "rgba(0,0,0,0)");
    bottom.addColorStop(1, "rgba(0,0,0,.75)");
    ctx.fillStyle = bottom;
    ctx.fillRect(-100, 640, W + 200, 160);
    ctx.restore();

    // 台面
    const grad = ctx.createLinearGradient(0, 380, 0, 560);
    grad.addColorStop(0, pal.floor);
    grad.addColorStop(1, pal.floorDark);
    ctx.fillStyle = grad;
    ctx.beginPath();
    open = false;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.gap) {
        if (open) { ctx.lineTo(pts[i - 1].x, pts[i - 1].y + 34); ctx.closePath(); open = false; }
        continue;
      }
      if (!open) { ctx.moveTo(p.x, p.y); open = true; }
      else ctx.lineTo(p.x, p.y);
    }
    if (open) { ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y + 34); ctx.closePath(); }
    ctx.fill();

    // 台面侧面板条：让「台面」有厚度、有材质，而不是一整块沙堆
    ctx.save();
    ctx.strokeStyle = "rgba(0,0,0,.18)";
    ctx.lineWidth = 3;
    for (let i = 0; i < pts.length; i += 2) {
      const p = pts[i];
      if (p.gap) continue;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y + 6);
      ctx.lineTo(p.x + 1, p.y + 30);
      ctx.stroke();
    }
    ctx.restore();

    // 瓦楞纸质感：台面侧面是「一层瓦楞」，亮暗竖条交替；上面贴一条胶带。
    // 只画在台面厚度带里（顶边 → +34），靠 clip 自动断开缺口。
    ctx.save();
    ctx.beginPath();
    this.traceFloor(ctx, pts);
    ctx.lineTo(pts[pts.length - 1].x, 780);
    for (let i = pts.length - 1; i >= 0; i -= 1) {
      const p = pts[i];
      ctx.lineTo(p.x, (p.gap ? 780 : p.y + 34));
    }
    ctx.closePath();
    ctx.clip();
    for (let x = -80; x < W + 80; x += 16) {
      ctx.fillStyle = "rgba(255,255,255,.055)";
      ctx.fillRect(x, 300, 7, 480);
      ctx.fillStyle = "rgba(0,0,0,.075)";
      ctx.fillRect(x + 8, 300, 3, 480);
    }
    // 胶带：沿台面曲线内侧一条浅色带
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.gap) continue;
      if (i === 0 || pts[i - 1].gap) ctx.moveTo(p.x, p.y + 13);
      else ctx.lineTo(p.x, p.y + 13);
    }
    ctx.strokeStyle = "rgba(238,226,198,.28)";
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.restore();

    // 台面高光边（宽描边打底 + 细描边提亮，代替 shadowBlur）
    ctx.lineJoin = "round";
    ctx.strokeStyle = pal.edge;
    ctx.lineWidth = 8;
    this.traceFloor(ctx, pts);
    ctx.stroke();
    ctx.strokeStyle = "rgba(255,255,255,.42)";
    ctx.lineWidth = 3;
    this.traceFloor(ctx, pts);
    ctx.stroke();

    // 冰面 / 传送带的区域配色
    for (const z of arena.zones) {
      if (z.type !== "belt") continue;
      const y = Math.min(arena.floorY(z.x0 + 4), arena.floorY(z.x1 - 4));
      ctx.save();
      ctx.beginPath();
      ctx.rect(z.x0, y - 2, z.x1 - z.x0, 8);
      ctx.clip();
      ctx.fillStyle = "#37505c";
      ctx.fillRect(z.x0, y - 2, z.x1 - z.x0, 8);
      // 会动的斜纹：带速就是「地面自己在走」的视觉证据
      const off = (arena.time * z.vx) % 28;
      ctx.strokeStyle = "rgba(255,255,255,.35)";
      ctx.lineWidth = 4;
      for (let x = z.x0 - 60; x < z.x1 + 60; x += 28) {
        ctx.beginPath();
        ctx.moveTo(x + off, y + 6);
        ctx.lineTo(x + off + 10, y - 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    // 冰面：把对应那一段台面刷成冰蓝并加反光条
    for (const z of arena.zones) {
      if (z.type !== "ice") continue;
      ctx.save();
      ctx.globalAlpha = 0.62;
      ctx.fillStyle = "#bfe9ff";
      for (const p of pts) {
        if (p.gap || p.x < z.x0 || p.x > z.x1) continue;
        ctx.fillRect(p.x, p.y + 1, 17, 9);
      }
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      for (let x = z.x0 + 30; x < z.x1; x += 120) {
        ctx.beginPath();
        const y = arena.floorY(x);
        ctx.moveTo(x, y + 4);
        ctx.lineTo(x + 46, y + 4);
        ctx.stroke();
      }
      ctx.restore();
    }

    this.drawSideWalls(ctx, pal, arena);

    // 背景层危险件
    this.drawSaws(ctx, arena);
    this.drawPads(ctx, arena);
    this.drawPlatforms(ctx, arena);
    this.drawBumpers(ctx, arena);
    this.drawVents(ctx, arena, false);
    this.drawMagnet(ctx, arena);
    this.drawWind(ctx, arena);
  }

  traceFloor(ctx, pts) {
    ctx.beginPath();
    let open = false;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.gap) { open = false; continue; }
      if (!open) { ctx.moveTo(p.x, p.y); open = true; }
      else ctx.lineTo(p.x, p.y);
    }
  }

  /** 两侧的积木围墙：给「掉下去就输」一个可见的边界 */
  drawSideWalls(ctx, pal, arena) {
    // 两侧是「堆起来的纸箱」，不是一摞棉花糖：
    // 每格一个大箱体 + 中缝胶带 + 顶面亮边，越往上越暗（受顶部灯光衰减）。
    for (const side of [0, 1]) {
      const cx = side ? W - 40 : 40;
      for (let i = 0; i < 4; i += 1) {
        const w = 64 - (i % 2) * 10;
        const h = 58;
        const x = cx - w / 2 + (i % 2 ? 4 : -3);
        const y = 452 - i * h;
        const g = ctx.createLinearGradient(x, y, x + w, y + h);
        const k = 1 - i * 0.10;
        g.addColorStop(0, `rgba(${Math.round(206 * k)},${Math.round(182 * k)},${Math.round(140 * k)},1)`);
        g.addColorStop(1, `rgba(${Math.round(160 * k)},${Math.round(138 * k)},${Math.round(102 * k)},1)`);
        ctx.fillStyle = g;
        roundRect(ctx, x, y, w, h, 6);
        ctx.fill();
        ctx.strokeStyle = "rgba(48,36,24,.55)";
        ctx.lineWidth = 3;
        ctx.stroke();
        // 中缝胶带
        ctx.fillStyle = "rgba(238,226,198,.42)";
        ctx.fillRect(x + w / 2 - 6, y + 2, 12, h - 4);
        // 顶面亮边
        ctx.fillStyle = "rgba(255,255,255,.14)";
        roundRect(ctx, x + 4, y + 3, w - 8, 5, 2);
        ctx.fill();
      }
      // 顶部压暗交给每格的 k 系数：整块盖一层会在背景上留下一个矩形暗块
    }
  }

  drawSaws(ctx, arena) {
    for (const s of arena.saws) {
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.a);
      // 齿：一圈三角，宽描边打底
      ctx.beginPath();
      const teeth = 12;
      for (let i = 0; i < teeth; i += 1) {
        const a0 = (i / teeth) * Math.PI * 2;
        const a1 = ((i + 0.5) / teeth) * Math.PI * 2;
        ctx.lineTo(Math.cos(a0) * s.r, Math.sin(a0) * s.r);
        ctx.lineTo(Math.cos(a1) * (s.r * 0.74), Math.sin(a1) * (s.r * 0.74));
      }
      ctx.closePath();
      ctx.fillStyle = s.hot > 0 ? "#8b6b4a" : "#c9d2da";
      ctx.fill();
      ctx.strokeStyle = "#31424d";
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, s.r * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = "#e4572e";
      ctx.fill();
      ctx.restore();
    }
  }

  drawPads(ctx, arena) {
    for (const p of arena.pads) {
      const squash = p.cool > 0 ? 0.5 : 1;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.fillStyle = "#2fb3a6";
      roundRect(ctx, -p.w / 2, -16 * squash, p.w, 14 * squash + 6, 8);
      ctx.fill();
      ctx.strokeStyle = "#0f5a53";
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,.6)";
      roundRect(ctx, -p.w / 2 + 10, -13 * squash, p.w - 20, 4, 2);
      ctx.fill();
      ctx.restore();
    }
  }

  drawPlatforms(ctx, arena) {
    for (const pl of arena.platforms) {
      const y = pl.y;
      ctx.fillStyle = "#6f8693";
      roundRect(ctx, pl.x0, y, pl.x1 - pl.x0, 16, 6);
      ctx.fill();
      ctx.strokeStyle = "#2c3f4a";
      ctx.lineWidth = 4;
      ctx.stroke();
      // 液压柱
      ctx.strokeStyle = "rgba(120,150,165,.5)";
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo((pl.x0 + pl.x1) / 2, y + 16);
      ctx.lineTo((pl.x0 + pl.x1) / 2, y + 120);
      ctx.stroke();
    }
  }

  drawBumpers(ctx, arena) {
    // 橡皮弹柱：是「立在地上的柱子」，不是飘在空中的球
    for (const b of arena.bumpers) {
      const fy = arena.floorY(b.x);
      // 底座
      ctx.beginPath();
      ctx.ellipse(b.x, fy + 4, b.r * 1.15, b.r * 0.34, 0, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(10,16,20,.45)";
      ctx.fill();
      // 柱身
      const g = ctx.createLinearGradient(b.x - b.r * 0.8, 0, b.x + b.r * 0.8, 0);
      g.addColorStop(0, "#a83518");
      g.addColorStop(0.4, "#e4572e");
      g.addColorStop(1, "#8f2a12");
      ctx.fillStyle = g;
      roundRect(ctx, b.x - b.r * 0.78, b.y - b.r * 0.2, b.r * 1.56, Math.max(10, fy - b.y + b.r * 0.2), 6);
      ctx.fill();
      ctx.strokeStyle = "#5e1c0c";
      ctx.lineWidth = 4;
      ctx.stroke();
      // 反光箍
      ctx.fillStyle = "rgba(255,255,255,.55)";
      roundRect(ctx, b.x - b.r * 0.72, b.y + 4, b.r * 0.44, Math.max(6, (fy - b.y) * 0.5), 3);
      ctx.fill();
      // 柱顶橡皮帽
      const cap = ctx.createRadialGradient(b.x - b.r * 0.3, b.y - b.r * 0.4, 2, b.x, b.y, b.r);
      cap.addColorStop(0, "#ff9d70");
      cap.addColorStop(0.55, "#e4572e");
      cap.addColorStop(1, "#8f2a12");
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, Math.PI, 0);
      ctx.fillStyle = cap;
      ctx.fill();
      ctx.strokeStyle = "#5e1c0c";
      ctx.lineWidth = 5;
      ctx.stroke();
    }
  }

  drawVents(ctx, arena, front) {
    for (const v of arena.vents) {
      const y = arena.floorY(v.x);
      if (!front) {
        ctx.fillStyle = "#3a4a52";
        roundRect(ctx, v.x - v.w / 2, y - 6, v.w, 10, 4);
        ctx.fill();
        ctx.strokeStyle = "#1b262c";
        ctx.lineWidth = 3;
        ctx.stroke();
      } else if (v.hot) {
        const h = 90 + Math.sin(arena.time * 22) * 16;
        const grad = ctx.createLinearGradient(0, y, 0, y - h);
        grad.addColorStop(0, "rgba(255,214,102,.95)");
        grad.addColorStop(0.55, "rgba(255,120,45,.75)");
        grad.addColorStop(1, "rgba(255,80,40,0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(v.x - v.w / 2, y);
        ctx.quadraticCurveTo(v.x, y - h * 1.2, v.x + v.w / 2, y);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  drawMagnet(ctx, arena) {
    if (!arena.magnetAmp) return;
    const cx = 640;
    const y = arena.floorY(cx);
    ctx.save();
    ctx.globalAlpha = arena.magnetOn ? 0.75 : 0.25;
    ctx.strokeStyle = "#7ad1ff";
    ctx.lineWidth = 4;
    for (let i = 0; i < 3; i += 1) {
      const r = 90 + i * 46 + (arena.time * 40) % 40;
      ctx.beginPath();
      ctx.arc(cx, y - 30, r, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    }
    ctx.fillStyle = "#2c3f4a";
    roundRect(ctx, cx - 26, y - 16, 52, 18, 6);
    ctx.fill();
    ctx.fillStyle = "#e4572e";
    roundRect(ctx, cx - 26, y - 16, 52, 6, 3);
    ctx.fill();
    ctx.restore();
  }

  drawWind(ctx, arena) {
    if (!arena.windAmp) return;
    const dir = Math.sign(arena.wind) || 1;
    const strength = Math.abs(arena.wind) / arena.windAmp;
    ctx.save();
    ctx.strokeStyle = `rgba(200,235,255,${0.12 + strength * 0.28})`;
    ctx.lineWidth = 3;
    for (let i = 0; i < 7; i += 1) {
      const y = 180 + i * 46;
      const t = (arena.time * (240 + i * 30) * dir) % 1500;
      const x = dir > 0 ? (t < 0 ? t + 1280 : t) : 1280 - (t < 0 ? t + 1280 : t);
      const len = 120 + i * 18;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + len * dir, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 压锤在卡车之上（会挡住车，正好表达「从天上砸下来」） */
  drawFront(ctx, g) {
    const arena = g.arena;
    this.drawVents(ctx, arena, true);
    for (const c of arena.crushers) {
      // 吊杆 + 导轨：压锤读起来是「天上砸下来的机械」，不是一张灰卡片
      const railTop = Math.max(150, c.top - 110);
      for (const rx of [c.x - c.w / 2 + 10, c.x + c.w / 2 - 10]) {
        ctx.fillStyle = "rgba(58,74,84,.92)";
        roundRect(ctx, rx - 6, railTop, 12, c.y - railTop + 10, 5);
        ctx.fill();
      }
      ctx.fillStyle = "rgba(104,124,136,.95)";
      roundRect(ctx, c.x - c.w / 2, railTop - 12, c.w, 14, 6);
      ctx.fill();
      ctx.strokeStyle = "rgba(20,30,36,.7)";
      ctx.lineWidth = 3;
      ctx.stroke();
      // 锤体：金属块 + 底部斜纹警示带
      const body = ctx.createLinearGradient(0, c.y, 0, c.y + c.h);
      body.addColorStop(0, "#6b808d");
      body.addColorStop(0.55, "#4a5d68");
      body.addColorStop(1, "#34434c");
      ctx.fillStyle = body;
      roundRect(ctx, c.x - c.w / 2, c.y, c.w, c.h, 10);
      ctx.fill();
      ctx.strokeStyle = "#1b262c";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.save();
      ctx.beginPath();
      roundRect(ctx, c.x - c.w / 2 + 8, c.y + c.h - 22, c.w - 16, 14, 5);
      ctx.clip();
      ctx.fillStyle = "#f2a53c";
      ctx.fillRect(c.x - c.w / 2 + 8, c.y + c.h - 22, c.w - 16, 14);
      ctx.fillStyle = "rgba(30,22,10,.75)";
      for (let sx = -c.w; sx < c.w; sx += 18) {
        ctx.beginPath();
        ctx.moveTo(c.x - c.w / 2 + sx, c.y + c.h - 8);
        ctx.lineTo(c.x - c.w / 2 + sx + 8, c.y + c.h - 22);
        ctx.lineTo(c.x - c.w / 2 + sx + 16, c.y + c.h - 22);
        ctx.lineTo(c.x - c.w / 2 + sx + 8, c.y + c.h - 8);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      // 顶部吊耳
      ctx.fillStyle = "#26343c";
      roundRect(ctx, c.x - 12, c.y - 8, 24, 12, 4);
      ctx.fill();
    }
    if (arena.pop && arena.pop.life > 0) {
      const p = arena.pop;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life * 3);
      ctx.strokeStyle = "#7ad1ff";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(p.x, p.y - 10, 20 + (0.35 - p.life) * 160, Math.PI, 0);
      ctx.stroke();
      ctx.restore();
    }
  }

  // ---------------------------------------------------------------- 卡车
  drawTruck(ctx, tr, who) {
    const skin = TRUCK_SKIN[who] || TRUCK_SKIN.player;
    const c = tr.cfg;

    // 地面阴影（世界空间，不跟着车翻）
    const sh = ctx.createRadialGradient(tr.x, tr.y + c.wheelY + c.wheelR, 4, tr.x, tr.y + c.wheelY + c.wheelR, 78);
    sh.addColorStop(0, "rgba(0,0,0,.42)");
    sh.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sh;
    ctx.beginPath();
    ctx.ellipse(tr.x, tr.y + c.wheelY + c.wheelR, 74, 18, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(tr.x, tr.y);
    ctx.rotate(tr.angle);
    if (tr.facing < 0) ctx.scale(-1, 1);

    const sprite = tr.sprite;
    if (sprite && sprite.frames.length) {
      sprite.flip = false;
      // 有资产就用资产：底边对齐接地线，旋转轴仍是车心
      sprite.draw(ctx, 0, c.wheelY + c.wheelR);
    } else {
      this._truckShapes(ctx, tr, skin, c);
    }
    ctx.restore();

    // 受击闪光：柔光叠在车心，不能是一块白圆片（会糊掉车形）
    if (tr.hitFlash > 0) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.30, tr.hitFlash * 0.30);
      const fg = ctx.createRadialGradient(tr.x, tr.y - 16, 6, tr.x, tr.y - 16, 76);
      fg.addColorStop(0, "rgba(255,255,255,.95)");
      fg.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.arc(tr.x, tr.y - 16, 76, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    // 玩家指示：头顶的小三角，让「哪台是我的」一眼可见
    if (tr.isPlayer && !tr.dead) {
      const h = tr.headWorld();
      ctx.save();
      ctx.fillStyle = "#7ad1ff";
      ctx.beginPath();
      ctx.moveTo(h.x, h.y - 44);
      ctx.lineTo(h.x - 11, h.y - 62);
      ctx.lineTo(h.x + 11, h.y - 62);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  /** 程序化卡车：箱形车体 + 两只大轮 + 方块头（3D 卡通质感靠明暗分层，不靠模糊） */
  _truckShapes(ctx, tr, skin, c) {
    const hw = c.bodyW / 2;
    const hh = c.bodyH / 2;
    const R = c.wheelR;
    const dead = tr.dead;

    /* ---- 轮子：大号越野胎，读起来必须是「胎」而不是黑饼 ---- */
    const wheel = (wx) => {
      const g = ctx.createLinearGradient(wx - R * 0.4, c.wheelY - R, wx + R * 0.4, c.wheelY + R);
      g.addColorStop(0, "#3a444c");
      g.addColorStop(0.42, "#1c242a");
      g.addColorStop(1, "#0b1013");
      ctx.beginPath();
      ctx.arc(wx, c.wheelY, R, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#070a0c";
      ctx.stroke();

      ctx.save();
      ctx.translate(wx, c.wheelY);
      ctx.rotate(tr.wheelSpin || 0);
      // 胎纹：12 块梯形凸块，比 6 根细线更像越野胎
      for (let k = 0; k < 12; k += 1) {
        const a = (k / 12) * Math.PI * 2;
        ctx.save();
        ctx.rotate(a);
        ctx.fillStyle = "rgba(126,140,150,.55)";
        roundRect(ctx, R * 0.66, -R * 0.115, R * 0.30, R * 0.23, 2);
        ctx.fill();
        ctx.restore();
      }
      // 轮毂：内圈 + 辐条 + 高光
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.52, 0, Math.PI * 2);
      ctx.fillStyle = "#20282e";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.40, 0, Math.PI * 2);
      ctx.fillStyle = skin.trim;
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,.35)";
      ctx.lineWidth = 3;
      ctx.stroke();
      for (let k = 0; k < 5; k += 1) {
        const a = (k / 5) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * R * 0.36, Math.sin(a) * R * 0.36);
        ctx.strokeStyle = "rgba(0,0,0,.30)";
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.13, 0, Math.PI * 2);
      ctx.fillStyle = "#0e1418";
      ctx.fill();
      // 顶部反光：一眼看出是圆
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.86, Math.PI * 1.08, Math.PI * 1.62);
      ctx.strokeStyle = "rgba(255,255,255,.20)";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.restore();
    };
    wheel(c.wheelBackX);
    wheel(c.wheelFrontX);

    /* ---- 底盘 + 车体（前低后高的楔形，不是一块平板） ---- */
    ctx.fillStyle = "#12181d";
    roundRect(ctx, -hw + 6, 2, c.bodyW - 12, hh + 2, 8);
    ctx.fill();

    const bodyGrad = ctx.createLinearGradient(0, -hh - 12, 0, hh);
    bodyGrad.addColorStop(0, skin.body);
    bodyGrad.addColorStop(0.55, skin.body);
    bodyGrad.addColorStop(1, skin.bodyDark);
    ctx.beginPath();
    ctx.moveTo(-hw, hh - 2);                       // 后下
    ctx.lineTo(-hw, -hh + 4);                      // 后上
    ctx.lineTo(-hw + 14, -hh - 6);                 // 尾箱肩线
    ctx.lineTo(hw - 30, -hh - 6);
    ctx.lineTo(hw - 8, -hh + 2);                   // 车头压低
    ctx.lineTo(hw + 4, hh - 6);                    // 楔形车头（撞角）
    ctx.lineTo(hw - 10, hh - 2);
    ctx.closePath();
    ctx.fillStyle = bodyGrad;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#0e1a1e";
    ctx.stroke();

    // 楔形撞角单独提亮：撞击点要看得出来
    ctx.beginPath();
    ctx.moveTo(hw - 14, -hh + 2);
    ctx.lineTo(hw + 4, hh - 8);
    ctx.lineTo(hw - 8, hh - 2);
    ctx.closePath();
    ctx.fillStyle = skin.trim;
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,.35)";
    ctx.lineWidth = 3;
    ctx.stroke();

    // 驾驶舱（后侧，露在方块头外边）
    ctx.fillStyle = skin.bodyDark;
    roundRect(ctx, -hw + 10, -hh - 20, 34, 20, 7);
    ctx.fill();
    ctx.strokeStyle = "#0e1a1e";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = "rgba(150,215,235,.55)";
    roundRect(ctx, -hw + 15, -hh - 16, 18, 10, 3);
    ctx.fill();

    // 轮眉：暗色挡泥板 + 一道细亮边（整条用亮色会变成「自行车挡泥板」）
    for (const wx of [c.wheelBackX, c.wheelFrontX]) {
      ctx.beginPath();
      ctx.arc(wx, c.wheelY, R + 6, Math.PI * 1.02, Math.PI * 1.98);
      ctx.strokeStyle = skin.bodyDark;
      ctx.lineWidth = 13;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(wx, c.wheelY, R + 6, Math.PI * 1.04, Math.PI * 1.96);
      ctx.strokeStyle = "rgba(255,255,255,.16)";
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // 钣金线 + 编号牌
    ctx.strokeStyle = "rgba(0,0,0,.28)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-hw + 12, hh - 8);
    ctx.lineTo(hw - 18, hh - 8);
    ctx.stroke();
    ctx.fillStyle = skin.trim;
    roundRect(ctx, -hw + 16, -hh + 8, 26, 13, 4);
    ctx.fill();

    // 排气管：两根竖管立在尾箱上，离方块头够远
    for (const ex of [-hw + 12, -hw + 24]) {
      const eg = ctx.createLinearGradient(ex - 5, 0, ex + 5, 0);
      eg.addColorStop(0, "#6f7b86");
      eg.addColorStop(0.5, "#c2ccd4");
      eg.addColorStop(1, "#5b6872");
      ctx.fillStyle = eg;
      roundRect(ctx, ex - 5, -hh - 30, 10, 30, 4);
      ctx.fill();
      ctx.fillStyle = "#20282e";
      roundRect(ctx, ex - 6, -hh - 34, 12, 7, 3);
      ctx.fill();
    }

    // 头部安装座：让方块头「坐在」车顶，而不是浮着
    const hx0 = c.headX || 0;
    ctx.fillStyle = "#151b20";
    roundRect(ctx, hx0 - c.headR * 0.62, c.headY + c.headR * 0.66, c.headR * 1.24, 12, 5);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.12)";
    ctx.lineWidth = 2;
    ctx.stroke();

    // 方块头（逐帧序列：呼吸 + 眨眼；没有资产时回落到程序化立方头）
    const hx = c.headX || 0;
    const headTop = c.headY - c.headR;
    const hs = c.headR * 2;
    const headFrames = this._headFrames();
    if (headFrames.length) {
      const fps = this.animator.fps("head", "idle") || 8;
      const idx = Math.floor((tr.animT || 0) * fps) % headFrames.length;
      const img = headFrames[idx];
      // 烘焙图里头部内容约占画面 72%，所以画布要放大到 1/0.72 才能让头贴合物理半径
      const drawH = (hs / 0.72) * 0.88;   // 视觉略小于判定圆：撞上去「看起来更险」，手感偏宽容
      ctx.drawImage(img, hx - drawH / 2, c.headY - drawH / 2, drawH, drawH);
    } else {
      const headGrad = ctx.createLinearGradient(0, headTop, 0, headTop + hs);
      headGrad.addColorStop(0, skin.head);
      headGrad.addColorStop(1, skin.headShade);
      ctx.fillStyle = headGrad;
      roundRect(ctx, hx - c.headR, headTop, hs, hs, 10);
      ctx.fill();
      ctx.strokeStyle = "#2a2118";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,.45)";
      roundRect(ctx, hx - c.headR + 8, headTop + 7, hs - 16, 8, 3);
      ctx.fill();
    }

    // 表情：受伤越重越难看（有逐帧头部资产时，表情在资产里，这里只补一个「碎了」的叉眼）
    const hpRatio = tr.hpMaxShown ? tr.hp / tr.hpMaxShown : 1;
    const eyeY = headTop + c.headR * 0.78;
    const eyeDx = c.headR * 0.34;
    ctx.fillStyle = skin.eye;
    if (dead) {
      ctx.lineWidth = 5;
      ctx.strokeStyle = skin.eye;
      for (const ex of [hx - eyeDx, hx + eyeDx]) {
        ctx.beginPath();
        ctx.moveTo(ex - 7, eyeY - 7);
        ctx.lineTo(ex + 7, eyeY + 7);
        ctx.moveTo(ex + 7, eyeY - 7);
        ctx.lineTo(ex - 7, eyeY + 7);
        ctx.stroke();
      }
    } else if (!headFrames.length) {
      for (const ex of [hx - eyeDx, hx + eyeDx]) {
        ctx.beginPath();
        ctx.ellipse(ex, eyeY, 5.4, 7.4, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // 嘴：血少就撇嘴
      ctx.strokeStyle = skin.eye;
      ctx.lineWidth = 4;
      ctx.beginPath();
      if (hpRatio > 0.6) {
        ctx.arc(hx, eyeY + 10, 9, 0.15 * Math.PI, 0.85 * Math.PI);
      } else {
        ctx.arc(hx, eyeY + 24, 9, 1.15 * Math.PI, 1.85 * Math.PI);
      }
      ctx.stroke();
    }
  }

  /** 方块头逐帧序列（缓存一次，避免每帧查 manifest） */
  _headFrames() {
    if (this._hf === undefined) {
      this._hf = this.animator && this.animator.has("head", "idle") ? this.animator.frames("head", "idle") : [];
    }
    return this._hf;
  }

  /** 特效序列（dust / spark / headpop）：按各自的 fps 取帧，播完即弃 */
  drawPuffs(ctx, g) {
    if (!g.puffs || !g.puffs.length) return;
    const cache = this._fxCache || (this._fxCache = {});
    for (const p of g.puffs) {
      const frames = cache[p.kind] || (cache[p.kind] = this.animator ? this.animator.fxFrames(p.kind) : []);
      if (!frames.length) continue;
      const fps = this.animator.fxFps(p.kind);
      const img = frames[Math.min(frames.length - 1, Math.floor(p.t * fps))];
      const size = p.size || 150;
      ctx.drawImage(img, p.x - size / 2, p.y - size / 2, size, size);
    }
  }

  // ---------------------------------------------------------------- 特效 & 回合提示
  drawFx(ctx, g) {
    for (const p of g.fx) {
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life / p.max));
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    for (const p of g.pops) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life / p.max));
      ctx.font = "800 30px Baloo 2, Nunito, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.lineWidth = 6;
      ctx.strokeStyle = "rgba(10,20,26,.75)";
      ctx.strokeText(p.text, p.x, p.y);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text, p.x, p.y);
      ctx.restore();
    }
  }

  drawRoundIntro(ctx, g) {
    if (!g.roundIntro || g.roundIntro <= 0) return;
    const k = Math.min(1, g.roundIntro / 0.35);
    ctx.save();
    ctx.globalAlpha = k;
    ctx.fillStyle = "rgba(8,14,18,.55)";
    ctx.fillRect(0, 300, W, 120);
    ctx.fillStyle = "#e8ddc8";
    ctx.font = "900 64px Baloo 2, Nunito, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(g.round), W / 2, 388);
    ctx.restore();
  }
}
