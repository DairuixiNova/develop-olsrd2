import { spawn, execSync } from "node:child_process";
import { existsSync, writeFileSync, unlinkSync } from "node:fs";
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
  console.log("[unified] unified frontend : http://127.0.0.1:5174/");
  console.log("[unified]   └── mqtt      : http://127.0.0.1:5174/mqtt");
  if (lanIps.length > 0) {
    for (const ip of lanIps) {
      console.log(`[unified] lan frontend    : http://${ip}:5174/`);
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
    // Windows: Use VBS to run hidden with config
    const vbsPath = path.join(os.tmpdir(), `run_hidden_${Date.now()}.vbs`);
    const vbsContent = `Set shell = CreateObject("WScript.Shell")\nshell.Run """${zlmPath.replace(/\\/g, "\\\\")} -c ""${zlmConfig.replace(/\\/g, "\\\\")}""", 0, False\n`;

    writeFileSync(vbsPath, vbsContent, "utf8");

    const child = spawn(
      "cscript.exe",
      ["//Nologo", "//B", vbsPath],
      {
        detached: true,
        stdio: "ignore",
        shell: false
      }
    );

    setTimeout(() => {
      try { unlinkSync(vbsPath); } catch {}
    }, 1000);
    child.unref();
    console.log("[zlmediakit] MediaServer started (hidden window)");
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

  console.log(`[nanomq] Starting NanoMQ from: ${bin}`);
  console.log(`[nanomq] Using config: ${conf}`);

  if (isWin) {
    // Windows: Spawn nanomq directly, detached
    const child = spawn(bin, ["start", "--conf", conf], {
      detached: true,
      stdio: "ignore",
      shell: false
    });
    child.unref();
  } else {
    // Linux: Use nohup to run in background
    // shell: false 避免 Node.js 24.x DEP0190 警告
    // detached + stdio:ignore 已经能让进程忽略 SIGHUP
    const child = spawn("nohup", [bin, "start", "--conf", conf], {
      detached: true,
      stdio: "ignore",
      shell: false,
      cwd: path.dirname(path.dirname(bin))
    });
    child.unref();
  }

  return { pid: 0 }; // dummy for children array
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

printBanner();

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

  console.log(formatLine(service.key, `starting npm run ${service.script} in ${service.cwd}`));
  const child = runNpmScript(service.cwd, service.script, service.key);
  children.push(child);
}
