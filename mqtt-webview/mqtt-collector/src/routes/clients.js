import { Router } from 'express';
import {
  getClients,
  getClient,
  getClientStats
} from '../db/clients.js';
import { isMqttConnected } from '../services/mqttClient.js';

const router = Router();

// 获取当前在线客户端列表
router.get('/', (req, res) => {
  try {
    const clients = getClients();
    res.json({
      code: 0,
      data: clients,
      count: clients.length,
      mqttConnected: isMqttConnected()
    });
  } catch (error) {
    console.error('[API] clients error:', error);
    res.status(500).json({
      code: 1,
      error: error.message
    });
  }
});

// 获取指定客户端详情
router.get('/:clientId', (req, res) => {
  try {
    const { clientId } = req.params;
    const client = getClient(decodeURIComponent(clientId));

    if (!client) {
      return res.status(404).json({
        code: 1,
        error: 'Client not found'
      });
    }

    res.json({
      code: 0,
      data: client
    });
  } catch (error) {
    console.error('[API] clients/:clientId error:', error);
    res.status(500).json({
      code: 1,
      error: error.message
    });
  }
});

// 获取客户端统计信息
router.get('/stats/summary', (req, res) => {
  try {
    const stats = getClientStats();
    res.json({
      code: 0,
      data: {
        ...stats,
        mqttConnected: isMqttConnected()
      }
    });
  } catch (error) {
    console.error('[API] clients/stats/summary error:', error);
    res.status(500).json({
      code: 1,
      error: error.message
    });
  }
});

export default router;
