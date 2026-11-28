import assert from 'node:assert/strict'
import test from 'node:test'
import { registerPanel, PANEL_API } from '../lib/panel.mjs'

function fakeCredentials(store) {
  return {
    async resolve(ref) {
      const value = store.get(ref)
      return value === undefined ? undefined : { value, source: 'test' }
    },
  }
}

function harness({ accounts, store }) {
  const routes = []
  const ctx = {
    get(name) {
      if (name === 'webServer') {
        return { register: (route) => { routes.push(route); return () => {} } }
      }
      return undefined
    },
  }
  const login = async (account) => `https://example.invalid/authorize?account=${account.id}`
  const dispose = registerPanel(ctx, { accounts, credentials: fakeCredentials(store), login })
  assert.equal(typeof dispose, 'function')
  assert.equal(routes.length, 1)
  return routes[0]
}

function call(route, { method = 'GET', url = `${PANEL_API}/status` } = {}) {
  return new Promise((resolve) => {
    const chunks = []
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(status, headers) { this.statusCode = status; this.headers = headers ?? {} },
      end(text) { resolve({ status: this.statusCode, headers: this.headers, body: text ?? '' }) },
    }
    void route.handler({ method, url, headers: {} }, res)
    void chunks
  })
}

const accounts = [
  { id: 'a', label: 'Lovart A', refs: { access: 'LOVART_A_ACCESS', expires: 'LOVART_A_EXPIRES' } },
  { id: 'b', refs: { access: 'LOVART_B_ACCESS', expires: 'LOVART_B_EXPIRES' } },
]

test('panel route is a prefix route on the documented path', () => {
  const route = harness({ accounts, store: new Map() })
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, PANEL_API)
})

test('status reports authorized accounts without exposing tokens', async () => {
  const store = new Map([
    ['LOVART_A_ACCESS', 'token-value-a'],
    ['LOVART_A_EXPIRES', String(Date.now() + 86_400_000)],
  ])
  const route = harness({ accounts, store })
  const response = await call(route)
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body)
  assert.equal(payload.accounts.length, 2)
  const [a, b] = payload.accounts
  assert.equal(a.id, 'a')
  assert.equal(a.authorized, true)
  assert.equal(b.authorized, false)
  assert.equal(a.server, 'lovart-a')
  assert.equal(JSON.stringify(payload).includes('token-value-a'), false)
})

test('login requires a known account and opens via the login callback', async () => {
  const route = harness({ accounts, store: new Map() })
  const missing = await call(route, { method: 'POST', url: `${PANEL_API}/login` })
  assert.equal(missing.status, 400)
  const unknown = await call(route, { method: 'POST', url: `${PANEL_API}/login?account=zzz` })
  assert.equal(unknown.status, 404)
  const ok = await call(route, { method: 'POST', url: `${PANEL_API}/login?account=a` })
  assert.equal(ok.status, 200)
  assert.equal(JSON.parse(ok.body).account, 'a')
})

test('unknown routes and wrong methods are refused', async () => {
  const route = harness({ accounts, store: new Map() })
  const notFound = await call(route, { url: `${PANEL_API}/nope` })
  assert.equal(notFound.status, 404)
  const loginGet = await call(route, { url: `${PANEL_API}/login` })
  assert.equal(loginGet.status, 404)
})

function harnessWithAccounts({ accounts, store, addAccount, removeAccount }) {
  const routes = []
  const ctx = {
    get(name) {
      if (name === 'webServer') return { register: (route) => { routes.push(route); return () => {} } }
      return undefined
    },
  }
  registerPanel(ctx, {
    accounts,
    credentials: fakeCredentials(store),
    login: async (account) => `https://example.invalid/authorize?account=${account.id}`,
    addAccount,
    removeAccount,
  })
  return routes[0]
}

function postJson(route, url, body) {
  return new Promise((resolve) => {
    const listeners = {}
    const req = {
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      on(event, handler) {
        listeners[event] = [...(listeners[event] ?? []), handler]
        return req
      },
      destroy() {},
    }
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(status, headers) { this.statusCode = status; this.headers = headers ?? {} },
      end(text) { resolve({ status: this.statusCode, headers: this.headers, body: text ?? '' }) },
    }
    setTimeout(() => {
      const payload = Buffer.from(JSON.stringify(body))
      for (const handler of listeners.data ?? []) handler(payload)
      for (const handler of listeners.end ?? []) handler()
    }, 0)
    void route.handler(req, res)
  })
}

test('the panel can add and remove accounts through its callbacks', async () => {
  const added = []
  const removed = []
  const route = harnessWithAccounts({
    accounts,
    store: new Map(),
    addAccount: async (id, label) => {
      added.push([id, label])
      return { account: { id: id.toLowerCase(), label: label || `Lovart ${id.toUpperCase()}` }, persisted: true }
    },
    removeAccount: async (id) => {
      removed.push(id)
      return { account: { id }, persisted: true }
    },
  })
  const add = await postJson(route, `${PANEL_API}/accounts/add`, { account: 'c', label: 'Lovart C' })
  assert.equal(add.status, 200)
  assert.deepEqual(JSON.parse(add.body), { ok: true, id: 'c', label: 'Lovart C', saved: true })
  assert.deepEqual(added, [['c', 'Lovart C']])

  const removedResponse = await call(route, { method: 'POST', url: `${PANEL_API}/accounts/remove?account=b` })
  assert.equal(removedResponse.status, 200)
  assert.deepEqual(removed, ['b'])
})

test('adding an account reports a rejection and a missing id is refused', async () => {
  const route = harnessWithAccounts({
    accounts,
    store: new Map(),
    addAccount: async () => { throw new Error('Account "a" already exists.') },
    removeAccount: async () => ({ account: { id: 'a' }, persisted: true }),
  })
  const duplicate = await postJson(route, `${PANEL_API}/accounts/add`, { account: 'a' })
  assert.equal(duplicate.status, 400)
  assert.match(JSON.parse(duplicate.body).error, /already exists/)

  const missing = await postJson(route, `${PANEL_API}/accounts/add`, {})
  assert.equal(missing.status, 400)
})