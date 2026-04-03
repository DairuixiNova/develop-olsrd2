const express = require('express');
const router = express.Router();
const zlmediaKit = require('../services/zlmediakit');

/**
 * GET /api/server/info - 获取服务器信息
 */
router.get('/info', async (req, res) => {
  try {
    const info = await zlmediaKit.getServerInfo();
    res.json({ success: true, data: info });
  } catch (error) {
    console.error('Error getting server info:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/server/streams - 获取当前在线流
 */
router.get('/streams', async (req, res) => {
  try {
    const result = await zlmediaKit.getMediaList();
    res.json({ success: true, data: result.data || [] });
  } catch (error) {
    console.error('Error getting streams:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/server/stats - 获取统计信息
 */
router.get('/stats', async (req, res) => {
  try {
    const result = await zlmediaKit.getMediaList();
    const streams = result.data || [];

    res.json({
      success: true,
      data: {
        totalStreams: streams.length,
        totalReaders: streams.reduce((sum, s) => sum + (s.readerCount || 0), 0),
        streams: streams.map(s => ({
          id: s.stream,
          hasVideo: s.hasVideo,
          hasAudio: s.hasAudio,
          readerCount: s.readerCount
        }))
      }
    });
  } catch (error) {
    console.error('Error getting stats:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
