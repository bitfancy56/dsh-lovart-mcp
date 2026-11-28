import { test } from 'node:test'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { httpRequest, parseProxy, resolveProxy, setProxy } from '../lib/net.mjs'

function withEnv(keys, values) {
  const saved = new Map(keys.map((key) => [key, process.env[key]]))
  for (const key of keys) delete process.env[key]
  for (const [key, value] of Object.entries(values)) process.env[key] = value
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

const PROXY_KEYS = ['LOVART_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']

test('configured proxy wins over the environment', () => {
  const restore = withEnv(PROXY_KEYS, { HTTPS_PROXY: 'http://env-proxy:8080' })
  try {
    setProxy('')
    assert.equal(resolveProxy(), 'http://env-proxy:8080')
    setProxy('http://127.0.0.1:7890')
    assert.equal(resolveProxy(), 'http://127.0.0.1:7890')
    setProxy('   ')
    assert.equal(resolveProxy(), 'http://env-proxy:8080')
    setProxy(undefined)
  } finally {
    restore()
    setProxy('')
  }
})

test('parseProxy normalizes scheme, port and credentials', () => {
  assert.deepEqual(parseProxy('127.0.0.1:7890'), {
    host: '127.0.0.1',
    port: 7890,
    secure: false,
    auth: '',
  })
  const withAuth = parseProxy('http://user:p%40ss@proxy.local')
  assert.equal(withAuth.port, 80)
  assert.equal(withAuth.auth, 'user:p@ss')
  assert.equal(parseProxy('https://proxy.local:8443').secure, true)
  assert.throws(() => parseProxy('socks5://proxy.local:1080'), /http/)
})

test('direct requests bypass the proxy path', async () => {
  setProxy('')
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ method: request.method, ok: true }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const response = await httpRequest(`http://127.0.0.1:${port}/ping`, { method: 'POST', body: '{}' })
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(response.text).method, 'POST')
    assert.equal(response.headers['content-type'], 'application/json')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})