// Read-only panel API for the Lovart client panel (same-origin JSON routes).
// Uses the Host `webServer` route carrier; never exposes tokens.
import { callTool } from './mcp-call.mjs'
import { readProjects } from './account-data.mjs'
import { listTasks, loadLedger } from './ledger.mjs'

export const PANEL_API = '/lovart-panel-v1/api'
const CREDITS_TTL_MS = 60_000
const PROJECTS_TTL_MS = 60_000

function writeJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

async function readCredits(credentials, account, cache, now) {
  const hit = cache.get(account.id)
  if (hit !== undefined && now - hit.at < CREDITS_TTL_MS) return hit.value
  const ref = account.refs.access
  const access = await credentials.resolve?.(ref)
  const token = access?.value
  if (typeof token !== 'string' || token.length === 0) return undefined
  try {
    const result = await callTool(token, 'get_credits', {}, { timeoutMs: 15000 })
    const value = {
      credits: typeof result?.credits === 'number' ? result.credits : undefined,
      member: result?.member === true,
      concurrencyLimit: typeof result?.concurrency_limit === 'number' ? result.concurrency_limit : undefined,
    }
    cache.set(account.id, { at: now, value })
    return value
  } catch (error) {
    return { error: String(error instanceof Error ? error.message : error).slice(0, 200) }
  }
}

async function readProjectCount(credentials, account, cache, now) {
  const key = `projects:${account.id}`
  const hit = cache.get(key)
  if (hit !== undefined && now - hit.at < PROJECTS_TTL_MS) return hit.value
  const access = await credentials.resolve?.(account.refs.access)
  const token = access?.value
  if (typeof token !== 'string' || token.length === 0) return undefined
  try {
    const projects = await readProjects(token, { limit: 1 })
    cache.set(key, { at: now, value: projects.total })
    return projects.total
  } catch {
    return undefined
  }
}

