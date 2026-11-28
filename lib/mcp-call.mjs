/**
 * Minimal JSON-RPC client for the Lovart MCP gateway.
 *
 * The plugin needs to call generation tools itself (so it can quote credits and
 * enforce the Relax-first policy before anything is spent). DSH's MCP manager does
 * not expose a call API, so this talks to the same gateway over plain POST, with
 * the account's bearer token. SSE GET is never opened: Lovart answers it with 400.
 */

import { httpRequest } from './net.mjs'

const DEFAULT_MCP_URL = 'https://lgw.lovart.ai/v1/openapi/mcp/widgets'
const PROTOCOL_VERSION = '2025-06-18'
const CLIENT_INFO = { name: 'dsh-lovart-mcp', version: '0.5.0' }

function parseEventStream(text) {
  const messages = []
  for (const block of text.split(/\r\n\r\n|\n\n/u)) {
    const data = block
      .split(/\r?\n/u)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (data === '') continue
    try {
      messages.push(JSON.parse(data))
    } catch {
      // Ignore malformed fragments; the gateway sometimes ends a stream with noise.
    }
  }
  return messages
}

async function post(token, mcpUrl, payload, { sessionId, protocolVersion, timeoutMs }) {
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  }
  if (sessionId !== undefined) headers['mcp-session-id'] = sessionId
  if (protocolVersion !== undefined) headers['mcp-protocol-version'] = protocolVersion
  const response = await httpRequest(mcpUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    timeoutMs,
  })
  const nextSession = response.headers['mcp-session-id'] ?? sessionId
  if (response.status === 202 || response.status === 204) return { sessionId: nextSession, messages: [] }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Lovart MCP HTTP ${response.status}: ${response.text.slice(0, 300)}`)
  }
  const type = (response.headers['content-type'] ?? '').toLowerCase()
  if (type.includes('text/event-stream')) return { sessionId: nextSession, messages: parseEventStream(response.text) }
  const trimmed = response.text.trim()
  return { sessionId: nextSession, messages: trimmed === '' ? [] : [JSON.parse(trimmed)] }
}

/** Call one MCP tool and return its payload (structuredContent, parsed text, or raw result). */
export async function callTool(token, toolName, args = {}, options = {}) {
  const mcpUrl = options.mcpUrl ?? DEFAULT_MCP_URL
  const timeoutMs = options.timeoutMs ?? 60000

  const first = await post(token, mcpUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
  }, { timeoutMs })
  const init = first.messages.find((message) => message?.id === 1)
  if (init?.result === undefined) {
    throw new Error(`Lovart MCP initialize failed: ${init?.error?.message ?? 'no result'}`)
  }
  const protocolVersion = init.result.protocolVersion ?? PROTOCOL_VERSION

  await post(token, mcpUrl, { jsonrpc: '2.0', method: 'notifications/initialized' }, {
    sessionId: first.sessionId,
    protocolVersion,
    timeoutMs,
  })

  const second = await post(token, mcpUrl, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: toolName, arguments: args },
  }, { sessionId: first.sessionId, protocolVersion, timeoutMs })

  const answer = second.messages.find((message) => message?.id === 2)
  if (answer === undefined) throw new Error(`Lovart MCP returned no answer for ${toolName}`)
  if (answer.error !== undefined) throw new Error(`${toolName}: ${answer.error.message}`)

  const result = answer.result
  if (options.raw === true) return result ?? {}
  if (result?.structuredContent !== undefined) return result.structuredContent
  const content = result?.content
  if (Array.isArray(content) && content.length > 0 && typeof content[0]?.text === 'string') {
    try {
      return JSON.parse(content[0].text)
    } catch {
      return content[0].text
    }
  }
  return result
}

export { parseEventStream, DEFAULT_MCP_URL }
