// Pure projection of the authenticated room snapshot. Only the server draws,
// records consent and starts the turn clock; a client never reconstructs a draw.
const PRESETS = ['撒个娇', '夸对方一句', '学一声猫叫', '讲个冷笑话', '给对方起个可爱外号', '比个爱心']
const MAX_ITEMS = 6
const MAX_TEXT = 24
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/
// Immediate UX feedback only, not a moderation or payment-security boundary.
const MONEY = /[￥¥$]|转[账帐]|红包|现金|汇款|打款|付[款钱]|支付|赌[注金]|[零一二两三四五六七八九十百千万\d]\s*(?:元|块|角钱|分钱)/

function integer(value, min) {
  return Number.isSafeInteger(value) && value >= min
}

function validRoomId(id) {
  if (integer(id, 1)) return true
  // JSON APIs sometimes serialize bigint as decimal text. Never round the id.
  return typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id) &&
    (id.length < 19 || id <= '9223372036854775807')
}

function isAllowedChallengeText(value, allowCustom) {
  if (typeof value !== 'string' || value.length > 2 * MAX_TEXT || CONTROLS.test(value)) return false
  const text = value.trim()
  return !!text && Array.from(text).length <= MAX_TEXT && !MONEY.test(text) &&
    (allowCustom === true || PRESETS.indexOf(text) >= 0)
}

function normalizeItems(items, allowCustom, fromUser) {
  if (!Array.isArray(items) || items.length < 2 || items.length > MAX_ITEMS) return null
  const result = []
  for (let i = 0; i < items.length; i++) {
    const value = items[i]
    if (!isAllowedChallengeText(value, allowCustom)) return null
    const text = value.trim()
    if ((!fromUser && value !== text) || result.indexOf(text) >= 0) return null
    result.push(text)
  }
  return result
}

function votePair(pair) {
  return !!pair && typeof pair.host === 'boolean' && typeof pair.guest === 'boolean'
}

function makeChallengeView(room, myColor, myId) {
  if (!room || room.challenge_api_version !== 1 ||
      !room.capabilities || room.capabilities.friend_challenge_v1 !== true ||
      !validRoomId(room.id) || !integer(room.round, 1) || !integer(room.version, 0)) return null
  const state = room.friend_challenge
  if (!state || state.schema !== 1 || state.round !== room.round) return null
  // Roles are stable over a rematch. Colors aren't.
  if (typeof room.host_id !== 'string' || !room.host_id ||
      typeof room.guest_id !== 'string' || !room.guest_id || room.host_id === room.guest_id) return null
  const role = myId === room.host_id ? 'host' : myId === room.guest_id ? 'guest' : ''
  if (!role) return null

  const phase = state.phase
  const pregame = phase === 'offer' || phase === 'review' || phase === 'drawn'
  if (pregame) {
    if (room.status !== 'waiting' || room.move_deadline != null ||
        !Array.isArray(room.moves) || room.moves.length !== 0) return null
  } else if ((phase !== 'active' && phase !== 'skipped') ||
      (room.status !== 'playing' && room.status !== 'finished')) return null

  const allowCustom = room.capabilities.friend_challenge_custom_v1 === true
  const accepted = state.accepted
  const confirmed = state.confirmed
  if (!votePair(accepted) || !votePair(confirmed)) return null
  const proposer = state.proposer
  let candidates = []
  let selectedText = ''
  const actions = []
  if (phase === 'offer') {
    if (!Array.isArray(state.items) || state.items.length !== 0 || state.picked !== null ||
        proposer !== null || accepted.host || accepted.guest || confirmed.host || confirmed.guest) return null
    actions.push('propose', 'skip')
  } else if (phase !== 'skipped') {
    candidates = normalizeItems(state.items, allowCustom, false)
    if (!candidates || (proposer !== 'host' && proposer !== 'guest') || !accepted[proposer]) return null
    if (phase === 'review') {
      if (state.picked !== null || accepted.host && accepted.guest || confirmed.host || confirmed.guest) return null
      actions.push('propose')
      if (!accepted[role]) actions.push('accept')
      actions.push('skip')
    } else {
      if (!accepted.host || !accepted.guest || candidates.indexOf(state.picked) < 0) return null
      selectedText = state.picked
      if (phase === 'drawn') {
        if (confirmed.host && confirmed.guest) return null
        if (!confirmed[role]) actions.push('confirm')
        actions.push('skip')
      } else if (!confirmed.host || !confirmed.guest) return null
    }
  }

  let resultText = ''
  if (phase === 'active' && room.status === 'finished') {
    if (room.win_reason === 'five' && (room.winner === 'black' || room.winner === 'white') &&
        (myColor === 'black' || myColor === 'white')) {
      resultText = room.winner === myColor
        ? '本局你赢了。好友可以选择「' + selectedText + '」，也可以跳过。'
        : '本局你可以选择「' + selectedText + '」，不想做也可以跳过。'
    } else {
      selectedText = ''
      resultText = '本局不执行挑战。'
    }
  }
  return {
    enabled: true, roomId: room.id, round: room.round, version: room.version, phase: phase,
    preparing: pregame, isPlaying: room.status === 'playing', isFinished: room.status === 'finished',
    presets: PRESETS.slice(), allowCustom: allowCustom, candidates: candidates,
    selectedText: selectedText, resultText: resultText, actions: actions,
    canPropose: actions.indexOf('propose') >= 0, canAccept: actions.indexOf('accept') >= 0,
    canConfirm: actions.indexOf('confirm') >= 0, canSkip: actions.indexOf('skip') >= 0,
  }
}

function buildChallengeAction(view, detail) {
  if (!view || !view.enabled || !detail || view.roomId !== detail.roomId ||
      view.round !== detail.round || view.version !== detail.version ||
      view.actions.indexOf(detail.action) < 0) return null
  let items = null
  if (detail.action === 'propose') {
    items = normalizeItems(detail.items, view.allowCustom, true)
    if (!items) return null
  }
  // No actor, pick, votes, winner or completion proof travels from the client.
  return {
    p_room_id: view.roomId, p_round: view.round, p_version: view.version,
    p_action: detail.action, p_items: items,
  }
}

module.exports = { makeChallengeView, buildChallengeAction, isAllowedChallengeText }
