const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ZLM_PATH = path.join(__dirname, 'zlmediakit', 'windows', 'Release', 'MediaServer.exe');
const LOG_DIR = path.join(__dirname, 'log');

let zlmProcess = null;
let serverProcess = null;
let webProcess = null;

// 确保 log 目录存在
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

// 日志时间（UTC+8）
function getUtc8Time() {
  const now = new Date();
  const utc8 = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return utc8.toISOString().slice(0, 19).replace('T', ' ');
}

function log(msg, type) {
  if (type === undefined) type = 'INFO';
  const line = '[' + getUtc8Time() + '] [' + type + '] ' + msg;
  // 每次写日志前检查日期是否变化
  const currentDate = new Date().toISOString().slice(0, 10);
  const currentLogFile = path.join(LOG_DIR, currentDate + '.log');
  fs.appendFileSync(currentLogFile, line + '\n');
  console.log(line);
}

// 清理端口上的进程
function killPort(port) {
  try {
    const output = execSync('netstat -ano | findstr :' + port + ' | findstr LISTENING', { encoding: 'utf-8' });
    const lines = output.trim().split('\n');
    for (var i = 0; i < lines.length; i++) {
      var parts = lines[i].trim().split(/\s+/);
      var pid = parts[parts.length - 1];
      if (pid && pid !== '0' && pid !== '4') {
        try {
          execSync('taskkill /F /PID ' + pid, { stdio: 'ignore' });
        } catch (e) {
          log(`   关闭端口 ${port} 进程失败: ${e.message}`, 'WARN');
        }
      }
    }
  } catch (e) {
    // 端口未被占用是正常的
  }
}

function cleanupPorts() {
  log('检查并清理占用端口...');
  killPort(8080);
  killPort(5173);
  killPort(80);
  killPort(554);
  killPort(3000);
}

// 启动 ZLMediaKit（静默模式，使用 PowerShell 隐藏窗口）
function startZLMediaKit() {
  log('[1/3] 启动 ZLMediaKit...');
  try {
    // 使用 PowerShell 启动进程，窗口隐藏
    const ps = spawn('powershell.exe', [
      '-NoProfile',
      '-Command',
      'Start-Process -FilePath "' + ZLM_PATH + '" -WindowStyle Hidden'
    ], {
      detached: true,
      stdio: 'ignore',
      shell: true
    });
    ps.unref();
    log('   ZLMediaKit 已启动（静默模式）');
  } catch (e) {
    log('   ZLMediaKit 启动失败: ' + e.message, 'ERROR');
  }
}

// 启动后端
function startServer() {
  log('[2/3] 启动后端服务...');
  try {
    serverProcess = spawn(
      process.env.ComSpec || 'cmd.exe',
      ['/c', 'npm.cmd', 'run', 'dev'],
      {
        cwd: path.join(__dirname, 'server'),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: true
      }
    );

    serverProcess.stdout.on('data', function(data) {
      var text = data.toString().trim();
      if (text) log('   [server] ' + text, 'OUTPUT');
    });
    serverProcess.stderr.on('data', function(data) {
      var text = data.toString().trim();
      if (text) log('   [server] ' + text, 'OUTPUT');
    });
    serverProcess.on('error', function(e) {
      log('后端启动失败: ' + e.message, 'ERROR');
    });
  } catch (e) {
    log('   后端启动命令执行失败: ' + e.message, 'ERROR');
  }
}

// 启动前端
function startWeb() {
  log('[3/3] 启动前端服务...');
  try {
    webProcess = spawn(
      process.env.ComSpec || 'cmd.exe',
      ['/c', 'npm.cmd', 'run', 'dev'],
      {
        cwd: path.join(__dirname, 'web'),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: true
      }
    );

    webProcess.stdout.on('data', function(data) {
      var text = data.toString().trim();
      if (text) log('   [web] ' + text, 'OUTPUT');
    });
    webProcess.stderr.on('data', function(data) {
      var text = data.toString().trim();
      if (text) log('   [web] ' + text, 'OUTPUT');
    });
    webProcess.on('error', function(e) {
      log('前端启动失败: ' + e.message, 'ERROR');
    });
  } catch (e) {
    log('   前端启动命令执行失败: ' + e.message, 'ERROR');
  }
}

// 终止所有进程
function killAll() {
  log('正在关闭所有服务...', 'WARN');

  // 关闭后端和前端
  [serverProcess, webProcess].forEach(function(p) {
    if (p && !p.killed) {
      try {
        execSync('taskkill /F /PID ' + p.pid, { stdio: 'ignore' });
      } catch (e) {}
    }
  });

  // 关闭 ZLMediaKit
  try {
    execSync('taskkill /F /IM MediaServer.exe', { stdio: 'ignore' });
  } catch (e) {}

  // 清理端口
  [8080, 5173, 80, 554, 3000].forEach(killPort);

  log('所有服务已关闭', 'WARN');
  process.exit(0);
}

// 注册退出处理
process.on('SIGINT', killAll);
process.on('SIGTERM', killAll);
process.on('exit', function() {
  log('进程退出', 'INFO');
});

// 启动
log('==========================================');
log('   DataVision 视频流监控平台启动中...');
log('==========================================');

cleanupPorts();

setTimeout(function() {
  startZLMediaKit();
  setTimeout(function() {
    startServer();
    setTimeout(function() {
      startWeb();
      log('');
      log('==========================================');
      log('   启动完成!');
      log('   前端界面: http://localhost:5173');
      log('   后端API:  http://localhost:8080');
      log('   日志文件: ' + logFile);
      log('==========================================');
      log('');
      log('按 Ctrl+C 可安全退出所有服务');
    }, 3000);
  }, 2000);
}, 1000);
