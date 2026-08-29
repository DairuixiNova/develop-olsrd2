import { createApp } from 'vue';
import './edge-minimize-workaround.js';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import 'element-plus/theme-chalk/dark/css-vars.css';
import zhCn from 'element-plus/dist/locale/zh-cn.mjs';
import App from './App.vue';
import router from './router';
import './styles/dashboard.scss';
import './styles/field.css';

const app = createApp(App);

// 全局错误处理
app.config.errorHandler = (err, instance, info) => {
  console.error('[Vue Error]', err, 'Info:', info);
};

app.use(ElementPlus, { locale: zhCn });
app.use(router);

app.mount('#app');
