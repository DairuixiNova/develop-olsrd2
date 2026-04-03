module.exports = {
  // ZLMediaKit API配置
  zlmediakit: {
    host: process.env.ZLM_HOST || '127.0.0.1',
    port: process.env.ZLM_PORT || 8082,
    secret: process.env.ZLM_SECRET || 'BxvPIzwKmAY90pFDssPMyYy50PHEf2h4'
  },
  // 服务器配置
  server: {
    port: process.env.PORT || 8080
  },
  // 流配置
  stream: {
    app: 'live',  // ZLMediaKit应用名
    defaultRtspPort: 554
  }
};
