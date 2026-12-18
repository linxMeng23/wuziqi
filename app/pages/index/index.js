const { cloud } = require('../../utils/cloud')
const { normalizeCode } = require('../../utils/game')
const cloudError = require('../../utils/cloud-error')

const LAST_ROOM_KEY = 'gomoku_last_room'

function sessionUserId(res) {
  const sess = res && res.data
  return sess && sess.user && sess.user.id ? String(sess.user.id) : ''
}

Page({
  data: {
    phase: 'loading',
    loggingIn: false,
    creating: false,
    loginError: '',
    actionError: '',
    joinCode: '',
    joinError: '',
    lastRoomId: null,
    rules: [
      { id: 'board', text: '15 × 15 棋盘，黑先白后，轮流落子，落子后不能移动' },
      { id: 'win', text: '无禁手规则，横、竖、斜任意方向先连成五子（含长连）者获胜' },
      { id: 'time', text: '每步限时 2 分钟，超过时间未落子判负' },
      { id: 'ops', text: '对局中可认输、请求悔棋或求和，悔棋与求和都需对方同意' },
      { id: 'again', text: '对局结束后双方同意即可再来一局，并交换黑白' },
    ],
  },

  onLoad() {
    this.checkSession()
  },

  onShow() {
    this.refreshLastRoom()
  },

  checkSession() {
    cloud.auth.getSession().then((res) => {
      // SDK 在未登录和会话过期时都返回 { data: null, error: null }，且永不 reject，
      // 因此只认 data.user.id，其余一律视为未登录。
      const uid = sessionUserId(res)
      if (!uid) {
        this.setData({ phase: 'needLogin', loginError: '' })
        return
      }
      this.setData({ phase: 'ready', loginError: '' })
      this.refreshLastRoom()
    })
  },

  refreshLastRoom() {
    let lastRoomId = null
    try {
      const saved = wx.getStorageSync(LAST_ROOM_KEY)
      if (saved) lastRoomId = Number(saved) || null
    } catch (e) {
      lastRoomId = null
    }
    if (lastRoomId !== this.data.lastRoomId) {
      this.setData({ lastRoomId: lastRoomId })
    }
  },

  onLogin() {
    if (this.data.loggingIn) return
    this.setData({ loggingIn: true, loginError: '' })
    wx.login({
      success: (res) => {
        const code = res && res.code
        if (!code) {
          this.setData({ loggingIn: false, loginError: '微信登录失败，请重试' })
          return
        }
        let appid = ''
        try {
          appid = wx.getAccountInfoSync().miniProgram.appId
        } catch (e) {
          appid = ''
        }
        cloud.auth.signInWithWechat(code, appid).then((result) => {
          const error = result && result.error
          if (error) {
            this.setData({ loggingIn: false, loginError: cloudError.messageFrom(error, '登录失败，请重试') })
            return
          }
          // 不信任登录响应里的 user，重新读取会话确认身份确实已生效
          return cloud.auth.getSession().then((sessRes) => {
            if (!sessionUserId(sessRes)) {
              this.setData({ loggingIn: false, loginError: '登录未生效，请重试' })
              return
            }
            this.setData({ loggingIn: false, phase: 'ready', loginError: '' })
            this.refreshLastRoom()
          })
        })
      },
      fail: (err) => {
        console.error('[WorkBuddy Cloud] login failed', JSON.stringify({
          stage: 'wx.login',
          message: (err && err.errMsg) || 'wx.login failed',
        }))
        this.setData({ loggingIn: false, loginError: '微信登录失败，请重试' })
      },
    })
  },

  onCreateRoom() {
    if (this.data.creating || this.data.phase !== 'ready') return
    this.setData({ creating: true, actionError: '' })
    cloud.database.rpc('gomoku_create_room').then((res) => {
      const error = res && res.error
      const data = res && res.data
      if (error) {
        this.setData({
          creating: false,
          actionError: cloudError.messageFrom(error, '创建房间失败，请稍后重试'),
        })
        return
      }
      const room = data && data.room
      if (!room || !room.id) {
        this.setData({ creating: false, actionError: '创建房间失败，请稍后重试' })
        return
      }
      try {
        wx.setStorageSync(LAST_ROOM_KEY, room.id)
      } catch (e) {
        // 仅用于快捷回到上一局，写入失败不影响进入房间
      }
      this.setData({ creating: false })
      wx.navigateTo({ url: '/pages/game/game?id=' + room.id })
    })
  },

  onCodeInput(event) {
    const value = normalizeCode(event.detail.value)
    this.setData({ joinCode: value, joinError: '' })
    return value
  },

  onJoinRoom() {
    const code = normalizeCode(this.data.joinCode)
    if (!/^\d{6}$/.test(code)) {
      this.setData({ joinError: '请输入 6 位数字房间号' })
      return
    }
    this.setData({ joinError: '', actionError: '' })
    wx.navigateTo({ url: '/pages/game/game?code=' + code })
  },

  onContinue() {
    if (!this.data.lastRoomId) return
    wx.navigateTo({ url: '/pages/game/game?id=' + this.data.lastRoomId })
  },

  onShareAppMessage() {
    return {
      title: '五子棋对战 · 来和我下一局',
      path: '/pages/index/index',
    }
  },
})
