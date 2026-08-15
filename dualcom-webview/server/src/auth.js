/**
 * 鉴权预留中间件
 *
 * 配置 DUALCOM_UPLOAD_TOKEN 后，写操作（上传/删除）需携带
 * `Authorization: Bearer {token}`；未配置时空实现直接放行。
 * dualcom 安卓端暂不带 token，默认（空）即不校验。
 */

const config = require('./config');

function requireAuth(req, res, next) {
  if (!config.uploadToken) return next();
  const header = req.get('authorization') || '';
  if (header === `Bearer ${config.uploadToken}`) return next();
  return res.status(401).json({ success: false, error: '未授权' });
}

module.exports = { requireAuth };
