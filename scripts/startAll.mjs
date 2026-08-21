import { spawn, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const workspaceRoot = path.resolve(currentDir, "..");

// Parse CLI argument for log filter mode
const mode = process.argv[2]?.toLowerCase();
const logFilter = {
  'bb': ['broadband-server', 'unified-web'],
  'nb': ['narrowband-server', 'unified-web'],
  'mqtt': ['nanomq', 'unified-web'],
  'dc': ['dualcom-server', 'unified-web'],
  undefined: ['broadband-server', 'narrowband-server', 'nanomq', 'dualcom-server', 'unified-web']
};
const allowedLogKeys = logFilter[mode] ?? logFilter[undefined];

function resolveExistingPath(candidates) {
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

const broadbandServerCwd = resolveExistingPath([
  path.join(workspaceRoot, "broadband-webview", "server"),
  path.join(workspaceRoot, "datavision-project-clean", "server")
]);

const narrowbandServerCwd = resolveExistingPath([
  path.join(workspaceRoot, "narrowband-webview"),
  path.join(workspaceRoot, "narrow-band webview")
]);

const mqttCollectorCwd = resolveExistingPath([
  path.join(workspaceRoot, "mqtt-webview", "mqtt-collector")
]);

const dualcomWebCwd = resolveExistingPath([
  path.join(workspaceRoot, "dualcom-webview")
]);

const unifiedWebCwd = resolveExistingPath([
  path.join(workspaceRoot, "unified-webview"),
  path.join(workspaceRoot, "unified-web")
]);

// ZLMediaKit 路径
function getZlMediaKitPath() {
  const isWin = process.platform === "win32";

  if (isWin) {
    return resolveExistingPath([
      path.join(workspaceRoot, "broadband-webview", "zlmediakit", "windows", "x64", "MediaServer.exe"),
      path.join(workspaceRoot, "datavision-project-clean", "zlmediakit", "windows", "x64", "MediaServer.exe")
    ]);
  }

  // Linux: 检测架构
  const arch = execSync("uname -m").toString().trim();
  const archMap = {
    "x86_64": "x64",
    "aarch64": "aarch64",
    "armv7l": "arm",
    "armhf": "arm"
  };
  const linuxArch = archMap[arch] || "x64";
  return path.join(workspaceRoot, "broadband-webview", "zlmediakit", "linux", linuxArch, "MediaServer");
}

// ZLMediaKit 配置路径
function getZlMediaKitConfigPath() {
  return path.join(workspaceRoot, "broadband-webview", "zlmediakit", "config", "config.ini");
}

// NanoMQ 路径
function getNanoMQPath() {
  const nanomqBase = path.join(workspaceRoot, "mqtt-webview", "nanomq");

  if (isWin) {
    return {
      bin: path.join(nanomqBase, "windows", "bin", "nanomq.exe"),
      conf: path.join(nanomqBase, "config", "nanomq.conf")
    };
  } else {
    return {
      bin: path.join(nanomqBase, "linux", "bin", "nanomq"),
      conf: path.join(nanomqBase, "config", "nanomq.conf")
    };
  }
}

const isWin = process.platform === "win32";

// ====== 启动前残留进程清理 ======
function cleanupStaleProcesses() {
  if (!isWin) return;

  // 检查关键端口上是否有残留的 LISTENING 进程
  const portsToCheck = [
    { port: 5174, label: 'vite (unified-web)' },
    { port: 5175, label: 'vite (fallback)' },
    { port: 5176, label: 'vite (fallback 2)' },
  ];

  let cleaned = false;
  for (const { port, label } of portsToCheck) {
    try {
      const output = execSync(
        `netstat -ano | findstr ":${port} " | findstr "LISTENING"`,
        { encoding: 'utf8', stdio: 'pipe', windowsHide: true }
      );
      const lines = output.trim().split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        const pid = parts[parts.length - 1];
        if (pid && pid !== '0' && pid !== String(process.pid)) {
          console.log(`[unified] cleaning up stale ${label} (PID ${pid}) on port ${port}...`);
          try {
            execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore', windowsHide: true });
            cleaned = true;
          } catch { /* 进程可能已退出 */ }
        }
      }
    } catch { /* 该端口无残留进程 */ }
  }

  if (cleaned) {
    console.log('[unified] waiting for ports to release...');
    try {
      execSync('timeout /t 2 /nobreak', { stdio: 'ignore', windowsHide: true });
    } catch { /* ignore */ }
  }
}

function cleanViteCache(webviewDir) {
  const cacheDirs = [
    path.join(webviewDir, 'node_modules', '.vite'),
    path.join(webviewDir, 'node_modules', '.vite-temp'),
  ];
  for (const dir of cacheDirs) {
    if (existsSync(dir)) {
      try {
        if (isWin) {
          execSync(`cmd.exe /c rmdir /s /q "${dir}"`, { stdio: 'ignore', windowsHide: true });
        } else {
          rmSync(dir, { recursive: true, force: true });
        }
        console.log(`[unified] cleaned Vite cache: ${path.relative(workspaceRoot, dir)}`);
      } catch { /* ignore */ }
    }
  }
}

const services = [
  {
    key: "broadband-server",
    cwd: broadbandServerCwd,
    script: "start"
  },
  {
    key: "narrowband-server",
    cwd: narrowbandServerCwd,
    script: "dev:integrated"
  },
  {
    key: "nanomq",
    cwd: mqttCollectorCwd,
    script: "start"
  },
  {
    key: "dualcom-server",
    cwd: dualcomWebCwd,
    script: "dev"
  },
  {
    key: "unified-web",
    cwd: unifiedWebCwd,
    script: "dev"
  }
];

let shuttingDown = false;
const children = [];

// 记录 ZLMediaKit / NanoMQ 的进程信息，用于优雅停止（shutdown 时优先直杀/直停，
// 避免 pkill -f 匹配到自身 shell 导致提示丢失、清理中断）
let zlmPid = null;
let nanomqBin = null;
let nanomqConfDir = null;

// 探测 TCP 端口是否已监听（用于确认 ZLMediaKit / NanoMQ 是否真正启动成功）
function waitForPort(port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const tryOnce = () => {
      const sock = net.connect({ host: "127.0.0.1", port }, () => {
        sock.destroy();
        resolve(true);
      });
      sock.on("error", () => {
        sock.destroy();
        if (Date.now() - start < timeoutMs) setTimeout(tryOnce, 200);
        else resolve(false);
      });
    };
    tryOnce();
  });
}

