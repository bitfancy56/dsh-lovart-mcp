#!/usr/bin/env node
// Minimal stdio <-> Streamable HTTP MCP proxy for Lovart.
// DSH's streamable-http client cannot open this gateway's SSE GET stream, so the
// plugin spawns this proxy instead: DSH speaks stdio, the proxy speaks plain
// POST JSON-RPC to the gateway with the account's bearer token.
const MCP_URL = process.env.LOVART_MCP_URL ?? 'https://lgw.lovart.ai/v1/openapi/mcp/widgets'
const TOKEN = process.env.LOVART_TOKEN ?? ''
const { httpRequest } = await import('./net.mjs')
const { filterToolList, isToolDisabled } = await import('./catalog.mjs')

// Tools switched off from the panel. The proxy hides them from tools/list and
// refuses tools/call, so the raw mcp__lovart-*__* tools really disappear.
const DISABLED = (process.env.LOVART_DISABLED_TOOLS ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter((item) => item !== '')
const switched = { tools: DISABLED, models: [], groups: [] }

if (TOKEN === '') {
  process.stderr.write('lovart proxy: LOVART_TOKEN is missing\n')
  process.exit(2)
}

let sessionId
let protocolVersion
let sequence = 0

const write = (payload) => {
    process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function remember(message) {
  if (message?.method === 'initialize' && message?.result?.protocolVersion !== undefined) {
    protocolVersion = message.result.protocolVersion
  }
}

function sanitize(message) {
  if (message === null || typeof message !== 'object') return message
  const tools = message.result?.tools
  if (!Array.isArray(tools)) return message
  const kept = filterToolList(tools, switched)
  if (kept.length === tools.length) return message
  return { ...message, result: { ...message.result, tools: kept } }
}

function emit(parsed) {
  if (Array.isArray(parsed)) {
    for (const item of parsed) if (item !== null && typeof item === 'object') { remember(item); write(sanitize(item)) }
    return
  }
  if (parsed === null || typeof parsed !== 'object') return
  remember(parsed)
  if (parsed.id !== undefined || parsed.method !== undefined || parsed.error !== undefined) write(sanitize(parsed))
}

async function forward(message) {
  const headers = {
    authorization: `Bearer ${TOKEN}`,
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  }
  if (sessionId !== undefined) headers['mcp-session-id'] = sessionId
  if (protocolVersion !== undefined) headers['mcp-protocol-version'] = protocolVersion
  const response = await httpRequest(MCP_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(message),
    timeoutMs: Number(process.env.LOVART_REQUEST_TIMEOUT_MS ?? 120000),
  })
  const sid = response.headers['mcp-session-id']
  if (sid !== undefined) sessionId = sid
  if (response.status === 202 || response.status === 204) return
  const text = response.text
  const type = (response.headers['content-type'] ?? '').toLowerCase()
  if (response.status < 200 || response.status >= 300) {
    emit({
      jsonrpc: '2.0',
      id: message?.id ?? null,
      error: { code: -32000, message: `lovart proxy: HTTP ${response.status} ${text.slice(0, 300)}` },
    })
    return
  }
  if (type.includes('text/event-stream')) {
    for (const block of text.split(/\r\n\r\n|\n\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      if (data === '') continue
      try {
        emit(JSON.parse(data))
      } catch {
        // Ignore malformed SSE payloads; the SDK treats them as noise.
      }
    }
    return
  }
  const trimmed = text.trim()
  if (trimmed === '') return
  try {
    emit(JSON.parse(trimmed))
  } catch {
    emit({
      jsonrpc: '2.0',
      id: message?.id ?? null,
      error: { code: -32000, message: `lovart proxy: malformed response ${trimmed.slice(0, 300)}` },
    })
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (line.trim() === '') continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      continue
    }
    sequence += 1
    if (message?.method === 'tools/call' && isToolDisabled(message?.params?.name, switched)) {
      write({
        jsonrpc: '2.0',
        id: message.id ?? null,
        error: { code: -32601, message: `lovart proxy: tool "${message.params?.name}" is disabled in the plugin panel` },
      })
      continue
    }
    void forward(message).catch((error) => {
      if (message?.id === undefined || message?.id === null) return
      write({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32000, message: `lovart proxy: ${error instanceof Error ? error.message : String(error)}` },
      })
    })
  }
})

process.stdin.on('end', () => {
  process.exit(0)
})
