import { Router } from 'express';
import { getMsgStats, getConnStats } from '../db/init.js';

const router = Router();

// 健康检查
router.get('/health', (req, res) => {
  try {
    const msgStats = getMsgStats();
    const connStats = getConnStats();

    res.json({
      code: 0,
      data: {
        status: 'healthy',
        msgStatsCount: msgStats.length,
        connectionStatsCount: connStats.length,
        uptime: process.uptime()
      }
    });
  } catch (error) {
    res.status(500).json({
      code: 1,
      error: error.message
    });
  }
});

router.get('/stats/history', (req, res) => {
  try {
    const { type = 'msg', start, end, limit = 1000 } = req.query;

    let points;
    if (type === 'msg') {
      points = getMsgStats();
    } else if (type === 'connection') {
      points = getConnStats();
    } else {
      return res.status(400).json({
        code: 1,
        error: 'Invalid type. Must be "msg" or "connection"'
      });
    }

    // 过滤时间范围
    let filtered = points;
    if (start) {
      const startTime = parseInt(start, 10);
      filtered = filtered.filter(p => p.time >= startTime);
    }
    if (end) {
      const endTime = parseInt(end, 10);
      filtered = filtered.filter(p => p.time <= endTime);
    }

    // 限制数量
    filtered = filtered.slice(-parseInt(limit, 10));

    res.json({
      code: 0,
      data: {
        type,
        points: filtered,
        start: filtered.length > 0 ? filtered[0].time : null,
        end: filtered.length > 0 ? filtered[filtered.length - 1].time : null,
        count: filtered.length
      }
    });
  } catch (error) {
    console.error('[API] stats/history error:', error);
    res.status(500).json({
      code: 1,
      error: error.message
    });
  }
});

router.get('/stats/latest', (req, res) => {
  try {
    const { type = 'msg' } = req.query;

    let points;
    if (type === 'msg') {
      points = getMsgStats();
    } else if (type === 'connection') {
      points = getConnStats();
    } else {
      return res.status(400).json({
        code: 1,
        error: 'Invalid type. Must be "msg" or "connection"'
      });
    }

    const latest = points.length > 0 ? points[points.length - 1] : null;

    res.json({
      code: 0,
      data: latest
    });
  } catch (error) {
    console.error('[API] stats/latest error:', error);
    res.status(500).json({
      code: 1,
      error: error.message
    });
  }
});

export default router;
