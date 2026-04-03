const fs = require('fs');
const path = require('path');

const paths = [
  'broadband-webview/server/node_modules',
  'broadband-webview/web/node_modules',
  'broadband-webview/node_modules',
  'narrowband-webview/node_modules',
  'unified-webview/node_modules',
  'node_modules'
];

paths.forEach(p => {
  try {
    if (fs.existsSync(p)) {
      fs.rmSync(p, { recursive: true, force: true });
      console.log('Removed:', p);
    }
  } catch (e) {
    console.error('Failed to remove:', p, e.message);
  }
});

console.log('Done');
