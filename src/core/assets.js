// src/core/assets.js — 图片预载 + 帧路径约定（开屏百分比由这里真实驱动）
// 帧命名：<名称>_<动作>_<两位序号>.<ext>，光效在 frames/fx/ 下。
export function frameUrl(dir, name, action, index, ext = "webp") {
  return `${dir}${name}_${action}_${String(index).padStart(2, "0")}.${ext}`;
}

export function fxUrl(dir, name, index, ext = "webp") {
  return `${dir}fx/${name}_${String(index).padStart(2, "0")}.${ext}`;
}

export function loadImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve({ url, img, ok: true });
    img.onerror = () => resolve({ url, img: null, ok: false });
    img.src = url;
  });
}

/**
 * 收集本次交付需要的全部图片 → 逐张解码 → 回调真实进度。
 * @returns {{images: Map<string, HTMLImageElement>, missing: string[]}}
 */
export async function preloadArt(GAME, manifest, onProgress) {
  const dir = manifest?.dir || GAME.frames.dir;
  const ext = manifest?.ext || GAME.frames.ext;
  const urls = [];

  for (const bg of GAME.images?.backgrounds || []) {
    urls.push(`${GAME.images.dir}${bg}`);
  }
  for (const [name, def] of Object.entries(manifest?.characters || {})) {
    if (def.reuseOf) continue;
    for (const [action, a] of Object.entries(def.actions || {})) {
      const n = Number(a.frames) || 0;
      for (let i = 1; i <= n; i += 1) urls.push(frameUrl(dir, name, action, i, ext));
    }
  }
  for (const [name, a] of Object.entries(manifest?.fx || {})) {
    const n = Number(a.frames) || 0;
    for (let i = 1; i <= n; i += 1) urls.push(fxUrl(dir, name, i, ext));
  }

  const images = new Map();
  const missing = [];
  let done = 0;
  const total = Math.max(urls.length, 1);

  // 小并发：本地几百帧全并发会打满连接池，反而更慢
  const queue = urls.slice();
  const workers = Array.from({ length: Math.min(6, queue.length || 1) }, async () => {
    while (queue.length) {
      const url = queue.shift();
      const r = await loadImage(url);
      if (r.ok) images.set(url, r.img);
      else missing.push(url);
      done += 1;
      if (onProgress) onProgress(done / total, url);
    }
  });
  await Promise.all(workers);
  if (onProgress) onProgress(1, "");
  return { images, missing };
}
