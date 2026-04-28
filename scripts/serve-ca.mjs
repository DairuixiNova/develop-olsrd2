// CA 证书分发 HTTP 服务（纯 HTTP，端口 5199）
// 其他设备通过此服务一键下载安装 CA 证书
import { createServer } from 'http';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { networkInterfaces } from 'os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sslDir = join(__dirname, '..', 'ssl');

const MIME = {
  '.pem': 'application/x-pem-file',
  '.crt': 'application/x-x509-ca-cert',
  '.html': 'text/html; charset=utf-8',
};

function getLanIps() {
  const ips = [];
  const ifaces = networkInterfaces();
  for (const infos of Object.values(ifaces)) {
    for (const info of infos || []) {
      if (info.family === 'IPv4' && !info.internal) ips.push(info.address);
    }
  }
  return [...new Set(ips)];
}

const lanIps = getLanIps();
const PORT = 5199;

function serveFile(res, filePath, contentType) {
  try {
    const data = readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

function renderIndex(req, res) {
  const caExists = existsSync(join(sslDir, 'ca.pem'));

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>数据可视化监控平台（证书安装）</title>
<style>
  :root {
    --bg-primary: #0a0e27;
    --bg-card: #14183e;
    --bg-elevated: #1a1f4e;
    --text-primary: #ffffff;
    --text-secondary: #8b8fa3;
    --accent: #00d4ff;
    --accent-secondary: #7b61ff;
    --success: #00c853;
    --radius: 12px;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: 'Microsoft YaHei', 'PingFang SC', -apple-system, sans-serif;
    background: var(--bg-primary);
    color: var(--text-primary);
    min-height: 100vh;
    line-height: 1.6;
  }
  ::-webkit-scrollbar { width: 6px; }
  ::-webkit-scrollbar-track { background: var(--bg-elevated); }
  ::-webkit-scrollbar-thumb { background: var(--accent); border-radius: 3px; }

  .app-header {
    position: sticky; top: 0; z-index: 100;
    height: 56px;
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 24px;
    background: rgba(10, 14, 39, 0.95);
    backdrop-filter: blur(12px);
    border-bottom: 1px solid rgba(0, 212, 255, 0.1);
  }
  .app-title {
    font-size: 16px; font-weight: 600;
    background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    background-clip: text;
  }
  .header-badge {
    font-size: 13px; font-weight: 600;
    background: linear-gradient(135deg, #00e5a0, #00c853);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    background-clip: text;
  }

  main { max-width: 1400px; margin: 0 auto; padding: 32px 40px 64px; }

  .hero {
    text-align: center; padding: 40px 0 32px;
  }
  .hero h1 {
    font-size: 28px; font-weight: 600;
    background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    background-clip: text;
    margin-bottom: 12px;
  }
  .hero p { color: var(--text-secondary); font-size: 14px; max-width: 480px; margin: 0 auto; }

  .lan-bar {
    display: flex; flex-wrap: wrap; gap: 8px;
    justify-content: center; margin-bottom: 24px;
  }
  .lan-chip {
    background: rgba(0, 212, 255, 0.08);
    border: 1px solid rgba(0, 212, 255, 0.15);
    border-radius: 999px;
    padding: 6px 14px; font-size: 13px;
    color: var(--accent); font-family: 'SF Mono', 'Consolas', monospace;
    transition: border-color .2s, background .2s;
    text-decoration: none; display: inline-block;
  }
  .lan-chip:hover {
    border-color: var(--accent);
    background: rgba(0, 212, 255, 0.15);
  }

  .card {
    background: var(--bg-card);
    border: 1px solid rgba(255, 255, 255, 0.05);
    border-radius: var(--radius);
    padding: 24px;
    margin-bottom: 16px;
    transition: border-color .2s, box-shadow .2s;
  }
  .card:hover {
    border-color: rgba(0, 212, 255, 0.2);
    box-shadow: 0 0 24px rgba(0, 212, 255, 0.06);
  }
  .card-header {
    display: flex; align-items: center; gap: 12px;
    margin-bottom: 20px;
  }
  .card-header::before {
    content: '';
    width: 4px; height: 18px;
    background: linear-gradient(180deg, var(--accent), var(--accent-secondary));
    border-radius: 2px; flex-shrink: 0;
  }
  .card-header h2 { font-size: 16px; font-weight: 600; flex: 1; }

  .step-list { list-style: none; }
  .step-list li {
    position: relative; padding-left: 28px; margin-bottom: 12px;
    color: var(--text-secondary); font-size: 14px;
  }
  .step-list li::before {
    content: attr(data-step);
    position: absolute; left: 0; top: 1px;
    width: 18px; height: 18px; border-radius: 50%;
    background: rgba(0, 212, 255, 0.12);
    color: var(--accent); font-size: 11px; font-weight: 600;
    display: flex; align-items: center; justify-content: center;
  }
  .step-list li strong { color: var(--text-primary); }

  .btn {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 12px 24px;
    background: linear-gradient(135deg, var(--accent), var(--accent-secondary));
    border: none; border-radius: 8px;
    color: #fff; font-size: 15px; font-weight: 600;
    text-decoration: none; cursor: pointer;
    transition: transform .2s, box-shadow .2s;
    margin-bottom: 16px;
  }
  .btn:hover { transform: translateY(-1px); box-shadow: 0 4px 20px rgba(0, 212, 255, 0.35); }
  .btn-sm {
    padding: 6px 14px; font-size: 13px; gap: 5px;
    flex-shrink: 0; margin-bottom: 0;
  }

  .download-svg { display: inline-block; vertical-align: middle; }

  .copy-cmd {
    display: flex; align-items: stretch;
    background: var(--bg-elevated);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 8px; overflow: hidden;
    margin: 12px 0;
  }
  .copy-cmd code {
    flex: 1; padding: 12px 16px;
    font-family: 'SF Mono', 'Consolas', 'Courier New', monospace;
    font-size: 13px; color: var(--accent);
    line-height: 1.5; word-break: break-all;
    overflow-x: auto; white-space: pre-wrap;
  }
  .copy-cmd .copy-btn {
    flex-shrink: 0; padding: 0 20px;
    background: rgba(0, 212, 255, 0.08);
    border: none; border-left: 1px solid rgba(255, 255, 255, 0.05);
    color: var(--accent); font-size: 13px; font-weight: 600;
    cursor: pointer; white-space: nowrap;
    transition: background .2s;
  }
  .copy-cmd .copy-btn:hover { background: rgba(0, 212, 255, 0.15); }
  .copy-cmd .copy-btn.copied { color: var(--success); }

  .alert {
    background: rgba(255, 193, 7, 0.08);
    border: 1px solid rgba(255, 193, 7, 0.2);
    border-radius: 8px; padding: 12px 16px;
    font-size: 13px; color: #ffca28;
    margin-top: 8px;
  }

  .hint {
    font-size: 12px; color: var(--text-secondary);
    margin-top: 8px;
  }

  .card-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 16px;
  }
  .card-grid .card { margin-bottom: 0; }

  @media (max-width: 768px) {
    .card-grid { grid-template-columns: 1fr; }
  }
  @media (max-width: 640px) {
    .app-header { padding: 0 16px; }
    .app-title { font-size: 14px; }
    .header-badge { font-size: 11px; padding: 3px 10px; }
    main { padding: 20px 12px 48px; }
    .hero { padding: 24px 0 20px; }
    .hero h1 { font-size: 22px; }
    .hero p { font-size: 13px; padding: 0 8px; }
    .card { padding: 18px; }
    .card-header { margin-bottom: 14px; }
    .card-header h2 { font-size: 15px; }
    .btn { width: 100%; justify-content: center; padding: 14px 20px; font-size: 14px; }
    .copy-cmd code { font-size: 12px; padding: 10px 12px 6px; }
    .step-list li { font-size: 13px; margin-bottom: 10px; }
  }
</style>
</head>
<body>

<header class="app-header">
  <span class="app-title">数据可视化监控平台</span>
  <span class="header-badge">证书安装助手</span>
</header>

<main>
  <div class="hero">
    <h1>安装 HTTPS 安全证书</h1>
  </div>

  <div class="lan-bar">
    ${lanIps.map(ip => `<a class="lan-chip" href="https://${ip}:5174/" target="_blank">https://${ip}:5174</a>`).join('')}
  </div>

  <div class="card-grid">

  <!-- Windows -->
  <div class="card">
    <div class="card-header"><h2>Windows</h2>
      ${caExists ? `<a class="btn btn-sm" href="/ca.crt" download>
        <svg class="download-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        下载 CA 证书
      </a>` : ''}
    </div>
    ${caExists ? `
    <ul class="step-list">
      <li data-step="1">点击右上角按钮，<code>.crt</code> 文件将被下载到浏览器</li>
      <li data-step="2">在下载栏中<strong>点击该文件</strong>，弹出证书导入向导</li>
      <li data-step="3"><strong>存储位置选「受信任的根证书颁发机构」</strong>→ 下一步 → 完成</li>
    </ul>
    ` : '<p style="color:var(--text-secondary)">CA 证书尚未生成，请先在服务端运行 node scripts/generate-ssl.mjs</p>'}
  </div>

  <!-- Ubuntu -->
  <div class="card">
    <div class="card-header"><h2>Ubuntu</h2></div>
    <div class="copy-cmd">
      <code>sudo bash -c 'curl -s http://${lanIps[0] || '服务器IP'}:${PORT}/ca.pem -o /usr/local/share/ca-certificates/datavision-ca.crt && update-ca-certificates'</code>
      <button class="copy-btn" onclick="copyCmd(this)">复制</button>
    </div>
    <ul class="step-list">
      <li data-step="1">复制上方命令</li>
      <li data-step="2">粘贴到<strong>终端</strong>中执行，系统 CA 已安装</li>
      <li data-step="3"><strong>Chrome / Chromium</strong>：设置 → 隐私和安全 → 安全 → 管理证书 → 导入 <code>/usr/local/share/ca-certificates/datavision-ca.crt</code>（Firefox 已自动信任）</li>
    </ul>
  </div>

  <!-- macOS -->
  <div class="card">
    <div class="card-header"><h2>macOS</h2>
      ${caExists ? `<a class="btn btn-sm" href="/ca.pem" download>
        <svg class="download-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        下载 CA 证书
      </a>` : ''}
    </div>
    ${caExists ? `
    <ul class="step-list">
      <li data-step="1">点击下载，双击下载的文件</li>
      <li data-step="2">钥匙串访问打开后，选择<strong>钥匙串 → 系统</strong></li>
      <li data-step="3">找到 <strong>mkcert</strong> 证书 → 双击 → 信任 → <strong>始终信任</strong></li>
    </ul>
    ` : '<p style="color:var(--text-secondary)">CA 证书尚未生成</p>'}
  </div>

  <!-- iOS / Android -->
  <div class="card">
    <div class="card-header"><h2>iOS / Android</h2>
      ${caExists ? `<a class="btn btn-sm" href="/ca.pem" download>
        <svg class="download-svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        下载 CA 证书
      </a>` : ''}
    </div>
    ${caExists ? `
    <ul class="step-list">
      <li data-step="1"><strong>iOS</strong>：Safari 打开本页 → 点击下载 → 设置 → 通用 → VPN与设备管理 → 安装描述文件 → 关于本机 → 证书信任设置 → 开启信任</li>
      <li data-step="2"><strong>Android</strong>：Chrome 打开本页 → 点击下载 → 设置 → 安全 → 加密与凭据 → 从存储设备安装 → 选择 CA 证书</li>
    </ul>
    ` : '<p style="color:var(--text-secondary)">CA 证书尚未生成</p>'}
  </div>

  </div><!-- /card-grid -->
</main>

<script>
function copyCmd(btn) {
  const code = btn.parentElement.querySelector('code');
  if (!code) return;
  navigator.clipboard.writeText(code.textContent).then(() => {
    btn.textContent = '已复制';
    btn.classList.add('copied');
    setTimeout(() => { btn.textContent = '复制'; btn.classList.remove('copied'); }, 2000);
  }).catch(() => {
    const sel = window.getSelection(), range = document.createRange();
    range.selectNodeContents(code);
    sel.removeAllRanges(); sel.addRange(range);
    btn.textContent = '已选中';
    setTimeout(() => { btn.textContent = '复制'; }, 2000);
  });
}
</script>
</body>
</html>`);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/' || url.pathname === '/index.html') {
    return renderIndex(req, res);
  }
  if (url.pathname === '/ca.pem') {
    return serveFile(res, join(sslDir, 'ca.pem'), MIME['.pem']);
  }
  if (url.pathname === '/ca.crt') {
    return serveFile(res, join(sslDir, 'ca.pem'), MIME['.crt']); // same content, different MIME for Windows
  }
  if (url.pathname === '/cert.pem') {
    return serveFile(res, join(sslDir, 'cert.pem'), MIME['.pem']);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[CA服务] CA 证书分发服务: http://0.0.0.0:${PORT}/`);
  for (const ip of lanIps) {
    console.log(`[CA服务] 局域网其他设备请访问: http://${ip}:${PORT}/`);
  }
});
