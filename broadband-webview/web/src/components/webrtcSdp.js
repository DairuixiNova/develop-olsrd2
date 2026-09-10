/**
 * WebRTC answer SDP 规整（ZLMediaKit 多 IP externIP 兼容）
 *
 * 背景：ZLMediaKit 的 [rtc] externIP 允许写多个 IP（逗号分隔，本平台由
 *       scripts/startAll.mjs 注入 EXTERN_IP=127.0.0.1,<LAN IP>），但 2026-04 版
 *       二进制会把这个字符串**原样**写进 answer SDP：
 *
 *         o=- 3251071640614355719 2 IN IP4 127.0.0.1,192.168.136.1,192.168.3.6
 *         c=IN IP4 127.0.0.1,192.168.136.1,192.168.3.6
 *         a=candidate:bb401127 1 udp 110 127.0.0.1,192.168.136.1,192.168.3.6 8000 typ host
 *
 *       而 SDP 的 o=/c= 与 a=candidate 的地址只允许是**单个** IPv4 / IPv6 / FQDN。
 *       浏览器无法解析这种逗号串 → 没有可用远端候选 → ICE 永不连通 → ZLM 侧报
 *       「接受rtp/rtcp/datachannel超时」，WebRTC 100% 出不了画面。
 *
 * 处理：在交给浏览器之前把地址列表还原成合法 SDP——
 *       c= / o= 取首个合法地址；a=candidate 按 IP 拆成多条（每个 IP 一条）。
 *       未出现逗号（正常单 IP 部署）时原样返回，不做任何改动。
 */

/** 严格 IPv4：四段十进制、无前导零、每段 0-255 */
function isIPv4(v) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v);
  if (!m) return false;
  for (let i = 1; i <= 4; i += 1) {
    const n = Number(m[i]);
    if (n > 255 || String(n) !== m[i]) return false;
  }
  return true;
}

/** 合法地址判定：IPv4，或形如 IPv6（含 ':' 的十六进制/点分混合） */
function isAddr(v) {
  if (!v) return false;
  if (isIPv4(v)) return true;
  return v.includes(':') && /^[0-9a-fA-F:.]+$/.test(v);
}

/** 按逗号切分并保留合法地址（保持原顺序） */
function splitAddrs(raw) {
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter(isAddr);
}

/**
 * 规整 WebRTC answer（或 offer）SDP 中的多地址写法。
 * @param {string} sdp
 * @returns {string} 规整后的 SDP；无可规整内容时返回原字符串
 */
export function sanitizeWebrtcAnswerSdp(sdp) {
  if (!sdp || typeof sdp !== 'string' || !sdp.includes(',')) return sdp;

  const sep = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r\n|\n/);
  const out = [];
  let changed = false;

  for (const line of lines) {
    // c=IN IP4 a,b,c → c=IN IP4 a
    let m = /^c=IN (IP4|IP6) (.+)$/.exec(line);
    if (m && m[2].includes(',')) {
      const first = splitAddrs(m[2])[0];
      if (first) {
        out.push(`c=IN ${m[1]} ${first}`);
        changed = true;
        continue;
      }
    }

    // o=- <sess-id> <sess-ver> IN IP4 a,b → 取首个地址
    m = /^o=(\S+) (\d+) (\d+) IN (IP4|IP6) (.+)$/.exec(line);
    if (m && m[5].includes(',')) {
      const first = splitAddrs(m[5])[0];
      if (first) {
        out.push(`o=${m[1]} ${m[2]} ${m[3]} IN ${m[4]} ${first}`);
        changed = true;
        continue;
      }
    }

    // a=rtcp:<port> IN IP4 a,b → 取首个地址（该行地址同样只允许单个）
    m = /^a=rtcp:(\d+)(?: IN (IP4|IP6) (.+))?$/.exec(line);
    if (m && m[3] && m[3].includes(',')) {
      const first = splitAddrs(m[3])[0];
      if (first) {
        out.push(`a=rtcp:${m[1]} IN ${m[2]} ${first}`);
        changed = true;
        continue;
      }
    }

    // a=candidate:<foundation> <component> <protocol> <priority> <addr> <port> typ ...
    // → 每个 IP 单独一条候选
    if (line.startsWith('a=candidate:')) {
      const parts = line.slice('a=candidate:'.length).split(/\s+/);
      const ADDR_IDX = 4;
      if (parts.length > ADDR_IDX && parts[ADDR_IDX].includes(',')) {
        const addrs = splitAddrs(parts[ADDR_IDX]);
        if (addrs.length) {
          addrs.forEach((addr, i) => {
            const clone = parts.slice();
            clone[ADDR_IDX] = addr;
            // 第 2 条起换 foundation，避免部分实现按 foundation 去重只留一条。
            // foundation 只允许 ice-char，原值不合法（含 '-' 等）时保持原样，不冒险改写。
            if (i > 0 && /^[A-Za-z0-9+/]+$/.test(parts[0])) clone[0] = `${parts[0]}-${i + 1}`;
            out.push(`a=candidate:${clone.join(' ')}`);
          });
          changed = true;
          continue;
        }
      }
    }

    out.push(line);
  }

  return changed ? out.join(sep) : sdp;
}
