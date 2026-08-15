const http = require('http');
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
    if (msg.includes('timeout')) {
      return '连接超时，请检查网络是否可达或摄像头是否正常响应';
    }
    if (msg.includes('-10061') || msg.includes('wsaeconnrefused') || msg.includes('connrefused')) {
      return '连接被拒绝，请检查摄像头是否开启或RTSP地址是否正确';
    }
    if (msg.includes('-10060') || msg.includes('wsaetimedout') || msg.includes('etimedout')) {
      return '连接超时，请检查网络是否可达或摄像头是否正常响应';
    }
    if (msg.includes('unknown system error')) {
      return '远端摄像头无响应或RTSP地址错误';
    }
    return originalMsg;
  }

  /**
   * 通用API请求
   */
  async request(method, apiPath, data = null) {
    return new Promise((resolve, reject) => {
      const params = { ...data, secret: this.secret };
      const urlObj = new URL(apiPath, this.baseUrl);

      if (method === 'get') {
        for (const [key, value] of Object.entries(params)) {
          urlObj.searchParams.append(key, String(value));
        }
      }

      const options = {
        hostname: urlObj.hostname,
        port: urlObj.port || 80,
        path: urlObj.pathname + urlObj.search,
        method: method.toUpperCase(),
        timeout: 5000
      };

      let postData = undefined;
      if (method !== 'get') {
        postData = Object.entries(params)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join('&');
        options.headers = {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData)
        };
      }

      const req = http.request(options, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          try {
            const responseData = JSON.parse(body);
            if (responseData.code !== 0) {
              const rawMsg = responseData.msg || `code=${responseData.code}`;
              const errMsg = this.translateError(rawMsg);
              log(`API错误: ${method} ${apiPath} 返回 ${errMsg} (原始: ${rawMsg})`, 'ERROR');
              reject(new Error(`ZLMediaKit API error: ${errMsg}`));
            } else {
              resolve(responseData);
            }
          } catch (e) {
            log(`API响应解析失败: ${body}`, 'ERROR');
            reject(new Error(`API response parse error: ${body}`));
          }
        });
      });

      req.on('error', (e) => {
        reject(e);
      });

      req.on('timeout', () => {
        req.destroy();
        reject(new Error('API request timeout'));
      });

      if (postData) {
        req.write(postData);
      }
      req.end();
    });
  }

  /**
   * 原始响应请求（不解析 JSON）：用于 getSnap 等二进制接口
   * 返回 Node IncomingMessage；调用方负责消费/销毁
   */
  requestRaw(method, apiPath, data = null, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      const params = { ...data, secret: this.secret };
      const urlObj = new URL(apiPath, this.baseUrl);

      if (method === 'get') {
        for (const [key, value] of Object.entries(params)) {
          urlObj.searchParams.append(key, String(value));
        }
      }

      const options = {
        hostname: urlObj.hostname,
        port: urlObj.port || 80,
        path: urlObj.pathname + urlObj.search,
        method: method.toUpperCase(),
        timeout: timeoutMs
      };

      let postData = undefined;
      if (method !== 'get') {
        postData = Object.entries(params)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join('&');
        options.headers = {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData)
        };
      }

      const req = http.request(options, (res) => resolve(res));
      req.on('error', (e) => reject(e));
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('API request timeout'));
      });
      if (postData) req.write(postData);
      req.end();
    });
  }

  /**
   * 原始 JSON 请求：不因 code!==0 抛错（幂等/状态接口需自行判断）
   */
  async requestRawJson(method, apiPath, data = null, timeoutMs = 10000) {
    const res = await this.requestRaw(method, apiPath, data, timeoutMs);
    return new Promise((resolve, reject) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error(`API response parse error: ${body.slice(0, 200)}`));
        }
      });
      res.on('error', reject);
    });
  }

  /** 直播流实时截图（JPEG 二进制，返回原始响应流） */
  getSnap(streamId, { timeoutSec = 8, expireSec = 10 } = {}) {
    return this.requestRaw('get', '/index/api/getSnap', {
      url: `rtmp://127.0.0.1/live/${streamId}`,
      timeout_sec: timeoutSec,
      expire_sec: expireSec
    }, 20000);
  }

  /**
   * 开始 MP4 录制（type=1），返回 ZLM 原始 JSON
   * @param {string} app - 录制 app（决定落盘目录 www/record/<app>/<stream>）。
   *   缺省 'live'（宽带录像管理页用）；现场直播页显式录制传 'dc_record'，
   *   与 ZLM 的全局 MP4 缓存录制（app=live，enable_mp4=1 自动录所有推流）解耦，
   *   否则 isRecording 恒为 true，前端 REC 徽标永远亮着。
   */
  startRecordStream(streamId, app = 'live') {
    return this.requestRawJson('get', '/index/api/startRecord', {
      type: 1,
      vhost: '__defaultVhost__',
      app,
      stream: streamId
    });
  }

  /** 停止录制，返回 ZLM 原始 JSON */
  stopRecordStream(streamId, app = 'live') {
    return this.requestRawJson('get', '/index/api/stopRecord', {
      type: 1,
      vhost: '__defaultVhost__',
      app,
      stream: streamId
    });
  }

  /** 查询录制状态，返回 ZLM 原始 JSON（{code, status}） */
  isRecordStream(streamId, app = 'live') {
    return this.requestRawJson('get', '/index/api/isRecording', {
      type: 1,
      vhost: '__defaultVhost__',
      app,
      stream: streamId
    });
  }

  /** 获取流的历史录制文件列表（getMp4RecordFile），返回 ZLM 原始 JSON
   *  @param {string} streamId
   *  @param {string|null} [period] - 录像日期（如 "2026-08-14"）；不传时 ZLM 仅返回日期目录列表
   *  @param {string} [app] - 录制 app（'live' | 'dc_record'）
   */
  getMp4RecordFiles(streamId, period = null, app = 'live') {
    const params = {
      vhost: '__defaultVhost__',
      app,
      stream: streamId
    };
    if (period) params.period = period;
    return this.requestRawJson('get', '/index/api/getMp4RecordFile', params);
  }

  async getMediaList() {
    return this.request('get', '/index/api/getMediaList');
  }

  /** 列出 rtmp_push 直播流（与 routes/stream.js /live 同一过滤口径），返回 [{streamId, name}] */
  async getPushedStreams() {
    const result = await this.getMediaList();
    const mediaList = (result && result.data) || [];
    const map = new Map();
    for (const media of mediaList) {
      if (media.originTypeStr !== 'rtmp_push') continue;
      const id = media.stream;
      if (!id || map.has(id)) continue;
      map.set(id, { streamId: id, name: id });
    }
    return [...map.values()];
  }

  async getServerInfo() {
    return this.request('get', '/index/api/getServerInfo');
  }

  async openRtpServer(streamId, rtspUrl) {
    return this.request('post', '/index/api/addStreamProxy', {
      vhost: '__defaultVhost__',
      app: config.stream.app,
      stream: streamId,
      url: rtspUrl,
      enable_hls: 1,
      enable_mp4: 1,
      enable_rtmp: 1
    });
  }

  async closeStream(streamId) {
    return this.request('post', '/index/api/close_streams', {
      stream: streamId,
      app: config.stream.app,
      vhost: '__defaultVhost__',
      schema: 'rtsp'
    });
  }

  async delStreamProxy(streamId) {
    const key = `__defaultVhost__/${config.stream.app}/${streamId}`;
    return this.request('post', '/index/api/delStreamProxy', {
      key,
      stream: streamId,
      app: config.stream.app,
      vhost: '__defaultVhost__'
    });
  }

  async getStreamInfo(streamId) {
    return this.request('get', '/index/api/getRtpInfo', { stream: streamId });
  }

  getHlsUrl(streamId) {
    // 相对路径：经前端 Vite 代理（/live → 8082）访问，
    // 避免返回 http://127.0.0.1:8082 导致局域网客户端不可达
    return `/live/${streamId}/hls.m3u8`;
  }

  getRtspUrl(streamId) {
    return `rtsp://${zlmediakit.host}:554/${config.stream.app}/${streamId}`;
  }

  getWebrtcUrl(streamId) {
    return `/index/api/webrtc?app=${config.stream.app}&stream=${streamId}&type=play`;
  }

  getFlvUrl(streamId) {
    return `/live/${streamId}.live.flv`;
  }
}

module.exports = new ZLMediaKitService();
