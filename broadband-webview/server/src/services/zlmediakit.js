const axios = require('axios');
const config = require('../config');
const path = require('path');
const fs = require('fs');

const { zlmediakit } = config;

const LOG_DIR = path.join(__dirname, '../../log');
const LOG_FILE = path.join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.log`);

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}

function log(msg, type = 'INFO') {
  ensureLogDir();
  const time = new Date().toISOString();
  const line = `[${time}] [${type}] [ZLMediaKit] ${msg}`;
  fs.appendFileSync(LOG_FILE, line + '\n');
}

/**
 * ZLMediaKit API 封装
 */
class ZLMediaKitService {
  constructor() {
    this.baseUrl = `http://${zlmediakit.host}:${zlmediakit.port}`;
    this.secret = zlmediakit.secret;
    log(`初始化，连接 ${this.baseUrl}`);
  }

  /**
   * 通用API请求
   */
  async request(method, apiPath, data = null) {
    try {
      const params = { ...data, secret: this.secret };
      const url = `${this.baseUrl}${apiPath}`;

      log(`API请求: ${method} ${apiPath}`);

      const response = await axios({
        method,
        url,
        params: method === 'get' ? params : undefined,
        data: method !== 'get' ? params : undefined,
        timeout: 10000
      });

      if (response.data && response.data.code !== 0) {
        const errMsg = response.data.msg || `code=${response.data.code}`;
        log(`API错误: ${method} ${apiPath} 返回 ${errMsg}`, 'ERROR');
        throw new Error(`ZLMediaKit API error: ${errMsg}`);
      }

      return response.data;
    } catch (error) {
      const errMsg = error.response
        ? `${error.response.status} - ${JSON.stringify(error.response.data)}`
        : error.message;
      log(`API错误: ${method} ${apiPath} - ${errMsg}`, 'ERROR');
      throw error;
    }
  }

  /**
   * 获取流列表
   */
  async getMediaList() {
    return this.request('get', '/index/api/getMediaList');
  }

  /**
   * 获取服务器信息
   */
  async getServerInfo() {
    return this.request('get', '/index/api/getServerInfo');
  }

  /**
   * 启动拉流（使用 addStreamProxy）
   */
  async openRtpServer(streamId, rtspUrl) {
    log(`启动拉流: streamId=${streamId}, url=${rtspUrl}`);
    return this.request('post', '/index/api/addStreamProxy', {
      vhost: '__defaultVhost__',
      app: config.stream.app,
      stream: streamId,
      url: rtspUrl,
      enable_hls: 1,
      enable_mp4: 0,
      enable_rtmp: 1
    });
  }

  /**
   * 关闭流
   */
  async closeStream(streamId) {
    log(`关闭流: streamId=${streamId}`);
    return this.request('post', '/index/api/close_streams', {
      stream: streamId,
      app: config.stream.app,
      vhost: '__defaultVhost__'
    });
  }

  /**
   * 获取单个流信息
   */
  async getStreamInfo(streamId) {
    return this.request('get', '/index/api/getRtpInfo', { stream: streamId });
  }

  /**
   * 生成HLS播放URL
   */
  getHlsUrl(streamId) {
    return `${this.baseUrl}/live/${streamId}/hls.m3u8`;
  }

  /**
   * 生成RTSP播放URL
   */
  getRtspUrl(streamId) {
    return `rtsp://${zlmediakit.host}:554/${config.stream.app}/${streamId}`;
  }

  /**
   * 生成WebRTC播放URL
   */
  getWebrtcUrl(streamId) {
    return `${this.baseUrl}/webrtc/live/${streamId}`;
  }

  /**
   * 生成HTTP-FLV播放URL
   */
  getFlvUrl(streamId) {
    return `/live/${streamId}.live.flv`;
  }
}

module.exports = new ZLMediaKitService();
