export const config = {
  // Stats Collector server
  HTTP_HOST: '0.0.0.0',
  HTTP_PORT: 8090,

  // NanoMQ broker HTTP API
  NANOMQ_API_URL: 'http://127.0.0.1:8085',
  NANOMQ_API_PATH: '/api/v4',

  // NanoMQ broker MQTT WebSocket
  MQTT_BROKER_URL: 'ws://127.0.0.1:8083/mqtt',

  // Data collection
  COLLECTION_INTERVAL_MS: 5000,

  // Data retention (days)
  RETENTION_DAYS: 7
};