function getLanIps() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const infos of Object.values(interfaces)) {
    if (!infos) continue;
    for (const info of infos) {
      if (info.family === "IPv4" && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return [...new Set(ips)];
}

function formatLine(key, line) {
  return `[${key}] ${line}`;
}

function runNpmScript(cwd, scriptName, key) {
  const isWin = process.platform === "win32";
  const command = isWin ? (process.env.ComSpec || "cmd.exe") : "npm";
  const args = isWin ? ["/c", "npm.cmd", "run", scriptName] : ["run", scriptName];

  const child = spawn(command, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
    shell: false,
    // 独立进程组：shutdown 时可按组级联清理（仅发 SIGTERM 给 npm 会导致其
    // 子进程如 nodemon/tsx 变孤儿残留）
    detached: !isWin
  });

  child.stdout.on("data", (chunk) => {
    if (!allowedLogKeys.includes(key)) return;
    const text = chunk.toString().trim();
    if (text) console.log(formatLine(key, text));
  });

  child.stderr.on("data", (chunk) => {
    if (!allowedLogKeys.includes(key)) return;
    const text = chunk.toString().trim();
    if (text) console.error(formatLine(key, text));
  });

  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.error(formatLine(key, `exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`));
    // R6（设计选择，非缺陷）：任一受管服务异常退出即整体级联停机，防止个别服务
    // 静默半挂造成"看似在线实则残缺"的平台状态。注意 ZLM/NanoMQ 为 detached
    // spawn、不在此保护范围内（两者可独立挂），行为不一致属已知现状。
    // 生产部署若需单服务自愈，请改用进程守护（systemd/pm2 的 Restart=on-failure
    // 等），或在本处改为带退避的 per-service 自动拉起（连续 N 次失败再整体停机）。
    shutdown(1);
  });

  return child;
}

