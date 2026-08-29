// 生成受浏览器信任的开发用 SSL 证书（依赖 mkcert）
// 使用: node scripts/generate-ssl.mjs
import { execSync } from 'child_process';
import { existsSync, mkdirSync, chmodSync, copyFileSync, rmSync } from 'fs';
import { networkInterfaces, platform, arch } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = join(__dirname, '..');
const sslDir = join(workspaceRoot, 'ssl');
const toolsDir = join(__dirname, 'tools');
const carootDir = join(sslDir, 'mkcert-caroot');

// 查找本地 mkcert 二进制文件
function findLocalMkcert() {
  const isWin = process.platform === 'win32';
  const isLinux = process.platform === 'linux';
  const cpuArch = process.arch; // x64, arm64

  if (isWin) {
    const p = join(toolsDir, 'mkcert', 'windows', 'x64', 'mkcert.exe');
    if (existsSync(p)) return p;
  }

  if (isLinux) {
    // Linux: try arch-specific, then x64 fallback, then generic
    const candidates = [
      join(toolsDir, 'mkcert', 'linux', cpuArch, 'mkcert'),
      join(toolsDir, 'mkcert', 'linux', 'x64', 'mkcert'),
    ];
    for (const p of candidates) {
      if (existsSync(p)) {
        try { chmodSync(p, 0o755); } catch {}
        return p;
      }
    }
  }

  return null;
}

const mkcertLocal = findLocalMkcert();
const mkcertBin = mkcertLocal || 'mkcert';

if (!mkcertLocal) {
  console.log('[generate-ssl] 使用系统 PATH 中的 mkcert');
} else {
  console.log(`[generate-ssl] 使用本地 mkcert: ${mkcertLocal}`);
}

function mkcert(...args) {
  return execSync(`"${mkcertBin}" ${args.join(' ')}`, {
    stdio: 'pipe',
    encoding: 'utf8',
    env: { ...process.env, CAROOT: carootDir },
  });
}

// 获取 mkcert 默认 CA 根目录（不注入 CAROOT，用于迁移旧 CA）
function getDefaultCaroot() {
  try {
    return execSync(`"${mkcertBin}" -CAROOT`, { stdio: 'pipe', encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

// 将 mkcert 的 CA 存放到工程目录（D 盘），避免占用 C 盘
function ensureCaroot() {
  if (!existsSync(carootDir)) mkdirSync(carootDir, { recursive: true });

  const rootCA = join(carootDir, 'rootCA.pem');
  const rootCAKey = join(carootDir, 'rootCA-key.pem');

  // 已有 CA 则复用，保证局域网设备无需重新安装 CA
  if (existsSync(rootCA) && existsSync(rootCAKey)) {
    console.log(`[generate-ssl] 复用本地 CA: ${carootDir}`);
    return;
  }

  // 从系统默认 CAROOT（通常在 C 盘）迁移旧 CA
  const defaultCaroot = getDefaultCaroot();
  if (defaultCaroot && defaultCaroot.toLowerCase() !== carootDir.toLowerCase()) {
    const oldRootCA = join(defaultCaroot, 'rootCA.pem');
    const oldRootCAKey = join(defaultCaroot, 'rootCA-key.pem');
    if (existsSync(oldRootCA) && existsSync(oldRootCAKey)) {
      copyFileSync(oldRootCA, rootCA);
      copyFileSync(oldRootCAKey, rootCAKey);
      console.log(`[generate-ssl] 已迁移 CA: ${defaultCaroot} → ${carootDir}`);
      try {
        rmSync(defaultCaroot, { recursive: true, force: true });
        console.log(`[generate-ssl] 已清理旧 CA 目录: ${defaultCaroot}`);
      } catch {
        console.warn(`[generate-ssl] 旧 CA 目录清理失败（可手动删除）: ${defaultCaroot}`);
      }
      return;
    }
  }

  console.log('[generate-ssl] 未找到旧 CA，将在此目录生成新 CA');
}

// 检测 mkcert
try {
  mkcert('--version');
} catch {
  console.log('[generate-ssl] 未找到 mkcert');
  console.log(`  尝试位置: ${mkcertLocal}`);
  console.log('  请将 mkcert 放到 scripts/tools/ 目录，或安装到系统 PATH');
  console.log('  下载: https://github.com/FiloSottile/mkcert');
  process.exit(1);
}

// 将 CA 迁移/初始化到工程目录（不占用 C 盘）
ensureCaroot();

// 安装/刷新本地 CA（非管理员也不会中断）
console.log('[generate-ssl] 检查本地 CA...');
try {
  const out = mkcert('-install');
  console.log('[generate-ssl]', out.trim());
} catch (e) {
  console.warn('[generate-ssl] CA 安装跳过（可能需要管理员权限）:', e.message);
  console.log('  证书仍会生成，手动安装 CA 后浏览器即可信任');
}

try {
  const caRoot = mkcert('-CAROOT').trim();
  console.log(`[generate-ssl] CA 根目录: ${caRoot}`);
} catch {}

// 收集所有 LAN IP
const hosts = ['localhost', '127.0.0.1'];
const ifaces = networkInterfaces();
for (const infos of Object.values(ifaces)) {
  for (const info of infos || []) {
    if (info.family === 'IPv4' && !info.internal) {
      hosts.push(info.address);
    }
  }
}

// 创建 ssl 目录
if (!existsSync(sslDir)) mkdirSync(sslDir, { recursive: true });

// 生成证书
console.log(`[generate-ssl] 为以下地址生成证书: ${hosts.join(', ')}`);
execSync(
  `"${mkcertBin}" -key-file "${join(sslDir, 'key.pem')}" -cert-file "${join(sslDir, 'cert.pem')}" ${hosts.join(' ')}`,
  { stdio: 'inherit', cwd: sslDir, env: { ...process.env, CAROOT: carootDir } }
);

// 导出 CA 根证书
try {
  const caCert = join(carootDir, 'rootCA.pem');
  if (existsSync(caCert)) {
    copyFileSync(caCert, join(sslDir, 'ca.pem'));
    console.log('[generate-ssl] CA 根证书已导出 → ssl/ca.pem');
  }
} catch {
  console.warn('[generate-ssl] 无法导出 CA 根证书，跳过');
}

console.log('[generate-ssl] 完成！');
console.log(`  证书: ${join(sslDir, 'cert.pem')}`);
console.log(`  密钥: ${join(sslDir, 'key.pem')}`);
console.log(`  CA:   ${join(sslDir, 'ca.pem')}`);
