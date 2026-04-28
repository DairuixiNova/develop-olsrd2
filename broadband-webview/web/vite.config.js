import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import fs from 'fs';
import path from 'path';

const sslCert = path.resolve(__dirname, '../../ssl/cert.pem');
const sslKey = path.resolve(__dirname, '../../ssl/key.pem');

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    https: fs.existsSync(sslCert)
      ? { cert: fs.readFileSync(sslCert), key: fs.readFileSync(sslKey) }
      : false,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true
      },
      '/live': {
        target: 'http://127.0.0.1:8082',
        changeOrigin: true,
        ws: true
      },
      '/index/api': {
        target: 'http://127.0.0.1:8082',
        changeOrigin: true
      }
    }
  }
});
