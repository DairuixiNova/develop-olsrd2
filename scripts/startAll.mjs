import { spawn, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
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
  'mesh': ['mesh-collector', 'unified-web'],
  undefined: ['broadband-server', 'narrowband-server', 'nanomq', 'dualcom-server', 'mesh-collector', 'unified-web']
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

const meshWebCwd = resolveExistingPath([
  path.join(workspaceRoot, "mesh-webview")
]);

const unifiedWebCwd = resolveExistingPath([
  path.join(workspaceRoot, "unified-webview"),
  path.join(workspaceRoot, "unified-web")
]);

// 生产/嵌入式模式判定（优先级从高到低）：
//   1. 显式 UNIFIED_SERVE=preview → 生产模式
//   2. 显式 UNIFIED_SERVE=dev     → 开发模式（显式覆盖标记文件）
//   3. 未设置：项目根存在 .prod-mode 标记（deploy_arm.sh 部署时在板上创建）→ 生产模式
//   4. 否则 → 开发模式
// 生产模式下统一前端跑 `vite preview`（静态产物 + 代理），不跑 dev server，
// 无源码转换/监听/依赖预构建，板上启动仅需秒级。详见 README。
const PROD_MODE_MARKER = path.join(workspaceRoot, ".prod-mode");
const isPreviewMode =
  process.env.UNIFIED_SERVE === "preview" ||
  (process.env.UNIFIED_SERVE !== "dev" && existsSync(PROD_MODE_MARKER));

// 窄带生产模式走编译产物 `node dist/server.js`（避免板上 tsx watch）；
// dist 不存在时回退 dev:integrated 并告警，保证开发机/未构建环境仍可启动
const narrowbandScript = isPreviewMode
  ? (existsSync(path.join(narrowbandServerCwd, "dist", "server.js")) ? "start" : "dev:integrated")
  : "dev:integrated";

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
    script: narrowbandScript,
    // 窄带生产模式走编译产物（node dist/server.js），其默认端口是 8080，
    // 必须显式注入 HTTP_PORT=8081（dev:integrated 内部同样默认 8081），
    // 否则会与宽带 API 抢 8080（Windows 下 SO_REUSEADDR 可让两者都"绑定成功"）
    env: { HTTP_PORT: "8081" }
  },
  {
    key: "nanomq",
    cwd: mqttCollectorCwd,
    script: "start"
  },
  {
    key: "dualcom-server",
    cwd: dualcomWebCwd,
    // 生产模式用 start（node 直跑，无 nodemon 监听）；开发模式保留 dev（nodemon 热重启）
    script: isPreviewMode ? "start" : "dev"
  },
  {
    key: "mesh-collector",
    cwd: meshWebCwd,
    script: "start"
  },
  {
    key: "unified-web",
    cwd: unifiedWebCwd,
    script: isPreviewMode ? "preview" : "dev"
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

// 虚拟/隧道网卡识别：这些网卡的 IP 对 rtc 客户端不可达，不能进入 EXTERN_IP。
// ZLMediaKit 会把 externIP 原样写进 WebRTC answer SDP 的 o= / c= / a=candidate，
// 逗号拼接的多地址在 SDP 里非法 → 浏览器候选地址全部失效 → ICE 永不连通。
const VIRTUAL_IF_RE = new RegExp([
  "vmnet", "vmware", "virtualbox", "vbox", "hyper-v", "vethernet",
  "default switch", "wsl", "docker", "br-", "^veth", "tap", "tun",
  "openvpn", "wireguard", "^wg\\d", "tailscale", "zerotier", "^zt",
  "bluetooth", "蓝牙", "npcap", "loopback", "^lo$",
  "^local area connection\\*", "本地连接\\*",
].join("|"), "i");

/**
 * rtc 对外可见 IP：仅为 WebRTC 使用，故排除虚拟/隧道网卡与 169.254 链路本地地址。
 * 过滤后为空（板子上网卡名不匹配等）时回退到 getLanIps()，绝不把唯一网卡滤掉。
 * 注意：SSL 证书 SAN 校验仍用 getLanIps()，保持原语义不变。
 */
function getRtcExternIps() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const [name, infos] of Object.entries(interfaces)) {
    if (!infos || VIRTUAL_IF_RE.test(name)) continue;
    for (const info of infos) {
      if (info.family !== "IPv4" || info.internal) continue;
      if (info.address.startsWith("169.254.")) continue; // APIPA 链路本地地址不可路由
      ips.push(info.address);
    }
  }
  const filtered = [...new Set(ips)];
  return filtered.length ? filtered : getLanIps();
}

function formatLine(key, line) {
  return `[${key}] ${line}`;
}

