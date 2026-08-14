/**
 * 元数据接口：
 *  - GET  /api/v1/devices       - 上传设备列表（筛选下拉用）
 *  - GET  /api/v1/tags          - 标签列表（含引用计数）
 *  - POST /api/v1/tags          - 新建标签（requireAuth）
 *  - DELETE /api/v1/tags/:id    - 删除标签（requireAuth）
 *  - GET  /api/v1/stats/daily   - 近 N 天每日上传量（趋势图）
 */

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();

/** POST /devices/register - 登记/更新设备名（直播推流前、改名时调用） */
router.post('/devices/register', requireAuth, (req, res) => {
  const deviceId = String(req.body?.deviceId || '').trim().slice(0, 64);
  const deviceName = String(req.body?.deviceName || '').trim().slice(0, 64) || null;
  if (!deviceId) return res.status(400).json({ success: false, error: 'deviceId 不能为空' });
  try {
    db.setDeviceName(deviceId, deviceName, Date.now());
    res.json({ success: true, data: { deviceId, deviceName } });
  } catch (e) {
    console.error('[meta] 设备登记失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /devices */
router.get('/devices', (req, res) => {
  try {
    res.json({ success: true, data: db.listDevices() });
  } catch (e) {
    console.error('[meta] 设备列表查询失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /tags */
router.get('/tags', (req, res) => {
  try {
    res.json({ success: true, data: db.listTags() });
  } catch (e) {
    console.error('[meta] 标签列表查询失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/** POST /tags { name, color? } */
router.post('/tags', requireAuth, (req, res) => {
  try {
    const tag = db.insertTag(req.body?.name, req.body?.color);
    res.json({ success: true, data: tag });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

/** DELETE /tags/:id */
router.delete('/tags/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ success: false, error: '无效的 id' });
  }
  try {
    const row = db.deleteTag(id);
    if (!row) return res.status(404).json({ success: false, error: '标签不存在' });
    res.json({ success: true, data: { id: row.id } });
  } catch (e) {
    console.error('[meta] 删除标签失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

/** GET /stats/daily?days=7 */
router.get('/stats/daily', (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 31);
    res.json({ success: true, data: db.getDailyStats(days) });
  } catch (e) {
    console.error('[meta] 日报统计失败:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
