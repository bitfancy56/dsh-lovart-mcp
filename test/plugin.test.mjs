import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, buildAuthorizeUrl, createPkce, normalizeAccounts, refNames, storeToken } from '../lib/index.js'
import { CONFIRM_THRESHOLD_CREDITS, catalog, estimateImage, estimateVideo, quote } from '../lib/pricing.mjs'

function fakeContext() {
  const values = new Map()
  const registered = []
  const cleanups = []
  return {
    values,
    registered,
    cleanups,
    ctx: {
      credentials: {
        async resolve(ref) {
          return values.has(ref) ? { value: values.get(ref), source: 'test' } : undefined
        },
        async set(ref, value) {
          values.set(ref, value)
        },
        async unset(ref) {
          values.delete(ref)
        },
      },
      mcpManager: {
        register(name, entry) {
          registered.push({ name, entry })
          return () => {}
        },
      },
      logger: { info() {}, warn() {}, debug() {} },
      on(event, handler) {
        if (event === 'dispose') cleanups.push(handler)
      },
    },
  }
}

test('account ids normalize into shell-shaped credential refs', () => {
    const accounts = normalizeAccounts([{ id: 'b' }, { id: 'team-2' }])
    assert.equal(accounts.length, 2)
    assert.deepEqual(accounts[1].refs, {
      access: 'LOVART_TEAM_2_ACCESS',
      refresh: 'LOVART_TEAM_2_REFRESH',
      expires: 'LOVART_TEAM_2_EXPIRES',
    })
    assert.throws(() => normalizeAccounts([{ id: 'bad id' }]), /invalid account id/)
})

test('authorization URL carries PKCE, client id, resource and redirect', () => {
  const { verifier, challenge } = createPkce()
  assert.ok(verifier.length > 20)
  assert.match(challenge, /^[A-Za-z0-9_-]+$/u)
  const url = new URL(buildAuthorizeUrl({
    state: 'st',
    challenge,
    redirectUri: 'http://127.0.0.1:1234/oauth/callback',
  }))
  assert.equal(url.origin + url.pathname, 'https://api.lovart.ai/api/www/oauth/authorize')
  assert.equal(url.searchParams.get('client_id'), 'codex-lovart')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:1234/oauth/callback')
  assert.equal(url.searchParams.get('resource'), 'https://lgw.lovart.ai/v1/openapi/mcp/widgets')
})

test('each authorized account mounts one stdio proxy with its concrete bearer', async () => {
  const { ctx, registered, values, cleanups } = fakeContext()
  values.set('LOVART_A_ACCESS', 'token-a')
  values.set('LOVART_B_ACCESS', 'token-b')
  await apply(ctx, { accounts: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] })
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(registered.length, 2)
  assert.deepEqual(registered.map((row) => row.name), ['lovart-a', 'lovart-b'])
  assert.equal(registered[0].entry.transport, 'stdio')
  assert.equal(registered[0].entry.env.LOVART_TOKEN, 'token-a')
  assert.equal(registered[1].entry.env.LOVART_TOKEN, 'token-b')
  assert.match(registered[0].entry.args[0], /proxy\.mjs$/u)
  for (const row of registered) assert.doesNotMatch(row.entry.env.LOVART_TOKEN, /credential:/u)
  for (const cleanup of cleanups) cleanup()
})

test('an account without a token mounts nothing', async () => {
  const { ctx, registered, cleanups } = fakeContext()
  await apply(ctx, { accounts: [{ id: 'c', label: 'C' }] })
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(registered.length, 0)
  for (const cleanup of cleanups) cleanup()
})

test('storeToken writes access, refresh and expiry refs', async () => {
  const { ctx, values } = fakeContext()
  const account = { id: 'a', label: 'A', refs: refNames('a') }
  await storeToken(ctx.credentials, account, {
    access_token: 'at',
    refresh_token: 'rt',
    expires_in: 3600,
  })
  assert.equal(values.get('LOVART_A_ACCESS'), 'at')
  assert.equal(values.get('LOVART_A_REFRESH'), 'rt')
  const expires = Number(values.get('LOVART_A_EXPIRES'))
  assert.ok(expires > Date.now() + 3500 * 1000)
})

test('default quote is Relax-first at 1K and needs no confirmation', () => {
  const priced = quote({})
  assert.equal(priced.model, 'vertex/nano-banana-2')
  assert.equal(priced.resolution, '1K')
  assert.equal(priced.credits, 8)
  assert.equal(priced.usd, 0.0656)
  assert.equal(priced.relax.eligible, true)
  assert.equal(priced.needsConfirmation, false)
})

test('a model without a Relax lane is flagged even when cheap', () => {
  const priced = quote({ model: 'openai/gpt-image-2' })
  assert.equal(priced.model, 'openai/gpt-image-2')
  assert.equal(priced.resolution, '2K')
  assert.equal(priced.credits, 12)
  assert.equal(priced.measured, true)
  assert.equal(priced.relax.eligible, false)
  assert.equal(priced.needsConfirmation, true)
  assert.match(priced.notice, /no Relax/u)
})

test('an unpublished price stays unknown and asks for confirmation', () => {
  const priced = quote({ model: 'seedream/seedream-5-5' })
  assert.equal(priced.credits, null)
  assert.equal(priced.usd, null)
  assert.equal(priced.needsConfirmation, true)
  assert.match(priced.notice, /not published/u)
})

test('ten Relax outputs cross the confirmation threshold', () => {
  const priced = quote({ count: 10 })
  assert.equal(priced.credits, 80)
  assert.ok(priced.credits >= CONFIRM_THRESHOLD_CREDITS)
  assert.equal(priced.needsConfirmation, true)
  assert.match(priced.notice, /50 credits or more/u)
})

test('video quotes per five seconds in USD', () => {
  const priced = quote({ kind: 'video', duration: 5 })
  assert.equal(priced.model, 'seedance/seedance-2-0')
  assert.equal(priced.credits, 90)
  assert.equal(priced.usd, 0.738)
  assert.equal(priced.relax.eligible, false)
  assert.equal(priced.needsConfirmation, true)
})

test('pixel sizes normalize to the published resolution buckets', () => {
  assert.equal(estimateImage({ model: 'vertex/nano-banana-2', resolution: '2048x2048' }).credits, 12)
  assert.equal(estimateImage({ model: 'vertex/nano-banana-2', resolution: '1024*1024' }).credits, 8)
  assert.equal(estimateVideo({ model: 'seedance/seedance-2-0', duration: 10 }).credits, 180)
})

test('catalog exposes policy, prices and Relax windows', () => {
  const data = catalog()
  assert.match(data.policy, /Relax/u)
  assert.equal(data.defaultPlan, 'pro')
  assert.ok(data.image.length >= 4)
  assert.ok(data.video.length >= 1)
  assert.ok(data.relax.some((row) => row.model === 'vertex/nano-banana-2' && row.windowDays === 180))
  assert.ok(data.relax.some((row) => row.model === 'openai/gpt-image-2-5-flare' && row.windowDays === 31))
})
