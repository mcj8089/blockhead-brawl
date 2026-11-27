// src/game/arena.js — 场地：地形折线 + 危险件（13 种机制）+ 给物理层的表面集合
//
// 场地是「一个地方」而不是难度容器：形状由关卡表的 arena 决定，危险件由 newMechanic 决定，
// 位置写死（不随机）——玩家才能练、才能背节奏。
import { clamp } from "game/physics.js";

const W = 1280;
const FLOOR = 506;                  // 台面基准高度（参考原作接地点 0.833 屏高 = 600px，本作留出 HUD 空间）

/* ------------------------------------------------------------------ 形状 */
// 所有形状返回 x 处的台面 y（越小越高）
const SHAPES = {
  // 中间一道圆丘，两侧台面（第 1/2/3/5/15/19/20 关）
  bowl: (x) => FLOOR - 96 * Math.exp(-Math.pow((x - 640) / 300, 2)),
  // 两座丘，中间一道谷（第 4/11/12 关）
  double: (x) => FLOOR - 84 * (Math.exp(-Math.pow((x - 360) / 210, 2)) + Math.exp(-Math.pow((x - 920) / 210, 2))),
  // 平顶高台 + 两条侧滑（第 8/10/14 关）
  plateau: (x) => {
    const d = Math.abs(x - 640);
    if (d < 190) return FLOOR - 112;
    if (d < 300) return FLOOR - 112 + ((d - 190) / 110) * 112;
    return FLOOR;
  },
  // 正中一道缺口（第 6/7/9 关）
  gap: (x) => FLOOR,
  // 整体倾斜（第 13/18 关）
  skew: (x) => FLOOR - 20 + (x - 640) * 0.15,
  // 一侧长斜坡（第 16/17 关）
  ramp: (x) => (x < 700 ? FLOOR - 108 + (x / 700) * 108 : FLOOR - 6)
};

const GAP_RANGE = { gap: [576, 704] };

/** 场地件名（和 config/levels.js 的 newMechanic / reuse 用同一套 key；动词不算） */
const HAZARDS = new Set([
  "slope", "saws", "spring", "pit", "ice", "lift", "conveyor",
  "crusher", "tilt", "bumper", "wind", "firejet", "magnet"
]);

function buildFloorPoints(shape, tilt = 0) {
  const pts = [];
  const fn = SHAPES[shape] || SHAPES.bowl;
  const gap = GAP_RANGE[shape];
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  // 台面画到墙外：围墙附近的轮子探针也必须有地面，否则车会从墙根「漏」下去
  for (let x = -96; x <= W + 96; x += 16) {
    let y = fn(x);
    if (tilt) {
      // 绕场地中心旋转（模拟整块台面翘起来）
      const dx = x - 640;
      const dy = y - 560;
      y = 560 + dy * cos - dx * sin;
    }
    const p = { x, y };
    if (gap && x >= gap[0] && x < gap[1]) p.gap = true;
    pts.push(p);
  }
  return pts;
}

/* ------------------------------------------------------------------ 场地 */
export class Arena {
  constructor(level) {
    this.level = level;
    this.shape = level.arena || "bowl";
    this.time = 0;
    this.tilt = 0;
    this.tiltOn = false;
    // 场地件清单以关卡表的 obstacles 为唯一真值：表里写什么，场上就建什么。
    // 早期版本用 [...reuse, newMechanic] ∩ HAZARDS 反推——reuse 里混着动词
    // （ram/bait/shove…），推出来的集合经常是空的，于是「同一个坡」的第 2 关真的没有坡。
    // 只认场地件名，动词与未知 kind 一律忽略；pit 由 arena shape 提供（见 _buildOne）。
    const declared = Array.isArray(level.obstacles)
      ? level.obstacles.map((o) => (o && typeof o.kind === "string" ? o.kind : null))
      : null;
    const list = (declared || [...(level.reuse || []), level.newMechanic])
      .filter((n) => typeof n === "string" && HAZARDS.has(n));
    this.mechs = [...new Set(list)];
    this.mech = level.newMechanic;
    this.hazardCount = level.hazardCount || 0;
    this.cooldown = (level.cooldown || 1400) / 1000;
    this.chance = level.hazardChance || 0;
    this.halfW = (level.arenaW || 860) / 2;
    this.gapRange = GAP_RANGE[this.shape] || null;

    this.saws = [];
    this.pads = [];
    this.platforms = [];
    this.crushers = [];
    this.bumpers = [];
    this.vents = [];
    this.zones = [];             // { type: "belt" | "ice", x0, x1, vx? }
    this.wind = 0;
    this.magnetOn = false;
    this.FLOOR = FLOOR;
    this.pop = null;
    this.flash = 0;

    this._build();
    this.floorPts = buildFloorPoints(this.shape, 0);
    this.rebuildSurfaces();
  }