function killChild(child) {
  if (!child || child.killed) return;

  if (process.platform === "win32") {
    try {
      execSync(`taskkill /T /F /PID ${child.pid}`, { stdio: "ignore" });
      return;
    } catch {
      // Fall through to standard kill.
    }
  }

  try {
    // 负 pid = 进程组：级联终止 npm 及其全部子进程（nodemon/tsx/node 等）
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // no-op
    }
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n[unified] stopping all services...");

  // R7：早退兜底——正常路径由启动后 3s 的定时器还原 config.ini；
  // 若在 3s 内收到 Ctrl+C/级联停机，此处按原始字节补还原，避免 git diff
  restoreZlmConfig();

  // Kill ZLMediaKit
  if (isWin) {
    try {
      execSync("taskkill /F /IM MediaServer.exe", { stdio: "ignore" });
      console.log("[zlmediakit] stopped");
    } catch {}
  } else {
    let stopped = false;
    // 优先直发 SIGTERM（优雅退出）；进程已不在则视为已停止
    if (zlmPid) {
      try {
        process.kill(zlmPid, "SIGTERM");
        stopped = true;
      } catch (e) {
        if (e.code === "ESRCH") stopped = true;
      }
    }
    // 兜底：括号技巧避免 pkill -f 匹配到自身 shell（会导致提示丢失、清理中断）
    if (!stopped) {
      try {
        execSync("pkill -f '[M]ediaServer'", { stdio: "ignore" });
        stopped = true;
      } catch {}
    }
    console.log(stopped ? "[zlmediakit] stopped" : "[zlmediakit] 未发现运行中的进程");
  }

  // Kill NanoMQ
  if (isWin) {
    try {
      execSync("taskkill /F /IM nanomq.exe", { stdio: "ignore" });
      console.log("[nanomq] stopped");
    } catch {}
  } else {
    let stopped = false;
    // 优先优雅停止（nanomq stop 读取 pid 文件，需要与启动时相同的 cwd）
    if (nanomqBin && nanomqConfDir) {
      try {
        execSync(`"${nanomqBin}" stop`, { cwd: nanomqConfDir, stdio: "ignore" });
        stopped = true;
      } catch {}
    }
    // 兜底：括号技巧防自杀
    if (!stopped) {
      try {
        execSync("pkill -f 'nano[m]q'", { stdio: "ignore" });
        stopped = true;
      } catch {}
    }
    console.log(stopped ? "[nanomq] stopped" : "[nanomq] 未发现运行中的进程");
  }

  for (const child of children) {
    killChild(child);
  }
  console.log("[unified] all services stopped");
  // 等待 stdout 管道缓冲刷出（tee/重定向场景下 process.exit 会丢失最后几行日志）
  setTimeout(() => process.exit(code), 200);
}

function ensureSslCert() {
  const sslDir = path.join(workspaceRoot, "ssl");
  const certFile = path.join(sslDir, "cert.pem");
  const keyFile = path.join(sslDir, "key.pem");

  if (!existsSync(certFile) || !existsSync(keyFile)) {
    console.log("[ssl] 证书不存在，自动生成...");
    return generateSsl();
  }

  // 检查证书是否过期（提前 7 天续约）
  try {
    const certPem = readFileSync(certFile, "utf8");
    const cert = new X509Certificate(certPem);
    const validTo = new Date(cert.validTo);
    const now = new Date();
    const daysLeft = Math.ceil((validTo - now) / (1000 * 60 * 60 * 24));
    if (daysLeft < 7) {
      console.log(`[ssl] 证书还有 ${daysLeft} 天过期，自动续约...`);
      return generateSsl();
    }

    // 检查证书 SAN 是否覆盖当前所有局域网 IP（换网络导致 IP 变化时浏览器会告警）
    const missingIps = getLanIps().filter(
      (ip) => !(cert.subjectAltName || "").includes(`IP Address:${ip}`)
    );
    if (missingIps.length > 0) {
      console.log(`[ssl] 证书缺少局域网 IP ${missingIps.join(", ")}，重新签发...`);
      return generateSsl();
    }

    console.log(`[ssl] 证书有效，${daysLeft} 天后过期`);
  } catch {
    // 证书读取异常，也在 generate-ssl 中处理
  }
}

function generateSsl() {
  const genScript = path.join(currentDir, "generate-ssl.mjs");
  try {
    execSync(`node "${genScript}"`, { cwd: workspaceRoot, stdio: "inherit" });
  } catch {
    console.error("[ssl] 证书生成失败，请手动运行 npm run ssl 检查原因");
  }
}

// ---------- externIP 注入的字节级还原（R7 修复） ----------
// 修复前：每次启动改写 config.ini，3s 后写回字符串；若启动期间退出（Ctrl+C、
// 服务目录缺失级联停机等）恢复步骤被跳过，config.ini 残留注入值产生 git diff。
// 修复：仅内容实际变化时才写；原始内容以 Buffer 保存按字节还原；退出兜底恢复。
let zlmConfigOrigBuf = null;   // config.ini 原始字节（Buffer）
let zlmConfigPath = null;
let zlmConfigRestored = true;  // 无待恢复内容时为 true

