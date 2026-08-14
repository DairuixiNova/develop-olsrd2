/**
 * 直播链路 API 测试（node scripts/test-live-api.cjs）
 * 前置：ZLM 运行于 8082（api.secret 非空）；新代码 broadband 运行于 8080
 * 行为：无推流时验证路由管道与鉴权链路；检测到真实推流（rtmp_push）时自动执行
 *       快照/录制/录制文件/下载 Range 的完整 E2E（适合在板子上用设备推流时运行）。
 */
const BB = process.env.BB_URL || 'http://127.0.0.1:8080';
const ZLM = process.env.ZLM_URL || 'http://127.0.0.1:8082';
const SECRET = process.env.ZLM_SECRET || 'BxvPIzwKmAY90pFDssPMyYy50PHEf2h4';

let passed = 0;
let failed = 0;

function ok(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ✔ ${name}${extra ? `  (${extra})` : ''}`);
  } else {
    failed++;
    console.error(`  ✘ ${name}${extra ? `  (${extra})` : ''}`);
  }
}

async function req(method, url, { json } = {}) {
  const res = await fetch(url, {
    method,
    headers: json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  let data;
  if (ct.includes('json')) data = await res.json();
  else data = Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}

function hasAuthError(d) {
  return typeof d === 'object' && d !== null
    && String(d.error || d.msg || '').toLowerCase().includes('login');
}

async function main() {
  console.log('== 1. 问题 1 复现：ZLM 无 secret 鉴权拦截 ==');
  const noSecret = await req('GET', `${ZLM}/index/api/getMediaList`);
  ok('无 secret 直连 → -100 Please login first', noSecret.status === 200 && noSecret.data.code === -100, noSecret.data.msg);
  const withSecret = await req('GET', `${ZLM}/index/api/getMediaList?secret=${SECRET}`);
  ok('带 secret 直连 → code 0', withSecret.status === 200 && withSecret.data.code === 0);

  console.log('== 2. 新路由：直播流列表（broadband 后端已有 secret） ==');
  const live = await req('GET', `${BB}/api/stream/live`);
  ok('GET /api/stream/live', live.status === 200 && live.data.success && Array.isArray(live.data.data), `${live.data.data.length} streams`);

  console.log('== 3. 新路由：录制控制/状态（无真实流，验证管道与鉴权链路） ==');
  const st = await req('GET', `${BB}/api/stream/live/test123/record/status`);
  ok('record/status 返回 JSON', st.status === 502 && typeof st.data === 'object' && 'success' in st.data, JSON.stringify(st.data).slice(0, 120));
  ok('record/status 无鉴权错误', !hasAuthError(st.data), JSON.stringify(st.data).slice(0, 80));

  const start = await req('POST', `${BB}/api/stream/live/test123/record/start`);
  ok('record/start 返回 JSON（流不存在→业务错误）', [400, 502].includes(start.status) && typeof start.data === 'object' && 'success' in start.data, JSON.stringify(start.data).slice(0, 120));
  ok('record/start 无鉴权错误', !hasAuthError(start.data), JSON.stringify(start.data).slice(0, 80));

  const stop = await req('POST', `${BB}/api/stream/live/test123/record/stop`);
  const stopOkJson = [200, 400, 502].includes(stop.status) && typeof stop.data === 'object' && 'success' in stop.data;
  ok('record/stop 返回 JSON', stopOkJson, JSON.stringify(stop.data).slice(0, 120));
  ok('record/stop 无鉴权错误', !hasAuthError(stop.data), JSON.stringify(stop.data).slice(0, 80));

  console.log('== 4. 新路由：录制文件列表 ==');
  const files = await req('GET', `${BB}/api/stream/live/test123/record-files`);
  const filesOkJson = files.status === 200 && files.data.success && Array.isArray(files.data.data?.files);
  const filesErrJson = files.status === 502 && typeof files.data === 'object' && 'success' in files.data;
  ok('record-files 返回合法 JSON（空列表或业务错误）', filesOkJson || filesErrJson, JSON.stringify(files.data).slice(0, 140));
  ok('record-files 无鉴权错误', !hasAuthError(files.data), JSON.stringify(files.data).slice(0, 80));

  console.log('== 5. 新路由：下载安全（路径穿越防护） ==');
  const evil = await req('GET', `${BB}/api/stream/live/test123/record-files/download?file=${encodeURIComponent('../../../../etc/passwd')}`);
  ok('路径穿越被拒（非 200）', evil.status !== 200, `HTTP ${evil.status}`);
  ok('路径穿越返回 JSON 错误', typeof evil.data === 'object' && 'success' in evil.data, JSON.stringify(evil.data).slice(0, 100));

  console.log('== 6. 新路由：截图（无真实流时 ZLM 返回占位图或错误，验证错误处理与二进制直通） ==');
  const snap = await req('GET', `${BB}/api/stream/live/test123/snap`);
  const snapOk = (snap.status === 200 && Buffer.isBuffer(snap.data) && snap.data.length > 100)
    || (snap.status === 502 && typeof snap.data === 'object' && 'success' in snap.data);
  ok('snap 返回占位图(200 PNG)或 502 JSON（不崩溃）', snapOk,
    Buffer.isBuffer(snap.data) ? `binary ${snap.data.length}B, ct=${snap.headers.get('content-type')}` : JSON.stringify(snap.data).slice(0, 100));
  ok('snap 无鉴权错误', !hasAuthError(snap.data), '');

  console.log('== 7. hasVideo/hasAudio 推断（需真实流） ==');

  // 若有真实推流（设备环境），自动执行完整 E2E
  const liveList = (await req('GET', `${BB}/api/stream/live`)).data.data || [];
  if (!liveList.length) {
    ok('无真实推流，跳过真实流 E2E（在板子上运行时可自动执行）', true, 'skipped');
  } else {
    const real = liveList[0];
    const realId = real.streamId;
    console.log(`== 8. 真实流 E2E（streamId=${realId}） ==`);
    ok('live 列表 hasVideo/hasAudio 为布尔（问题3修复）',
      typeof real.hasVideo === 'boolean' && typeof real.hasAudio === 'boolean',
      `hasVideo=${real.hasVideo} hasAudio=${real.hasAudio}`);
    ok('live 列表含 width/height（竖屏自适应数据前提）',
      typeof real.width === 'number' && typeof real.height === 'number',
      `${real.width}x${real.height}`);

    // 真实快照
    const snapReal = await req('GET', `${BB}/api/stream/live/${encodeURIComponent(realId)}/snap`);
    ok('真实流快照 → 200 图片', snapReal.status === 200 && Buffer.isBuffer(snapReal.data) && snapReal.data.length > 100,
      `binary ${snapReal.data.length}B, ct=${snapReal.headers.get('content-type')}`);

    // 录制全链路
    const st1 = await req('GET', `${BB}/api/stream/live/${encodeURIComponent(realId)}/record/status`);
    ok('录制前状态查询', st1.status === 200 && typeof st1.data.recording === 'boolean', `recording=${st1.data.recording}`);

    const startRec = await req('POST', `${BB}/api/stream/live/${encodeURIComponent(realId)}/record/start`);
    ok('开始录制 → success', startRec.status === 200 && startRec.data.success === true, JSON.stringify(startRec.data));

    await new Promise((r) => setTimeout(r, 4000));

    const st2 = await req('GET', `${BB}/api/stream/live/${encodeURIComponent(realId)}/record/status`);
    ok('录制中状态 = true', st2.status === 200 && st2.data.recording === true, `recording=${st2.data.recording}`);

    const stopRec = await req('POST', `${BB}/api/stream/live/${encodeURIComponent(realId)}/record/stop`);
    ok('停止录制 → success', stopRec.status === 200 && stopRec.data.success === true, JSON.stringify(stopRec.data));

    // 录制文件
    await new Promise((r) => setTimeout(r, 1500)); // 等待文件落盘
    const rf = await req('GET', `${BB}/api/stream/live/${encodeURIComponent(realId)}/record-files`);
    const rfOk = rf.status === 200 && rf.data.success && Array.isArray(rf.data.data.files) && rf.data.data.files.length > 0;
    ok('record-files 包含刚录制的 mp4', rfOk, rfOk ? `${rf.data.data.files.length} files, rootPath=${rf.data.data.rootPath}` : JSON.stringify(rf.data).slice(0, 120));
    ok('record-files 提供 rootPath', rf.status === 200 && !!rf.data.data.rootPath, String(rf.data.data?.rootPath || 'null'));

    if (rfOk) {
      const file = rf.data.data.files[0];
      const dl = await req('GET', `${BB}/api/stream/live/${encodeURIComponent(realId)}/record-files/download?file=${encodeURIComponent(file.path)}`);
      ok('下载录制文件 → 200 video/mp4', dl.status === 200 && Buffer.isBuffer(dl.data) && dl.data.length > 0,
        `${dl.data.length}B, ct=${dl.headers.get('content-type')}`);

      // Range 支持
      const head = await fetch(`${BB}/api/stream/live/${encodeURIComponent(realId)}/record-files/download?file=${encodeURIComponent(file.path)}`, {
        headers: { Range: 'bytes=0-99' },
      });
      ok('Range 请求 → 206 且 100 字节', head.status === 206 && (await head.arrayBuffer()).byteLength === 100,
        `status=${head.status}, content-range=${head.headers.get('content-range')}`);
    }
  }

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('脚本异常:', e);
  process.exit(1);
});
