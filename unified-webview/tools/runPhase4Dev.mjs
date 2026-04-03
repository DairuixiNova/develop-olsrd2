import { spawn, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const currentDir = path.dirname(currentFile);
const workspaceRoot = path.resolve(currentDir, "..", "..");

function resolveExistingPath(candidates) {
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

//20260402新增：兼容宽带/窄带目录重命名，优先使用新目录名并回退旧目录名
const broadbandServerCwd = resolveExistingPath([
  path.join(workspaceRoot, "broadband-webview", "server"),
  path.join(workspaceRoot, "datavision-project-clean", "server")
]);

const narrowbandServerCwd = resolveExistingPath([
  path.join(workspaceRoot, "narrowband-webview"),
  path.join(workspaceRoot, "narrow-band webview")
]);

const services = [
  {
    key: "broadband-server",
    cwd: broadbandServerCwd,
    script: "dev"
  },
  {
    key: "narrowband-server",
    cwd: narrowbandServerCwd,
    script: "dev:integrated"
  },
  {
    key: "unified-web",
    cwd: path.join(workspaceRoot, "unified-webview"),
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
    const text = chunk.toString().trim();
    if (text) console.log(formatLine(key, text));
  });

  child.stderr.on("data", (chunk) => {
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
  console.log("\n[phase4] stopping all services...");
  for (const child of children) {
    killChild(child);
  }
  process.exit(code);
}

function printBanner() {
  const lanIps = getLanIps();
  console.log("[phase4] unified integration startup");
  console.log("[phase4] expected endpoints:");
  console.log("[phase4] broadband api   : http://127.0.0.1:8080/api/health");
  console.log("[phase4] narrowband api  : http://127.0.0.1:8081/health");
  console.log("[phase4] unified frontend: http://127.0.0.1:5174/");
  if (lanIps.length > 0) {
    for (const ip of lanIps) {
      console.log(`[phase4] lan frontend    : http://${ip}:5174/`);
    }
  }
  console.log("[phase4] press Ctrl+C to stop all services\n");
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

printBanner();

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
