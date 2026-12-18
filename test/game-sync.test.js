const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const pageFile = require.resolve('../app/pages/game/game.js')
const pageRequire = createRequire(pageFile)

function start(options = { id: '12' }, session = { data: { user: { id: 'host' } } }, initialShow = true) {
  const calls = []
  const timers = new Map()
  const storage = new Map()
  const toasts = []
  const navigations = []
  const cloud = {
    auth: { getSession: () => Promise.resolve(session) },
    database: { rpc: (name, params) => new Promise((resolve, reject) => {
      calls.push({ name, params, resolve, reject })
    }) },
  }
  let page
  let serial = 0
  vm.runInNewContext(fs.readFileSync(pageFile, 'utf8'), {
    require: (id) => id === '../../utils/cloud' ? { cloud } :
      id === '../../utils/feedback' ? { DEFAULTS: {}, readSettings: () => ({}), giveFeedback() {} } :
      pageRequire(id),
    Page: (spec) => { page = { ...spec, setData(fields) { Object.assign(this.data, fields) } } },
    wx: {
      setStorageSync: (k, v) => storage.set(k, v),
      getStorageSync: (k) => storage.get(k),
      removeStorageSync: (k) => storage.delete(k),
      showToast: (v) => toasts.push(v.title),
      reLaunch: (v) => navigations.push(v.url),
    },
    setInterval: (fn, ms) => { timers.set(++serial, { fn, ms }); return serial },
    clearInterval: (id) => timers.delete(id),
  })
  page.onLoad(options)
  if (initialShow) page.onShow()
  function poll() {
    const timer = [...timers.values()].find((t) => t.ms === 1200)
    assert.ok(timer, 'automatic network retry must have a live polling timer')
    timer.fn()
  }
  return { page, calls, timers, storage, poll, toasts, navigations }
}

const flush = () => new Promise(resolve => setImmediate(resolve))
function response(version = 1, round = 1, room = {}, data = {}) {
  return { data: { room: {
    id: 12, room_code: '123456', status: 'playing', moves: [], turn: 'black',
    round, version, black_id: 'host', white_id: 'guest', ...room,
  }, my_color: 'black', ...data } }
}
async function opened() {
  // Isolate races after entry from the separate pre-login onShow regression.
  const game = start({ id: '12' }, undefined, false)
  await flush()
  assert.equal(game.calls.length, 1)
  game.calls[0].resolve(response())
  await flush()
  return game
}

test('sync is not started before session identification, or when login is needed', async () => {
  const { page, calls } = start({ id: '12' }, { data: null })
  assert.equal(calls.length, 0)
  await flush()
  assert.equal(calls.length, 0)
  assert.equal(page.data.phase, 'needLogin')
})

test('older sync cannot roll back a newer action; older actions cannot roll back polling or a rematch', async () => {
  const { page, calls, poll, toasts } = await opened()
  poll()
  const action = page.runAction('gomoku_move', { p_room_id: 12 })
  calls[2].resolve(response(3))
  assert.equal(await action, true)
  calls[1].resolve(response(2))
  await flush()
  assert.equal(page.room.version, 3)
  const old = page.runAction('gomoku_move', { p_room_id: 12 }, 'obsolete')
  poll()
  calls[4].resolve(response(1, 2))
  await flush()
  calls[3].resolve(response(99, 1))
  assert.equal(await old, false)
  assert.equal(page.room.round, 2)
  assert.equal(page.room.version, 1)
  assert.deepEqual(toasts, [])
})

test('equal version is not rendered twice; old server time cannot move the clock back', async () => {
  const { page, calls, poll } = await opened()
  poll()
  calls[1].resolve(response('1', 1, {}, { server_now: '2026-01-01T12:00:05Z' }))
  await flush()
  const rows = page.data.rows
  const offset = page.serverOffset
  poll()
  calls[2].resolve(response(1, 1, {}, { server_now: '2026-01-01T12:00:00Z' }))
  await flush()
  assert.equal(page.data.rows, rows)
  assert.equal(page.serverOffset, offset)
})

test('a late response from a hidden page cannot clear a newer request or delete the last room', async () => {
  const { page, calls, poll, timers, storage } = await opened()
  poll()
  page.onHide()
  assert.equal(timers.size, 0)
  page.onShow()
  calls[1].resolve({ error: { status: 404 } })
  await flush()
  await page.syncRoom(true)
  assert.equal(calls.length, 3, 'late completion must not unlock the foreground request')
  calls[2].resolve(response(3))
  await flush()
  assert.equal(page.data.phase, 'room')
  assert.equal(page.room.version, 3)
  assert.equal(storage.get('gomoku_last_room'), 12)
  assert.equal(timers.size, 2)
  poll()
  page.onUnload()
  calls[3].resolve(response(4))
  await flush()
  assert.equal(page.room.version, 3)
  assert.equal(timers.size, 0)
})

