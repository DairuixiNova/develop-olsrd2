// meshClient.js — 宽带链路监测数据客户端
// 双通道：WS 推送（2s，加速）+ REST 轮询（5s，常驻兜底，防 WS 卡死无更新）
// 页面隐藏（visibilitychange）时暂停，恢复后立即刷新

let handlers = [];
let ws = null;
let wsReady = false;
let retryTimer = null;
let wsOpenTimer = null;
let retryDelay = 1000;
let restTimer = null;
let paused = false;
let disposed = false;

function notify(snapshot) {
  for (const h of handlers) {
    try {
      h(snapshot);
    } catch {
      /* ignore handler error */
    }
  }
}

async function fetchStatus() {
  const resp = await fetch("/api/mesh/status");
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const body = await resp.json();
  if (!body?.ok || !body.data) throw new Error("bad status payload");
  return body.data;
}

// REST 轮询常驻兜底（WS 无论是否可用都运行，保证页面持续更新）
function startRestFallback() {
  if (restTimer || paused || disposed) return;
  restTimer = setInterval(async () => {
    try {
      notify(await fetchStatus());
    } catch {
      /* olsrd2/collector 不可用，等待下次重试 */
    }
  }, 5000);
}

function stopRestFallback() {
  if (restTimer) {
    clearInterval(restTimer);
    restTimer = null;
  }
}

function scheduleReconnect() {
  if (paused || disposed) return;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 15000);
}

export function connect() {
  if (paused || disposed) return;
  // REST 兜底始终运行
  startRestFallback();
  if (ws) {
    try {
      ws.close();
    } catch {
      /* noop */
    }
    ws = null;
  }
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  try {
    ws = new WebSocket(`${proto}://${window.location.host}/ws/mesh`);
  } catch {
    scheduleReconnect();
    return;
  }
  wsReady = false;
  // 连接超时保护：5s 未建立连接则关闭重连（防止 WS 卡在 CONNECTING 导致页面无更新）
  clearTimeout(wsOpenTimer);
  wsOpenTimer = setTimeout(() => {
    if (ws && !wsReady) {
      try {
        ws.close();
      } catch {
        /* noop */
      }
    }
  }, 5000);
  ws.onopen = () => {
    wsReady = true;
    retryDelay = 1000;
    clearTimeout(wsOpenTimer);
  };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "snapshot" && msg.data) notify(msg.data);
    } catch {
      /* ignore malformed */
    }
  };
  ws.onclose = () => {
    clearTimeout(wsOpenTimer);
    ws = null;
    wsReady = false;
    scheduleReconnect();
  };
  ws.onerror = () => {
    try {
      ws?.close();
    } catch {
      /* noop */
    }
  };
}

export function pause() {
  paused = true;
  clearTimeout(retryTimer);
  clearTimeout(wsOpenTimer);
  stopRestFallback();
  if (ws) {
    try {
      ws.close();
    } catch {
      /* noop */
    }
    ws = null;
  }
}

export function resume() {
  paused = false;
  // 立即拉一次最新数据，再恢复 WS
  fetchStatus()
    .then(notify)
    .catch(() => {});
  connect();
}

export function onSnapshot(cb) {
  handlers.push(cb);
  return () => {
    handlers = handlers.filter((h) => h !== cb);
  };
}

export function dispose() {
  disposed = true;
  pause();
  handlers = [];
}
