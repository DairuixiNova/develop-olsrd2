import { spawn, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import os from "node:os";
import path from "node:path";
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
  undefined: ['broadband-server', 'narrowband-server', 'nanomq', 'unified-web']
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
    key: "unified-web",
    cwd: unifiedWebCwd,
    script: "dev"
  }
];

let shuttingDown = false;
const children = [];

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
    shell: false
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
    child.kill("SIGTERM");
  } catch {
    // no-op
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n[unified] stopping all services...");

  // Kill ZLMediaKit
  if (isWin) {
    try {
      execSync("taskkill /F /IM MediaServer.exe", { stdio: "ignore" });
      console.log("[zlmediakit] stopped");
    } catch {}
  } else {
    try {
      execSync("pkill -f MediaServer", { stdio: "ignore" });
      console.log("[zlmediakit] stopped");
    } catch {}
  }

  // Kill NanoMQ
  if (isWin) {
    try {
      execSync("taskkill /F /IM nanomq.exe", { stdio: "ignore" });
      console.log("[nanomq] stopped");
    } catch {}
  } else {
    try {
      execSync("pkill -f nanomq", { stdio: "ignore" });
      console.log("[nanomq] stopped");
    } catch {}
  }

  for (const child of children) {
    killChild(child);
  }
  process.exit(code);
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
  console.log("[unified] unified frontend : https://127.0.0.1:5174/");
  console.log("[unified]   └── mqtt      : https://127.0.0.1:5174/mqtt");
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
  let origConfig = null;
  if (existsSync(zlmConfig)) {
    origConfig = readFileSync(zlmConfig, 'utf8');
    const updated = origConfig.replace(
      /^externIP=.*$/m,
      `externIP=${allIps.join(',')}`
    );
    writeFileSync(zlmConfig, updated, 'utf8');
    console.log(`[zlmediakit] externIP = ${allIps.join(',')}`);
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
    child.unref();
    console.log("[zlmediakit] MediaServer started");
  } else {
    // Linux: Direct spawn detached with config
    const child = spawn(zlmPath, ["-c", zlmConfig], {
      detached: true,
      stdio: "ignore",
      shell: false
    });
    child.unref();
    console.log("[zlmediakit] MediaServer started");
  }

  // 3 秒后恢复原始配置，ZLMediaKit 已读取并缓存了 externIP
  if (origConfig) {
    setTimeout(() => {
      writeFileSync(zlmConfig, origConfig, 'utf8');
      console.log('[zlmediakit] config restored');
    }, 3000);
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
