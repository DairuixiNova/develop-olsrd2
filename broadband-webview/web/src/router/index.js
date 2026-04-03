import { createRouter, createWebHistory } from 'vue-router';
import Dashboard from '../views/Dashboard.vue';
import StreamManage from '../views/StreamManage.vue';

const routes = [
  {
    path: '/',
    name: 'Dashboard',
    component: Dashboard
  },
  {
    path: '/streams',
    name: 'StreamManage',
    component: StreamManage
  }
];

const router = createRouter({
  history: createWebHistory(),
  routes
});

export default router;
