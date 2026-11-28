/**
 * Proxy-aware HTTP client.
 *
 * Node's global `fetch` ignores HTTPS_PROXY, so on networks where
 * `lgw.lovart.ai` is only reachable through a proxy every call would hang.
 * This module does a plain HTTP/1.1 request and, when a proxy is configured,
 * tunnels through CONNECT + TLS first. Direct calls still use `fetch`.
 */
import { connect as netConnect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'

const PROXY_ENV_KEYS = [
  'LOVART_PROXY',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
]

/** Proxy set through plugin config; wins over the environment. */
let configuredProxy

/** Record the proxy configured in the plugin config (empty clears it). */
export function setProxy(value) {
  configuredProxy = typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** Resolve the proxy: config first, then environment. */
export function resolveProxy(explicit) {
  const direct = explicit ?? configuredProxy
  if (typeof direct === 'string' && direct.trim() !== '') return direct.trim()
  for (const key of PROXY_ENV_KEYS) {
    const value = process.env[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/** Parse `http://user:pass@host:port` into connection fields. */
export function parseProxy(raw) {
  const text = raw.includes('://') ? raw : `http://${raw}`
  let url
  try {
    url = new URL(text)
  } catch {
    throw new Error(`invalid proxy URL: ${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('proxy must be an http:// or https:// URL')
  }
  return {
    host: url.hostname.replace(/^\[|\]$/gu, ''),
    port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
    secure: url.protocol === 'https:',
    auth:
      url.username === '' && url.password === ''
        ? ''
        : `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
  }
}

function decodeChunked(buffer) {
  const parts = []
  let index = 0
  while (index < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', index)
    if (lineEnd === -1) break
    const size = Number.parseInt(buffer.subarray(index, lineEnd).toString('latin1'), 16)
    if (!Number.isFinite(size) || size <= 0) break
    const start = lineEnd + 2
    parts.push(buffer.subarray(start, start + size))
    index = start + size + 2
  }
  return Buffer.concat(parts)
}

function parseResponse(raw) {
  const headerEnd = raw.indexOf('\r\n\r\n')
  const head = headerEnd === -1 ? raw.toString('latin1') : raw.subarray(0, headerEnd).toString('latin1')
  const body = headerEnd === -1 ? Buffer.alloc(0) : raw.subarray(headerEnd + 4)
  const lines = head.split('\r\n')
  const status = Number.parseInt((lines[0] ?? '').split(' ')[1] ?? '0', 10)
  const headers = {}
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':')
    if (colon === -1) continue
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  const decoded = (headers['transfer-encoding'] ?? '').includes('chunked') ? decodeChunked(body) : body
  return { status, headers, text: decoded.toString('utf8') }
}

function waitForConnectReply(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const fail = (error) => {
      cleanup()
      socket.destroy()
      reject(error)
    }
    const cleanup = () => {
      socket.off('data', onData)
      socket.off('error', fail)
      socket.off('close', onClose)
      socket.setTimeout(0)
    }
    const onClose = () => fail(new Error('proxy closed the CONNECT tunnel'))
    const onData = (chunk) => {
      buffer += chunk.toString('latin1')
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return
      cleanup()
      const statusLine = buffer.slice(0, buffer.indexOf('\r\n')).split(' ')
      const status = Number.parseInt(statusLine[1] ?? '0', 10)
      if (status !== 200) {
        socket.destroy()
        reject(new Error(`proxy CONNECT failed: ${statusLine.slice(0, 3).join(' ')}`))
        return
      }
      socket.pause()
      resolve()
    }
    socket.setTimeout(timeoutMs, () => fail(new Error('proxy CONNECT timed out')))
    socket.on('data', onData)
    socket.on('error', fail)
    socket.on('close', onClose)
  })
}

function openProxySocket(proxy, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = proxy.secure
      ? tlsConnect({ host: proxy.host, port: proxy.port, servername: proxy.host })
      : netConnect({ host: proxy.host, port: proxy.port })
    const event = proxy.secure ? 'secureConnect' : 'connect'
    const onError = (error) => {
      socket.destroy()
      reject(error)
    }
    socket.setTimeout(timeoutMs, () => {
      socket.destroy()
      reject(new Error('proxy connection timed out'))
    })
    socket.once(event, () => {
      socket.off('error', onError)
      socket.setTimeout(0)
      resolve(socket)
    })
    socket.once('error', onError)
  })
}

async function viaProxy(target, proxy, { method, headers, body, timeoutMs }) {
  const socket = await openProxySocket(proxy, timeoutMs)
  const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
  const authority = `${target.hostname}:${port}`
  const connectRequest = [
    `CONNECT ${authority} HTTP/1.1`,
    `Host: ${authority}`,
    proxy.auth === '' ? undefined : `Proxy-Authorization: Basic ${Buffer.from(proxy.auth).toString('base64')}`,
    'Connection: keep-alive',
    '',
    '',
  ]
    .filter((line) => line !== undefined)
    .join('\r\n')
  socket.write(connectRequest)
  await waitForConnectReply(socket, timeoutMs)

  const secure = await new Promise((resolve, reject) => {
    const tls = tlsConnect({ socket, servername: target.hostname })
    tls.once('secureConnect', () => resolve(tls))
    tls.once('error', reject)
  })

  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(body, 'utf8')
  const head = [
    `${method} ${target.pathname}${target.search} HTTP/1.1`,
    `Host: ${target.host}`,
    ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
    `Content-Length: ${payload.length}`,
    'Connection: close',
    '',
    '',
  ].join('\r\n')
  secure.write(head)
  if (payload.length > 0) secure.write(payload)

  const raw = await new Promise((resolve, reject) => {
    const chunks = []
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    }
    secure.on('data', (chunk) => chunks.push(chunk))
    secure.on('end', finish)
    secure.on('close', finish)
    secure.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
    secure.setTimeout(timeoutMs, () => {
      secure.destroy()
      if (!settled) {
        settled = true
        reject(new Error('request timed out'))
      }
    })
  })
  secure.destroy()
  return parseResponse(raw)
}

/**
 * Perform a request, honouring the configured proxy.
 * @returns {Promise<{status: number, headers: Record<string, string>, text: string}>}
 */
export async function httpRequest(url, { method = 'GET', headers = {}, body, timeoutMs = 30000, proxy } = {}) {
  const target = new URL(url)
  const proxyUrl = resolveProxy(proxy)
  if (proxyUrl !== '') return viaProxy(target, parseProxy(proxyUrl), { method, headers, body, timeoutMs })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : body,
      signal: controller.signal,
    })
    const text = await response.text()
    const flat = {}
    response.headers.forEach((value, key) => {
      flat[key.toLowerCase()] = value
    })
    return { status: response.status, headers: flat, text }
  } finally {
    clearTimeout(timer)
  }
}

export const PROXY_ENVIRONMENT_VARIABLES = PROXY_ENV_KEYS