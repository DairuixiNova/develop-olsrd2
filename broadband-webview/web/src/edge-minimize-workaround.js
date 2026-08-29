// Edge (Windows) 最小化弹回 bug 的运行时修复 —— 与 unified-webview 同款。
// 背景与原理见 unified-webview/src/edge-minimize-workaround.js 头注释
// （vuejs/router#2644：vue-router>=4.6 隐藏时 replaceState 保存滚动 →
//   Edge 把已最小化的窗口恢复；隐藏时全量丢弃 replaceState 已由 harness 验证 0/60）。
if (typeof window !== "undefined" && !window.__DISABLE_EDGE_WORKAROUND) {
  const isEdge = /Edg\//.test(navigator.userAgent);
  if (isEdge) {
    const origReplaceState = history.replaceState.bind(history);
    history.replaceState = function (...args) {
      if (document.visibilityState === "hidden") {
        return; // 丢弃隐藏时的 replaceState，规避 Edge 回归
      }
      return origReplaceState.apply(this, args);
    };
  }
}
