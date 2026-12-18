const { cloud } = require('../../utils/cloud')
const { deriveView, formatClock, parseServerNow } = require('../../utils/game')
const feedback = require('../../utils/feedback')
const cloudError = require('../../utils/cloud-error')

const LAST_ROOM_KEY = 'gomoku_last_room'
const POLL_INTERVAL = 1200
const TICK_INTERVAL = 250

function toast(title) {
  wx.showToast({ title: title, icon: 'none', duration: 1800 })
}

function sessionUserId(res) {
  const sess = res && res.data
  return sess && sess.user && sess.user.id ? String(sess.user.id) : ''
}

Page({
  data: {
    phase: 'loading',
    errorMsg: '',
    loggingIn: false,
    loginError: '',
    roomId: null,
    roomCode: '',
    status: '',
    statusLabel: '',
    round: 1,
    turn: '',
    rows: [],
    myColor: '',
    myColorText: '',
    movesCount: 0,
    isMyTurn: false,
    remainText: '--:--',
    remainDanger: false,
    undoIncoming: false,
    undoWaiting: false,
    canUndo: false,
    drawIncoming: false,
    drawWaiting: false,
    canDraw: false,
    canResign: false,
    rematchWaiting: false,
    rematchIncoming: false,
    resultTitle: '',
    resultDetail: '',
    resultTone: '',
    turnText: '',
    netWarn: false,
    submitting: false,
    menuOpen: false,
    settingsOpen: false,
    settings: feedback.DEFAULTS,
  },

  onLoad(options) {
    this.room = null
    this.myColor = ''
    this.myId = ''
    this.serverOffset = 0
    this.pollTimer = null
    this.tickTimer = null
    this.polling = false
    this.lastVersion = -1
    this.pendingCode = ''
    this.roomId = null
    this.invalidCode = false
    this.notifiedStatus = ''
    this.lastSeenMoveCount = 0
    this.visible = true
    this.zeroTriggered = false

    const settings = feedback.readSettings()
    this.settings = settings
    this.setData({ settings: settings })

    const opts = options || {}
    const rawCode = String(opts.code || '').replace(/[^0-9]/g, '')
    if (opts.code && /^\d{6}$/.test(rawCode)) {
      this.pendingCode = rawCode
    } else if (opts.code) {
      // 分享链接里的房间号不合法：不发请求，直接走错误分支
      this.invalidCode = true
    } else if (opts.id) {
      const id = Number(opts.id)
      if (id > 0) this.roomId = id
    }
    this.boot()
  },

  onShow() {
    this.visible = true
    // 页面重新可见时，不依赖当前 phase：只要已有房间就立即同步一次，
    // 由 syncRoom 决定是否重建定时器，避免 loading 阶段切后台后卡死。
    if (this.roomId) this.syncRoom(true)
  },

  onHide() {
    this.visible = false
    this.stopTimers()
  },

  onUnload() {
    this.visible = false
    this.stopTimers()
  },

  boot() {
    this.setData({ phase: 'loading', errorMsg: '', loginError: '' })
    cloud.auth.getSession().then((res) => {
      const uid = sessionUserId(res)
      if (!uid) {
        this.setData({ phase: 'needLogin' })
        return
      }
      this.myId = uid
      this.enterRoom()
    })
  },

  enterRoom() {
    if (this.invalidCode) {
      this.setData({ phase: 'error', errorMsg: '邀请链接无效，请向好友重新索取房间号' })
      return Promise.resolve()
    }
    if (this.pendingCode) {
      return this.joinByCode(this.pendingCode)
    }
    if (this.roomId) {
      return this.syncRoom(true)
    }
    this.setData({ phase: 'error', errorMsg: '缺少房间信息，请返回大厅重新进入' })
    return Promise.resolve()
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
            const uid = sessionUserId(sessRes)
            if (!uid) {
              this.setData({ loggingIn: false, loginError: '登录未生效，请重试' })
              return
            }
            this.myId = uid
            this.setData({ loggingIn: false, loginError: '', phase: 'loading' })
            this.enterRoom()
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

  offsetFrom(data) {
    const t = parseServerNow(data && data.server_now)
    return isNaN(t) ? this.serverOffset : t - Date.now()
  },

  applySnapshot(data) {
    const room = data && data.room
    if (!room) return
    this.room = room
    this.myColor = data.my_color || ''
    this.serverOffset = this.offsetFrom(data)
    this.roomId = room.id
    this.lastVersion = room.version
    try {
      wx.setStorageSync(LAST_ROOM_KEY, room.id)
    } catch (e) {
      // 仅用于快捷回到上一局
    }
    this.renderRoom()
    this.notifyIfNeeded(room)
  },

  renderRoom() {
    if (!this.room) return
    const room = this.room
    const view = deriveView(room, this.myColor, this.myId, this.serverOffset, Date.now())
    this.setData({
      phase: 'room',
      errorMsg: '',
      roomId: room.id,
      roomCode: room.room_code,
      status: room.status,
      statusLabel: view.statusLabel,
      round: room.round,
      turn: view.turn,
      rows: view.rows,
      myColor: this.myColor,
      myColorText: view.myColorText,
      movesCount: view.movesCount,
      isMyTurn: view.myTurn,
      remainText: view.remainText,
      remainDanger: view.remainDanger,
      undoIncoming: view.undoIncoming,
      undoWaiting: view.undoWaiting,
      canUndo: view.canUndo,
      drawIncoming: view.drawIncoming,
      drawWaiting: view.drawWaiting,
      canDraw: view.canDraw,
      canResign: view.canResign,
      rematchWaiting: view.rematchWaiting,
      rematchIncoming: view.rematchIncoming,
      resultTitle: view.resultTitle,
      resultDetail: view.resultDetail,
      resultTone: view.resultTone,
      turnText: view.turnText,
      netWarn: false,
    })
  },

  notifyIfNeeded(room) {
    const moves = Array.isArray(room.moves) ? room.moves : []
    if (room.status === 'playing' && moves.length > this.lastSeenMoveCount) {
      const lastMove = moves[moves.length - 1]
      this.lastSeenMoveCount = moves.length
      if (lastMove && lastMove.c !== this.myColor) feedback.giveFeedback('move', this.settings)
    } else if (moves.length < this.lastSeenMoveCount) {
      this.lastSeenMoveCount = moves.length
    }
    if (room.status === 'playing') {
      this.notifiedStatus = 'playing'
    } else if (room.status === 'finished' && this.notifiedStatus !== 'finished') {
      this.notifiedStatus = 'finished'
      const isDraw = room.winner === 'draw'
      const iWon = room.winner === this.myColor
      feedback.giveFeedback(isDraw ? 'notify' : iWon ? 'win' : 'lose', this.settings)
    }
  },

  joinByCode(code) {
    this.setData({ phase: 'loading', errorMsg: '' })
    return cloud.database.rpc('gomoku_join_room', { p_code: code }).then((res) => {
      const error = res && res.error
      const data = res && res.data
      if (error || !data || !data.room) {
        this.setData({
          phase: 'error',
          errorMsg: cloudError.messageFrom(error, '加入房间失败，请核对房间号'),
        })
        return
      }
      this.pendingCode = ''
      this.applySnapshot(data)
      this.startTimers()
    })
  },

  syncRoom(initial) {
    if (!this.roomId) return Promise.resolve()
    if (!initial && (this.polling || this.data.phase !== 'room')) return Promise.resolve()
    this.polling = true
    return cloud.database.rpc('gomoku_sync', { p_room_id: this.roomId }).then((res) => {
      this.polling = false
      const error = res && res.error
      const data = res && res.data
      if (error || !data || !data.room) {
        if (cloudError.isNetworkError(error)) {
          // 网络问题不改变对局状态，只提示；轮询继续尝试恢复
          if (initial) {
            this.setData({ phase: 'error', errorMsg: cloudError.messageFrom(error) })
          } else {
            this.setData({ netWarn: true })
          }
          return
        }
        const msg = cloudError.messageFrom(error, '房间不存在或已解散')
        this.stopTimers()
        if (initial) this.clearLastRoom(this.roomId)
        this.setData({ phase: 'error', errorMsg: msg })
        return
      }
      const changed = data.room.version !== this.lastVersion || data.my_color !== this.myColor
      if (initial || changed) {
        this.applySnapshot(data)
      } else {
        this.serverOffset = this.offsetFrom(data)
        if (this.data.netWarn) this.setData({ netWarn: false })
      }
      if (!this.pollTimer) this.startTimers()
    })
  },

  startTimers() {
    this.stopTimers()
    if (!this.visible) return
    this.pollTimer = setInterval(() => {
      this.syncRoom(false)
    }, POLL_INTERVAL)
    this.tickTimer = setInterval(() => {
      this.tickClock()
    }, TICK_INTERVAL)
    this.tickClock()
  },

  stopTimers() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.tickTimer) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
  },

  tickClock() {
    const room = this.room
    if (!room || this.data.phase !== 'room' || room.status !== 'playing' || !room.move_deadline) return
    const deadlineMs = new Date(room.move_deadline).getTime()
    if (isNaN(deadlineMs)) return
    const remainMs = Math.max(0, deadlineMs - (Date.now() + this.serverOffset))
    const remainSec = Math.ceil(remainMs / 1000)
    const text = formatClock(remainSec)
    const danger = remainSec <= 20
    if (text !== this.data.remainText || danger !== this.data.remainDanger) {
      this.setData({ remainText: text, remainDanger: danger })
    }
    // 倒计时归零后主动触发一次同步，让服务端立即结算超时，而不是等下一个轮询周期
    if (remainSec === 0 && !this.zeroTriggered) {
      this.zeroTriggered = true
      this.syncRoom(false)
    }
    if (remainSec > 0) this.zeroTriggered = false
  },

  runAction(name, params, successToast) {
    if (this.data.submitting) return Promise.resolve(false)
    this.setData({ submitting: true })
    return cloud.database.rpc(name, params).then((res) => {
      const error = res && res.error
      const data = res && res.data
      this.setData({ submitting: false })
      if (error || !data) {
        toast(cloudError.messageFrom(error, '操作失败，请重试'))
        if (!cloudError.isNetworkError(error)) this.syncRoom(false)
        return false
      }
      this.applySnapshot(data)
      if (successToast) toast(successToast)
      return true
    })
  },

  onCellTap(event) {
    if (this.data.phase !== 'room' || this.data.submitting) return
    const room = this.room
    if (!room || room.status !== 'playing') return
    if (room.undo_req_by) {
      toast(room.undo_req_by === this.myId ? '已发送悔棋请求，等待对方回应' : '请先回应对方的悔棋请求')
      return
    }
    if (room.draw_req_by) {
      toast(room.draw_req_by === this.myId ? '已发送求和请求，等待对方回应' : '请先回应对方的求和请求')
      return
    }
    if (room.turn !== this.myColor) {
      toast('还没轮到你落子')
      return
    }
    const x = Number(event.currentTarget.dataset.x)
    const y = Number(event.currentTarget.dataset.y)
    if (isNaN(x) || isNaN(y)) return
    const moves = Array.isArray(room.moves) ? room.moves : []
    for (let i = 0; i < moves.length; i++) {
      if (moves[i].x === x && moves[i].y === y) return
    }
    if (this.settings.confirmMove) {
      this.confirmMove(x, y)
      return
    }
    this.runAction('gomoku_move', { p_room_id: room.id, p_x: x, p_y: y })
  },

  confirmMove(x, y) {
    wx.showModal({
      title: '确认落子',
      content: '确定在横向第 ' + (x + 1) + ' 行、纵向第 ' + (y + 1) + ' 列落子吗？',
      confirmText: '落子',
      cancelText: '取消',
      success: (res) => {
        if (!res.confirm) return
        const room = this.room
        if (!room || room.status !== 'playing' || room.turn !== this.myColor) return
        this.runAction('gomoku_move', { p_room_id: room.id, p_x: x, p_y: y })
      },
    })
  },

  onToggleMenu() {
    this.setData({ menuOpen: !this.data.menuOpen })
  },

  noop() {
    // 用于阻止设置面板上的点击冒泡到遮罩
  },

  onMenuSettings() {
    this.setData({ menuOpen: false })
    this.onOpenSettings()
  },

  onMenuLeave() {
    this.setData({ menuOpen: false })
    this.onLeave()
  },

  onUndo() {
    const room = this.room
    if (!room || !this.data.canUndo || this.data.submitting) return
    this.runAction('gomoku_request_undo', { p_room_id: room.id }, '已发送悔棋请求')
  },

  onDraw() {
    const room = this.room
    if (!room || !this.data.canDraw || this.data.submitting) return
    this.runAction('gomoku_request_draw', { p_room_id: room.id }, '已发送求和请求')
  },

  onUndoResponse(event) {
    const room = this.room
    if (!room || !this.data.undoIncoming || this.data.submitting) return
    const accept = String(event.currentTarget.dataset.accept) === '1'
    this.runAction(
      'gomoku_respond_undo',
      { p_room_id: room.id, p_accept: accept },
      accept ? '已同意悔棋' : '已拒绝悔棋',
    )
  },

  onDrawResponse(event) {
    const room = this.room
    if (!room || !this.data.drawIncoming || this.data.submitting) return
    const accept = String(event.currentTarget.dataset.accept) === '1'
    this.runAction(
      'gomoku_respond_draw',
      { p_room_id: room.id, p_accept: accept },
      accept ? '已同意求和，本局和棋' : '已拒绝求和',
    )
  },

  onResign() {
    const room = this.room
    if (!room || room.status !== 'playing' || this.data.submitting) return
    wx.showModal({
      title: '确认认输',
      content: '认输后本局直接判负，确定认输吗？',
      confirmText: '认输',
      confirmColor: '#a8402f',
      cancelText: '继续对弈',
      success: (res) => {
        if (res.confirm) this.runAction('gomoku_resign', { p_room_id: room.id })
      },
    })
  },

  onRematch() {
    const room = this.room
    if (!room || room.status !== 'finished' || this.data.submitting) return
    if (this.data.rematchWaiting) {
      toast('已请求再来一局，等待对方同意')
      return
    }
    const previousRound = room.round
    this.runAction('gomoku_request_rematch', { p_room_id: room.id }, '').then((ok) => {
      if (!ok) return
      const next = this.room
      if (next && next.status === 'playing' && next.round > previousRound) {
        this.notifiedStatus = 'playing'
        this.lastSeenMoveCount = 0
        toast('新一局开始，双方交换黑白')
      } else {
        toast('已请求再来一局，等待对方同意')
      }
    })
  },

  onCancelRoom() {
    const room = this.room
    if (!room || room.status !== 'waiting' || this.data.submitting) return
    wx.showModal({
      title: '解散房间',
      content: '解散后房间号将失效，好友将无法加入。',
      confirmText: '解散',
      confirmColor: '#a8402f',
      success: (res) => {
        if (res.confirm) this.cancelAndLeave(room)
      },
    })
  },

  cancelAndLeave(room) {
    if (this.data.submitting) return Promise.resolve()
    this.setData({ submitting: true })
    return cloud.database.rpc('gomoku_cancel_room', { p_room_id: room.id }).then((res) => {
      const error = res && res.error
      this.setData({ submitting: false })
      if (error) {
        toast(cloudError.messageFrom(error, '解散失败，请重试'))
        return
      }
      this.clearLastRoom(room.id)
      this.stopTimers()
      wx.reLaunch({ url: '/pages/index/index' })
    })
  },

  resignAndLeave(room) {
    if (this.data.submitting) return Promise.resolve()
    this.setData({ submitting: true })
    return cloud.database.rpc('gomoku_resign', { p_room_id: room.id }).then((res) => {
      const error = res && res.error
      this.setData({ submitting: false })
      if (error) {
        toast(cloudError.messageFrom(error, '操作失败，请重试'))
        return
      }
      this.stopTimers()
      wx.reLaunch({ url: '/pages/index/index' })
    })
  },

  onLeave() {
    const room = this.room
    if (!room || room.status === 'finished') {
      this.onBackHome()
      return
    }
    const waiting = room.status === 'waiting'
    wx.showModal({
      title: waiting ? '离开房间' : '离开对局',
      content: waiting
        ? '房间还在等待对手加入。离开时要一并解散房间吗？'
        : '对局仍在进行，超时未落子会被判负。离开时要认输并离开吗？',
      cancelText: waiting ? '仅离开' : '保留对局',
      confirmText: waiting ? '解散并离开' : '认输并离开',
      confirmColor: '#a8402f',
      success: (res) => {
        if (res.confirm) {
          if (waiting) this.cancelAndLeave(room)
          else this.resignAndLeave(room)
        } else {
          this.onBackHome()
        }
      },
    })
  },

  onOpenSettings() {
    this.setData({ settingsOpen: true })
  },

  onCloseSettings() {
    this.setData({ settingsOpen: false })
  },

  onToggleSetting(event) {
    const key = String(event.currentTarget.dataset.key)
    if (key !== 'sound' && key !== 'vibrate' && key !== 'confirmMove') return
    const next = Object.assign({}, this.settings)
    next[key] = !next[key]
    this.settings = next
    feedback.writeSettings(next)
    this.setData({ settings: next })
    if (key === 'sound' && next.sound) feedback.giveFeedback('move', next)
  },

  onRetry() {
    this.boot()
  },

  onBackHome() {
    this.stopTimers()
    wx.reLaunch({ url: '/pages/index/index' })
  },

  clearLastRoom(roomId) {
    try {
      const saved = Number(wx.getStorageSync(LAST_ROOM_KEY))
      if (!roomId || saved === Number(roomId)) {
        wx.removeStorageSync(LAST_ROOM_KEY)
      }
    } catch (e) {
      // ignore storage failure
    }
  },

  onShareAppMessage() {
    const room = this.room
    if (room && room.room_code) {
      return {
        title: '五子棋对战 · 房间 ' + room.room_code + '，来和我下一局',
        path: '/pages/game/game?code=' + room.room_code,
      }
    }
    return {
      title: '五子棋对战 · 来和我下一局',
      path: '/pages/index/index',
    }
  },
})
