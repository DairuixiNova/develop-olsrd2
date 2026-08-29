import { createRouter, createWebHistory } from "vue-router";
import { Dashboard as BroadbandDashboard } from "../modules/broadband";
import { Dashboard as NarrowbandDashboard } from "../modules/narrowband";
import { MqttDashboard } from "../modules/mqtt";
import { FieldCollect } from "../modules/dualcom";
import { MeshTopology } from "../modules/mesh";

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
  },
  {
    path: "/dualcom",
    name: "Dualcom",
    component: FieldCollect
  },
  {
    path: "/mesh",
    name: "MeshTopology",
    component: MeshTopology
  }
];

const router = createRouter({
  history: createWebHistory(),
  routes
});

export default router;
