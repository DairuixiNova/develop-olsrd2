const express = require('express');
const router = express.Router();
const { getAllSensors, getStats, getDeviceConfig } = require('../services/cameraSensorStore');
const { isMqttConnected, publishControl } = require('../services/cameraSensorMqtt');
const cameraSensorStream = require('../services/cameraSensorStream');
const zlmediakit = require('../services/zlmediakit');

/**
 * GET /api/camera-sensor/list - 获取所有设备列表
 */
router.get('/list', async (req, res) => {
  try {
    const sensors = getAllSensors();

    // 获取所有 MQTT 自动创建的流状态
    const streamStatuses = await cameraSensorStream.getAllStreamStatuses();

    // 关联 camera sensor 和 RTSP 流状态
    const sensorsWithStreamStatus = sensors.map(sensor => {
      const streamInfo = streamStatuses[sensor.ip] || {};
      // streamOnline: 流存在且在 ZLMediaKit 中在线
      // hasStream: 是否已创建流配置
      const streamOnline = !!streamInfo.online;
      const hasStream = !!streamInfo.exists;
      const streamId = streamInfo.streamId || null;
      const streamName = streamInfo.streamName || null;

      return {
        ...sensor,
        streamOnline,
        hasStream,
        streamId,
        streamName
      };
    });

    res.json({
      success: true,
      data: sensorsWithStreamStatus,
      count: sensors.length,
      mqttConnected: isMqttConnected()
    });
  } catch (error) {
    console.error('Error getting camera sensors:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/camera-sensor/stats - 获取统计信息
 */
router.get('/stats', (req, res) => {
  try {
    const stats = getStats();
    stats.mqttConnected = isMqttConnected();
    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    console.error('Error getting camera sensor stats:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/camera-sensor/control - 发送控制命令
 * Body: { zone, device_id?, cmd, params? }
 */
router.post('/control', (req, res) => {
  try {
    const { zone, device_id, cmd, params } = req.body;

    if (!zone || !cmd) {
      return res.status(400).json({
        success: false,
        error: 'zone and cmd are required'
      });
    }

    // 验证命令类型
    const validCommands = ['status', 'start', 'stop', 'restart', 'reconfig'];
    if (!validCommands.includes(cmd)) {
      return res.status(400).json({
        success: false,
        error: `Invalid command. Must be one of: ${validCommands.join(', ')}`
      });
    }

    // 检查 MQTT 连接
    if (!isMqttConnected()) {
      return res.status(503).json({
        success: false,
        error: 'MQTT not connected'
      });
    }

    // 发送控制命令
    const success = publishControl(zone, device_id, cmd, params);

    if (success) {
      res.json({
        success: true,
        message: `Command ${cmd} sent successfully`
      });
    } else {
      res.status(500).json({
        success: false,
        error: 'Failed to send command'
      });
    }
  } catch (error) {
    console.error('Error sending control command:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/camera-sensor/config/:device_id - 获取设备配置
 */
router.get('/config/:device_id', (req, res) => {
  try {
    const { device_id } = req.params;
    const config = getDeviceConfig(device_id);

    if (config) {
      res.json({
        success: true,
        data: config
      });
    } else {
      res.json({
        success: true,
        data: null,
        message: 'No config cached for this device'
      });
    }
  } catch (error) {
    console.error('Error getting device config:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/camera-sensor/rtsp-status - 获取 RTSP 服务状态
 */
router.get('/rtsp-status', async (req, res) => {
  try {
    const result = await zlmediakit.getServerInfo();
    res.json({
      success: true,
      data: {
        online: true,
        info: result
      }
    });
  } catch (error) {
    res.json({
      success: true,
      data: {
        online: false,
        error: error.message
      }
    });
  }
});

module.exports = router;
