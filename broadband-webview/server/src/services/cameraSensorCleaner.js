const RETENTION_DAYS = 7;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 每小时清理一次

let cleanerInterval = null;

// 清理过期数据
function doClean() {
  const cutoffTime = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  cameraSensorStore.cleanOldData(cutoffTime);
}

// 启动清理守护进程
function startCleaner() {
  // 静默启动，不打印日志
  cleanerInterval = setInterval(doClean, CLEANUP_INTERVAL_MS);
}

// 停止清理守护进程
function stopCleaner() {
  if (cleanerInterval) {
    clearInterval(cleanerInterval);
    cleanerInterval = null;
    console.log('[CameraSensorCleaner] Stopped');
  }
}

// 延迟加载依赖
let cameraSensorStore = null;

function setStore(store) {
  cameraSensorStore = store;
}

module.exports = {
  startCleaner,
  stopCleaner,
  setStore,
  cleanOldData: (cutoffTime) => {
    if (cameraSensorStore) {
      cameraSensorStore.cleanOldData(cutoffTime);
    }
  }
};
