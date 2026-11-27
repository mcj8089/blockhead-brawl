// src/game/physics.js — 玩具卡车刚体（轮式驱动 + 角动量 + 车身四角支撑）
//
// 为什么自己写而不是引物理引擎：本作只需要「轮子推着车身走、撞坡会翘头、翻过去会头着地」，
// 一个 2D 刚体 + 六个接触点（两个轮胎 + 四个车身角）足够，且完全可控。
//
// 坐标系：屏幕坐标（y 向下）。角度 0 = 车身水平，顺时针为正。
// 单位：px、秒。质量 m = 1，转动惯量按矩形近似。

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export class Truck {
  constructor(cfg, { x, y, facing = 1, isPlayer = false }) {
    this.cfg = cfg;
    this.isPlayer = isPlayer;
    this.facing = facing;
    this.x = x;
    this.y = y;
    this.angle = 0;
    this.vx = 0;
    this.vy = 0;
    this.av = 0;
    this.m = 1;
    this.I = (cfg.bodyW * cfg.bodyW + cfg.bodyH * cfg.bodyH) / 12;
    this.onGround = false;
    this.wheelGrip = [0, 0];
    this.hitFlash = 0;
    this.headBroken = false;
    this.dead = false;
  }

  toWorld(lx, ly) {
    const c = Math.cos(this.angle);
    const s = Math.sin(this.angle);
    return { x: this.x + lx * c - ly * s, y: this.y + lx * s + ly * c };
  }

  pointVel(px, py) {
    const rx = px - this.x;
    const ry = py - this.y;
    return { x: this.vx - this.av * ry, y: this.vy + this.av * rx };
  }

  wheelWorld(i) {
    const c = this.cfg;
    return this.toWorld(i === 0 ? c.wheelBackX : c.wheelFrontX, c.wheelY);
  }

  headWorld() {
    return this.toWorld(this.cfg.headX || 0, this.cfg.headY);
  }

  /** 头翻到车心以下＝翻车（头着地会自伤） */
  get flipped() {
    return this.headWorld().y > this.y + 4;
  }

  applyImpulse(ix, iy, px = this.x, py = this.y) {
    this.vx += ix / this.m;
    this.vy += iy / this.m;
    this.av += ((px - this.x) * iy - (py - this.y) * ix) / this.I;
  }

  /**
   * 单个接触点：法向冲量 + 摩擦 + 驱动。
   * weightImp 是「这个接触点该承担的体重冲量」：静置时穿透几乎为 0，
   * 解出来的法向冲量会非常小，若摩擦上限按它算（mu*jn），车就会踩在地上却不听油门。
   * 因此摩擦上限取 max(jn, weightImp)——法向冲量本身仍按需求解，不额外加支撑。
   */
  _solve(ct, h, axis, driveScale, weightImp = 0) {
    const rx = ct.x - this.x;
    const ry = ct.y - this.y;
    const nx = ct.nx;
    const ny = ct.ny;
    const rn = rx * ny - ry * nx;
    const denomN = 1 / this.m + (rn * rn) / this.I;

    const pv = this.pointVel(ct.x, ct.y);
    const vn = (pv.x - (ct.gvx || 0)) * nx + pv.y * ny;
    const bias = Math.min(180, ct.pen * 26);
    let jn = (-vn + bias) / denomN;
    if (jn < 0) jn = 0;
    if (jn > 0) this.applyImpulse(nx * jn, ny * jn, ct.x, ct.y);

    // 切向：把「接触点切向速度」拉向目标速度（驱动 = 轮子想跑多快；无驱动时 = 带速或 0）。
    // 注意不能写成「先按 -vt 把速度归零，再额外加一份驱动冲量」——那样静摩擦每帧都会把
    // 驱动抵掉，车会停在 18px/s 的假稳态上（实测过）。正确做法是直接解到目标速度，再由摩擦上限限幅。
    const tx = -ny;
    const ty = nx;
    const rt = rx * ty - ry * tx;
    const denomT = 1 / this.m + (rt * rt) / this.I;
    const pv2 = this.pointVel(ct.x, ct.y);
    const vtAbs = pv2.x * tx + pv2.y * ty;

    const driving = driveScale > 0 && axis !== 0;
    const mu = (ct.mu ?? 0.95) * (driving ? 1 : 0.34);   // 没给油时只当滚动阻力，别把车钉在地上
    const maxFric = mu * Math.max(jn, weightImp);
    const desired = (ct.gvx || 0) + (driving ? axis * this.cfg.maxSpeed * driveScale : 0);
    const jt = clamp((desired - vtAbs) / denomT, -maxFric, maxFric);
    if (Math.abs(jt) > 0.0001) this.applyImpulse(tx * jt, ty * jt, ct.x, ct.y);
    return jn;
  }

  step(dt, env) {
    const sub = Math.max(1, Math.min(4, Math.ceil(dt / 0.008)));
    const h = dt / sub;
    const c = this.cfg;

    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt * 3);

    for (let s = 0; s < sub; s += 1) {
      this.vy += env.gravity * h;
      this.vx *= 1 - 0.5 * h;
      this.av *= 1 - 1.0 * h;
      // 每个接触点该承担的体重冲量（见 _solve 注释）
      const wImp = env.gravity * h;

      this.onGround = false;
      this.wheelGrip[0] = 0;
      this.wheelGrip[1] = 0;
      let beltVx = 0;
      let beltZone = false;

      // ① 轮胎
      for (let i = 0; i < 2; i += 1) {
        const w = this.wheelWorld(i);
        const probeY = w.y + c.wheelR;
        const g = sampleSurface(env.surfaces, w.x, probeY, 26);
        if (!g) continue;
        const pen = probeY - g.y;
        if (pen <= 0) continue;
        // 抓地力不能按穿透深度线性算：位置修正后稳态穿透只有零点几个像素，
        // 那样 grip≈0，车会「踩在地上但不听油门」。给一个下限，深度只做微调。
        const grip = clamp(0.62 + pen * 0.25, 0.62, 1);
        this._solve({ x: w.x, y: g.y, nx: g.nx, ny: g.ny, pen, mu: g.mu ?? 0.95, gvx: g.vx || 0 }, h, env.axis, grip, wImp * 0.55);
        this.wheelGrip[i] = grip;
        this.onGround = true;
        if (g.vx) { beltVx = g.vx; beltZone = true; }
      }

      // ② 车身四角（翻车后靠它们撑住，而不是陷进地板）
      const hw = c.bodyW / 2;
      const hh = c.bodyH / 2;
      for (let k = 0; k < 4; k += 1) {
        const p = this.toWorld(k & 1 ? hw : -hw, k & 2 ? hh : -hh);
        const g = sampleSurface(env.surfaces, p.x, p.y, 20);
        if (!g) continue;
        const pen = p.y - g.y;
        if (pen <= 0) continue;
        this._solve({ x: p.x, y: g.y, nx: g.nx, ny: g.ny, pen, mu: 0.6, gvx: g.vx || 0 }, h, 0, 0, wImp * 0.22);
      }

      // ③ 车对车：对手的车顶对「我」来说是一块可踩的斜面 —— 这是本作的核心动作，
      //    没有它就只能永远并排推，永远够不到对方的头。
      for (const other of env.trucks || []) {
        if (other === this || other.dead) continue;
        const ohw = other.cfg.bodyW / 2 - 8;
        const a = other.toWorld(-ohw, -other.cfg.bodyH / 2);
        const b = other.toWorld(ohw, -other.cfg.bodyH / 2);
        if (Math.abs(b.x - a.x) < 12) continue;
        const pts = b.x > a.x ? [a, b] : [b, a];
        const roof = { type: "line", pts, mu: 0.9, vx: other.vx };
        for (let i = 0; i < 2; i += 1) {
          const w = this.wheelWorld(i);
          const probeY = w.y + c.wheelR;
          const g = sampleSurface([roof], w.x, probeY, 14);
          if (!g) continue;
          const pen = probeY - g.y;
          if (pen <= 0) continue;
          this._solve({ x: w.x, y: g.y, nx: g.nx, ny: g.ny, pen, mu: 0.9, gvx: 0 }, h, env.axis, clamp(pen / 6, 0, 1), env.gravity * h * 0.5);
          this.onGround = true;
        }
      }

      // ④ 车对车：侧面接触会把进攻方「顶起来」（撞上去 → 翘头 → 车轮压到对方的头）
      for (const other of env.trucks || []) {
        if (other === this || other.dead) continue;
        for (const oa of [-24, 24]) {
          const a = this.toWorld(oa, 4);
          for (const ob of [-24, 24]) {
            const b = other.toWorld(ob, 4);
            const dx = a.x - b.x;
            const dy = a.y - b.y;
            const d = Math.hypot(dx, dy) || 0.001;
            const rad = 46;
            if (d >= rad) continue;
            const nx = dx / d;
            const ny = dy / d;
            const pen = rad - d;
            const va = this.pointVel(a.x, a.y);
            const vb = other.pointVel(b.x, b.y);
            const rel = (va.x - vb.x) * nx + (va.y - vb.y) * ny;
            if (rel < 0) {
              const j = (-rel * 1.05) / 2;
              this.applyImpulse(nx * j, ny * j, a.x, a.y);
              other.applyImpulse(-nx * j * 0.9, -ny * j * 0.9, b.x, b.y);
              // 楔形车头：横向撞得越狠，进攻方被顶得越高（limit 由调用方按需调）
              const lateral = Math.abs(nx);
              if (lateral > 0.55 && -rel > 120) {
                const lift = Math.min(env.climbBoost || 520, -rel * 0.62);
                this.vy -= lift * lateral;
                this.av += (nx > 0 ? -1 : 1) * Math.min(1.6, -rel / 300);
              }
            }
            this.x += nx * pen * 0.42;
            this.y += ny * pen * 0.36;
            other.x -= nx * pen * 0.42;
            other.y -= ny * pen * 0.36;
          }
        }
      }

      // ⑤ 传送带：把车往带速上带
      if (beltZone && this.onGround) this.vx += (beltVx - this.vx) * Math.min(1, 2.6 * h);

      // ⑥ 空中姿态微调（左右键给一点点力矩，落地角度更可控）
      if (!this.onGround && env.axis !== 0) this.av += env.axis * c.airTorque * h;

      this.x += this.vx * h;
      this.y += this.vy * h;
      this.angle += this.av * h;
    }

    const sp = Math.hypot(this.vx, this.vy);
    if (sp > 1150) {
      this.vx = (this.vx / sp) * 1150;
      this.vy = (this.vy / sp) * 1150;
    }
  }

  reset(x, y, facing) {
    this.x = x;
    this.y = y;
    this.angle = 0;
    this.vx = 0;
    this.vy = 0;
    this.av = 0;
    this.headBroken = false;
    this.dead = false;
    this.hitFlash = 0;
    if (facing) this.facing = facing;
  }
}

