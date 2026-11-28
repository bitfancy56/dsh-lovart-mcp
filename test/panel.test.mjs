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