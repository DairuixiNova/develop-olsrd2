// edge-minimize-workaround.js — Edge (Windows) 最小化弹回 bug 的运行时修复
//
// 背景（2026-08-28 定位，详见 scripts/test/repro-minimize/ANALYSIS-REPORT.md）：
//   vue-router >= 4.6（本项目 5.2.0）在 visibilitychange(hidden) 时调用
//   `history.replaceState({...history.state, scroll}, '')` 保存滚动位置
//   （dist 内 beforeUnloadListener，注意该调用只有 2 个参数，url 为 undefined）。
//   Edge (Windows, 149+，151 复现) 对「隐藏/最小化状态下执行 replaceState」存在回归：
//   会把已最小化的窗口自动恢复（任务栏闪烁 + 窗口弹回，页面自身零活动）。
//   Chrome 无此问题。社区证据：vuejs/router#2644（Edge 145+ / Win11，4.5.1 正常）；
//   本仓库 harness 已用最小静态页 100% 复现（隐藏时 replaceState → 第 3 次最小化起
//   每轮弹回；零 history 调用 → 0% 弹回）；生产壳 A/B：拦截版 0/60 vs 原样 20/60。
//
// 修复：隐藏状态下丢弃一切 history.replaceState 调用（kuzzh 方案，vuejs/router#2644，
// harness 验证 0/60）。本应用没有任何「隐藏时需要 replaceState 更新 URL」的场景
// （grep 确认除 vue-router 外无 history API 调用），因此全量拦截安全；
// vue-router 正常导航用 pushState，不受影响。
// 仅损失「切走标签后回来恢复滚动位置」这一增强特性（本项目页面不滚动，无感）。
// 若未来 Edge 修复该 bug，本模块可整体删除。
//
// 测试钩子：window.__DISABLE_EDGE_WORKAROUND === true 时不安装补丁
// （供 harness 做 A/B 对照：evaluateOnNewDocument 注入该标志即可）。

if (typeof window !== "undefined" && !window.__DISABLE_EDGE_WORKAROUND) {
  const isEdge = /Edg\//.test(navigator.userAgent);
  if (isEdge) {
    const origReplaceState = history.replaceState.bind(history);
    history.replaceState = function (...args) {
      // vue-router >= 4.6 隐藏时保存滚动 → replaceState(state, '')
      // Edge (Windows) 回归：隐藏窗口内 replaceState → 窗口被自动恢复。丢弃之。
      if (document.visibilityState === "hidden") {
        return;
      }
      return origReplaceState.apply(this, args);
    };
  }
}
