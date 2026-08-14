// SFC 编译校验：parse + compileScript + compileTemplate（进程内，无子进程 spawn）
const fs = require('fs');
const path = require('path');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');

const root = path.resolve(__dirname, '..', 'dualcom-webview/web/src');
const files = [];

(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p);
    else if (name.endsWith('.vue')) files.push(p);
  }
})(root);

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
    console.log('OK  ', path.relative(root, f));
  } catch (e) {
    failed++;
    console.error('FAIL', path.relative(root, f));
    console.error('     ', String(e.message).split('\n').slice(0, 6).join('\n     '));
  }
}
console.log(`\n${files.length - failed}/${files.length} files compiled, ${failed} failed`);
process.exit(failed ? 1 : 0);
