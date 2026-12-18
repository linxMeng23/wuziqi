const { cloud } = require('../../utils/cloud')
const { deriveView, formatClock, parseServerNow } = require('../../utils/game')
const feedback = require('../../utils/feedback')
const cloudError = require('../../utils/cloud-error')
const { makeChallengeView, buildChallengeAction } = require('../../utils/friend-challenge')

const LAST_ROOM_KEY = 'gomoku_last_room'
const POLL_INTERVAL = 1200
const TICK_INTERVAL = 250

// 服务端 int 在不同 SDK 版本中可能是数字或数字字符串，不能把空值当成 0。
function validInt(value, min) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^[0-9]+$/.test(value))) return false
  return Number.isSafeInteger(Number(value)) && Number(value) >= min
}

function validSnapshot(room, expectedId) {
  return !!room && room.id != null && (expectedId == null || String(room.id) === String(expectedId)) &&
    validInt(room.round, 1) && validInt(room.version, 0)
}

// 新版可两人先入座再准备；即便挑战数据缺失，也不能误显示邀请或解散。
function isPreparing(room) {
  return room.status === 'preparing' || (room.status === 'waiting' &&
    !!room.host_id && !!room.guest_id && room.host_id !== room.guest_id)
}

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
    challengeView: null,
    challengePreparing: false,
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
    this.lastServerTime = -Infinity
    this.pollTimer = null
    this.tickTimer = null
    this.syncRequest = null
    this.unloaded = false
    this.visibilityEpoch = 0
    this.resumePending = false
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
    const resumed = !this.visible
    this.visible = true
    // 恢复前台时立即重新读取。两种情况需要同步：
    // 1) 身份已确认且已有房间；
    // 2) 页面在 boot 的登录校验完成前就切到了后台，当时无法启动同步，
    //    由 enterRoom 记下 resumePending，回到前台后在这里补上。
    if (resumed && this.roomId && (this.myId || this.resumePending)) {
      if (this.myId) this.syncRoom(true)
      else this.enterRoom()
    }
  },

  onHide() {
    this.visible = false
    this.visibilityEpoch++
    this.syncRequest = null
    this.stopTimers()
  },

  onUnload() {
    this.unloaded = true
    this.onHide()
  },

  boot() {
    this.setData({ phase: 'loading', errorMsg: '', loginError: '' })
    cloud.auth.getSession().then((res) => {
      if (this.unloaded) return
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
    // 页面不可见时 syncRoom 会直接返回且不启动定时器。
    // 记下待恢复标记，交给 onShow 在回到前台后重新进入，避免卡在 loading。
    if (!this.visible) {
      this.resumePending = true
      return Promise.resolve()
    }
    this.resumePending = false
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
        if (this.unloaded) return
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
          if (this.unloaded) return
          const error = result && result.error
          if (error) {
            this.setData({ loggingIn: false, loginError: cloudError.messageFrom(error, '登录失败，请重试') })
            return
          }
          // 不信任登录响应里的 user，重新读取会话确认身份确实已生效
          return cloud.auth.getSession().then((sessRes) => {
            if (this.unloaded) return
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
        if (this.unloaded) return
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
    if (isNaN(t) || t < this.lastServerTime) return this.serverOffset
    this.lastServerTime = t
    return t - Date.now()
  },

  applySnapshot(data) {
    const room = data && data.room
    if (this.unloaded || !validSnapshot(room, this.roomId)) return false
    const round = Number(room.round)
    const version = Number(room.version)
    if (this.room) {
      const previousRound = Number(this.room.round)
      if (round < previousRound || (round === previousRound && version < this.lastVersion)) return false
      // 轮询和操作可交错返回；相同版本只校时，不重复重绘棋盘或触发反馈。
      if (round === previousRound && version === this.lastVersion && (data.my_color || '') === this.myColor) {
        this.serverOffset = this.offsetFrom(data)
        if (this.data.phase !== 'room') this.renderRoom()
        else if (this.data.netWarn) this.setData({ netWarn: false })
        return true
      }
    }
    this.room = room
    this.myColor = data.my_color || ''
    this.serverOffset = this.offsetFrom(data)
    this.roomId = room.id
    this.lastVersion = version
    try {
      wx.setStorageSync(LAST_ROOM_KEY, room.id)
    } catch (e) {
      // 仅用于快捷回到上一局
    }
    this.renderRoom()
    this.notifyIfNeeded(room)
    return true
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
      challengeView: makeChallengeView(room, this.myColor, this.myId),
      challengePreparing: isPreparing(room),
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
      if (this.unloaded) return
      const error = res && res.error
      const data = res && res.data
      if (error || !data || !data.room) {
        this.setData({
          phase: 'error',
          errorMsg: cloudError.messageFrom(error, '加入房间失败，请核对房间号'),
        })
        return
      }
      if (!this.applySnapshot(data)) {
        this.setData({ phase: 'error', errorMsg: '房间数据异常，请重试' })
        return
      }
      this.pendingCode = ''
      this.startTimers()
    })
  },

  syncRoom(initial) {
    if (!this.visible || this.unloaded || !this.myId || !this.roomId || this.syncRequest) return Promise.resolve()
    if (!initial && this.data.phase !== 'room') return Promise.resolve()
    const roomId = this.roomId
    const roomAtStart = this.room
    // 隐藏/退出会撤销此标记；迟到的回调不能影响新一轮同步或重建定时器。
    const request = {}
    this.syncRequest = request
    const finish = (res) => {
      if (this.syncRequest !== request) return
      this.syncRequest = null
      if (!this.visible || this.unloaded || String(this.roomId) !== String(roomId)) return
      const error = res && res.error
      const data = res && res.data
      if (error || !data || !data.room) {
        if (this.room !== roomAtStart) {
          if (!this.pollTimer) this.startTimers()
          return
        }
        if (cloudError.isNetworkError(error)) {
          if (this.room) {
            this.setData({ netWarn: true })
          } else {
            this.setData({ phase: 'error', errorMsg: '网络异常，正在自动重连…' })
          }
          if (!this.pollTimer) this.startTimers()
          return
        }
        this.stopTimers()
        if (initial) this.clearLastRoom(roomId)
        this.setData({ phase: 'error', errorMsg: cloudError.messageFrom(error, '房间不存在或已解散') })
        return
      }
      if (!validSnapshot(data.room, roomId)) {
        this.stopTimers()
        this.setData({ phase: 'error', errorMsg: '房间数据异常，请重试' })
        return
      }
      this.applySnapshot(data)
      if (!this.pollTimer) this.startTimers()
    }
    return cloud.database.rpc('gomoku_sync', { p_room_id: roomId }).then(
      finish, () => finish({ error: { status: 0 } }),
    )
  },

  startTimers() {
    this.stopTimers()
    if (!this.visible) return
    this.pollTimer = setInterval(() => {
      this.syncRoom(!this.room)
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
    if (!this.visible || this.unloaded || this.data.submitting) return Promise.resolve(false)
    const epoch = this.visibilityEpoch
    this.setData({ submitting: true })
    const finish = (res) => {
      if (this.unloaded) return false
      this.setData({ submitting: false })
      if (epoch !== this.visibilityEpoch) {
        if (this.visible) this.syncRoom(true)
        return false
      }
      const error = res && res.error
      const data = res && res.data
      if (error || !data) {
        toast(cloudError.messageFrom(error, '操作失败，请重试'))
        if (!cloudError.isNetworkError(error)) this.syncRoom(false)
        return false
      }
      if (!this.applySnapshot(data)) return false
      if (successToast) toast(successToast)
      return true
    }
    return cloud.database.rpc(name, params).then(finish, () => finish({ error: { status: 0 } }))
  },

  onChallengeAction(event) {
    if (this.data.phase !== 'room' || this.data.submitting) return
    const params = buildChallengeAction(this.data.challengeView, event && event.detail)
    if (!params) return
    return this.runAction('gomoku_friend_challenge_v1', params)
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
      if (next && next.round > previousRound && isPreparing(next)) {
        toast('已进入下一局准备阶段')
      } else if (next && next.status === 'playing' && next.round > previousRound) {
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
    if (!room || room.status !== 'waiting' || isPreparing(room) || this.data.submitting) return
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
    const epoch = this.visibilityEpoch
    this.setData({ submitting: true })
    return cloud.database.rpc('gomoku_cancel_room', { p_room_id: room.id }).then((res) => {
      if (this.unloaded) return
      const error = res && res.error
      this.setData({ submitting: false })
      if (epoch !== this.visibilityEpoch) return
      if (error) {
        toast(cloudError.messageFrom(error, '解散失败，请重试'))
        return
      }
      this.clearLastRoom(room.id)
      this.onBackHome()
    })
  },

  resignAndLeave(room) {
    if (this.data.submitting) return Promise.resolve()
    const epoch = this.visibilityEpoch
    this.setData({ submitting: true })
    return cloud.database.rpc('gomoku_resign', { p_room_id: room.id }).then((res) => {
      if (this.unloaded) return
      const error = res && res.error
      this.setData({ submitting: false })
      if (epoch !== this.visibilityEpoch) return
      if (error) {
        toast(cloudError.messageFrom(error, '操作失败，请重试'))
        return
      }
      this.onBackHome()
    })
  },

  onLeave() {
    const room = this.room
    if (!room || room.status === 'finished' || isPreparing(room)) {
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
    // 路由切换不会同步卸载 Page，先作废本页的请求。
    this.onHide()
    wx.reLaunch({ url: '/pages/index/index', fail: () => { if (!this.unloaded) this.onShow() } })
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
