const SETTINGS_KEY = 'gomoku_settings'

const DEFAULTS = {
  sound: true,
  vibrate: true,
  confirmMove: false,
}

function readSettings() {
  let saved = null
  try {
    saved = wx.getStorageSync(SETTINGS_KEY)
  } catch (e) {
    saved = null
  }
  return Object.assign({}, DEFAULTS, saved && typeof saved === 'object' ? saved : {})
}

function writeSettings(settings) {
  try {
    wx.setStorageSync(SETTINGS_KEY, settings)
  } catch (e) {
    // 设置仅保存在本机，写入失败不影响对局
  }
}

function playTone(kind) {
  try {
    const ctx = wx.createInnerAudioContext()
    ctx.src = '/assets/sfx/' + kind + '.wav'
    ctx.volume = 0.6
    ctx.play()
    ctx.onEnded(() => ctx.destroy())
    ctx.onError(() => ctx.destroy())
  } catch (e) {
    // 音频不可用时静默忽略
  }
}

function giveFeedback(kind, settings) {
  if (!settings) return
  if (settings.vibrate) {
    try {
      wx.vibrateShort({ type: 'light' })
    } catch (e) {
      // 不支持振动时忽略
    }
  }
  if (settings.sound) playTone(kind)
}

module.exports = {
  DEFAULTS: DEFAULTS,
  readSettings: readSettings,
  writeSettings: writeSettings,
  giveFeedback: giveFeedback,
}
