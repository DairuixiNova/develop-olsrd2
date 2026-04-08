<template>
  <div class="mqtt-dashboard">
    <MqttDashboard />
  </div>
</template>

<script setup>
import MqttDashboard from './views/MqttDashboard.vue'
</script>

<style scoped>
.mqtt-dashboard {
  width: 100%;
  min-height: 100vh;
  background-color: #0a0e27;
  padding: 20px;
}
</style>