  _build() {
    for (const m of this.mechs) this._buildOne(m);
  }

  // 注意：pit / slope 不在这里建——它们是「地形」不是「摆件」，
  // 由 arena shape 决定（shape=gap 就有缺口，shape=ramp/bowl 就有坡）。
  // 关卡表把它们写进 obstacles 是为了让「这一关有什么」在一行里读得出来。

  _buildOne(mechName) {
    const m = mechName;
    const n = this.hazardCount;
    const L = 640 - this.halfW;
    const R = 640 + this.halfW;

    if (m === "saws") {
      this.saws.push({ x: L + 60, y: 0, r: 34, a: 0, dir: 1, hot: 0 });
      this.saws.push({ x: R - 60, y: 0, r: 34, a: 0, dir: -1, hot: 0 });
      if (n >= 4) {
        this.saws.push({ x: 440, y: 0, r: 30, a: 0, dir: 1, hot: 0 });
        this.saws.push({ x: 840, y: 0, r: 30, a: 0, dir: -1, hot: 0 });
      }
    }
    if (m === "spring") {
      this.pads.push({ x: 330, y: 0, w: 92, cool: 0 });
      this.pads.push({ x: 950, y: 0, w: 92, cool: 0 });
      if (n >= 4) this.pads.push({ x: 640, y: 0, w: 84, cool: 0 });
    }
    if (m === "ice") {
      // 冰面带段：正是「一半台面是冰」的落地
      this.zones.push({ type: "ice", x0: 300, x1: 980 });
    }
    if (m === "lift") {
      // 两台升降机悬在缺口上：落到底=台面高度（能开上去），升到顶=对手头顶
      for (let i = 0; i < 2; i += 1) {
        const x0 = 566 + i * 78;
        this.platforms.push({
          x0, x1: x0 + 68, baseY: 430, amp: 76, phase: i * Math.PI, y: 430,
          surf: { type: "rect", x0, x1: x0 + 68, y0: 430, y1: 444, mu: 0.95, vx: 0 }
        });
      }
    }
    if (m === "conveyor") {
      this.zones.push({ type: "belt", x0: 190, x1: 500, vx: -215 });
      this.zones.push({ type: "belt", x0: 780, x1: 1090, vx: 215 });
    }
    if (m === "crusher") {
      // 静止位落在 HUD/横幅之下（y=300 起），砸到台面为止；吊装高度交给导轨去画
      this.crushers.push({ x: 640, y: 300, w: 120, h: 84, top: 300, bottom: 386, phase: 0, cool: 0 });
      if (n >= 3) this.crushers.push({ x: 400, y: 300, w: 96, h: 72, top: 300, bottom: 386, phase: 0.5, cool: 0 });
    }
    if (m === "tilt") this.tiltOn = true;
    if (m === "bumper") {
      const xs = [500, 780, 640, 380];
      for (let i = 0; i < Math.min(4, Math.max(2, n)); i += 1) {
        this.bumpers.push({ x: xs[i], y: 0, r: 30, cool: 0 });
      }
    }
    if (m === "wind") this.windAmp = 560;
    if (m === "firejet") {
      this.vents.push({ x: 420, w: 96, t: 0, hot: false, phase: 0 });
      this.vents.push({ x: 860, w: 96, t: 1.6, hot: false, phase: 0 });
      if (n >= 5) this.vents.push({ x: 640, w: 80, t: 3.0, hot: false, phase: 0 });
    }
    if (m === "magnet") this.magnetAmp = 760;
  }

