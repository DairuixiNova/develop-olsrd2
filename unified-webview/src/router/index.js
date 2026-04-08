import { createRouter, createWebHistory } from "vue-router";
import { Dashboard as BroadbandDashboard } from "../modules/broadband";
import { Dashboard as NarrowbandDashboard } from "../modules/narrowband";
import { MqttDashboard } from "../modules/mqtt";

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
  },
  {
    path: "/mqtt",
    name: "MqttDashboard",
    component: MqttDashboard
  }
];

const router = createRouter({
  history: createWebHistory(),
  routes
});

export default router;
