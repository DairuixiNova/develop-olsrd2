// SFC 编译校验：parse + compileScript + compileTemplate（进程内，无子进程 spawn）
// 覆盖所有子项目前端源码，与 unified-webview 实际 re-export 的组件范围保持一致
const fs = require('fs');
const path = require('path');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');

const roots = [
  'broadband-webview/web/src',
  'narrowband-webview/web/src',
  'mqtt-webview/frontend/src',
  'dualcom-webview/web/src',
  'unified-webview/src'
].map((r) => path.resolve(__dirname, '..', r));

const files = [];
for (const root of roots) {
  if (!fs.existsSync(root)) {
    console.warn('跳过（目录不存在）:', root);
    continue;
  }
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name.endsWith('.vue')) files.push(p);
    }
  })(root);
}

const projectRoot = path.resolve(__dirname, '..');
let failed = 0;
for (const f of files) {
  const src = fs.readFileSync(f, 'utf-8');
  try {
    const { descriptor, errors } = parse(src, { filename: f });
    if (errors.length) throw new Error(errors.map((e) => e.message).join('; '));
    if (descriptor.scriptSetup || descriptor.script) {
      compileScript(descriptor, { id: 'x' });
    }
    if (descriptor.template) {
      const r = compileTemplate({
        source: descriptor.template.content,
        filename: f,
        id: 'x',
        compilerOptions: { isCustomElement: () => false },
      });
      if (r.errors.length) throw new Error(r.errors.map((e) => (e.message || e)).join('; '));
    }
    console.log('OK  ', path.relative(projectRoot, f));
  } catch (e) {
    failed++;
    console.error('FAIL', path.relative(projectRoot, f));
    console.error('     ', String(e.message).split('\n').slice(0, 6).join('\n     '));
  }
}
console.log(`\n${files.length - failed}/${files.length} files compiled, ${failed} failed`);
process.exit(failed ? 1 : 0);