  get iceActive() { return this.zones.some((z) => z.type === "ice"); }

  /** 台面表面：摩擦与带速按 zone 分段生效（冰=低摩擦，传送带=带速） */
  _floorSurface() {
    const zones = this.zones;
    return {
      type: "line",
      pts: this.floorPts,
      mu: 0.95,
      muAt: (x) => {
        for (const z of zones) if (z.type === "ice" && x >= z.x0 && x <= z.x1) return 0.16;
        return 0.95;
      },
      vxAt: (x) => {
        for (const z of zones) if (z.type === "belt" && x >= z.x0 && x <= z.x1) return z.vx;
        return 0;
      }
    };
  }

  rebuildSurfaces() {
    this.surfaces = [this._floorSurface()];
    for (const p of this.platforms) this.surfaces.push(p.surf);
  }

  reset() {
    this.time = 0;
    this.pop = null;
    this.flash = 0;
  }

  update(dt, trucks) {
    this.time += dt;
    const t = this.time;

    // 台面倾斜
    if (this.tiltOn) {
      this.tilt = Math.sin((t / this.cooldown) * 0.55) * 0.075;
      this.floorPts = buildFloorPoints(this.shape, this.tilt);
    }

    // 转锯
    for (const s of this.saws) {
      s.a += dt * 9 * s.dir;
      s.y = this.floorY(s.x) + 12;
      if (s.hot > 0) s.hot -= dt;
    }

    // 弹板
    for (const p of this.pads) {
      p.y = this.floorY(p.x) + 4;
      if (p.cool > 0) p.cool -= dt;
      for (const tr of trucks) {
        if (tr.dead || p.cool > 0) continue;
        const w0 = tr.wheelWorld(0);
        const w1 = tr.wheelWorld(1);
        const near = [w0, w1].some((q) => Math.abs(q.x - p.x) < p.w / 2 + 16 && Math.abs(q.y + tr.cfg.wheelR - p.y) < 24);
        if (near) {
          tr.vy = -880;
          tr.av += (tr.facing > 0 ? -1 : 1) * 1.4;
          p.cool = 0.55;
          this.pop = { x: p.x, y: p.y, life: 0.35 };
        }
      }
    }

    // 升降台
    for (const pl of this.platforms) {
      pl.y = pl.baseY + Math.sin(t * 1.35 + pl.phase) * pl.amp;
      pl.surf.y0 = pl.y;
      pl.surf.y1 = pl.y + 14;
      pl.surf.vx = Math.cos(t * 1.35 + pl.phase) * pl.amp * 1.35;
    }

    // 压锤
    for (const c of this.crushers) {
      const cyc = (t / this.cooldown + c.phase) % 1;
      const down = cyc < 0.32 ? cyc / 0.32 : cyc < 0.6 ? 1 : 1 - (cyc - 0.6) / 0.4;
      c.y = c.top + (c.bottom - c.top) * clamp(down, 0, 1);
      if (c.cool > 0) c.cool -= dt;
      for (const tr of trucks) {
        if (tr.dead) continue;
        if (Math.abs(tr.x - c.x) < c.w / 2 + 34 && tr.y > c.y - 20 && tr.y < c.y + c.h + 40) {
          tr.vy = Math.max(tr.vy, 240);
          if (c.cool <= 0) {
            c.cool = 0.8;
            this._hitTruck(tr, 16);
          }
        }
      }
    }

    // 弹柱
    for (const b of this.bumpers) {
      b.y = this.floorY(b.x) - 24;
      if (b.cool > 0) b.cool -= dt;
      for (const tr of trucks) {
        if (tr.dead) continue;
        const dx = tr.x - b.x;
        const dy = tr.y - b.y;
        const d = Math.hypot(dx, dy);
        if (d < b.r + 44 && d > 0.001) {
          const nx = dx / d;
          const ny = dy / d;
          tr.vx = nx * 640;
          tr.vy = Math.min(tr.vy, ny * 640 - 200);
          tr.av += nx * 3;
          b.cool = 0.25;
        }
      }
    }

    // 喷火口
    for (const v of this.vents) {
      const cyc = this.cooldown * 2.2;
      const ph = (t + v.t) % cyc;
      v.hot = ph < this.cooldown * 0.55;
      v.phase = ph / cyc;
      if (v.hot) {
        for (const tr of trucks) {
          if (tr.dead) continue;
          if (Math.abs(tr.x - v.x) < v.w / 2 + 26 && tr.y > this.floorY(v.x) - 80) {
            tr.vy -= 420 * dt;
            tr.av += 0.9 * dt;
            this._hitTruck(tr, 30 * dt);
          }
        }
      }
    }

    // 横风：按 4s 周期换向
    if (this.windAmp) {
      const gust = Math.sin((t / 4) * Math.PI * 2);
      this.wind = Math.sign(gust) * this.windAmp * Math.abs(gust);
      for (const tr of trucks) if (!tr.dead) tr.vx += this.wind * dt;
    }

    // 电磁铁：每 4s 吸 1.2s
    if (this.magnetAmp) {
      const cyc = t % 4;
      this.magnetOn = cyc < 1.2;
      if (this.magnetOn) {
        for (const tr of trucks) {
          if (tr.dead) continue;
          const dx = 640 - tr.x;
          tr.vx += Math.sign(dx) * (this.magnetAmp * 0.55) * dt;
        }
      }
    }

    if (this.pop) {
      this.pop.life -= dt;
      if (this.pop.life <= 0) this.pop = null;
    }
    if (this.flash > 0) this.flash -= dt;
  }

