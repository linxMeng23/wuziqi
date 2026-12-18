const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')

const appRoot = path.resolve(__dirname, '../app')
const read = (filename) => fs.readFileSync(filename, 'utf8')
const json = (filename) => JSON.parse(read(filename))

// Capture only the JS registration; never initialize the real cloud SDK or start a page.
function loadDefinition(filename, api) {
  let definition
  const localRequire = createRequire(filename)
  vm.runInNewContext(read(filename), {
    [api]: (value) => { definition = value },
    require: (id) => id === '../../utils/cloud' ? { cloud: {} } : localRequire(id),
  }, { filename })
  assert.ok(definition, 'missing ' + api + '() registration: ' + path.relative(appRoot, filename))
  return definition
}

test('game WXML registers the native challenge and wires its event to a Page method', () => {
  const pageName = 'pages/game/game'
  assert.ok(json(path.join(appRoot, 'app.json')).pages.includes(pageName))
  const game = path.join(appRoot, pageName)
  const using = json(game + '.json').usingComponents
  const componentName = 'friend-challenge'
  assert.equal(typeof using[componentName], 'string', 'challenge not registered in game.json')
  const reference = using[componentName]
  const base = reference.startsWith('/')
    ? path.join(appRoot, reference.slice(1))
    : path.resolve(path.dirname(game), reference)
  for (const ext of ['.js', '.json', '.wxml', '.wxss']) {
    assert.ok(fs.statSync(base + ext).isFile(), 'missing component file: ' + base + ext)
  }
  assert.equal(json(base + '.json').component, true)
  const component = loadDefinition(base + '.js', 'Component')
  const page = loadDefinition(game + '.js', 'Page')
  const tag = read(game + '.wxml').match(/<friend-challenge\b[^>]*>/)
  assert.ok(tag, 'registered component is absent from game WXML')
  for (const prop of ['challenge', 'busy']) {
    assert.ok(Object.hasOwn(component.properties, prop), 'component missing property: ' + prop)
    assert.match(tag[0], new RegExp('\\s' + prop + '="\\{\\{[^"]+\\}\\}"'), 'missing binding for ' + prop)
  }
  const listener = tag[0].match(/\b(?:bind|catch):?(challengeaction)="(\w+)"/)
  assert.ok(listener, 'challengeaction listener missing from WXML')
  assert.equal(typeof page[listener[2]], 'function', 'Page missing ' + listener[2])
  // Check every interaction named by the component template; a typo is otherwise silent in Node.
  const template = read(base + '.wxml')
  const handlers = [...template.matchAll(/\b(?:bind|catch):?(?:tap|input|confirm|change)="(\w+)"/g)]
  assert.ok(handlers.length, 'challenge template has no actions')
  for (const [, handler] of handlers) {
    assert.equal(typeof component.methods[handler], 'function', 'component missing ' + handler)
  }

  // Exercise a real template button through Component.triggerEvent -> the named Page handler.
  const button = [...template.matchAll(/<button\b[^>]*>/g)].map(match => match[0])
    .find(markup => markup.includes('data-action="skip"'))
  assert.ok(button, 'the player must be able to decline the challenge')
  const tap = button.match(/\b(?:bind|catch):?tap="(\w+)"/)
  assert.ok(tap, 'decline button must have a native tap binding')
  const room = {
    id: 12, round: 1, version: 4, status: 'waiting', moves: [], move_deadline: null,
    host_id: 'host', guest_id: 'guest', challenge_api_version: 1,
    capabilities: { friend_challenge_v1: true },
    friend_challenge: {
      schema: 1, round: 1, phase: 'offer', items: [], picked: null, proposer: null,
      accepted: { host: false, guest: false }, confirmed: { host: false, guest: false },
    },
  }
  const view = require('../app/utils/friend-challenge').makeChallengeView(room, 'black', 'host')
  assert.ok(view && view.canSkip)
  const actions = []
  const pageState = {
    data: { phase: 'room', submitting: false, challengeView: view },
    runAction: (name, params) => actions.push({ name, params }),
  }
  const instance = {
    ...component.methods, data: { ...component.data, challenge: view, busy: false },
    setData(fields) { Object.assign(this.data, fields) },
    triggerEvent(name, detail) {
      assert.equal(name, listener[1])
      page[listener[2]].call(pageState, { detail })
    },
  }
  component.observers.challenge.call(instance, view)
  instance[tap[1]]({ currentTarget: { dataset: { action: 'skip', stamp: instance.data.stamp } } })
  assert.deepEqual(actions, [{
    name: 'gomoku_friend_challenge_v1',
    params: { p_room_id: 12, p_round: 1, p_version: 4, p_action: 'skip', p_items: null },
  }])
})