/**
 * 在表面集合里找 x 处最靠近探针的那个表面。
 * 只有「表面 y ≥ 探针 y − tol」才算候选（避免把远处地板当成脚下）。
 * 返回 {y, nx, ny, mu, vx}，没有则 null。
 */
export function sampleSurface(surfaces, x, probeY, tol = 22) {
  let best = null;
  for (const s of surfaces) {
    if (s.disabled) continue;
    if (s.type === "line") {
      const hit = sampleLine(s, x);
      if (!hit) continue;
      if (hit.y < probeY - tol) continue;
      const mu = s.muAt ? s.muAt(x) : s.mu;
      const vx = s.vxAt ? s.vxAt(x) : (s.vx || 0);
      if (!best || hit.y < best.y) best = { y: hit.y, nx: hit.nx, ny: hit.ny, mu, vx };
    } else if (s.type === "rect") {
      if (x < s.x0 || x > s.x1) continue;
      if (s.y0 < probeY - tol) continue;
      if (!best || s.y0 < best.y) best = { y: s.y0, nx: 0, ny: -1, mu: s.mu ?? 0.95, vx: s.vx || 0 };
    }
  }
  return best;
}

function sampleLine(s, x) {
  const pts = s.pts;
  if (!pts || pts.length < 2) return null;
  if (x < pts[0].x || x > pts[pts.length - 1].x) return null;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    if (x < a.x || x > b.x) continue;
    if (a.gap) return null;                       // 断口：这一段没有地板
    const t = (x - a.x) / Math.max(1, b.x - a.x);
    const y = a.y + (b.y - a.y) * t;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { y, nx: dy / len, ny: -dx / len };
  }
  return null;
}
