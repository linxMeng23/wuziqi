const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const file = path.join(__dirname, '../app/components/friend-challenge/index.js')
let definition
vm.runInNewContext(fs.readFileSync(file, 'utf8'), { Component: def => { definition = def }, require: createRequire(file) })

function setup() {
  const view = { roomId: 701, round: 1, version: 5, phase: 'offer',
    presets: ['撒个娇', '夸对方一句', '比个爱心'], candidates: [],
    allowCustom: true, actions: ['propose', 'skip'] }
  const ui = Object.assign({
    data: { ...definition.data, busy: false }, events: [],
    setData(diff) { Object.assign(this.data, diff) },
    triggerEvent(name, detail) { this.events.push([name, JSON.parse(JSON.stringify(detail))]) }
  }, definition.methods)
  const update = v => { ui.data.challenge = v; definition.observers.challenge.call(ui, v) }
  const tap = (values = {}) => ({ currentTarget: { dataset: { stamp: ui.data.stamp, ...values } } })
  const input = value => ui.onInput({ ...tap(), detail: { value } })
  update(view)
  return { ui, view, update, tap, input }
}

test('component proposes only explicitly selected cards, preserving Unicode and the displayed revision', () => {
  const { ui, input, tap } = setup()
  ui.onEdit(tap())
  input(' 讲个笑话 '); ui.onPropose(tap())
  assert.equal(ui.events.length, 0) // Unsubmitted text must not be silently discarded.
  ui.onAddCustom(tap())
  input('讲个笑话'); ui.onAddCustom(tap())
  input('转账5元'); ui.onAddCustom(tap()); assert.match(ui.data.error, /钱款/)
  input('🙂'.repeat(25)); ui.onAddCustom(tap())
  assert.equal(ui.data.selected.length, 3)
  input('🙂'.repeat(24)); ui.onAddCustom(tap())
  ui.onPropose(tap())
  assert.deepEqual(ui.events, [['challengeaction', {
    roomId: 701, round: 1, version: 5, action: 'propose',
    items: ['撒个娇', '夸对方一句', '讲个笑话', '🙂'.repeat(24)]
  }]])
})

test('queued taps and uncommitted drafts cannot approve a newer revision or another room', () => {
  const { ui, view, update, tap, input } = setup()
  ui.onEdit(tap()); input('旧约定')
  const old = tap({ action: 'skip' })
  update({ ...view, version: 6, phase: 'review', candidates: view.presets, actions: ['propose', 'accept', 'skip'] })
  assert.equal(ui.data.editing, false); assert.equal(ui.data.draft, '')
  ui.onAction(old); assert.equal(ui.events.length, 0)
  ui.onAction(tap({ action: 'accept' })); assert.equal(ui.events[0][1].action, 'accept')
  ui.onEdit(tap()); ui.onAction(tap({ action: 'accept' })); assert.equal(ui.events.length, 1)
  ui.data.busy = true; ui.onAction(tap({ action: 'skip' })); assert.equal(ui.events.length, 1)
  ui.data.busy = false
  update({ ...view, roomId: 702 }); ui.onAction(old)
  update({ ...view, round: 2 }); ui.onAction(old)
  assert.equal(ui.events.length, 1)
  update(null); assert.equal(ui.data.selected.length, 0)
})

test('custom input is gated and only server-authorized draw controls emit', () => {
  const { ui, view, update, tap, input } = setup()
  update({ ...view, version: 6, allowCustom: false })
  ui.onEdit(tap()); input('不应该保存'); ui.onAddCustom(tap())
  assert.equal(ui.data.draft, ''); assert.equal(ui.data.selected.length, 2)
  ui.onTogglePreset(tap({ text: view.presets[0] })); ui.onPropose(tap())
  assert.equal(ui.events.length, 0) // Not enough candidates.
  update({ ...view, version: 7, phase: 'drawn', actions: ['confirm', 'skip'] })
  ui.onAction(tap({ action: 'accept' })); assert.equal(ui.events.length, 0)
  ui.onAction(tap({ action: 'confirm' })); ui.onAction(tap({ action: 'skip' }))
  assert.deepEqual(ui.events.map(([, detail]) => detail.action), ['confirm', 'skip'])
  assert.ok(ui.events.every(([, detail]) => !('picked' in detail) && !('items' in detail)))
})
