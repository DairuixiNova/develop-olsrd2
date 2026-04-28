// 生成受浏览器信任的开发用 SSL 证书（依赖 mkcert）
// 使用: node scripts/generate-ssl.mjs
import { execSync } from 'child_process';
import { existsSync, mkdirSync, writeFileSync, chmodSync } from 'fs';
import { networkInterfaces, platform, arch } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const workspaceRoot = join(__dirname, '..');
const sslDir = join(workspaceRoot, 'ssl');
const toolsDir = join(__dirname, 'tools');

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
  return execSync(`"${mkcertBin}" ${args.join(' ')}`, { stdio: 'pipe', encoding: 'utf8' });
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
  { stdio: 'inherit', cwd: sslDir }
);

// 导出 CA 根证书
try {
  const caLocation = mkcert('-CAROOT').trim();
  const caCert = join(caLocation, 'rootCA.pem');
  if (existsSync(caCert)) {
    writeFileSync(join(sslDir, 'ca.pem'), execSync(`type "${caCert}"`, { encoding: 'utf8', shell: true }));
    console.log('[generate-ssl] CA 根证书已导出 → ssl/ca.pem');
  }
} catch {
  console.warn('[generate-ssl] 无法导出 CA 根证书，跳过');
}

console.log('[generate-ssl] 完成！');
console.log(`  证书: ${join(sslDir, 'cert.pem')}`);
console.log(`  密钥: ${join(sslDir, 'key.pem')}`);
console.log(`  CA:   ${join(sslDir, 'ca.pem')}`);
