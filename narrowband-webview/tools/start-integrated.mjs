import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

const isWin = process.platform === "win32";
const httpPort = process.env.HTTP_PORT || "8081";

const env = { ...process.env, HTTP_PORT: httpPort };

// On Windows, .cmd files must be executed via the shell (DEP0190)
const child = spawn(
  "npx",
  ["tsx", "watch", "src/server.ts"],
  {
    cwd: projectRoot,
    env,
    shell: isWin
  }
);

child.stdout?.on("data", (chunk) => {
  console.log(chunk.toString().trim());
});

child.stderr?.on("data", (chunk) => {
  console.error(chunk.toString().trim());
});

child.on("exit", (code, signal) => {
  console.log(`[narrowband-integrated] exited (code=${code ?? "null"}, signal=${signal ?? "null"})`);
  process.exit(code ?? 0);
});