function readBody(req, limitBytes = 200_000) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limitBytes) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function registerPanel(ctx, { accounts, credentials, login, addAccount, removeAccount, exportAccount, importAccount, exportState, importState, getProxy, setProxyValue, loadModels, switchBoard, toggleSwitch }) {
  const server = ctx.get?.('webServer')
  if (server === undefined || typeof server.register !== 'function') return undefined
  const connection = ctx.get?.('connection')
  const cache = new Map()

  const allowed = (req) => {
    try {
      if (typeof connection?.requestRejection === 'function') {
        return connection.requestRejection(req) === undefined
      }
    } catch {
      return false
    }
    return true
  }

  const status = async () => {
    const now = Date.now()
    const rows = []
    for (const account of accounts) {
      const entry = {
        id: account.id,
        label: account.label ?? `Lovart ${String(account.id).toUpperCase()}`,
        server: `lovart-${account.id}`,
      }
      try {
        const stored = await credentials.resolve?.(account.refs.access)
        const token = stored?.value
        entry.authorized = typeof token === 'string' && token.length > 0
        const expires = await credentials.resolve?.(account.refs.expires)
        const expiresAt = Number(expires?.value)
        if (Number.isFinite(expiresAt) && expiresAt > 0) {
          entry.expiresAt = expiresAt
          entry.expiresInSeconds = Math.max(0, Math.round((expiresAt - now) / 1000))
        }
        if (entry.authorized) {
          const credits = await readCredits(credentials, account, cache, now)
          if (credits !== undefined) Object.assign(entry, credits)
          const projectTotal = await readProjectCount(credentials, account, cache, now)
          if (projectTotal !== undefined) entry.projectCount = projectTotal
          try {
            entry.taskCount = listTasks(loadLedger(), account.id, 500).length
          } catch { /* the ledger is optional */ }
          try {
            const live = (await ctx.mcpManager?.list?.() ?? []).find((item) => item.name === `lovart-${account.id}`)
            entry.connection = live?.status?.state ?? 'unknown'
          } catch { /* status is best-effort */ }
        }
      } catch (error) {
        entry.error = String(error instanceof Error ? error.message : error).slice(0, 200)
      }
      rows.push(entry)
    }
    const proxy = typeof getProxy === 'function' ? getProxy() : undefined
    return { generatedAt: new Date(now).toISOString(), proxy: proxy || null, accounts: rows }
  }

  const latestKey = Symbol.for('dsh.lovart.panel.latest')
  const serve = async (req, res) => {
    try {
      if (!allowed(req)) return writeJson(res, 403, { error: 'forbidden' })
      const url = new URL(req.url ?? '/', 'http://dsh.internal')
      const route = url.pathname.slice(PANEL_API.length).replace(/^\/+/, '').replace(/\/+$/, '')
      if (route === 'status' && (req.method === 'GET' || req.method === 'HEAD')) {
        return writeJson(res, 200, await status())
      }
      if (route === 'login' && req.method === 'POST') {
        const id = url.searchParams.get('account')
        if (typeof id !== 'string' || id.length === 0) return writeJson(res, 400, { error: 'missing account' })
        const known = accounts.find((account) => account.id === id)
        if (known === undefined) return writeJson(res, 404, { error: `unknown account "${id}"` })
        try {
          const authorizedUrl = await login(known)
          return writeJson(res, 200, { account: id, opened: true })
        } catch (error) {
          return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'proxy' && req.method === 'POST') {
        if (typeof setProxyValue !== 'function') return writeJson(res, 501, { error: 'proxy is not available' })
        const body = await readBody(req)
        const value = typeof body?.proxy === 'string' ? body.proxy.trim() : ''
        try {
          const applied = await setProxyValue(value)
          return writeJson(res, 200, { ok: true, proxy: value || null, applied })
        } catch (error) {
          return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'accounts/add' && req.method === 'POST') {
        if (typeof addAccount !== 'function') return writeJson(res, 501, { error: 'add account is not available' })
        let body
        try {
          body = JSON.parse(await readBody(req))
        } catch (error) {
          return writeJson(res, 400, { error: String(error instanceof Error ? error.message : error).slice(0, 200) })
        }
        if (typeof body?.account !== 'string' || body.account.trim() === '') {
          return writeJson(res, 400, { error: 'account is required' })
        }
        try {
          const added = await addAccount(body.account, typeof body.label === 'string' ? body.label : undefined)
          return writeJson(res, 200, { ok: true, id: added.account.id, label: added.account.label, saved: added.persisted })
        } catch (error) {
          return writeJson(res, 400, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'accounts/remove' && req.method === 'POST') {
        if (typeof removeAccount !== 'function') return writeJson(res, 501, { error: 'remove account is not available' })
        const id = url.searchParams.get('account')
        if (typeof id !== 'string' || id.length === 0) return writeJson(res, 400, { error: 'missing account' })
        try {
          const removed = await removeAccount(id)
          return writeJson(res, 200, { ok: true, id: removed.account.id, saved: removed.persisted })
        } catch (error) {
          return writeJson(res, 404, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'switches' && (req.method === 'GET' || req.method === 'HEAD')) {
        if (typeof switchBoard !== 'function') return writeJson(res, 501, { error: 'switches are not available' })
        const models = typeof loadModels === 'function' ? await loadModels() : []
        return writeJson(res, 200, switchBoard(models))
      }
      if (route === 'switches' && req.method === 'POST') {
        if (typeof toggleSwitch !== 'function') return writeJson(res, 501, { error: 'switches are not available' })
        let body
        try {
          body = JSON.parse(await readBody(req))
        } catch (error) {
          return writeJson(res, 400, { error: String(error instanceof Error ? error.message : error).slice(0, 200) })
        }
        const groupId = typeof body?.groupId === 'string' && body.groupId !== '' ? body.groupId : undefined
        const id = typeof body?.id === 'string' && body.id !== '' ? body.id : undefined
        if (groupId === undefined && id === undefined) return writeJson(res, 400, { error: 'id or groupId is required' })
        try {
          const result = await toggleSwitch({ id, kind: body?.kind, groupId })
          return writeJson(res, 200, { ok: true, saved: result.saved, board: result.board })
        } catch (error) {
          return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'export' && req.method === 'POST') {
        if (typeof exportAccount !== 'function') return writeJson(res, 501, { error: 'export is not available' })
        const id = url.searchParams.get('account')
        if (typeof id !== 'string' || id.length === 0) return writeJson(res, 400, { error: 'missing account' })
        const known = accounts.find((account) => account.id === id)
        if (known === undefined) return writeJson(res, 404, { error: `unknown account "${id}"` })
        try {
          return writeJson(res, 200, await exportAccount(known))
        } catch (error) {
          return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'import' && req.method === 'POST') {
        if (typeof importAccount !== 'function') return writeJson(res, 501, { error: 'import is not available' })
        let body
        try {
          body = JSON.parse(await readBody(req))
        } catch (error) {
          return writeJson(res, 400, { error: String(error instanceof Error ? error.message : error).slice(0, 200) })
        }
        if (typeof body?.bundle !== 'string' || typeof body?.key !== 'string') {
          return writeJson(res, 400, { error: 'bundle and key are both required' })
        }
        try {
          const result = await importAccount({
            bundleText: body.bundle,
            keyText: body.key,
            accountId: typeof body.account === 'string' ? body.account : undefined,
          })
          return writeJson(res, 200, result)
        } catch (error) {
          return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'state/export' && req.method === 'POST') {
        if (typeof exportState !== 'function') return writeJson(res, 501, { error: 'export is not available' })
        const id = url.searchParams.get('account')
        if (id !== null && accounts.every((account) => account.id !== id)) {
          return writeJson(res, 404, { error: `unknown account "${id}"` })
        }
        try {
          return writeJson(res, 200, await exportState(id ?? undefined))
        } catch (error) {
          return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      if (route === 'state/import' && req.method === 'POST') {
        if (typeof importState !== 'function') return writeJson(res, 501, { error: 'import is not available' })
        let body
        try {
          body = JSON.parse(await readBody(req))
        } catch (error) {
          return writeJson(res, 400, { error: String(error instanceof Error ? error.message : error).slice(0, 200) })
        }
        if (typeof body?.text !== 'string' || body.text.trim() === '') {
          return writeJson(res, 400, { error: 'text is required' })
        }
        try {
          return writeJson(res, 200, await importState(body.text))
        } catch (error) {
          return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
        }
      }
      return writeJson(res, 404, { error: 'not found', route, version: 'panel' })
    } catch (error) {
      return writeJson(res, 500, { error: String(error instanceof Error ? error.message : error).slice(0, 300) })
    }
  }

  // Several generations of this package can be alive at once: a webServer prefix
  // route cannot be replaced, so the first registration keeps answering. Let every
  // older handler forward to the newest one instead of serving stale routes.
  const handler = async (req, res) => {
    const latest = globalThis[latestKey]
    if (latest !== undefined && latest !== handler) return latest(req, res)
    return serve(req, res)
  }
  globalThis[latestKey] = handler

  return server.register({ kind: 'prefix', path: PANEL_API, handler })
}