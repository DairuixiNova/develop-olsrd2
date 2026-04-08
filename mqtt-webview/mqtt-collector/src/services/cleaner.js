import { getMsgStats, saveMsgStats, getConnStats, saveConnStats } from '../db/init.js';
import { config } from '../config.js';

let cleanerInterval = null;

export function cleanOldData() {
  const cutoffTime = Date.now() - config.RETENTION_DAYS * 24 * 60 * 60 * 1000;

  // 清理消息统计
  const msgStats = getMsgStats();
  const filteredMsgStats = msgStats.filter(h => h.time >= cutoffTime);

  // 清理连接统计
  const connStats = getConnStats();
  const filteredConnStats = connStats.filter(h => h.time >= cutoffTime);

  // 保存清理后的数据
  saveMsgStats(filteredMsgStats);
  saveConnStats(filteredConnStats);
}

export function startCleaner() {
  // 静默启动，不打印日志
  cleanerInterval = setInterval(cleanOldData, 60 * 60 * 1000);
}

export function stopCleaner() {
  if (cleanerInterval) {
    clearInterval(cleanerInterval);
    cleanerInterval = null;
    console.log('[Cleaner] Stopped');
  }
}
