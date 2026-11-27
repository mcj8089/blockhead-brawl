// src/core/animator.js — 逐帧序列播放（禁止骨骼/补间/两图切换）
// 帧清单来自 assets/images/frame-manifest.json，路径约定见 src/core/assets.js。
import { frameUrl, fxUrl } from "core/assets.js";

export class Animator {
  constructor({ images, manifest }) {
    this.images = images || new Map();
    this.manifest = manifest || {};
    this.dir = this.manifest.dir || "assets/images/frames/";
    this.ext = this.manifest.ext || "webp";
  }

  def(name) {
    return (this.manifest.characters || {})[name] || null;
  }

  has(name, action) {
    const d = this.def(name);
    const a = d && (d.actions || {})[action];
    return !!(a && Number(a.frames) > 0);
  }

  /** 取一组已解码的帧（原样按 manifest 顺序，不做镜像；朝向用水平翻转） */
  frames(name, action) {
    const d = this.def(name);
    if (!d) return [];
    const a = (d.actions || {})[action];
    if (!a) return [];
    const out = [];
    for (let i = 1; i <= Number(a.frames || 0); i += 1) {
      const img = this.images.get(frameUrl(this.dir, d.reuseOf || name, action, i, this.ext));
      if (img) out.push(img);
    }
    return out;
  }

  fps(name, action) {
    const d = this.def(name);
    const a = d && (d.actions || {})[action];
    return Number(a?.fps) > 0 ? Number(a.fps) : 12;
  }

  loop(name, action) {
    const d = this.def(name);
    const a = d && (d.actions || {})[action];
    return a?.loop !== false;
  }

  /** 光效帧（frames/fx/ 下的独立序列）：与角色帧同一套清单，路径约定不同 */
  fxFrames(name) {
    const a = (this.manifest.fx || {})[name];
    const n = Number(a?.frames) || 0;
    const out = [];
    for (let i = 1; i <= n; i += 1) {
      const img = this.images.get(fxUrl(this.dir, name, i, this.ext));
      if (img) out.push(img);
    }
    return out;
  }

  fxFps(name) {
    const a = (this.manifest.fx || {})[name];
    return Number(a?.fps) > 0 ? Number(a.fps) : 18;
  }
}

/** 一个可绘制的实体：持有当前动作、帧序号与朝向。 */
export class Sprite {
  constructor(animator, name, action = "idle", opts = {}) {
    this.a = animator;
    this.name = name;
    this.action = action;
    this.frames = animator.frames(name, action);
    this.fps = opts.fps || animator.fps(name, action);
    this.loop = opts.loop ?? animator.loop(name, action);
    this.scale = opts.scale || 1;
    this.flip = !!opts.flip;
    this.index = 0;
    this.time = 0;
    this.done = false;
  }

  set(action, { force = false } = {}) {
    if (!force && action === this.action) return;
    const frames = this.a.frames(this.name, action);
    if (!frames.length) return;
    this.action = action;
    this.frames = frames;
    this.fps = this.a.fps(this.name, action);
    this.loop = this.a.loop(this.name, action);
    this.index = 0;
    this.time = 0;
    this.done = false;
  }

  update(dt) {
    if (!this.frames.length || this.done) return;
    this.time += dt * this.fps;
    while (this.time >= 1) {
      this.time -= 1;
      this.index += 1;
      if (this.index >= this.frames.length) {
        if (this.loop) this.index = 0;
        else { this.index = this.frames.length - 1; this.done = true; break; }
      }
    }
  }

  /** 以 (x, y) 为「脚底中心」绘制，保持 manifest 一致的画布比例。 */
  draw(ctx, x, y) {
    const img = this.frames[this.index];
    if (!img) return;
    const w = img.naturalWidth * this.scale;
    const h = img.naturalHeight * this.scale;
    ctx.save();
    ctx.translate(x, y);
    if (this.flip) ctx.scale(-1, 1);
    ctx.drawImage(img, -w / 2, -h, w, h);
    ctx.restore();
  }
}
