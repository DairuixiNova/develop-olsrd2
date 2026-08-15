const fs = require('fs');
const path = require('path');

const paths = [
  'broadband-webview/server/node_modules',
  'broadband-webview/web/node_modules',
  'broadband-webview/node_modules',
  'narrowband-webview/node_modules',
  'narrowband-webview/web/node_modules',
  'mqtt-webview/frontend/node_modules',
  'mqtt-webview/mqtt-collector/node_modules',
  'dualcom-webview/node_modules',
  'unified-webview/node_modules',
  'node_modules',
  '.npm-cache'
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
