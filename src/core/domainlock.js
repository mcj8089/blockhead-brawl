// src/core/domainlock.js — 域名锁：仅 localhost / pipygames.com 运行，其余 3 秒跳站
// 配置唯一来源 config/domains.config.js（白名单 / 跳转地址 / 等待时长都在那里）。
import { DOMAINS } from "config/domains.config.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", ""]);

function normalize(host) {
  return String(host || "").toLowerCase().replace(/^www\./, "");
}

export function isAllowedHost(host) {
  const h = normalize(host);
  if (LOCAL_HOSTS.has(h)) return true;
  const allowed = (DOMAINS.allowed || []).map(normalize);
  if (allowed.includes(h)) return true;
  if (DOMAINS.allowSubdomains) {
    return allowed.some((a) => a && h.endsWith("." + a));
  }
  return false;
}

/**
 * 登记域名锁（只登记，不跳转）。
 *
 * 规格：3 秒等待必须**从加载完成起算**。如果在脚本一启动就 setTimeout，
 * 慢网/慢设备上玩家还没看到游戏就被踢走了，所以这里只记下待跳转状态，
 * 由 startDomainRedirect() 在 ui.bootDone() 之后（或 boot 失败时）真正起跳。
 *
 * @param {(delayMs:number)=>void} [onBlocked] 未授权时的可见提示回调（不阻断、不弹框）
 * @returns {boolean} 当前域名是否被放行
 */
let pendingDelay = null;

export function enforceDomainLock(onBlocked) {
  let host = "";
  try { host = location.hostname; } catch (_) { host = ""; }

  // file:// 直开视作本地调试
  if (location.protocol === "file:" || isAllowedHost(host)) return true;

  const delay = Number(DOMAINS.delay) > 0 ? Number(DOMAINS.delay) : 3000;
  if (onBlocked) onBlocked(delay);
  pendingDelay = delay;
  return false;
}

/** 加载完成后调用：真正开始 3 秒倒计时并跳转。重复调用幂等。 */
export function startDomainRedirect() {
  if (pendingDelay == null) return false;
  const delay = pendingDelay;
  pendingDelay = null;
  setTimeout(() => { location.replace(DOMAINS.redirect || "https://pipygames.com/"); }, delay);
  return true;
}
