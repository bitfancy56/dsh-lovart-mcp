import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyToggle,
  emptyDisabled,
  expandToolNames,
  filterToolList,
  isModelDisabled,
  isToolDisabled,
  normalizeDisabled,
  switchBoard,
} from '../lib/catalog.mjs'
import { registerPanel, PANEL_API } from '../lib/panel.mjs'

const MODELS = [
  { name: 'openai/gpt-image-2', kind: 'image', default: true },
  { name: 'vertex/nano-banana-2', kind: 'image', members_only: false },
  { name: 'seedance/seedance-2-0', kind: 'video', members_only: true },
]

test('normalizeDisabled keeps only strings and dedupes', () => {
  const state = normalizeDisabled({ tools: ['generate_image', 'generate_image', 7, ''], models: 'nope', groups: ['tool:editing'] })
  assert.deepEqual(state, { tools: ['generate_image'], models: [], groups: ['tool:editing'] })
  assert.deepEqual(normalizeDisabled(undefined), emptyDisabled())
})

test('a group switch turns off every tool in it', () => {
  const disabled = applyToggle(emptyDisabled(), { groupId: 'tool:editing' })
  for (const tool of ['edit_image', 'separate_layers', 'vectorize', 'upscale', 'remove_video_background']) {
    assert.equal(isToolDisabled(tool, disabled), true, tool)
  }
  assert.equal(isToolDisabled('generate_image', disabled), false)
  assert.deepEqual(expandToolNames(disabled).sort(), [
    'edit_image',
    'remove_video_background',
    'separate_layers',
    'upscale',
    'vectorize',
  ])
})

test('turning a group off folds its per-item flags in, and back on clears them', () => {
  let disabled = applyToggle(emptyDisabled(), { id: 'upscale', kind: 'tool' })
  assert.deepEqual(disabled.tools, ['upscale'])
  disabled = applyToggle(disabled, { groupId: 'tool:editing' })
  assert.deepEqual(disabled.tools, [], 'the group switch supersedes the item switch')
  assert.deepEqual(disabled.groups, ['tool:editing'])
  assert.equal(isToolDisabled('upscale', disabled), true)
  disabled = applyToggle(disabled, { groupId: 'tool:editing' })
  assert.deepEqual(disabled.groups, [])
  assert.deepEqual(disabled.tools, [])
  assert.equal(isToolDisabled('upscale', disabled), false)
})

test('models switch off individually or by vendor group', () => {
  const byModel = applyToggle(emptyDisabled(), { id: 'seedance/seedance-2-0', kind: 'model' })
  assert.equal(isModelDisabled('seedance/seedance-2-0', byModel), true)
  assert.equal(isModelDisabled('openai/gpt-image-2', byModel), false)
  const byVendor = applyToggle(emptyDisabled(), { groupId: 'model:vertex' })
  assert.equal(isModelDisabled('vertex/nano-banana-2', byVendor), true)
  assert.equal(isModelDisabled('openai/gpt-image-2', byVendor), false)
})

test('filterToolList hides disabled tools from tools/list', () => {
  const tools = [{ name: 'generate_image' }, { name: 'upscale' }, { name: 'get_credits' }]
  const state = applyToggle(emptyDisabled(), { id: 'upscale', kind: 'tool' })
  assert.deepEqual(filterToolList(tools, state).map((tool) => tool.name), ['generate_image', 'get_credits'])
})

test('switch board groups tools and models with totals', () => {
  const board = switchBoard(MODELS, applyToggle(emptyDisabled(), { groupId: 'tool:editing' }))
  const toolGroups = board.groups.filter((group) => group.kind === 'tool').map((group) => group.id)
  assert.deepEqual(toolGroups, ['tool:generation', 'tool:editing'])
  const editing = board.groups.find((group) => group.id === 'tool:editing')
  assert.equal(editing.disabled, true)
  assert.deepEqual(editing.items.map((item) => item.id), ['edit_image', 'separate_layers', 'vectorize', 'upscale', 'remove_video_background'])
  const categories = board.groups.filter((group) => group.kind === 'model').map((group) => group.id).sort()
  assert.deepEqual(categories, ['model:image', 'model:video'])
  const image = board.groups.find((group) => group.id === 'model:image')
  assert.deepEqual(image.items.map((item) => item.id), ['openai/gpt-image-2', 'vertex/nano-banana-2'])
  assert.equal(board.totals.tools, 7)
  assert.equal(board.totals.models, 3)
  assert.equal(board.totals.disabledItems, 5)
})

test('a model category switch turns off every model in it', () => {
  const state = applyToggle(emptyDisabled(), { groupId: 'model:image' })
  assert.equal(isModelDisabled('vertex/nano-banana-2', state, 'image'), true)
  assert.equal(isModelDisabled('seedance/seedance-2-0', state, 'video'), false)
  const board = switchBoard(MODELS, state)
  const image = board.groups.find((group) => group.id === 'model:image')
  assert.equal(image.disabled, true)
  assert.equal(image.items.every((item) => item.disabled), true)
})

function postJson(route, url, payload) {
  return new Promise((resolve) => {
    const req = {
      method: 'POST',
      url,
      headers: {},
      on(event, handler) {
        if (event === 'data') setImmediate(() => handler(Buffer.from(JSON.stringify(payload))))
        if (event === 'end') setImmediate(() => handler())
        return req
      },
      destroy() {},
    }
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(status, headers) { this.statusCode = status; this.headers = headers ?? {} },
      end(text) { resolve({ status: this.statusCode, body: text ?? '' }) },
    }
    void route.handler(req, res)
  })
}

function panelHarness() {
  const routes = []
  let state = emptyDisabled()
  const ctx = {
    get(name) {
      if (name === 'webServer') return { register: (route) => { routes.push(route); return () => {} } }
      return undefined
    },
  }
  registerPanel(ctx, {
    accounts: [],
    credentials: { async resolve() { return undefined } },
    login: async () => 'https://example.invalid',
    loadModels: async () => MODELS,
    switchBoard: (models) => switchBoard(models, state),
    toggleSwitch: async ({ id, kind, groupId }) => {
      state = applyToggle(state, { id, kind, groupId })
      return { saved: true, disabled: state, board: switchBoard(MODELS, state) }
    },
  })
  return routes[0]
}

test('panel exposes the switch board and toggles it', async () => {
  const route = panelHarness()
  const read = await new Promise((resolve) => {
    const res = { statusCode: 0, writeHead(status) { this.statusCode = status }, end(text) { resolve({ status: this.statusCode, body: text ?? '' }) } }
    void route.handler({ method: 'GET', url: `${PANEL_API}/switches`, headers: {} }, res)
  })
  assert.equal(read.status, 200)
  const initial = JSON.parse(read.body)
  assert.equal(initial.groups.length, 4)

  const toggled = await postJson(route, `${PANEL_API}/switches`, { groupId: 'tool:editing' })
  assert.equal(toggled.status, 200)
  const body = JSON.parse(toggled.body)
  assert.equal(body.ok, true)
  const editing = body.board.groups.find((group) => group.id === 'tool:editing')
  assert.equal(editing.disabled, true)

  const missing = await postJson(route, `${PANEL_API}/switches`, {})
  assert.equal(missing.status, 400)
})