  /** 转锯的接触伤害（其余持续伤害走 pendingDamage） */
  hazardDamage(tr) {
    if (tr.dead) return 0;
    for (const s of this.saws) {
      if (s.hot > 0) continue;
      const h = tr.headWorld();
      const body = Math.hypot(tr.x - s.x, tr.y - s.y);
      const head = Math.hypot(h.x - s.x, h.y - s.y);
      if (body < s.r + 34 || head < s.r + tr.cfg.headR) {
        s.hot = 0.9;
        tr.vx += Math.sign(tr.x - s.x || 1) * 280;
        tr.vy -= 220;
        tr.av += Math.sign(tr.x - s.x || 1) * 2.2;
        this.flash = 0.25;
        return 22;
      }
    }
    return 0;
  }

  _hitTruck(tr, dmg) {
    tr.pendingDamage = (tr.pendingDamage || 0) + dmg;
  }

  /** 掉出场地 = 这一回合直接输（只能往下掉，两侧有围墙） */
  outOfBounds(tr) {
    return tr.y > 780;
  }

  floorY(x) {
    const pts = this.floorPts;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      if (x >= a.x && x <= b.x) {
        if (a.gap) return 900;
        const t = (x - a.x) / Math.max(1, b.x - a.x);
        return a.y + (b.y - a.y) * t;
      }
    }
    return 900;
  }

  /** 给冒烟/调试用：确认机制真的建出来了，而不是只在关卡表写了名字 */
  hazardList() {
    const out = [];
    for (const s of this.saws) out.push({ kind: "saw", x: Math.round(s.x), y: Math.round(s.y) });
    for (const p of this.pads) out.push({ kind: "spring", x: Math.round(p.x), y: Math.round(p.y) });
    for (const p of this.platforms) out.push({ kind: "lift", x: Math.round(p.x0), y: Math.round(p.y) });
    for (const c of this.crushers) out.push({ kind: "crusher", x: Math.round(c.x), y: Math.round(c.y) });
    for (const b of this.bumpers) out.push({ kind: "bumper", x: Math.round(b.x), y: Math.round(b.y) });
    for (const v of this.vents) out.push({ kind: "vent", x: Math.round(v.x), y: Math.round(this.floorY(v.x)) });
    for (const z of this.zones) out.push({ kind: z.type, x: Math.round(z.x0), y: Math.round(this.floorY(z.x0)) });
    if (this.windAmp) out.push({ kind: "wind", x: 640, y: 300 });
    if (this.magnetAmp) out.push({ kind: "magnet", x: 640, y: Math.round(this.floorY(640)) });
    if (this.tiltOn) out.push({ kind: "tilt", x: 640, y: Math.round(this.floorY(640)) });
    return out;
  }
}

export { SHAPES, FLOOR, buildFloorPoints };
