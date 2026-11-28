/**
 * Lovart MCP for DeepSeek Harness — native OAuth, no external bridge.
 *
 * The plugin does two things:
 *   1. registers one `streamable-http` MCP server per configured account, with
 *      its Authorization header reading `Bearer ${credential:LOVART_<ID>_ACCESS}`
 *      (the MCP manager expands that template and re-connects when the value
 *      changes);
 *   2. owns the OAuth lifecycle behind those credential refs — browser login
 *      with PKCE against Lovart's published authorization server, plus a
 *      background refresh that rewrites the access ref before expiry.
 *
 * Nothing here talks to Codex. The only Codex trace is the public client id
 * `codex-lovart`, which is the sole client Lovart publishes (no dynamic
 * registration endpoint exists).
 *
 * @module dsh-lovart-mcp
 */
import { createHash, randomBytes } from 'node:crypto'
import { registerPanel } from './panel.mjs'
import { httpRequest, resolveProxy, setProxy } from './net.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { callTool } from './mcp-call.mjs'
import { extractTaskHandles, readCredits, readModels, readProjects, readTasks, summarizeTask } from './account-data.mjs'
import { applyTaskStatus, listAssets, listTasks, loadLedger, recordAsset, recordTasks, saveLedger } from './ledger.mjs'
import { buildState, mergeState, parseState } from './state.mjs'
import { CONFIRM_THRESHOLD_CREDITS, FREE_TOOLS, catalog, quote, quoteExtra } from './pricing.mjs'
import { createBundlePayload, newKey, open as openBundle, seal } from './vault.mjs'
import { TOOL_GROUPS, applyToggle, expandToolNames, isModelDisabled, isToolDisabled, normalizeDisabled, switchBoard } from './catalog.mjs'
import { buildGeneratePayload } from './payload.mjs'

export const name = 'lovart-mcp'
export const inject = ['tools', 'credentials', 'mcpManager']

const CLIENT_ID = 'codex-lovart'
const MCP_URL = 'https://lgw.lovart.ai/v1/openapi/mcp/widgets'
const AUTHORIZE_URL = 'https://api.lovart.ai/api/www/oauth/authorize'
const TOKEN_URL = 'https://api.lovart.ai/api/www/oauth/token'
const RESOURCE = MCP_URL
const CALLBACK_PATH = '/oauth/callback'
const CALLBACK_HOST = '127.0.0.1'
const LOGIN_TIMEOUT_MS = 15 * 60 * 1000
const REFRESH_MARGIN_MS = 3 * 60 * 1000
const REFRESH_INTERVAL_MS = 60 * 1000
const REQUEST_TIMEOUT_MS = 30 * 1000

/** Base64url without padding. */
function b64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '')
}

/** One PKCE verifier/challenge pair (S256). */
function createPkce() {
  const verifier = b64url(randomBytes(32))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

/** Credential ref names must be POSIX-shell-shaped. */
function refNames(id) {
  const upper = String(id).toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/_+$/u, '')
  return {
    access: `LOVART_${upper}_ACCESS`,
    refresh: `LOVART_${upper}_REFRESH`,
    expires: `LOVART_${upper}_EXPIRES`,
  }
}

/** Normalize the plugin config into validated accounts. */
function normalizeAccounts(raw) {
  const list = Array.isArray(raw) && raw.length > 0 ? raw : [{ id: 'a', label: 'Lovart A' }]
  return list.map((entry, index) => {
    const id = String(entry?.id ?? index + 1).trim()
    if (!/^[A-Za-z0-9_-]{1,24}$/u.test(id)) throw new Error(`lovart-mcp: invalid account id "${id}" — use letters, digits, "_" or "-"`)
    return { id, label: String(entry?.label ?? `Lovart ${id}`), refs: refNames(id) }
  })
}

/** Authorization URL for one login attempt. */
function buildAuthorizeUrl({ state, challenge, redirectUri }) {
  const url = new URL(AUTHORIZE_URL)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', CLIENT_ID)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('state', state)
  url.searchParams.set('resource', RESOURCE)
  return url.href
}

/** POST one token request and normalize the result. */
async function requestToken(params) {
  const response = await httpRequest(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(params).toString(),
    timeoutMs: REQUEST_TIMEOUT_MS,
  })
  const text = response.text
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(`lovart-mcp: token endpoint returned non-JSON (HTTP ${response.status})`)
  }
  if (response.status < 200 || response.status >= 300 || typeof body.access_token !== 'string' || body.access_token === '') {
    const detail = typeof body.error === 'string' ? body.error : `HTTP ${response.status}`
    throw new Error(`lovart-mcp: token request failed (${detail})`)
  }
  return body
}

/** Persist one token response into the account's credential refs. */
async function storeToken(credentials, account, token) {
  await credentials.set(account.refs.access, token.access_token)
  if (typeof token.refresh_token === 'string' && token.refresh_token !== '') {
    await credentials.set(account.refs.refresh, token.refresh_token)
  }
  const seconds = Number(token.expires_in)
  if (Number.isFinite(seconds) && seconds > 0) {
    await credentials.set(account.refs.expires, String(Date.now() + Math.floor(seconds * 1000)))
  }
}

/** Read one credential ref's value, or undefined. */
async function readValue(credentials, ref) {
  try {
    return (await credentials.resolve(ref))?.value
  } catch {
    return undefined
  }
}

