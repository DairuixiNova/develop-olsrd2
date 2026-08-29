// Edge (Windows) 最小化弹回 workaround：须在应用路由/任何 history 调用前安装
// （vue-router>=4.6 隐藏时 replaceState 保存滚动 → Edge 恢复最小化窗口；详见文件头注释）
import "./edge-minimize-workaround.js";
import { createApp } from "vue";
import ElementPlus from "element-plus";
import "element-plus/dist/index.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import zhCn from "element-plus/dist/locale/zh-cn.mjs";
import App from "./App.vue";
import router from "./router/index.js";
// Global styles
import './styles/global.scss';
import "./styles/app.css";

const app = createApp(App);

// 全局错误处理
app.config.errorHandler = (err, instance, info) => {
  console.error('[Vue Error]', err, 'Info:', info);
};

app.use(ElementPlus, { locale: zhCn });
app.use(router);
app.mount("#app");