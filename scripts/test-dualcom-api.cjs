/**
 * dualcom 现场采集 API 联调脚本（node scripts/test-dualcom-api.cjs）
 * 前置：dualcom 服务已启动（8091/8092）
 * 原则：真实数据只读；写操作（标签/备注/上传）在测试后自清理
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const IMG = 'http://127.0.0.1:8091';
const VID = 'http://127.0.0.1:8092';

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

async function call(method, url, { json, headers } = {}) {
  const res = await fetch(url, {
    method,
    headers: json !== undefined ? { 'content-type': 'application/json' } : headers,
    body: json !== undefined ? JSON.stringify(json) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  let data;
  if (ct.includes('json')) data = await res.json();
  else data = Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}

async function main() {
  console.log('== 1. 元数据 ==');
  const devs = await call('GET', `${IMG}/api/v1/devices`);
  ok('GET /devices', devs.status === 200 && devs.data.success && Array.isArray(devs.data.data), JSON.stringify(devs.data.data?.length) + ' devices');
  const deviceId = devs.data.data?.[0]?.deviceId;

  const daily = await call('GET', `${IMG}/api/v1/stats/daily?days=7`);
  ok('GET /stats/daily', daily.status === 200 && daily.data.data?.length === 7, `last=${daily.data.data?.[6]?.date}`);

  const stats = await call('GET', `${IMG}/api/v1/stats`);
  ok('GET /stats', stats.status === 200 && stats.data.success, JSON.stringify(stats.data.data));

  console.log('== 2. 列表筛选 ==');
  const listAll = await call('GET', `${IMG}/api/v1/images?page=1&pageSize=96`);
  ok('images 列表默认', listAll.status === 200 && listAll.data.success && listAll.data.data.list.every((i) => Array.isArray(i.tags)),
    `total=${listAll.data.data.total}`);

  if (deviceId) {
    const byDev = await call('GET', `${IMG}/api/v1/images?deviceId=${encodeURIComponent(deviceId)}`);
    ok('images 按设备筛选', byDev.status === 200 && byDev.data.data.total >= 0 && byDev.data.data.list.every((i) => i.deviceId === deviceId), `total=${byDev.data.data.total}`);
  }

  const kw = await call('GET', `${IMG}/api/v1/images?keyword=不存在的关键字xyz`);
  ok('images 关键字无命中', kw.status === 200 && kw.data.data.total === 0);

  const sorted = await call('GET', `${IMG}/api/v1/images?sort=size&order=asc&pageSize=10`);
  ok('images 按大小升序', sorted.status === 200 && sorted.data.success, `total=${sorted.data.data.total}`);

  const vlist = await call('GET', `${VID}/api/v1/videos?sort=duration&order=desc`);
  ok('videos 按时长排序', vlist.status === 200 && vlist.data.success, `total=${vlist.data.data.total}`);
  const videoSize = vlist.data.data.list[0]?.size || 0;
  const videoId = vlist.data.data.list[0]?.id;

  const dateRange = await call('GET', `${IMG}/api/v1/images?dateFrom=${Date.now()}&dateTo=${Date.now() + 1000}`);
  ok('images 日期范围无命中', dateRange.status === 200 && dateRange.data.data.total === 0);

  console.log('== 3. 标签 CRUD ==');
  const dupName = `联调标签${Date.now() % 100000}`;
  const t1 = await call('POST', `${IMG}/api/v1/tags`, { json: { name: dupName, color: '#ff9800' } });
  ok('POST /tags 创建', t1.status === 200 && t1.data.success && t1.data.data.id > 0, `id=${t1.data.data?.id}`);
  const tagId = t1.data.data.id;

  const t2 = await call('POST', `${IMG}/api/v1/tags`, { json: { name: dupName } });
  ok('POST /tags 重名应报错', t2.status === 400 && t2.data.success === false, t2.data.error);

  const tlist = await call('GET', `${IMG}/api/v1/tags`);
  ok('GET /tags', tlist.status === 200 && tlist.data.data.some((t) => t.id === tagId));

  console.log('== 4. 编辑（备注/标签） ==');
  const firstImg = listAll.data.data.list[0];
  if (firstImg) {
    const origRemark = firstImg.remark;
    const put = await call('PUT', `${IMG}/api/v1/images/${firstImg.id}`, { json: { remark: '联调备注', tagIds: [tagId] } });
    ok('PUT image 备注+标签', put.status === 200 && put.data.data.remark === '联调备注' && put.data.data.tags.some((t) => t.id === tagId));

    const detail = await call('GET', `${IMG}/api/v1/images/${firstImg.id}`);
    ok('GET image 详情含标签', detail.status === 200 && detail.data.data.tags.some((t) => t.id === tagId));

    const bt = await call('POST', `${IMG}/api/v1/images/batch-tag`, { json: { ids: [firstImg.id], tagIds: [tagId], mode: 'add' } });
    ok('POST images/batch-tag', bt.status === 200 && bt.data.success, `changed=${bt.data.data.changed}`);

    const filteredByTag = await call('GET', `${IMG}/api/v1/images?tagIds=${tagId}`);
    ok('images 按标签筛选', filteredByTag.status === 200 && filteredByTag.data.data.list.every((i) => i.tags.some((t) => t.id === tagId)), `total=${filteredByTag.data.data.total}`);

    // 恢复备注
    await call('PUT', `${IMG}/api/v1/images/${firstImg.id}`, { json: { remark: origRemark || '' } });
    const restore = await call('GET', `${IMG}/api/v1/images/${firstImg.id}`);
    ok('备注已还原', restore.data.data.remark === (origRemark || null));
  } else {
    ok('PUT image 编辑（无数据跳过）', true, 'skipped');
  }

  console.log('== 5. 下载 ==');
  if (firstImg) {
    const dl = await call('GET', `${IMG}/api/v1/images/${firstImg.id}/download`);
    const cd = dl.headers.get('content-disposition') || '';
    ok('GET image/download 附件头', dl.status === 200 && /attachment/.test(cd) && dl.data.length > 0, `${cd.slice(0, 60)}…, ${dl.data.length}B`);
  }

  console.log('== 6. 导出 ZIP ==');
  if (firstImg) {
    const exp = await call('POST', `${IMG}/api/v1/images/export`, { json: { ids: [firstImg.id] } });
    const ctExp = exp.headers.get('content-type') || '';
    ok('POST images/export 200+zip', exp.status === 200 && ctExp.includes('zip') && exp.data.length > 100, `${ctExp}, ${exp.data.length}B`);
    if (exp.status === 200) {
      const zipPath = path.join(__dirname, 'tmp-export-test.zip');
      fs.writeFileSync(zipPath, exp.data);
      ok('zip 已写入临时文件', fs.existsSync(zipPath), zipPath);
    }
  }
  const expEmpty = await call('POST', `${IMG}/api/v1/images/export`, { json: { filters: { dateFrom: Date.now() + 86400000 * 999 } } });
  ok('export 空结果返回 400', expEmpty.status === 400 && /没有可导出/.test(expEmpty.data.error || ''), expEmpty.data.error);
  const expBusyCap = await call('POST', `${IMG}/api/v1/images/export`, { json: { ids: Array.from({ length: 400 }, (_, i) => i + 1) } });
  ok('export 超限返回 400', expBusyCap.status === 400 && /最多导出/.test(expBusyCap.data.error || ''), expBusyCap.data.error);

  if (videoId && videoSize < 60 * 1024 * 1024) {
    const vexp = await call('POST', `${VID}/api/v1/videos/export`, { json: { ids: [videoId] } });
    const ctV = vexp.headers.get('content-type') || '';
    ok('POST videos/export 200+zip', vexp.status === 200 && ctV.includes('zip'), `${ctV}, ${vexp.data.length}B`);
  } else {
    ok('videos/export（视频过大跳过）', true, 'skipped');
  }

  console.log('== 7. 上传 + 批量删除（自清理） ==');
  const jpeg = await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 0, g: 180, b: 255 } },
  }).jpeg().toBuffer();
  const form = new FormData();
  form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), '联调测试.jpg');
  form.append('deviceId', 'test-device-001');
  form.append('remark', '联调上传测试');
  const up = await fetch(`${IMG}/api/v1/images`, { method: 'POST', body: form });
  const upData = await up.json();
  ok('POST images 上传', up.status === 200 && upData.success && upData.data.id > 0, `id=${upData.data.id}`);
  if (upData.data?.id) {
    const bd = await call('POST', `${IMG}/api/v1/images/batch-delete`, { json: { ids: [upData.data.id] } });
    ok('POST images/batch-delete', bd.status === 200 && bd.data.data.deleted === 1);
    const gone = await call('GET', `${IMG}/api/v1/images/${upData.data.id}`);
    ok('删除后详情 404', gone.status === 404);
  }

  console.log('== 8. 清理测试标签 ==');
  if (tagId) {
    const td = await call('DELETE', `${IMG}/api/v1/tags/${tagId}`);
    ok('DELETE /tags/:id', td.status === 200 && td.data.success);
  }

  // 清理临时 zip
  const zipPath = path.join(__dirname, 'tmp-export-test.zip');
  if (fs.existsSync(zipPath)) {
    // 留待外层 PowerShell 用 Expand-Archive 校验完整性
    console.log(`临时 zip 保留待校验: ${zipPath}`);
  }

  console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('脚本异常:', e);
  process.exit(1);
});
