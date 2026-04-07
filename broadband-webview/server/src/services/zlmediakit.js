const axios = require('axios');
const config = require('../config');
const path = require('path');
const fs = require('fs');

const { zlmediakit } = config;

const LOG_DIR = path.join(__dirname, '../../log');
function getLogFileName() {
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.log`;
}
const LOG_FILE = path.join(LOG_DIR, getLogFileName());

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
}

function formatLocalTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function log(msg, type = 'INFO') {
  ensureLogDir();
  const time = formatLocalTime();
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
   * 翻译 ZLMediaKit 错误信息为用户友好的中文
   */
  translateError(msg) {
    if (!msg) return msg;
    const originalMsg = msg;
    msg = msg.toLowerCase();
    // ZLMediaKit 返回的错误（如 test1/2/3: timeout 等），直接翻译为中文
    if (msg.includes('timeout')) {
      return '连接超时，请检查网络是否可达或摄像头是否正常响应';
    }
    // WSAECONNREFUSED -10061: 连接被拒绝（摄像头未开启或地址错误）
    if (msg.includes('-10061') || msg.includes('wsaeconnrefused') || msg.includes('connrefused')) {
      return '连接被拒绝，请检查摄像头是否开启或RTSP地址是否正确';
    }
    // WSAETIMEDOUT -10060: 连接超时（网络不通或摄像头无响应）
    if (msg.includes('-10060') || msg.includes('wsaetimedout') || msg.includes('etimedout')) {
      return '连接超时，请检查网络是否可达或摄像头是否正常响应';
    }
    // 未知系统错误
    if (msg.includes('unknown system error')) {
      return '远端摄像头无响应或RTSP地址错误';
    }
    return originalMsg;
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
        timeout: 5000
      });

      if (response.data && response.data.code !== 0) {
        const rawMsg = response.data.msg || `code=${response.data.code}`;
        const errMsg = this.translateError(rawMsg);
        log(`API错误: ${method} ${apiPath} 返回 ${errMsg} (原始: ${rawMsg})`, 'ERROR');
        throw new Error(`ZLMediaKit API error: ${errMsg}`);
      }

      return response.data;
    } catch (error) {
      const errMsg = error.response
        ? `${error.response.status} - ${JSON.stringify(error.response.data)}`
        : error.message;
      const translatedMsg = this.translateError(errMsg);
      log(`API错误: ${method} ${apiPath} - ${translatedMsg}`, 'ERROR');
      throw new Error(translatedMsg);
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
      enable_mp4: 1,  // 启用 MP4 录制（hook on_record_mp4 会通知）
      enable_rtmp: 1
    });
  }

  /**
   * 关闭流（仅关闭在线流，不删除代理对象）
   */
  async closeStream(streamId) {
    log(`关闭流: streamId=${streamId}`);
    return this.request('post', '/index/api/close_streams', {
      stream: streamId,
      app: config.stream.app,
      vhost: '__defaultVhost__',
      schema: 'rtsp'
    });
  }

  /**
   * 删除拉流代理（彻底删除代理对象，即使流不在线）
   */
  async delStreamProxy(streamId) {
    log(`删除拉流代理: streamId=${streamId}`);
    // key 格式: vhost/app/stream
    const key = `__defaultVhost__/${config.stream.app}/${streamId}`;
    return this.request('post', '/index/api/delStreamProxy', {
      key,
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