/** Exchange a refresh token and rewrite the credentials. */
async function refreshAccount(credentials, account, logger, restart) {
  const refreshToken = await readValue(credentials, account.refs.refresh)
  const expiresRaw = await readValue(credentials, account.refs.expires)
  const expiresAt = Number(expiresRaw)
  if (refreshToken === undefined) return false
  if (Number.isFinite(expiresAt) && expiresAt > Date.now() + REFRESH_MARGIN_MS) return true
  try {
    const token = await requestToken({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
      resource: RESOURCE,
    })
    await storeToken(credentials, account, token)
    await restart?.(account)
    logger?.info?.(`lovart-mcp(${account.id}): access token refreshed`)
    return true
  } catch (error) {
    logger?.warn?.(`lovart-mcp(${account.id}): refresh failed — ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

/**
 * Cordis plugin entry.
 * @param {object} ctx - Cordis context with tools, credentials, mcpManager.
 * @param {{accounts?: Array<{id?: string, label?: string}>}} [config] - plugin config.
 * @returns {Promise<void>} resolves once servers, tools and the refresh timer are installed.
 */
function openBrowser(url) {
  try {
    const [command, args] = process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.on('error', () => {})
    child.unref?.()
    return true
  } catch {
    return false
  }
}

function packageChecks(dir) {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) throw new Error(`no package.json in ${dir}`)
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const patch = typeof pkg?.dsh?.bundle?.patch === 'string' ? pkg.dsh.bundle.patch : undefined
  const files = Array.isArray(pkg.files) ? pkg.files.map(String) : []
  return {
    pkg,
    checks: [
      { ok: typeof pkg?.dsh?.bundle === 'object' && pkg.dsh.bundle !== null, what: 'dsh.bundle manifest (required by the market)' },
      { ok: typeof patch === 'string' && existsSync(join(dir, patch)), what: 'dsh.bundle.patch declared and present' },
      { ok: files.some((entry) => entry.startsWith('lib')), what: 'files keeps lib/' },
      { ok: typeof patch === 'string' && files.map((entry) => entry.replace(/^\.\//, '')).includes(patch.replace(/^\.\//, '')), what: 'files keeps the patch file' },
      { ok: typeof pkg?.engines?.dsh === 'string', what: 'engines.dsh declared' },
      { ok: existsSync(join(dir, 'README.md')), what: 'README present' },
      { ok: /^\d+\.\d+\.\d+$/.test(String(pkg?.version ?? '')), what: 'semver version' },
    ],
  }
}

function exportStateFile(accountId, outDir) {
  const dir = typeof outDir === 'string' && outDir.trim() ? outDir.trim() : join(homedir(), '.lovart-exports')
  mkdirSync(dir, { recursive: true })
  const payload = buildState(loadLedger(), { account: accountId })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const path = join(dir, `lovart-state-${accountId ?? 'all'}-${stamp}.json`)
  const text = JSON.stringify(payload, null, 2)
  writeFileSync(path, text, { encoding: 'utf8', mode: 0o600 })
  return { ok: true, path, bytes: Buffer.byteLength(text), counts: payload.counts }
}

function importStateText(text) {
  const payload = parseState(text)
  const ledger = loadLedger()
  const result = mergeState(ledger, payload)
  saveLedger(ledger)
  return { ok: true, ...result }
}

const catalogueCache = { at: 0, items: [] }

async function loadCatalogue({ accounts, mounted, credentials, logger }) {
  if (catalogueCache.items.length > 0 && Date.now() - catalogueCache.at < 300_000) return catalogueCache.items
  const account = accounts.find((entry) => mounted.has(entry.id)) ?? accounts[0]
  if (account === undefined) return []
  const access = await readValue(credentials, account.refs.access)
  if (access === undefined) return []
  const items = []
  for (const kind of ['image', 'video', 'image-modify', 'video-modify']) {
    try {
      const page = await readModels(access, kind)
      for (const model of page?.models ?? []) items.push({ ...model, kind: model?.kind ?? kind })
    } catch (error) {
      logger?.debug?.(`lovart-mcp: model catalogue (${kind}) — ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (items.length > 0) {
    catalogueCache.at = Date.now()
    catalogueCache.items = items
  }
  return items
}

export async function apply(ctx, config = {}) {
  setProxy(config?.proxy)
  const accounts = normalizeAccounts(config?.accounts)
  /** Tools/models switched off from the panel; enforced here and in the proxy. */
  let disabled = normalizeDisabled(config?.disabled)
  // Panel and tools both need the catalogue; keep the loader at apply scope so
  // every closure below resolves it, whatever block it was written in.
  const loadModelCatalogue = () => loadCatalogue({ accounts, mounted, credentials, logger })
  const credentials = ctx.credentials
  const logger = ctx.logger
  const disposers = []
  /** account id -> pending login attempt */
  const pending = new Map()
  /** account id -> disposer of the mounted MCP registration */
  const mounted = new Map()

  const proxyPath = fileURLToPath(new URL('./proxy.mjs', import.meta.url))
  const nodeBinary = (() => {
    for (const dir of (process.env.PATH ?? '').split(';')) {
      if (dir.trim() === '') continue
      const candidate = join(dir, 'node.exe')
      if (existsSync(candidate)) return candidate
    }
    const fallback = 'C:\\Program Files\\nodejs\\node.exe'
    return existsSync(fallback) ? fallback : 'node'
  })()

  /**
   * (Re)mount one account's MCP server through the bundled stdio proxy. The
   * proxy holds the account's bearer in its own child-process env and speaks
   * plain POST JSON-RPC to Lovart; the gateway answers `GET` with 400, which the
   * DSH streamable-http client treats as a failed connection.
   */
  async function mountAccount(account) {
    const previous = mounted.get(account.id)
    if (previous !== undefined) {
      mounted.delete(account.id)
      try { previous() } catch { /* already disposed */ }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const access = await readValue(credentials, account.refs.access)
    if (access === undefined) return
    const serverName = `lovart-${account.id}`
    let disposer
    try {
      disposer = ctx.mcpManager.register(serverName, {
        transport: 'stdio',
        command: nodeBinary,
        args: [proxyPath],
        env: {
          LOVART_TOKEN: access,
          LOVART_MCP_URL: MCP_URL,
          LOVART_DISABLED_TOOLS: expandToolNames(disabled).join(','),
          ...(resolveProxy() === '' ? {} : { LOVART_PROXY: resolveProxy() }),
        },
        toolCallTimeoutMs: 180000,
      })
    } catch (error) {
      logger?.warn?.(`lovart-mcp: could not mount ${serverName} — ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    mounted.set(account.id, disposer)
  }

  for (const account of accounts) void mountAccount(account)

  const findAccount = (id) => accounts.find((entry) => entry.id === id)

  function closePending(id, reason) {
    const attempt = pending.get(id)
    if (attempt === undefined) return
    pending.delete(id)
    clearTimeout(attempt.timer)
    attempt.server.close?.()
    attempt.server.closeAllConnections?.()
    if (reason !== undefined) logger?.info?.(`lovart-mcp(${id}): login ${reason}`)
  }

  async function startLogin(account) {
    const existing = pending.get(account.id)
    if (existing !== undefined) return existing.url
    const { verifier, challenge } = createPkce()
    const state = b64url(randomBytes(24))
    let redirectUri = ''

    const server = createServer((request, response) => {
      void (async () => {
        const url = new URL(request.url ?? '/', `http://${CALLBACK_HOST}`)
        if (url.pathname !== CALLBACK_PATH) {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('not found')
          return
        }
        if (url.searchParams.get('state') !== state) {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('state mismatch')
          return
        }
        const code = url.searchParams.get('code')
        const error = url.searchParams.get('error')
        if (error !== null) {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          response.end(`authorization failed: ${error}`)
          closePending(account.id, 'denied')
          return
        }
        if (code === null || code.length > 4096) {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('missing code')
          return
        }
        try {
          const token = await requestToken({
            grant_type: 'authorization_code',
            code,
            redirect_uri: redirectUri,
            client_id: CLIENT_ID,
            code_verifier: verifier,
            resource: RESOURCE,
          })
          await storeToken(credentials, account, token)
          await mountAccount(account)
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          response.end('<p>Lovart authorization complete. You can close this tab.</p>')
          logger?.info?.(`lovart-mcp(${account.id}): authorized`)
          closePending(account.id)
        } catch (exchangeError) {
          response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('token exchange failed')
          logger?.warn?.(`lovart-mcp(${account.id}): ${exchangeError instanceof Error ? exchangeError.message : String(exchangeError)}`)
          closePending(account.id, 'failed')
        }
      })().catch(() => {
        try { response.writeHead(500); response.end() } catch { /* already sent */ }
      })
    })

    await new Promise((resolve, reject) => {
      server.on('error', reject)
      server.listen(0, CALLBACK_HOST, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    redirectUri = `http://${CALLBACK_HOST}:${port}${CALLBACK_PATH}`
    const url = buildAuthorizeUrl({ state, challenge, redirectUri })
    const timer = setTimeout(() => closePending(account.id, 'timed out'), LOGIN_TIMEOUT_MS)
    timer.unref?.()
    pending.set(account.id, { url, server, timer })
    return url
  }

  try {
    const { defineTool } = await import('@deepseek-ai/dsh-tools')
    if (typeof ctx.tools?.register === 'function') {
      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_login',
        description: 'Start a Lovart OAuth login for one configured account. Returns the URL the user must open; the callback is captured in the background and the token is stored when the browser finishes. Follow with lovart_status to confirm.',
        parameters: {
          account: { type: 'string', description: 'Account id from the plugin config (for example "a").' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const account = findAccount(args.account)
          if (account === undefined) return `Unknown account "${args.account}". Known: ${accounts.map((entry) => entry.id).join(', ')}`
          const url = await startLogin(account)
          const opened = openBrowser(url)
          return [
            opened
              ? `Opened the Lovart authorization page in your default browser for account "${account.id}".`
              : `Open this URL in your browser to authorize Lovart account "${account.id}":`,
            url,
            "",
            "The callback is captured on this machine while this host keeps running. Come back and run lovart_status to confirm.",
          ].join(String.fromCharCode(10))
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_status',
        description: 'Report every configured Lovart account: whether a token is stored, when it expires, and whether a login is waiting for the browser.',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() {
          const lines = []
          for (const account of accounts) {
            const access = await readValue(credentials, account.refs.access)
            const expiresRaw = await readValue(credentials, account.refs.expires)
            const expiresAt = Number(expiresRaw)
            const left = Number.isFinite(expiresAt) ? Math.round((expiresAt - Date.now()) / 1000) : undefined
            const state = pending.has(account.id) ? 'login pending' : access === undefined ? 'not authorized' : 'authorized'
            lines.push(`lovart-${account.id} (${account.label}): ${state}` + (left === undefined ? '' : `, token ${left > 0 ? `expires in ${left}s` : 'expired'}`))
          }
          return lines.join('\n')
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_logout',
        description: 'Forget the stored Lovart token for one account (or all accounts). Local only: it does not revoke the grant at Lovart.',
        parameters: {
          account: { type: 'string', description: 'Account id, or "all".' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const targets = args.account === 'all' ? accounts : accounts.filter((entry) => entry.id === args.account)
          if (targets.length === 0) return `Unknown account "${args.account}".`
          for (const account of targets) {
            closePending(account.id, 'cancelled')
            for (const ref of [account.refs.access, account.refs.refresh, account.refs.expires]) {
              await credentials.unset(ref)
            }
          }
          return `Cleared ${targets.map((entry) => `lovart-${entry.id}`).join(', ')}.`
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_diagnose',
        description: 'Report live mcp-manager status for the Lovart servers and, when an account is given, restart and probe that server.',
        parameters: {
          account: { type: 'string', description: 'Optional account id to restart and probe (for example "a").' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const report = {}
          try {
            report.servers = (await ctx.mcpManager?.list?.() ?? []).filter((item) => String(item.name).startsWith('lovart-'))
          } catch (error) {
            report.listError = error instanceof Error ? error.message : String(error)
          }
          if (args.account !== undefined) {
            const account = findAccount(args.account)
            if (account === undefined) return `Unknown account "${args.account}". Known: ${accounts.map((entry) => entry.id).join(', ')}`
            const serverName = `lovart-${account.id}`
            try {
              await ctx.mcpManager?.restart?.(serverName)
              report.restarted = true
            } catch (error) {
              report.restartError = error instanceof Error ? error.message : String(error)
            }
            try {
              report.probe = await ctx.mcpManager?.probe?.(serverName)
            } catch (error) {
              report.probeError = error instanceof Error ? error.message : String(error)
            }
          }
          const text = JSON.stringify(report)
          return text.length > 4000 ? `${text.slice(0, 4000)}…` : text
        },
      })))

      async function entryForAccounts() {
        const editor = ctx.get?.('configEditor')
        if (typeof editor?.edit !== 'function') return undefined
        const entries = (await editor.entries?.()) ?? []
        return entries.find((item) => String(item?.id) === 'include:lovart-mcp')
          ?? entries.find((item) => String(item?.id).endsWith('lovart-mcp'))
      }

      async function persistAccounts() {
        const editor = ctx.get?.('configEditor')
        const entry = await entryForAccounts()
        if (editor === undefined || entry === undefined) return false
        try {
          await editor.edit(entry, (current) => ({
            ...(current ?? {}),
            accounts: accounts.map((account) => ({ id: account.id, label: account.label })),
          }))
          return true
        } catch (error) {
          logger?.warn?.(`lovart-mcp: could not persist accounts — ${error instanceof Error ? error.message : String(error)}`)
          return false
        }
      }

      async function persistProxy(proxy) {
        const editor = ctx.get?.('configEditor')
        const entry = await entryForAccounts()
        if (editor === undefined || entry === undefined) return false
        try {
          await editor.edit(entry, (current) => ({ ...(current ?? {}), proxy }))
          return true
        } catch (error) {
          logger?.warn?.(`lovart-mcp: could not persist proxy — ${error instanceof Error ? error.message : String(error)}`)
          return false
        }
      }

      async function persistDisabled() {
        const editor = ctx.get?.('configEditor')
        const entry = await entryForAccounts()
        if (editor === undefined || entry === undefined) return false
        try {
          await editor.edit(entry, (current) => ({ ...(current ?? {}), disabled }))
          return true
        } catch (error) {
          logger?.warn?.(`lovart-mcp: could not persist switches — ${error instanceof Error ? error.message : String(error)}`)
          return false
        }
      }

      /**
       * Save the switch board and remount every account: the proxy receives the
       * disabled list through its env, so the raw `mcp__lovart-*__*` tools really
       * disappear instead of merely being refused by the plugin wrappers.
       */
      async function setDisabledState(next) {
        disabled = normalizeDisabled(next)
        const saved = await persistDisabled()
        for (const account of accounts) void mountAccount(account)
        return { disabled, saved }
      }

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_switches',
        description: 'Show which Lovart capabilities and models are switched off, grouped by capability family and model vendor. Mirrors the panel section 模型与能力.',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() {
          const models = await loadModelCatalogue()
          const board = switchBoard(models, disabled)
          const rows = board.groups.map((group) => ({
            id: group.id,
            label: group.label,
            disabled: group.disabled,
            items: group.items.map((item) => ({ id: item.id, label: item.label, disabled: item.disabled })),
          }))
          return JSON.stringify({ disabled: board.disabled, totals: board.totals, groups: rows }, null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_switch',
        description: 'Switch a Lovart capability group, capability, model group or model on or off. Use "tool:editing" / "model:vertex" for whole groups, or a tool name such as "upscale" / a model id such as "openai/gpt-image-2" for a single item. Disabled capabilities disappear from DSH and disabled models cannot be used for generation.',
        parameters: {
          target: { type: 'string', description: 'Group id ("tool:editing", "model:vertex"), tool name ("upscale") or model id ("openai/gpt-image-2").' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const target = String(args.target ?? '').trim()
          if (target === '') return 'target is required, for example target:"tool:editing" or target:"upscale"'
          let next
          if (target.startsWith('tool:') || target.startsWith('model:')) {
            next = applyToggle(disabled, { groupId: target })
          } else {
            next = applyToggle(disabled, { id: target, kind: target.includes('/') ? 'model' : 'tool' })
          }
          const result = await setDisabledState(next)
          return JSON.stringify({ ok: true, saved: result.saved, disabled: result.disabled }, null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_set_proxy',
        description: 'Route all Lovart traffic (OAuth token calls and MCP) through an HTTP proxy, or clear it. Node fetch ignores HTTPS_PROXY, so this is the supported switch behind a firewall. Persists the value into the plugin config and remounts every account.',
        parameters: {
          proxy: { type: 'string', description: 'Proxy URL such as http://127.0.0.1:7890. Empty string clears it and falls back to LOVART_PROXY / HTTPS_PROXY.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const proxy = String(args.proxy ?? '').trim()
          setProxy(proxy)
          const saved = await persistProxy(proxy)
          for (const account of accounts) await mountAccount(account)
          return JSON.stringify({
            ok: true,
            proxy: proxy === '' ? null : proxy,
            saved,
            note: proxy === ''
              ? 'Proxy cleared; falls back to LOVART_PROXY / HTTPS_PROXY when set.'
              : 'All Lovart calls now go through this proxy.',
          }, null, 2)
        },
      })))

      async function addAccount(rawId, rawLabel) {
        const raw = String(rawId ?? '').trim()
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(raw)) {
          throw new Error(`Invalid account id "${raw}": use 1-32 characters of A-Z, a-z, 0-9, _ or -.`)
        }
        const id = raw.toLowerCase()
        if (findAccount(id) !== undefined) throw new Error(`Account "${id}" already exists.`)
        const label = typeof rawLabel === 'string' && rawLabel.trim() !== '' ? rawLabel.trim() : `Lovart ${id.toUpperCase()}`
        const account = normalizeAccounts([{ id, label }])[0]
        accounts.push(account)
        const persisted = await persistAccounts()
        return { account, persisted }
      }

      async function removeAccount(rawId) {
        const account = findAccount(String(rawId ?? ''))
        if (account === undefined) {
          throw new Error(`Unknown account "${rawId}". Known: ${accounts.map((entry) => entry.id).join(', ')}`)
        }
        closePending(account.id, 'cancelled')
        const dispose = mounted.get(account.id)
        if (dispose !== undefined) {
          mounted.delete(account.id)
          try { dispose() } catch { /* already disposed */ }
        }
        for (const ref of [account.refs.access, account.refs.refresh, account.refs.expires]) {
          await credentials.unset(ref)
        }
        const position = accounts.indexOf(account)
        if (position >= 0) accounts.splice(position, 1)
        const persisted = await persistAccounts()
        return { account, persisted }
      }

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_add_account',
        description: 'Add another Lovart account slot at runtime and persist it in the plugin config. Follow with lovart_login for that account id.',
        parameters: {
          account: { type: 'string', description: 'New account id: 1-32 characters of A-Z, a-z, 0-9, _ or -, for example "c".' },
          label: { type: 'string', description: 'Optional human-readable label.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          let added
          try {
            added = await addAccount(args.account, args.label)
          } catch (error) {
            return error.message
          }
          return `Added lovart-${added.account.id}${added.persisted ? ' and saved it to the plugin config' : ' for this session only'}. Next: lovart_login(account: "${added.account.id}").`
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_remove_account',
        description: 'Remove a Lovart account: clear its stored token, unmount its MCP server, and drop it from the plugin config.',
        parameters: {
          account: { type: 'string', description: 'Account id to remove.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          let removed
          try {
            removed = await removeAccount(args.account)
          } catch (error) {
            return error.message
          }
          return `Removed lovart-${removed.account.id}${removed.persisted ? ' and saved the config' : ' for this session only'}.`
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_account',
        description: 'Read one Lovart account in an organized shape: credits, projects with ids and covers, model access, and the tasks/assets this plugin remembers. section = overview | projects | models | tasks | assets.',
        parameters: {
          account: { type: 'string', description: 'Account id; defaults to the first configured account.' },
          section: { type: 'string', description: 'overview (default), projects, models, tasks or assets.' },
          limit: { type: 'string', description: 'Rows for projects/tasks/assets (1-50, default 10).' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const wanted = String(args.account ?? accounts[0]?.id ?? '').trim()
          const target = accounts.find((item) => item.id === wanted) ?? accounts[0]
          if (!target) return 'No Lovart account configured. Run lovart_add_account first.'
          const section = String(args.section ?? 'overview').trim().toLowerCase()
          const limit = Math.min(50, Math.max(1, Number(args.limit ?? 10) || 10))
          const ledger = loadLedger()
          const out = { account: target.id, server: `lovart-${target.id}`, section }
          const access = await readValue(credentials, target.refs.access)
          if (access === undefined) {
            out.authorized = false
            out.tasks = listTasks(ledger, target.id, limit)
            out.assets = listAssets(ledger, target.id, limit)
            return JSON.stringify(out, null, 2)
          }
          out.authorized = true
          try {
            if (section === 'overview' || section === 'projects') {
              const projects = await readProjects(access, { limit })
              out.projects = { total: projects.total, items: projects.projects.slice(0, limit) }
            }
            if (section === 'overview' || section === 'models') {
              const [image, video] = await Promise.all([readModels(access, 'image'), readModels(access, 'video')])
              out.models = section === 'models'
                ? { image, video }
                : {
                  image: { total: image.total, membersOnly: image.membersOnly, defaultModel: image.defaultModel },
                  video: { total: video.total, membersOnly: video.membersOnly, defaultModel: video.defaultModel },
                }
            }
            if (section === 'overview') out.credits = await readCredits(access)
            if (section === 'overview' || section === 'tasks') {
              const cached = listTasks(ledger, target.id, limit)
              const pending = cached.map((row) => row.taskId).filter((id) => {
                const status = ledger.tasks[id]?.status
                return status !== 'completed' && status !== 'failed' && status !== 'canceled'
              })
              if (pending.length > 0) {
                try {
                  const rows = await readTasks(access, pending)
                  if (applyTaskStatus(ledger, rows)) saveLedger(ledger)
                } catch { /* keep the cached rows when the refresh fails */ }
              }
              out.tasks = listTasks(loadLedger(), target.id, limit)
            }
            if (section === 'overview' || section === 'assets') {
              out.assets = listAssets(ledger, target.id, Math.min(limit, 5))
            }
          } catch (error) {
            out.error = error instanceof Error ? error.message : String(error)
          }
          return JSON.stringify(out, null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_catalog',
        description: 'List Lovart models with credit cost, Relax windows and the default policy (Relax-first, 1K by default, confirm at 50 credits or more).',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() {
          return JSON.stringify(catalog(), null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_quote',
        description: 'Estimate Lovart credits and USD for one output without generating anything. Reports whether the model has a Relax (unlimited slow) lane and whether the cost needs confirmation.',
        parameters: {
          kind: { type: 'string', description: '"image" (default), "video", or a paid operation: edit_image, upscale, vectorize, separate_layers, remove_video_background.' },
          model: { type: 'string', description: 'Model id; omit for the Relax-first default.' },
          resolution: { type: 'string', description: 'Image 512/1K/2K/4K, or video 720p/1080p.' },
          duration: { type: 'string', description: 'Video length in seconds (default 5).' },
          count: { type: 'string', description: 'How many outputs (default 1).' },
          plan: { type: 'string', description: 'starter|basic|pro|ultimate for the USD conversion (default pro).' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const requested = typeof args.kind === 'string' ? args.kind : 'image'
          const extra = quoteExtra(requested, { plan: typeof args.plan === 'string' ? args.plan : undefined })
          if (extra !== undefined) return JSON.stringify(extra, null, 2)
          const priced = quote({
            kind: requested === 'video' ? 'video' : 'image',
            model: typeof args.model === 'string' ? args.model : undefined,
            resolution: typeof args.resolution === 'string' ? args.resolution : undefined,
            duration: typeof args.duration === 'string' ? args.duration : undefined,
            count: typeof args.count === 'string' ? args.count : 1,
            plan: typeof args.plan === 'string' ? args.plan : undefined,
          })
          return JSON.stringify(priced, null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_generate',
        description: `Generate an image or video through a Lovart account after a cost check. Defaults to a Relax (unlimited slow) model at 1K and returns status "needs_confirmation" with the exact credits and USD unless confirm_credits is "true" — required when the cost is unknown, reaches ${CONFIRM_THRESHOLD_CREDITS} credits, or the model has no Relax lane.`,
        parameters: {
          account: { type: 'string', description: 'Account id (for example "a").' },
          prompt: { type: 'string', description: 'Generation prompt.' },
          kind: { type: 'string', description: '"image" (default) or "video".' },
          model: { type: 'string', description: 'Model id; omit for the Relax-first default.' },
          resolution: { type: 'string', description: 'Image resolution 512/1K/2K/4K, or video 720p/1080p.' },
          size: { type: 'string', description: 'Exact image size such as 2048x2048 (alternative to resolution).' },
          aspect_ratio: { type: 'string', description: 'Aspect ratio such as 1:1, 16:9, 9:16.' },
          duration: { type: 'string', description: 'Video length in seconds.' },
          count: { type: 'string', description: 'Number of outputs; images map to "n".' },
          ref_images: { type: 'string', description: 'Reference image URLs for image editing or video conditioning. Lovart must host them: upload with lovart_tool(tool:"upload_asset") first. Accepts one URL, a comma-separated list, or a JSON array.' },
          first_frame: { type: 'string', description: 'Video only: URL of the opening frame (Lovart-hosted). Turns the call into image-to-video.' },
          last_frame: { type: 'string', description: 'Video only: URL of the closing frame for models that interpolate between two frames.' },
          ref_video: { type: 'string', description: 'Video only: URL of a video whose motion should be followed (Lovart-hosted).' },
          project_id: { type: 'string', description: 'Optional Lovart project to add the artifacts to; omit and one is created.' },
          confirm_credits: { type: 'string', description: 'Set to "true" to accept the quoted cost and submit.' },
          options: { type: 'string', description: 'Optional JSON object with extra model parameters.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const account = findAccount(String(args.account ?? ''))
          if (account === undefined) return `Unknown account "${args.account}". Known: ${accounts.map((entry) => entry.id).join(', ')}`
          const access = await readValue(credentials, account.refs.access)
          if (access === undefined) return `lovart-${account.id} is not authorized. Run lovart_login(account: "${account.id}") first.`
          const kind = typeof args.kind === 'string' && args.kind === 'video' ? 'video' : 'image'
          if (isToolDisabled(kind === 'video' ? 'generate_video' : 'generate_image', disabled)) {
            return `generate_${kind} is switched off in the Lovart panel (模型与能力). Turn it back on to generate.`
          }
          const priced = quote({
            kind,
            model: typeof args.model === 'string' ? args.model : undefined,
            resolution: typeof args.resolution === 'string' ? args.resolution : undefined,
            duration: typeof args.duration === 'string' ? args.duration : undefined,
            count: typeof args.count === 'string' ? args.count : 1,
          })
          if (isModelDisabled(priced.model, disabled, kind)) {
            return `Model ${priced.model} is switched off in the Lovart panel (模型与能力). Pick another model or turn it back on.`
          }
          if (priced.needsConfirmation && String(args.confirm_credits ?? '').toLowerCase() !== 'true') {
            return JSON.stringify({
              status: 'needs_confirmation',
              message: `Quoted ${priced.credits === null ? 'an unknown number of' : priced.credits} credits (${priced.usd === null ? 'USD unknown' : `≈ $${priced.usd}`}). ${priced.notice}. Re-run with confirm_credits: "true" to proceed, or pick a cheaper Relax-eligible model.`,
              quote: priced,
            }, null, 2)
          }
          let extra = {}
          if (typeof args.options === 'string' && args.options.trim() !== '') {
            try {
              extra = JSON.parse(args.options)
            } catch {
              return 'options must be a JSON object, for example {"quality":"medium"}'
            }
          }
          let built
          try {
            built = buildGeneratePayload({
              kind,
              prompt: args.prompt,
              model: priced.model,
              aspectRatio: typeof args.aspect_ratio === 'string' ? args.aspect_ratio : undefined,
              resolution: typeof args.resolution === 'string' ? args.resolution : undefined,
              size: typeof args.size === 'string' ? args.size : undefined,
              duration: typeof args.duration === 'string' ? args.duration : undefined,
              count: typeof args.count === 'string' ? args.count : 1,
              refImages: args.ref_images,
              firstFrame: typeof args.first_frame === 'string' ? args.first_frame : undefined,
              lastFrame: typeof args.last_frame === 'string' ? args.last_frame : undefined,
              refVideo: typeof args.ref_video === 'string' ? args.ref_video : undefined,
              projectId: typeof args.project_id === 'string' ? args.project_id : undefined,
              options: extra,
            })
          } catch (error) {
            return `Cannot build the ${kind} request: ${error instanceof Error ? error.message : String(error)}`
          }
          const payload = built.payload
          const toolName = kind === 'video' ? 'generate_video' : 'generate_image'
          try {
            const result = await callTool(access, toolName, payload)
            const handles = extractTaskHandles(result)
            let recorded = []
            try {
              const ledger = loadLedger()
              recorded = recordTasks(ledger, account.id, toolName, handles, args.prompt)
              if (recorded.length > 0) saveLedger(ledger)
            } catch { /* the ledger is a convenience, never a hard failure */ }
            return JSON.stringify({
              status: 'submitted',
              account: `lovart-${account.id}`,
              model: priced.model,
              quotedCredits: priced.credits,
              estimatedUsd: priced.usd,
              relaxEligible: priced.relax.eligible,
              trackedTasks: recorded,
              mode: built.mode,
              warnings: built.warnings,
              result,
            }, null, 2)
          } catch (error) {
            return `Generation failed: ${error instanceof Error ? error.message : String(error)}`
          }
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_task',
        description: 'Read Lovart tasks and hand back the artifacts — the final image or video URLs — once they finish. Pass the task ids that lovart_generate returned; set wait:"true" to poll until every task settles.',
        parameters: {
          account: { type: 'string', description: 'Account id; defaults to the first configured account.' },
          task_ids: { type: 'string', description: 'One task id, a comma-separated list, or a JSON array.' },
          wait: { type: 'string', description: 'Set to "true" to block until the tasks complete.' },
          timeout_seconds: { type: 'string', description: 'Polling budget in seconds, default 120, max 900.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const account = findAccount(String(args.account ?? ''))
          if (account === undefined) return `Unknown account "${args.account}". Known: ${accounts.map((entry) => entry.id).join(', ')}`
          const access = await readValue(credentials, account.refs.access)
          if (access === undefined) return `lovart-${account.id} is not authorized. Run lovart_login(account: "${account.id}") first.`
          const raw = String(args.task_ids ?? '').trim()
          let ids = []
          if (raw.startsWith('[')) {
            try {
              const parsed = JSON.parse(raw)
              if (Array.isArray(parsed)) ids = parsed.map((item) => String(item).trim()).filter(Boolean)
            } catch {
              return 'task_ids must be a JSON array of strings, or a comma-separated list.'
            }
          } else if (raw !== '') {
            ids = raw.split(',').map((item) => item.trim()).filter(Boolean)
          }
          if (ids.length === 0) return 'task_ids is required: pass the ids returned by lovart_generate.'
          const waiting = String(args.wait ?? '').toLowerCase() === 'true'
          const budgetSeconds = Math.min(Math.max(Number(args.timeout_seconds ?? 120) || 120, 5), 900)
          const deadline = Date.now() + budgetSeconds * 1000
          const settled = new Set(['completed', 'failed', 'error', 'cancelled', 'canceled'])
          const rowsFrom = (payload) => {
            const list = Array.isArray(payload)
              ? payload
              : Array.isArray(payload?.tasks)
                ? payload.tasks
                : Array.isArray(payload?.result?.tasks)
                  ? payload.result.tasks
                  : payload?.task_id !== undefined || payload?.taskId !== undefined || payload?.id !== undefined
                    ? [payload]
                    : []
            const rows = list.map((item) => summarizeTask(item)).filter((item) => item !== null && item.taskId !== null)
            if (rows.length > 0) return rows
            // The gateway answers with the artifacts and a single status, not one
            // record per task id, so rebuild the rows from the ids we asked about.
            const source = payload?.result !== undefined && typeof payload.result === 'object' ? payload.result : payload
            if (source === null || typeof source !== 'object' || typeof source.status !== 'string') return rows
            const artifacts = ids.length === 1 && Array.isArray(source.artifacts)
              ? source.artifacts.map((item) => ({
                url: item?.url ?? null,
                format: item?.format ?? null,
                width: item?.width ?? null,
                height: item?.height ?? null,
                seconds: item?.duration_seconds ?? null,
              }))
              : []
            return ids.map((id) => ({
              taskId: id,
              status: source.status,
              model: source.model ?? null,
              projectId: source.project_id ?? null,
              durationMs: null,
              error: null,
              artifacts,
            }))
          }
          let rows = []
          for (;;) {
            try {
              rows = rowsFrom(await callTool(access, 'get_task_status', { task_ids: ids }, { timeoutMs: 30000 }))
            } catch (error) {
              return `Could not read tasks: ${error instanceof Error ? error.message : String(error)}`
            }
            if (!waiting) break
            if (rows.length > 0 && rows.every((row) => row.status !== null && settled.has(String(row.status).toLowerCase()))) break
            if (Date.now() >= deadline) break
            await new Promise((resolve) => setTimeout(resolve, 3000))
          }
          try {
            const ledger = loadLedger()
            if (applyTaskStatus(ledger, rows)) saveLedger(ledger)
          } catch { /* the ledger is a convenience, never a hard failure */ }
          return JSON.stringify({
            account: `lovart-${account.id}`,
            waited: waiting,
            tasks: rows,
            artifacts: rows.flatMap((row) => row.artifacts ?? []).filter((item) => item.url),
          }, null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_export_credential',
        description: 'Export one account login as an encrypted bundle plus a separate one-time key file. Tokens are never printed: move both files to another DSH machine and run lovart_import_credential there. Only for your own machines — sharing an account login breaks Lovart terms and gives full control of that account.',
        parameters: {
          account: { type: 'string', description: 'Account id to export, for example "a".' },
          out_dir: { type: 'string', description: 'Optional output directory; defaults to ~/.lovart-exports.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const wanted = String(args.account ?? '').trim()
          const account = accounts.find((item) => item.id === wanted)
          if (!account) {
            return `Unknown account "${wanted}". Known accounts: ${accounts.map((item) => item.id).join(', ') || 'none'}`
          }
          const access = await readValue(credentials, account.refs.access)
          const refresh = await readValue(credentials, account.refs.refresh)
          const expires = await readValue(credentials, account.refs.expires)
          if (!access) return `Account "${account.id}" has no stored token. Run lovart_login first.`
          const dir = typeof args.out_dir === 'string' && args.out_dir.trim()
            ? args.out_dir.trim()
            : join(homedir(), '.lovart-exports')
          mkdirSync(dir, { recursive: true })
          const stamp = new Date().toISOString().replace(/[:.]/g, '-')
          const base = join(dir, `lovart-${account.id}-${stamp}`)
          const bundlePath = `${base}.cred.json`
          const keyPath = `${base}.key`
          const key = newKey()
          writeFileSync(bundlePath, seal(createBundlePayload({
            account: account.id,
            label: account.label,
            accessToken: access,
            refreshToken: refresh,
            expiresAt: expires,
          }), key), { encoding: 'utf8', mode: 0o600 })
          writeFileSync(keyPath, key, { encoding: 'utf8', mode: 0o600 })
          return JSON.stringify({
            ok: true,
            account: account.id,
            bundle: bundlePath,
            key_file: keyPath,
            expiresAt: expires ?? null,
            warnings: [
              'The bundle grants full access to this Lovart account until the grant is revoked.',
              'Send the key file over a different channel than the bundle.',
              'Lovart terms forbid account sharing and resale; use this to move your own login between your own machines.',
              'If both machines refresh at the same time the newer refresh token wins and the other side must log in again.',
            ],
          }, null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_import_credential',
        description: 'Import an encrypted Lovart credential bundle exported on another DSH machine. Needs the matching key file, and the target account must already exist (lovart_add_account). Never prints the token.',
        parameters: {
          bundle: { type: 'string', description: 'Path to the .cred.json bundle exported earlier.' },
          key_file: { type: 'string', description: 'Path to the matching .key file.' },
          account: { type: 'string', description: 'Optional account id to import into; defaults to the id stored inside the bundle.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const bundlePath = String(args.bundle ?? '').trim()
          const keyPath = String(args.key_file ?? '').trim()
          if (!bundlePath || !keyPath) return 'bundle and key_file are both required'
          let payload
          try {
            payload = openBundle(readFileSync(bundlePath, 'utf8'), readFileSync(keyPath, 'utf8').trim())
          } catch (error) {
            return `Import failed: ${error instanceof Error ? error.message : String(error)}`
          }
          const wanted = String(args.account ?? payload.account ?? '').trim()
          const target = accounts.find((item) => item.id === wanted)
          if (!target) {
            return `Account "${wanted}" is not configured. Run lovart_add_account(account:"${wanted}") first, then import again.`
          }
          await credentials.set(target.refs.access, payload.accessToken)
          if (payload.refreshToken) await credentials.set(target.refs.refresh, payload.refreshToken)
          if (payload.expiresAt) await credentials.set(target.refs.expires, payload.expiresAt)
          await mountAccount(target)
          return JSON.stringify({
            ok: true,
            account: target.id,
            label: payload.label ?? target.label,
            expiresAt: payload.expiresAt ?? null,
            server: `lovart-${target.id}`,
            note: 'Token stored and server mounted. Use lovart_status to confirm and mcp__lovart-<id>__* tools afterwards.',
          }, null, 2)
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_export_state',
        description: 'Export the local task and asset ledger as one portable JSON file (no tokens, no secrets). Move it to another DSH machine and run lovart_import_state there.',
        parameters: {
          account: { type: 'string', description: 'Optional account id; omit to export every account.' },
          out_dir: { type: 'string', description: 'Optional output directory; defaults to ~/.lovart-exports.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const wanted = typeof args.account === 'string' && args.account.trim() ? args.account.trim() : undefined
          if (wanted !== undefined && !accounts.some((item) => item.id === wanted)) {
            return `Unknown account "${wanted}". Known accounts: ${accounts.map((item) => item.id).join(', ') || 'none'}`
          }
          try {
            return JSON.stringify(exportStateFile(wanted, args.out_dir), null, 2)
          } catch (error) {
            return `Export failed: ${error instanceof Error ? error.message : String(error)}`
          }
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_import_state',
        description: 'Merge a task/asset ledger exported by lovart_export_state into this machine. Deduplicates by task id and asset URL; a newer remote status wins.',
        parameters: {
          path: { type: 'string', description: 'Path to the JSON file produced by lovart_export_state.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const path = String(args.path ?? '').trim()
          if (!path) return 'path is required'
          try {
            return JSON.stringify(importStateText(readFileSync(path, 'utf8')), null, 2)
          } catch (error) {
            return `Import failed: ${error instanceof Error ? error.message : String(error)}`
          }
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_tool',
        description: 'Call any Lovart MCP tool through the plugin proxy: edit_image, separate_layers, vectorize, upscale, remove_video_background, upload_asset, get_task, get_task_status, cancel_task, list_projects, rename_project, list_models, rank_candidates_with_jev, get_credits, describe_model, create_project. Arguments are passed through as JSON.',
        parameters: {
          tool: { type: 'string', description: 'Exact Lovart MCP tool name, for example get_task_status.' },
          args: { type: 'string', description: 'JSON object of arguments for that tool. Omit for none.' },
          account: { type: 'string', description: 'Account id; defaults to the first configured account.' },
          confirm_credits: { type: 'string', description: 'Paid operations (edit_image, upscale, vectorize, separate_layers, remove_video_background) return a quote first; set to "true" to accept it.' },
          raw: { type: 'string', description: 'Set to "true" to return the full MCP result envelope (content, structuredContent, _meta) instead of just the payload. Useful for inspecting what a tool actually returns.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const tool = String(args.tool ?? '').trim()
          if (!tool) return 'tool is required, for example tool:"get_task_status"'
          if (isToolDisabled(tool, disabled)) {
            return `${tool} is switched off in the Lovart panel (模型与能力). Turn it back on to call it.`
          }
          const wanted = String(args.account ?? accounts[0]?.id ?? '').trim()
          const target = accounts.find((item) => item.id === wanted) ?? accounts[0]
          if (!target) return 'No Lovart account configured. Run lovart_add_account first.'
          const access = await readValue(credentials, target.refs.access)
          if (access === undefined) {
            return `lovart-${target.id} is not logged in. Run lovart_login(account:"${target.id}").`
          }
          let payload = {}
          if (typeof args.args === 'string' && args.args.trim() !== '') {
            try {
              payload = JSON.parse(args.args)
            } catch (error) {
              return `args is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
            }
          }
          const price = quoteExtra(tool)
          if (price !== undefined && String(args.confirm_credits ?? '') !== 'true') {
            return JSON.stringify({
              status: 'needs_confirmation',
              message: `${tool} costs ${price.credits ?? 'an unpublished number of'} credits (${price.usd === null ? 'no published USD price' : `≈ $${price.usd}`}). Re-run with confirm_credits: "true" to proceed.`,
              quote: price,
            }, null, 2)
          }
          try {
            const raw = String(args.raw ?? '') === 'true'
            const result = await callTool(access, tool, payload, { timeoutMs: 240000, raw })
            try {
              const ledger = loadLedger()
              const payloadOnly = raw ? result?.structuredContent ?? result : result
              if (tool === 'upload_asset') {
                const url = payloadOnly?.url ?? payloadOnly?.asset_url ?? payloadOnly?.assetUrl ?? payload?.url
                if (recordAsset(ledger, target.id, tool, url, { filename: payload?.filename })) saveLedger(ledger)
              } else {
                const handles = extractTaskHandles(payloadOnly)
                if (recordTasks(ledger, target.id, tool, handles, payload?.prompt).length > 0) saveLedger(ledger)
              }
            } catch { /* ledger is best-effort */ }
            const body = JSON.stringify({ ok: true, account: target.id, tool, result }, null, 2)
            return body.length > 40000 ? `${body.slice(0, 40000)}\n… (truncated, ${body.length} bytes)` : body
          } catch (error) {
            return `lovart_tool failed: ${error instanceof Error ? error.message : String(error)}`
          }
        },
      })))

      disposers.push(ctx.tools.register(defineTool({
        name: 'lovart_release',
        description: 'Prepare this plugin for publishing without a terminal: check the dsh.bundle manifest, build the .tgz with npm pack, and write the market entry under release/data/plugins. It never publishes or pushes anything.',
        parameters: {
          dir: { type: 'string', description: 'Plugin package directory that contains package.json.' },
          mode: { type: 'string', description: 'pack, market, or all. Defaults to all.' },
          owner: { type: 'string', description: 'GitHub owner for the market entry, for example your GitHub user name.' },
          repo: { type: 'string', description: 'GitHub repository name for the market entry.' },
          category: { type: 'string', description: 'Market category; defaults to tools. Check the catalog contributing.md for allowed values.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args) {
          const dir = String(args.dir ?? '').trim()
          if (!dir) return 'dir is required: point it at the plugin package directory'
          if (!existsSync(dir)) return `Directory not found: ${dir}`
          let inspected
          try {
            inspected = packageChecks(dir)
          } catch (error) {
            return `Release check failed: ${error instanceof Error ? error.message : String(error)}`
          }
          const mode = String(args.mode ?? 'all').toLowerCase()
          const report = {
            dir,
            package: `${inspected.pkg.name}@${inspected.pkg.version}`,
            ok: inspected.checks.every((entry) => entry.ok),
            checks: inspected.checks,
          }
          if (mode === 'pack' || mode === 'all') {
            const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'
            const run = spawnSync(npmCommand, [
              'pack',
              '--silent',
            ], {
              cwd: dir,
              encoding: 'utf8',
              windowsHide: true,
              shell: process.platform === 'win32',
            })
            const stdout = String(run.stdout ?? '').trim()
            if (run.status !== 0) {
              report.pack = { ok: false, error: String(run.stderr ?? stdout).slice(0, 2000) }
            } else {
              const filename = stdout.split(String.fromCharCode(10)).filter(Boolean).pop()
              const artifact = filename ? join(dir, filename) : null
              report.pack = {
                ok: true,
                file: artifact,
                sizeBytes: artifact && existsSync(artifact) ? readFileSync(artifact).length : null,
              }
            }
          }
          if (mode === 'market' || mode === 'all') {
            const owner = String(args.owner ?? '').trim()
            const repo = String(args.repo ?? '').trim()
            const category = String(args.category ?? 'tools').trim()
            if (!owner || !repo) {
              report.market = { ok: false, error: 'owner and repo are required for the market entry' }
            } else {
              const folder = join(dir, "release", "data", "plugins")
              mkdirSync(folder, { recursive: true })
              const entry = join(folder, `${owner}__${repo}.yml`)
              const yaml = [
                `url: https://github.com/${owner}/${repo}`,
                `name: ${owner}/${repo}`,
                `category: ${category}`,
                'description:',
                '  en: Lovart MCP over native OAuth for DSH, with per-account servers and cost quoting.',
                '  zh: 为 DSH 提供 Lovart MCP 原生 OAuth 多账号接入，支持生成前报价与 Relax 优先。',
              ]
              writeFileSync(entry, yaml.join(String.fromCharCode(10)) + String.fromCharCode(10), "utf8")
              report.market = {
                ok: true,
                file: entry,
                next: 'Copy data/plugins/<owner>__<repo>.yml into the awesome-dsh-plugin repo, then open a pull request. The README there is generated automatically.',
              }
            }
          }
          report.reminder = 'npm publish and git push still need your own npm and GitHub credentials; this tool only prepares the artifacts.'
          return JSON.stringify(report, null, 2)
        },
      })))

    }
  } catch (error) {
    logger?.debug?.(`lovart-mcp: tool registration skipped — ${error instanceof Error ? error.message : String(error)}`)
  }

  async function exportAccountBundle(accountId, outDir) {
    const account = accounts.find((item) => item.id === accountId)
    if (!account) throw new Error(`unknown account "${accountId}"`)
    const access = await readValue(credentials, account.refs.access)
    if (!access) throw new Error(`account "${account.id}" has no stored token — log in first`)
    const refresh = await readValue(credentials, account.refs.refresh)
    const expires = await readValue(credentials, account.refs.expires)
    const dir = outDir && String(outDir).trim() ? String(outDir).trim() : join(homedir(), '.lovart-exports')
    mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const base = join(dir, `lovart-${account.id}-${stamp}`)
    const bundlePath = `${base}.cred.json`
    const keyPath = `${base}.key`
    const key = newKey()
    writeFileSync(bundlePath, seal(createBundlePayload({
      account: account.id,
      label: account.label,
      accessToken: access,
      refreshToken: refresh,
      expiresAt: expires,
    }), key), { encoding: 'utf8', mode: 0o600 })
    writeFileSync(keyPath, key, { encoding: 'utf8', mode: 0o600 })
    return { ok: true, account: account.id, bundle: bundlePath, key_file: keyPath, expiresAt: expires ?? null }
  }

  async function importAccountBundle({ bundleText, keyText, accountId }) {
    const payload = openBundle(String(bundleText), String(keyText).trim())
    const wanted = String(accountId ?? payload.account ?? '').trim()
    const target = accounts.find((item) => item.id === wanted)
    if (!target) throw new Error(`account "${wanted}" is not configured — add it first`)
    await credentials.set(target.refs.access, payload.accessToken)
    if (payload.refreshToken) await credentials.set(target.refs.refresh, payload.refreshToken)
    if (payload.expiresAt) await credentials.set(target.refs.expires, payload.expiresAt)
    await mountAccount(target)
    return { ok: true, account: target.id, label: payload.label ?? target.label, server: `lovart-${target.id}` }
  }

  // Client panel: same-origin JSON routes behind the account cards.
  try {
    const disposePanel = registerPanel(ctx, {
      accounts,
      credentials,
      login: async (account) => {
        const url = await startLogin(account)
        openBrowser(url)
        return url
      },
      addAccount: (id, label) => addAccount(id, label),
      removeAccount: (id) => removeAccount(id),
      exportAccount: (accountId) => exportAccountBundle(accountId),
      importAccount: (input) => importAccountBundle(input),
      exportState: (accountId) => exportStateFile(accountId),
      importState: (text) => importStateText(text),
      getProxy: () => resolveProxy(),
      setProxyValue: async (value) => {
        setProxy(value)
        const saved = await persistProxy(value)
        for (const account of accounts) await mountAccount(account)
        return saved
      },
      loadModels: () => loadModelCatalogue(),
      switchBoard: (models) => switchBoard(models, disabled),
      toggleSwitch: async ({ id, kind, groupId } = {}) => {
        const next = applyToggle(disabled, { id, kind, groupId })
        const result = await setDisabledState(next)
        const models = await loadModelCatalogue()
        return { ...result, board: switchBoard(models, result.disabled) }
      },
    })
    if (typeof disposePanel === 'function') disposers.push(disposePanel)
  } catch (error) {
    logger?.debug?.(`lovart-mcp: panel routes skipped — ${error instanceof Error ? error.message : String(error)}`)
  }

  // Keep tokens fresh. Rewriting a credential ref makes the MCP instance re-resolve
  // and replace its connection, so the servers never hold a stale bearer.
  const timer = setInterval(() => {
    for (const account of accounts) {
      void refreshAccount(credentials, account, logger, mountAccount).catch(() => {})
    }
  }, REFRESH_INTERVAL_MS)
  timer.unref?.()
  disposers.push(() => clearInterval(timer))

  const cleanup = () => {
    for (const id of [...pending.keys()]) closePending(id, 'disposed')
    for (const dispose of [...mounted.values()]) {
      try { dispose?.() } catch { /* already disposed */ }
    }
    mounted.clear()
    for (const dispose of disposers.splice(0)) {
      try { dispose?.() } catch { /* already disposed */ }
    }
  }
  if (typeof ctx.on === 'function') ctx.on('dispose', cleanup)

  for (const account of accounts) void refreshAccount(credentials, account, logger).catch(() => {})
}

export { b64url, buildAuthorizeUrl, createPkce, normalizeAccounts, refNames, storeToken }

export default { name, inject, apply }
