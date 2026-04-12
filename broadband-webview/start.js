const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const LOG_DIR = path.join(__dirname, 'log');

let zlmProcess = null;
let serverProcess = null;
let webProcess = null;

// 跨平台检测
const isWin = process.platform === 'win32';

// 获取 ZLMediaKit 路径
function getZlMediaKitPath() {
  if (isWin) {
    return path.join(__dirname, 'zlmediakit', 'windows', 'x64', 'MediaServer.exe');
  }

  // Linux: 检测架构
  const arch = execSync('uname -m').toString().trim();
  const archMap = {
    'x86_64': 'x64',
    'aarch64': 'arm64',
    'armv7l': 'arm',
    'armhf': 'arm'
  };
  const linuxArch = archMap[arch] || 'x64';
  return path.join(__dirname, 'zlmediakit', 'linux', linuxArch, 'MediaServer');
}

// 获取 ZLMediaKit 配置路径
function getZlMediaKitConfigPath() {
  return path.join(__dirname, 'zlmediakit', 'config', 'config.ini');
}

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
  if (isWin) {
    // Windows: netstat + taskkill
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
            log('   关闭端口 ' + port + ' 进程失败: ' + e.message, 'WARN');
          }
        }
      }
    } catch (e) {
      // 端口未被占用是正常的
    }
  } else {
    // Linux/macOS: lsof + kill
    try {
      const pid = execSync('lsof -ti:' + port).toString().trim();
      if (pid) {
        try {
          process.kill(parseInt(pid), 'SIGTERM');
          log('   端口 ' + port + ' 进程已关闭 (PID: ' + pid + ')', 'INFO');
        } catch (e) {
          log('   关闭端口 ' + port + ' 进程失败: ' + e.message, 'WARN');
        }
      }
    } catch (e) {
      // 端口未被占用是正常的
    }
  }
}

function cleanupPorts() {
  log('检查并清理占用端口...');
  killPort(8080);
  killPort(5173);
  killPort(80);
  killPort(8554);
  killPort(3000);
}

// 启动 ZLMediaKit
function startZLMediaKit() {
  const zlmPath = getZlMediaKitPath();
  const zlmConfig = getZlMediaKitConfigPath();

  log('[1/3] 启动 ZLMediaKit...');

  if (!fs.existsSync(zlmPath)) {
    log('   ZLMediaKit 不存在: ' + zlmPath, 'ERROR');
    return;
  }

  if (!fs.existsSync(zlmConfig)) {
    log('   ZLMediaKit 配置不存在: ' + zlmConfig, 'ERROR');
    return;
  }

  try {
    if (isWin) {
      // Windows: PowerShell 隐藏窗口启动，指定配置文件
      // 使用模板字符串作为单一命令参数，shell: false 避免 DEP0190 警告
      const psCommand = `Start-Process -FilePath "${zlmPath}" -ArgumentList "-c","${zlmConfig}" -WindowStyle Hidden`;
      spawn('powershell.exe', ['-NoProfile', '-Command', psCommand], {
        detached: true,
        stdio: 'ignore'
      }).unref();
    } else {
      // Linux: 直接后台启动，指定配置文件
      const proc = spawn(zlmPath, ['-c', zlmConfig], {
        detached: true,
        stdio: 'ignore',
        shell: false
      });
      proc.unref();
    }
    log('   ZLMediaKit 已启动');
  } catch (e) {
    log('   ZLMediaKit 启动失败: ' + e.message, 'ERROR');
  }
}

// 启动后端
function startServer() {
  log('[2/3] 启动后端服务...');
  try {
    if (isWin) {
      // 直接调用 npm.cmd，shell: false 避免 DEP0190 警告
      serverProcess = spawn('npm.cmd', ['run', 'dev'], {
        cwd: path.join(__dirname, 'server'),
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } else {
      serverProcess = spawn(
        'npm',
        ['run', 'dev'],
        {
          cwd: path.join(__dirname, 'server'),
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false
        }
      );
    }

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
    if (isWin) {
      // 直接调用 npm.cmd，shell: false 避免 DEP0190 警告
      webProcess = spawn('npm.cmd', ['run', 'dev'], {
        cwd: path.join(__dirname, 'web'),
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } else {
      webProcess = spawn(
        'npm',
        ['run', 'dev'],
        {
          cwd: path.join(__dirname, 'web'),
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false
        }
      );
    }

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
        if (isWin) {
          execSync('taskkill /F /PID ' + p.pid, { stdio: 'ignore' });
        } else {
          p.kill('SIGTERM');
        }
      } catch (e) {}
    }
  });

  // 关闭 ZLMediaKit
  try {
    if (isWin) {
      execSync('taskkill /F /IM MediaServer.exe', { stdio: 'ignore' });
    } else {
      execSync('pkill -f MediaServer', { stdio: 'ignore' });
    }
  } catch (e) {}

  // 清理端口
  [8080, 5173, 80, 8554, 3000].forEach(killPort);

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
      log('   ZLMediaKit: http://localhost:8082');
      log('==========================================');
      log('');
      log('按 Ctrl+C 可安全退出所有服务');
    }, 3000);
  }, 2000);
}, 1000);