function runNpmScript(cwd, scriptName, key, extraEnv = {}) {
  const isWin = process.platform === "win32";
  const command = isWin ? (process.env.ComSpec || "cmd.exe") : "npm";
  const args = isWin ? ["/c", "npm.cmd", "run", scriptName] : ["run", scriptName];

  const child = spawn(command, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv },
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
  if (!child || child.killed || !child.pid) return; // pid 0 = ZLM/NanoMQ 占位，已单独处理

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

// ---------- externIP 环境变量注入（R8，替代 R7 的改写+还原） ----------
// 此前：每次启动改写 config.ini 的 externIP，3s 后按字节还原（R7），启动瞬间
// 仍会产生瞬时 git diff，且 3s 内被强杀会残留改动。
// 现在：config.ini 固定为 externIP=$EXTERN_IP（ZLMediaKit 原生支持 "$" 环境变量
// 扩展，PR #1786），启动时仅通过 spawn env 注入 EXTERN_IP，config.ini 永不改写，
// 任何时刻（含强杀）都不会产生 git diff。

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
  console.log("[unified] mesh-collector  : http://127.0.0.1:8093/api/mesh/status");
  console.log("[unified] unified frontend : https://127.0.0.1:5174/");
  console.log("[unified]   └── mqtt      : https://127.0.0.1:5174/mqtt");
  console.log("[unified]   └── dualcom   : https://127.0.0.1:5174/dualcom");
  console.log("[unified]   └── mesh      : https://127.0.0.1:5174/mesh (宽带链路监测)");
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
  if (isPreviewMode) {
    const modeSource = process.env.UNIFIED_SERVE === "preview"
      ? "环境变量 UNIFIED_SERVE=preview 指定"
      : "检测到 .prod-mode 标记文件（deploy_arm.sh 部署时创建）";
    console.log(`[unified] 生产模式（${modeSource}）：统一前端以 vite preview 运行（静态产物，需先构建 unified-webview/dist）`);
    console.log("[unified] 如需临时切回开发模式（含 HMR）: UNIFIED_SERVE=dev npm start");
    if (!existsSync(path.join(narrowbandServerCwd, "dist", "server.js"))) {
      console.warn("[unified] 警告: narrowband-webview/dist/server.js 不存在，窄带回退 dev:integrated (tsx watch) 运行");
    }
  }
  console.log();
}

function startZLMediaKit() {
  const zlmPath = getZlMediaKitPath();
  const zlmConfig = getZlMediaKitConfigPath();

  // 动态注入 rtc 可见 IP 到 EXTERN_IP 环境变量（config.ini 中 externIP=$EXTERN_IP，
  // ZLMediaKit 启动/会话时按环境变量扩展），确保各子网设备都能连上 WebRTC。
  // 不再改写 config.ini：启动全程（含强杀/异常退出）都不会产生 git diff。
  // 注意：用 getRtcExternIps() 而非 getLanIps()——VMware/VirtualBox/Hyper-V/WSL 等
  // 虚拟网卡地址对 rtc 客户端不可达，出现在 SDP 里只会浪费 ICE 时间。
  const allIps = ['127.0.0.1', ...getRtcExternIps()];
  const zlmEnv = { ...process.env, EXTERN_IP: allIps.join(',') };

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
  console.log(`[zlmediakit] EXTERN_IP = ${allIps.join(',')}（经环境变量注入，不改写 config.ini）`);

  if (isWin) {
    // Windows: Spawn directly with windowsHide (no VBS needed)
    const child = spawn(zlmPath, ["-c", zlmConfig], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: zlmEnv
    });
    zlmPid = child.pid;
    child.unref();
    console.log("[zlmediakit] MediaServer started");
  } else {
    // Linux: Direct spawn detached with config
    const child = spawn(zlmPath, ["-c", zlmConfig], {
      detached: true,
      stdio: "ignore",
      shell: false,
      env: zlmEnv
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

// ---------- 启动前端口预检 ----------
// 已有平台实例在运行时直接明确提示退出，避免重复启动导致端口冲突、级联停机
// 或 vite 静默换端口（5174→5175）造成"两套平台并存"的混乱
const PLATFORM_PORTS = [
  [5174, "统一前端 (vite)"],
  [5199, "CA 证书分发"],
  [8093, "宽带链路监测采集 (mesh-collector)"],
  [8080, "宽带 API"],
  [8081, "窄带 API"],
  [8090, "MQTT 收集器"],
  [8091, "dualcom 图片服务"],
  [8092, "dualcom 视频服务"],
  [8082, "ZLMediaKit 流媒体"],
  [1883, "NanoMQ MQTT"],
  [8085, "NanoMQ HTTP API"]
];

async function checkPortsInUse() {
  // 并行探测全部端口（loopback 上拒绝极快，串行反而增加无谓延迟）
  const results = await Promise.all(
    PLATFORM_PORTS.map(async ([port, name]) => {
      const used = await new Promise((resolve) => {
        const sock = net.connect({ host: "127.0.0.1", port }, () => {
          sock.destroy();
          resolve(true);
        });
        sock.on("error", () => {
          sock.destroy();
          resolve(false);
        });
      });
      return used ? `${name} (:${port})` : null;
    })
  );
  return results.filter(Boolean);
}

const portsInUse = await checkPortsInUse();
if (portsInUse.length > 0) {
  console.error("[unified] 启动前检查：以下平台端口已被占用，可能有平台实例已在运行：");
  for (const item of portsInUse) console.error(`[unified]   - ${item}`);
  console.error("[unified] 请先停止旧实例再启动：");
  console.error("[unified]   方式1：在旧实例的启动终端按 Ctrl+C（优雅停止全部服务，推荐）");
  console.error("[unified]   方式2：Windows 执行  netstat -ano | findstr :<端口> 找到 PID 后  taskkill /F /PID <pid>");
  console.error("[unified]          Linux 执行  fuser -k <端口>/tcp");
  console.error("[unified] 若确认占用方不是本平台（如单独开发的 dev server），请先停止它再启动。");
  process.exit(1);
}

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

// 等待 ZLMediaKit(8082)/NanoMQ(1883) 就绪后再拉起其余服务：
// 并行探测（各自 5s 上限）替代固定 3s 等待——ZLM 启动快的机器更早拉起服务，
// 嵌入式板上 ZLM 慢时也能等到真正就绪而非盲目等待
await Promise.all([waitForPort(8082, 5000), waitForPort(1883, 5000)]);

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
  const child = runNpmScript(service.cwd, service.script, service.key, service.env);
  children.push(child);
}

// Start CA distribution service for HTTPS cert setup on other devices
const caChild = startCAService();
if (caChild) children.push(caChild);
