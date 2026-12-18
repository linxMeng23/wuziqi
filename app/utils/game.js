const BOARD_SIZE = 15

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function formatClock(totalSeconds) {
  const s = Math.max(0, Math.ceil(Number(totalSeconds) || 0))
  return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60)
}

function normalizeCode(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/[^0-9]/g, '')
    .slice(0, 6)
}

function buildRows(moves, lastIndex) {
  const list = Array.isArray(moves) ? moves : []
  const occupied = {}
  for (let i = 0; i < list.length; i++) {
    const m = list[i]
    if (!m || typeof m.x !== 'number' || typeof m.y !== 'number') continue
    occupied[m.x + ',' + m.y] = {
      c: m.c === 'black' ? 'b' : 'w',
      last: i === lastIndex,
    }
  }
  const rows = []
  for (let y = 0; y < BOARD_SIZE; y++) {
    const cells = []
    for (let x = 0; x < BOARD_SIZE; x++) {
      const hit = occupied[x + ',' + y]
      cells.push({
        x: x,
        y: y,
        c: hit ? hit.c : '',
        last: hit ? hit.last : false,
        star: (x === 7 && y === 7) || ((x === 3 || x === 11) && (y === 3 || y === 11)),
      })
    }
    rows.push({ y: y, cells: cells })
  }
  return rows
}

function parseServerNow(serverNow) {
  if (!serverNow) return NaN
  const t = new Date(serverNow).getTime()
  return isNaN(t) ? NaN : t
}

function deriveView(room, myColor, myId, serverOffsetMs, nowMs) {
  const safeRoom = room || {}
  const moves = Array.isArray(safeRoom.moves) ? safeRoom.moves : []
  const total = moves.length
  const last = total > 0 ? moves[total - 1] : null
  const status = safeRoom.status || ''
  const turn = safeRoom.turn || ''
  const playing = status === 'playing'
  const finished = status === 'finished'
  const waiting = status === 'waiting'

  const myTurn = playing && !!myColor && turn === myColor
  const oppColor = myColor === 'black' ? 'white' : myColor === 'white' ? 'black' : ''

  const deadlineMs = safeRoom.move_deadline ? new Date(safeRoom.move_deadline).getTime() : 0
  const hasDeadline = playing && !isNaN(deadlineMs) && deadlineMs > 0
  const nowAtServer = nowMs + (Number(serverOffsetMs) || 0)
  const remainMs = hasDeadline ? Math.max(0, deadlineMs - nowAtServer) : 0
  const remainSec = hasDeadline ? Math.ceil(remainMs / 1000) : 0

  const undoBy = safeRoom.undo_req_by || ''
  const undoIncoming = playing && !!undoBy && !!myId && undoBy !== myId
  const undoWaiting = playing && !!undoBy && undoBy === myId
  const canUndo = playing && total > 0 && !!last && last.c === myColor && !undoBy && !safeRoom.draw_req_by

  const drawBy = safeRoom.draw_req_by || ''
  const drawIncoming = playing && !!drawBy && !!myId && drawBy !== myId
  const drawWaiting = playing && !!drawBy && drawBy === myId
  const canDraw = playing && !!myColor && !undoBy && !drawBy

  const rematchBy = safeRoom.rematch_req_by || ''
  const rematchWaiting = finished && !!rematchBy && rematchBy === myId
  const rematchIncoming = finished && !!rematchBy && rematchBy !== myId

  let resultTitle = ''
  let resultDetail = ''
  let resultTone = ''
  if (finished) {
    const isDraw = safeRoom.winner === 'draw'
    const iWon = !!safeRoom.winner && safeRoom.winner === myColor
    if (isDraw) {
      resultTitle = '和棋'
      resultTone = 'draw'
      resultDetail = '双方同意求和，握手言和'
    } else {
      resultTitle = iWon ? '你赢了' : '你输了'
      resultTone = iWon ? 'win' : 'lose'
      if (safeRoom.win_reason === 'five') {
        resultDetail = iWon ? '五子连珠，拿下这一局' : '对方先连成五子'
      } else if (safeRoom.win_reason === 'resign') {
        resultDetail = iWon ? '对方认输' : '你选择了认输'
      } else if (safeRoom.win_reason === 'timeout') {
        resultDetail = iWon ? '对方思考超时' : '落子超时判负'
      } else {
        resultDetail = '对局结束'
      }
    }
  }

  let turnText = ''
  if (waiting) {
    turnText = '等待对手加入'
  } else if (playing) {
    turnText = myTurn ? '轮到你落子' : '等待对方落子'
  } else if (finished) {
    turnText = '对局结束'
  }

  const statusLabel = waiting ? '等待对手' : playing ? '对局进行中' : finished ? '对局结束' : ''

  return {
    rows: buildRows(moves, total - 1),
    movesCount: total,
    turn: turn,
    statusLabel: statusLabel,
    myTurn: myTurn,
    myColorText: myColor === 'black' ? '你执黑' : myColor === 'white' ? '你执白' : '',
    oppColor: oppColor,
    remainSec: remainSec,
    remainText: hasDeadline ? formatClock(remainSec) : '--:--',
    remainDanger: hasDeadline && remainSec <= 20,
    undoIncoming: undoIncoming,
    undoWaiting: undoWaiting,
    canUndo: canUndo,
    drawIncoming: drawIncoming,
    drawWaiting: drawWaiting,
    canDraw: canDraw,
    rematchWaiting: rematchWaiting,
    rematchIncoming: rematchIncoming,
    canResign: playing && !!myColor,
    resultTitle: resultTitle,
    resultDetail: resultDetail,
    resultTone: resultTone,
    turnText: turnText,
  }
}

module.exports = {
  BOARD_SIZE: BOARD_SIZE,
  formatClock: formatClock,
  normalizeCode: normalizeCode,
  parseServerNow: parseServerNow,
  buildRows: buildRows,
  deriveView: deriveView,
}
