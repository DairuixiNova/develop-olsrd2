import { createRouter, createWebHistory } from "vue-router";
import { Dashboard as BroadbandDashboard } from "../modules/broadband";
import { Dashboard as NarrowbandDashboard } from "../modules/narrowband";

const routes = [
  {
    path: "/",
    redirect: "/broadband"
  },
  {
    path: "/broadband",
    name: "BroadbandDashboard",
    component: BroadbandDashboard
  },
  {
    path: "/narrowband",
    name: "Narrowband",
    component: NarrowbandDashboard
  }
];

const router = createRouter({
  history: createWebHistory(),
  routes
});

export default router;