test('network failure after resume keeps the board and recovers automatically', async () => {
  const { page, calls, poll } = await opened()
  const rows = page.data.rows
  page.onHide()
  page.onShow()
  calls[1].resolve({ error: { message: 'request:fail timeout' } })
  await flush()
  assert.equal(page.data.rows, rows)
  assert.equal(page.data.phase, 'room')
  assert.equal(page.data.netWarn, true)
  poll()
  calls[2].resolve(response(2))
  await flush()
  assert.equal(page.data.netWarn, false)
  assert.equal(page.room.version, 2)
})

test('network failure on initial load retries; definitive errors stop polling', async () => {
  const { page, calls, poll, timers } = start()
  await flush()
  calls[0].reject(new Error('Failed to fetch'))
  await flush()
  assert.equal(page.data.phase, 'error')
  poll()
  calls[1].resolve(response())
  await flush()
  assert.equal(page.data.phase, 'room')
  poll()
  calls[2].resolve({ error: { status: 404, message: '房间不存在' } })
  await flush()
  assert.equal(page.data.phase, 'error')
  assert.equal(timers.size, 0)
})

test('wrong-room or malformed snapshots stop sync rather than rendering them or spinning', async () => {
  for (const bad of [response(null), response(' '), response(2, 1, { id: 13 })]) {
    const { page, calls, poll, timers } = await opened()
    poll()
    calls[1].resolve(bad)
    await flush()
    assert.equal(page.room.version, 1)
    assert.equal(page.roomId, 12)
    assert.equal(page.data.phase, 'error')
    assert.equal(timers.size, 0)
  }
})

test('ordinary rooms cannot send challenge RPC; after leaving, old actions cannot toast or restart sync', async () => {
  const { page, calls, toasts, timers, navigations } = await opened()
  assert.equal(page.data.challengeView, null)
  page.onChallengeAction({ detail: { action: 'skip', roomId: 12, round: 1, version: 1 } })
  assert.equal(calls.length, 1)
  const pending = page.runAction('gomoku_move', { p_room_id: 12 }, 'stale')
  page.onBackHome()
  calls[1].resolve(response(2))
  assert.equal(await pending, false)
  assert.equal(page.room.version, 1)
  assert.deepEqual(toasts, [])
  assert.equal(timers.size, 0)
  assert.deepEqual(navigations, ['/pages/index/index'])
})

test('seated preparation is not an invitation; a stale component tap cannot send an RPC', async () => {
  const { page, calls, poll, navigations } = await opened()
  const room = {
    status: 'waiting', host_id: 'host', guest_id: 'guest', move_deadline: null,
    challenge_api_version: 1, capabilities: { friend_challenge_v1: true },
    friend_challenge: { schema: 1, round: 1, phase: 'offer', items: [], proposer: null, picked: null,
      accepted: { host: false, guest: false }, confirmed: { host: false, guest: false } },
  }
  poll()
  calls[1].resolve(response(2, 1, room))
  await flush()
  assert.equal(page.data.challengePreparing, true)
  assert.equal(page.data.challengeView.phase, 'offer')
  page.onCellTap({ currentTarget: { dataset: { x: 1, y: 2 } } })
  page.onCancelRoom()
  page.onChallengeAction({ detail: { action: 'skip', roomId: 12, round: 1, version: 1 } })
  assert.equal(calls.length, 2)
  const proposed = page.onChallengeAction({ detail: {
    action: 'propose', roomId: 12, round: 1, version: 2, items: ['撒个娇', '夸对方一句'],
  } })
  assert.equal(calls[2].name, 'gomoku_friend_challenge_v1')
  assert.deepEqual({ ...calls[2].params }, {
    p_room_id: 12, p_round: 1, p_version: 2, p_action: 'propose', p_items: ['撒个娇', '夸对方一句'],
  })
  calls[2].resolve(response(3, 1, { ...room, friend_challenge: null }))
  await proposed
  assert.equal(page.data.challengeView, null)
  assert.equal(page.data.challengePreparing, true, 'invalid challenge must not unlock legacy cancel')
  page.onLeave()
  assert.deepEqual(navigations, ['/pages/index/index'])
  assert.equal(calls.length, 3, 'leaving preparation must not consume a resignation/cancellation')
})
