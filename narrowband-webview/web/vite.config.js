import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '0.0.0.0',
    port: 5175,
    proxy: {
      '/api/narrowband': {
        target: 'http://localhost:8081',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/narrowband/, '')
      },
      '/ws/narrowband': {
        target: 'ws://localhost:8081',
        ws: true,
        rewrite: (path) => path.replace(/^\/ws\/narrowband/, '/ws/live')
      }
    }
  }
});
