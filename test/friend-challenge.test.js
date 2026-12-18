const test = require('node:test')
const assert = require('node:assert/strict')
const { makeChallengeView, buildChallengeAction } = require('../app/utils/friend-challenge')

const PRESET = ['撒个娇', '夸对方一句']

function roomAt(phase) {
  const proposed = ['review', 'drawn', 'active'].includes(phase)
  const drawn = phase === 'drawn' || phase === 'active'
  return {
    id: 7, round: 2, version: 9, status: ['active', 'skipped'].includes(phase) ? 'playing' : 'waiting',
    host_id: 'a', guest_id: 'b', moves: [], move_deadline: null, challenge_api_version: 1,
    capabilities: { friend_challenge_v1: true },
    friend_challenge: {
      schema: 1, round: 2, phase, items: proposed ? PRESET.slice() : [],
      proposer: proposed ? 'host' : null, picked: drawn ? PRESET[1] : null,
      accepted: { host: proposed, guest: drawn }, confirmed: { host: phase === 'active', guest: phase === 'active' },
    },
  }
}
const host = room => makeChallengeView(room, 'white', 'a') // swapped colors in round 2
const guest = room => makeChallengeView(room, 'black', 'b')
function detail(view, action, items) {
  return { roomId: view.roomId, round: view.round, version: view.version, action, items }
}

test('legacy, unversioned, malformed and unauthenticated rooms do not enable the feature', () => {
  assert.equal(host(null), null)
  const r = roomAt('offer')
  for (const override of [
    { challenge_api_version: '1' }, { capabilities: {} }, { capabilities: { friend_challenge_v1: 1 } },
    { friend_challenge: null }, { friend_challenge: { ...r.friend_challenge, schema: 2 } },
    { round: 3 }, { id: 0 }, { version: -1 }, { round: 0 }, { guest_id: null },
    { guest_id: 'a' }, { host_id: '' }, { status: 'playing' }, { moves: [{}] }, { move_deadline: 'now' },
  ]) assert.equal(host({ ...r, ...override }), null)
  assert.equal(makeChallengeView(r, 'white', 'outsider'), null)
  assert.equal(buildChallengeAction(null, {}), null)
})

test('propose sends only typed compare-and-swap inputs; no actor, pick or consent overrides', () => {
  const r = roomAt('offer')
  r.id = '9007199254740993'
  const view = host(r)
  assert.equal(view.preparing, true)
  assert.equal(view.canAccept, false)
  const ev = { ...detail(view, 'propose', PRESET), picked: '自选', winner: 'white', actor: 'b' }
  assert.deepEqual(buildChallengeAction(view, ev), {
    p_room_id: r.id, p_round: 2, p_version: 9, p_action: 'propose', p_items: PRESET,
  })
  assert.notEqual(buildChallengeAction(view, ev).p_items, ev.items)
  for (const change of [{ roomId: 1 }, { round: 1 }, { version: 8 }, { version: '9' },
    { action: 'draw' }, { action: 'confirm' }]) {
    assert.equal(buildChallengeAction(view, { ...ev, ...change }), null)
  }
})

test('custom is separately negotiated, bounded and never a payment operation', () => {
  const r = roomAt('offer')
  const from = (items) => buildChallengeAction(host(r), detail(host(r), 'propose', items))
  assert.equal(from(['撒个娇', '唱两句歌']), null)
  r.capabilities.friend_challenge_custom_v1 = 'true'
  assert.equal(from(['撒个娇', '唱两句歌']), null)
  r.capabilities.friend_challenge_custom_v1 = true
  assert.deepEqual(from(['撒个娇', '  唱两句歌  ']).p_items, ['撒个娇', '唱两句歌'])
  assert.deepEqual(from(['撒个娇', '🎵'.repeat(24)]).p_items, ['撒个娇', '🎵'.repeat(24)])
  for (const invalid of [[], ['撒个娇'], ['撒个娇', '撒个娇 '], ['撒个娇', '   '],
    ['撒个娇', '转 5 块钱'], ['撒个娇', '一\n行'], ['撒个娇', false], ['撒个娇', '🎵'.repeat(25)],
    ['一', '二', '三', '四', '五', '六', '七']]) assert.equal(from(invalid), null)
})

test('review requires the other person to accept the exact displayed proposal', () => {
  const r = roomAt('review')
  const h = host(r), g = guest(r)
  assert.deepEqual(h.actions, ['propose', 'skip'])
  assert.deepEqual(g.actions, ['propose', 'accept', 'skip'])
  assert.deepEqual(buildChallengeAction(g, detail(g, 'accept', ['forged'])), {
    p_room_id: 7, p_round: 2, p_version: 9, p_action: 'accept', p_items: null,
  })
  r.version++
  r.friend_challenge.items = [PRESET[0], '比个爱心']
  assert.equal(buildChallengeAction(guest(r), detail(g, 'accept')), null)
  r.friend_challenge.accepted.guest = true
  assert.equal(guest(r), null) // both accepted must already have a locked draw
})

test('locked selection survives refresh without mutation, reroll, or a second confirmation', () => {
  const r = roomAt('drawn')
  const before = JSON.stringify(r)
  const h = host(r)
  assert.equal(h.selectedText, PRESET[1])
  assert.deepEqual(host(r), h)
  assert.deepEqual(h.actions, ['confirm', 'skip'])
  h.candidates.pop()
  h.presets.pop()
  assert.equal(JSON.stringify(r), before)
  r.friend_challenge.confirmed.host = true
  assert.deepEqual(host(r).actions, ['skip'])
  assert.deepEqual(guest(r).actions, ['confirm', 'skip'])
  r.friend_challenge.picked = '并非候选卡'
  assert.equal(guest(r), null)
})

test('malformed ballots, cross-round picks, and unauthorized custom text fail closed', () => {
  const r = roomAt('active')
  for (const overrides of [
    { confirmed: { host: true, guest: false } }, { accepted: { host: 'true', guest: true } },
    { items: [PRESET[0], '用户输入'], picked: '用户输入' },
    { round: 1 }, { phase: 'unknown' }, { proposer: 'black' },
  ]) assert.equal(host({ ...r, friend_challenge: { ...r.friend_challenge, ...overrides } }), null)
})

test('normal five uses current color, but every other outcome is exempt and has no selected prompt', () => {
  const r = roomAt('active')
  assert.equal(guest(r).resultText, '')
  r.status = 'finished'
  r.winner = 'black'
  r.win_reason = 'five'
  assert.match(host(r).resultText, /你可以选择「夸对方一句」/)
  assert.match(guest(r).resultText, /好友可以选择/)
  assert.deepEqual(host(r).actions, [])
  for (const [reason, winner] of [
    ['draw', 'draw'], ['resign', 'white'], ['timeout', 'black'], ['cancel', null],
    ['disconnect', 'black'], ['unexpected', 'white'], ['five', 'draw'],
  ]) {
    const view = host({ ...r, win_reason: reason, winner })
    assert.equal(view.resultText, '本局不执行挑战。')
    assert.equal(view.selectedText, '')
  }
  assert.equal(makeChallengeView(r, '', 'a').resultText, '本局不执行挑战。')
  const skipped = roomAt('skipped')
  assert.deepEqual(host(skipped).actions, [])
  assert.equal(host(skipped).selectedText, '')
})
