// olsrd2Client.js — olsrd2 HTTP(1980) telnet JSON 桥接客户端
// 与 gre-meshd/linkd 相同的取数方式：缓存优先（gre-meshd 写的 /tmp/nhdp*.json），
// 新鲜度不足或解析失败时回退 HTTP 直查；fixTimestamps 处理 olsrd2 的 "308m" 时间后缀。
import { readFile, stat } from "node:fs/promises";
import { config } from "./config.js";

// olsrd2 JSON 含非法的 ":308m" 时间后缀（裸数字带 m），替换为纯数字
export const timeSuffixRe = /:([0-9]+(\.[0-9]+)?)m\b/g;

export function fixTimestamps(raw) {
  return raw.replace(timeSuffixRe, ":$1");
}

async function fetchTelnet(command) {
  const encoded = command
    .split(" ")
    .map((p) => encodeURIComponent(p))
    .join("%20");
  const url = `${config.olsrd2Base}/telnet/${encoded}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.httpTimeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const raw = await resp.text();
    if (!raw.includes("{")) throw new Error("empty/non-JSON response");
    return { raw: fixTimestamps(raw) };
  } finally {
    clearTimeout(timer);
  }
}

// queryJson — 直接 HTTP 查询并解析 JSON，返回 { data }
export async function queryJson(command) {
  const { raw } = await fetchTelnet(command);
  const start = raw.indexOf("{");
  if (start < 0) throw new Error("no JSON object in response");
  return { data: JSON.parse(raw.slice(start)) };
}

// readFreshJson — 读取缓存文件；非空、新鲜才返回
async function readFreshJson(file, freshMs, validate) {
  try {
    const st = await stat(file);
    if (Date.now() - st.mtimeMs > freshMs) return null;
    const raw = await readFile(file, "utf8");
    const data = JSON.parse(fixTimestamps(raw));
    if (validate && !validate(data)) return null;
    return data;
  } catch {
    return null;
  }
}

// queryWithCache — 缓存优先 + HTTP 回退（linkd 同策略），返回 { data, via }
export async function queryWithCache(command, cacheFile, validate) {
  const cached = await readFreshJson(cacheFile, config.cacheFreshMs, validate);
  if (cached) return { data: cached, via: "cache" };
  const { data } = await queryJson(command);
  return { data, via: "http" };
}

// queryLiveWithCacheFallback — 关键状态优先 HTTP 直查，只有直查失败或响应结构
// 无效时才读取 gre-meshd 缓存。用于高频链路/路由采样，避免每秒重复读取由
// gre-meshd 每 2 秒才刷新的同一份缓存。
export async function queryLiveWithCacheFallback(command, cacheFile, validate) {
  let liveError = null;
  try {
    const { data } = await queryJson(command);
    if (!validate || validate(data)) return { data, via: "http" };
    liveError = new Error(`invalid live response for ${command}`);
  } catch (error) {
    liveError = error;
  }

  const cached = await readFreshJson(cacheFile, config.cacheFreshMs, validate);
  if (cached) return { data: cached, via: "cache" };
  throw liveError ?? new Error(`no live or cached data for ${command}`);
}

// queryOriginator — 本机 originator：HTTP 查询 → /etc/gre-meshd-originator 文件兜底
export async function queryOriginator() {
  try {
    const result = await queryJson("olsrv2info json originator");
    if (result.data) return result;
  } catch {
    /* fallthrough */
  }
  try {
    const raw = await readFile(config.originatorCacheFile, "utf8");
    const o = String(raw).trim();
    if (o) return { data: { originator: [{ originator: o }] } };
  } catch {
    /* fallthrough */
  }
  return { data: {} };
}