function restoreZlmConfig() {
  if (zlmConfigRestored) return;
  try {
    writeFileSync(zlmConfigPath, zlmConfigOrigBuf);
    zlmConfigRestored = true;
    console.log('[zlmediakit] config restored');
  } catch (e) {
    console.error(`[zlmediakit] config restore failed: ${e.message}`);
  }
}

function printBanner() {
  const lanIps = getLanIps();
  console.log("[unified] unified visualization platform startup");
  console.log("[unified] expected endpoints:");
  console.log("[unified] zlmediakit       : http://127.0.0.1:8082 (media server)");
  console.log("[unified] broadband api    : http://127.0.0.1:8080/api/health");
  console.log("[unified] narrowband api    : http://127.0.0.1:8081/health");
  console.log("[unified] nanomq http api   : http://127.0.0.1:8085/api/v4");
  console.log("[unified] nanomq mqtt/ws   : ws://127.0.0.1:8083/mqtt");
  console.log("[unified] mqtt-collector  : http://127.0.0.1:8090");
  console.log("[unified] dualcom images  : http://127.0.0.1:8091/api/v1/images");
  console.log("[unified] dualcom videos  : http://127.0.0.1:8092/api/v1/videos");
  console.log("[unified] unified frontend : https://127.0.0.1:5174/");
  console.log("[unified]   └── mqtt      : https://127.0.0.1:5174/mqtt");
  console.log("[unified]   └── dualcom   : https://127.0.0.1:5174/dualcom");
  console.log("[unified] CA setup page   : http://127.0.0.1:5199/ (for HTTPS cert install)");
  if (lanIps.length > 0) {
    for (const ip of lanIps) {
      console.log(`[unified] lan frontend    : https://${ip}:5174/`);
    }
  }
  console.log("[unified] press Ctrl+C to stop all services");
  if (mode) {
    console.log(`[unified] log filter mode: ${mode} (showing: ${allowedLogKeys.join(', ')})`);
  }
  console.log();
}

