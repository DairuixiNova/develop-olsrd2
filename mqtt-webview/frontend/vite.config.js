import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'

// 注意：本文件为 ESM（package.json type: module），不能用 __dirname，
// 使用 import.meta.dirname（Node >= 20.11）以兼容 Vite 8 原生配置加载器
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src')
    }
  },
  server: {
    port: 5175,
    host: '0.0.0.0',
    proxy: {
      '/api/v4': {
        target: 'http://127.0.0.1:8085',
        changeOrigin: true
      },
      '/api': {
        target: 'http://127.0.0.1:8090',
        changeOrigin: true
      }
    }
  }
})