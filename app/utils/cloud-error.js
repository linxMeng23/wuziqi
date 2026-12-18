// 云 SDK 的 rpc()/getSession() 在失败时也总是 resolve（不 reject），
// 因此错误必须从 res.error 里读取，而不能依赖 .catch()。
// 网络层失败时 error.message 是英文通用文案（如 "Error: wx.request failed: ..."），
// 后端 RAISE EXCEPTION 的中文消息会原样放在 error.message 里。

const NETWORK_FALLBACK = '网络异常，请检查网络后重试'

function isNetworkError(error) {
  if (!error) return false
  const msg = String(error.message || '')
  if (/wx\.request failed/i.test(msg)) return true
  if (/request:fail/i.test(msg)) return true
  if (/Failed to fetch/i.test(msg)) return true
  if (/network/i.test(msg) && !/[\u4e00-\u9fa5]/.test(msg)) return true
  const status = Number(error.status)
  return status === 0
}

function looksLikeChinese(text) {
  return /[\u4e00-\u9fa5]/.test(String(text || ''))
}

// 把 SDK 的 res.error 归一化为一句可直接展示给用户的中文提示。
function messageFrom(error, fallback) {
  if (!error) return fallback || '操作失败，请重试'
  if (isNetworkError(error)) return NETWORK_FALLBACK
  const msg = error.message
  if (typeof msg === 'string' && looksLikeChinese(msg)) return msg
  const code = typeof error.code === 'string' ? error.code : ''
  if (code === 'UNAUTHORIZED' || code === 'LOGIN_REQUIRED') return '登录已过期，请重新登录'
  if (code === 'DATABASE_28000') return '请先登录'
  return fallback || '操作失败，请重试'
}

function isAuthError(error) {
  if (!error) return false
  const code = typeof error.code === 'string' ? error.code : ''
  if (code === 'UNAUTHORIZED' || code === 'LOGIN_REQUIRED' || code === 'DATABASE_28000') return true
  const status = Number(error.status)
  return status === 401
}

module.exports = {
  NETWORK_FALLBACK: NETWORK_FALLBACK,
  messageFrom: messageFrom,
  isNetworkError: isNetworkError,
  isAuthError: isAuthError,
}