function startZLMediaKit() {
  const zlmPath = getZlMediaKitPath();
  const zlmConfig = getZlMediaKitConfigPath();

  // 动态注入所有 LAN IP 到 externIP，确保各子网设备都能连上 WebRTC
  const allIps = ['127.0.0.1', ...getLanIps()];
  if (existsSync(zlmConfig)) {
    const origBuf = readFileSync(zlmConfig);   // Buffer：保留原始字节（含末尾空行等）
    const origStr = origBuf.toString('utf8');
    const updated = origStr.replace(
      /^externIP=.*$/m,
      `externIP=${allIps.join(',')}`
    );
    if (updated !== origStr) {
      zlmConfigOrigBuf = origBuf;
      zlmConfigPath = zlmConfig;
      zlmConfigRestored = false;
      writeFileSync(zlmConfig, updated, 'utf8');
      console.log(`[zlmediakit] externIP = ${allIps.join(',')}（3s 后按原始字节还原）`);
    } else {
      console.log(`[zlmediakit] externIP 已含全部 LAN IP，无需改动 config.ini`);
    }
  }

  if (!existsSync(zlmPath)) {
    console.error(`[zlmediakit] MediaServer not found at: ${zlmPath}`);
    return null;
  }

  if (!existsSync(zlmConfig)) {
    console.error(`[zlmediakit] MediaServer config not found at: ${zlmConfig}`);
    return null;
  }

  console.log(`[zlmediakit] Starting ZLMediaKit from: ${zlmPath}`);
  console.log(`[zlmediakit] Using config: ${zlmConfig}`);

  if (isWin) {
    // Windows: Spawn directly with windowsHide (no VBS needed)
    const child = spawn(zlmPath, ["-c", zlmConfig], {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    zlmPid = child.pid;
    child.unref();
    console.log("[zlmediakit] MediaServer started");
  } else {
    // Linux: Direct spawn detached with config
    const child = spawn(zlmPath, ["-c", zlmConfig], {
      detached: true,
      stdio: "ignore",
      shell: false
    });
    zlmPid = child.pid;
    child.unref();
    console.log("[zlmediakit] MediaServer started");
  }

  // 探测 8082 确认启动成功（ZLM 日志被丢弃，用户需要明确的启动反馈）
  waitForPort(8082, 5000).then((ok) => {
    console.log(ok
      ? "[zlmediakit] ✓ 已确认监听 :8082 (http/rtsp/rtmp)"
      : "[zlmediakit] ✗ 警告：:8082 无响应，MediaServer 可能未正常启动");
  });

  // 3 秒后恢复原始配置，ZLMediaKit 已读取并缓存了 externIP（字节级还原）
  if (!zlmConfigRestored) {
    setTimeout(restoreZlmConfig, 3000);
  }

  return { pid: 0 }; // dummy for children array
}

function startNanoMQ() {
  const { bin, conf } = getNanoMQPath();

  if (!existsSync(bin)) {
    console.error(`[nanomq] nanomq not found at: ${bin}`);
    console.error(`[nanomq] Please run the install script first:`);
    console.error(`[nanomq]   cd ${path.join(workspaceRoot, "scripts")}`);
    console.error(`[nanomq]   bash install_nanomq_linux.sh`);
    return null;
  }

  const nanomqHome = path.dirname(conf); // nanomq config directory == nanomq home
  nanomqBin = bin;
  nanomqConfDir = nanomqHome;

  console.log(`[nanomq] Starting NanoMQ from: ${bin}`);
  console.log(`[nanomq] Using config: ${conf}`);
  console.log(`[nanomq] Working directory: ${nanomqHome}`);

  // Ensure logs directory exists (NanoMQ requires it)
  const logsDir = path.join(nanomqHome, "logs");
  if (!existsSync(logsDir)) {
    mkdirSync(logsDir, { recursive: true });
  }

  if (isWin) {
    // Windows: Spawn nanomq directly, detached
    const child = spawn(bin, ["start", "--conf", conf], {
      detached: true,
      stdio: "ignore",
      shell: false,
      cwd: nanomqHome
    });
    child.unref();
  } else {
    // Linux: Use nohup to run in background
    const child = spawn("nohup", [bin, "start", "--conf", conf], {
      detached: true,
      stdio: "ignore",
      shell: false,
      cwd: path.dirname(conf)
    });
    child.unref();
  }

  // 探测 1883 确认 NanoMQ 启动成功（daemon 化后日志不可见，需要明确的启动反馈）
  waitForPort(1883, 5000).then((ok) => {
    console.log(ok
      ? "[nanomq] ✓ 已确认监听 :1883 (mqtt) / :8083 (ws) / :8085 (http api)"
      : "[nanomq] ✗ 警告：:1883 无响应，NanoMQ 可能未正常启动");
  });

  return { pid: 0 }; // dummy for children array
}

// Start CA distribution service (HTTP port 5199)
function startCAService() {
  const caScript = path.join(currentDir, "serve-ca.mjs");
  if (!existsSync(caScript)) {
    console.log("[ca-service] CA distribution script not found, skipping");
    return null;
  }
  const child = spawn("node", [caScript], {
    cwd: workspaceRoot,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false
  });
  child.stdout.on("data", (chunk) => {
    const text = chunk.toString().trim();
    if (text) console.log(text);
  });
  child.stderr.on("data", (chunk) => {
    const text = chunk.toString().trim();
    if (text) console.error(text);
  });
  child.on("exit", (code) => {
    if (code !== 0 && !shuttingDown) {
      console.error(`[ca-service] exited unexpectedly (code=${code})`);
    }
  });
  return child;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

ensureSslCert();
printBanner();

// 清理上次异常退出残留的进程和端口占用
cleanupStaleProcesses();

// Start ZLMediaKit first
const zlmChild = startZLMediaKit();
if (zlmChild) children.push(zlmChild);

// Start NanoMQ
const nanomqChild = startNanoMQ();
if (nanomqChild) children.push(nanomqChild);

// Wait for services to start before launching other services
await new Promise(resolve => setTimeout(resolve, 3000));

for (const service of services) {
  if (!existsSync(service.cwd)) {
    console.error(formatLine(service.key, `service directory not found: ${service.cwd}`));
    shutdown(1);
    break;
  }

  // unified-web 启动前清理 Vite 缓存，避免上次崩溃残留的缓存导致原生模块异常
  if (service.key === 'unified-web') {
    cleanViteCache(service.cwd);
  }

  console.log(formatLine(service.key, `starting npm run ${service.script} in ${service.cwd}`));
  const child = runNpmScript(service.cwd, service.script, service.key);
  children.push(child);
}

// Start CA distribution service for HTTPS cert setup on other devices
const caChild = startCAService();
if (caChild) children.push(caChild);
