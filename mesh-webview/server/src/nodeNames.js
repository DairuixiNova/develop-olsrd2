// nodeNames.js — 节点中文名映射（面向非技术人员的友好名称）
import { readFile } from "node:fs/promises";
import { config } from "./config.js";

let names = {};
let loaded = false;

export async function loadNodeNames() {
  if (loaded) return names;
  loaded = true;
  try {
    const raw = await readFile(config.nodeNamesFile, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      names = parsed;
    }
  } catch {
    names = {};
  }
  return names;
}

// nameFor — originator → 中文名；未映射返回 null（前端用 originator 短名兜底）
export function nameFor(originator) {
  if (!originator) return null;
  return names[originator] ?? null;
}
