// This component only collects choices. Room state, consent and the draw come from the server.
const { isAllowedChallengeText } = require('../../utils/friend-challenge')
const MIN_ITEMS = 2
const MAX_ITEMS = 6
const TEXT_LIMIT = 24

function stamp(view) {
  return JSON.stringify([view.roomId, view.round, view.version])
}

function choices(view) {
  const list = view.phase === 'review' ? view.candidates : view.presets.slice(0, MIN_ITEMS)
  return list.slice()
}

function options(view, selected) {
  const labels = view.presets.concat(selected.filter(text => !view.presets.includes(text)))
  return labels.map(text => ({ text, selected: selected.includes(text) }))
}

Component({
  properties: {
    challenge: { type: Object, value: null },
    busy: { type: Boolean, value: false }
  },
  data: {
    stamp: '', editing: false, selected: [], options: [], draft: '', error: ''
  },
  observers: {
    challenge(view) {
      const next = view ? stamp(view) : ''
      if (next === this.data.stamp) return
      const editable = view && view.actions.includes('propose')
      const selected = editable ? choices(view) : []
      this.setData({
        stamp: next, editing: false, draft: '', error: '', selected,
        options: editable ? options(view, selected) : []
      })
    }
  },
  methods: {
    // A tap queued on the previous room/round/revision must never approve a new card.
    _allowed(e, action) {
      const view = this.data.challenge
      return !!view && !this.data.busy && e.currentTarget.dataset.stamp === stamp(view) &&
        view.actions.includes(action)
    },
    _emit(action, extra) {
      const { roomId, round, version } = this.data.challenge
      this.triggerEvent('challengeaction', Object.assign({ roomId, round, version, action }, extra))
    },
    onEdit(e) {
      if (!this._allowed(e, 'propose')) return
      const view = this.data.challenge
      const selected = choices(view)
      this.setData({ editing: !this.data.editing, selected, options: options(view, selected), draft: '', error: '' })
    },
    onTogglePreset(e) {
      if (!this._allowed(e, 'propose') || !this.data.editing) return
      const text = e.currentTarget.dataset.text
      if (!this.data.options.some(opt => opt.text === text)) return
      const selected = this.data.selected.slice()
      const index = selected.indexOf(text)
      if (index !== -1) selected.splice(index, 1)
      else if (selected.length < MAX_ITEMS) selected.push(text)
      else { this.setData({ error: '最多选 6 张，先取消一张再添加。' }); return }
      this.setData({ selected, options: options(this.data.challenge, selected), error: '' })
    },
    onInput(e) {
      if (!this._allowed(e, 'propose') || !this.data.editing || !this.data.challenge.allowCustom) return
      this.setData({ draft: e.detail.value, error: '' })
    },
    onAddCustom(e) {
      if (!this._allowed(e, 'propose') || !this.data.editing || !this.data.challenge.allowCustom) return
      const text = this.data.draft.trim()
      if (!text || Array.from(text).length > TEXT_LIMIT) {
        this.setData({ error: '请填写 1 至 24 个字。' }); return
      }
      if (!isAllowedChallengeText(text, true)) {
        this.setData({ error: '请写不涉及钱款的单行纯文字。' }); return
      }
      if (this.data.selected.includes(text)) {
        this.setData({ error: '候选里已有这张卡。' }); return
      }
      if (this.data.selected.length >= MAX_ITEMS) {
        this.setData({ error: '最多选 6 张，先取消一张再添加。' }); return
      }
      const selected = this.data.selected.concat(text)
      this.setData({ selected, options: options(this.data.challenge, selected), error: '', draft: '' })
    },
    onPropose(e) {
      if (!this._allowed(e, 'propose') || !this.data.editing) return
      const items = this.data.selected
      if (this.data.draft.trim()) { this.setData({ error: '先把文字加入候选，或清空输入框。' }); return }
      if (items.length < MIN_ITEMS || items.length > MAX_ITEMS) {
        this.setData({ error: '请选择 2 至 6 张不同的候选卡。' }); return
      }
      this._emit('propose', { items: items.slice() })
    },
    onAction(e) {
      const action = e.currentTarget.dataset.action
      if (!['accept', 'confirm', 'skip'].includes(action) || !this._allowed(e, action)) return
      if (action === 'accept' && this.data.editing) return
      this._emit(action)
    }
  }
})
