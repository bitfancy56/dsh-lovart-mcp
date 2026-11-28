/**
 * Local ledger of what each account produced through this plugin.
 *
 * Lovart's MCP has no "list my tasks" or "list my assets" tool, so the plugin
 * remembers what it submitted and where uploads landed. The file holds task ids,
 * prompts and artifact URLs — never tokens.
 */

import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const MAX_TASKS = 400
const MAX_ASSETS = 200
const MAX_PROMPT = 160

export function ledgerPath() {
  return join(homedir(), '.dsh', 'lovart-mcp', 'ledger.json')
}

export function emptyLedger() {
  return { version: 1, tasks: {}, assets: {} }
}

export function loadLedger(path = ledgerPath()) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed !== null && typeof parsed === 'object') {
      return {
        version: 1,
        tasks: parsed.tasks !== null && typeof parsed.tasks === 'object' ? parsed.tasks : {},
        assets: parsed.assets !== null && typeof parsed.assets === 'object' ? parsed.assets : {},
      }
    }
  } catch {
    // A missing or damaged ledger is not fatal: start a fresh one.
  }
  return emptyLedger()
}

export function saveLedger(ledger, path = ledgerPath()) {
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(ledger), { encoding: 'utf8', mode: 0o600 })
    return true
  } catch {
    return false
  }
}

function trim(entries, limit) {
  const rows = Object.entries(entries).sort((a, b) => (b[1]?.createdAt ?? 0) - (a[1]?.createdAt ?? 0))
  if (rows.length <= limit) return entries
  const kept = {}
  for (const [key, value] of rows.slice(0, limit)) kept[key] = value
  return kept
}

export function recordTasks(ledger, account, tool, result, prompt) {
  const recorded = []
  const createdAt = Date.now()
  for (const taskId of result?.taskIds ?? []) {
    ledger.tasks[taskId] = {
      taskId,
      account,
      tool,
      status: result?.status ?? 'pending',
      projectId: result?.projectId ?? null,
      prompt: typeof prompt === 'string' ? prompt.slice(0, MAX_PROMPT) : null,
      createdAt,
      updatedAt: createdAt,
    }
    recorded.push(taskId)
  }
  ledger.tasks = trim(ledger.tasks, MAX_TASKS)
  return recorded
}

export function recordAsset(ledger, account, tool, url, extra = {}) {
  if (typeof url !== 'string' || url === '') return null
  ledger.assets[url] = {
    url,
    account,
    tool,
    filename: extra.filename ?? null,
    createdAt: Date.now(),
  }
  ledger.assets = trim(ledger.assets, MAX_ASSETS)
  return url
}

export function applyTaskStatus(ledger, rows) {
  let changed = false
  for (const row of rows ?? []) {
    const entry = row?.taskId ? ledger.tasks[row.taskId] : undefined
    if (entry === undefined) continue
    entry.status = row.status ?? entry.status
    entry.model = row.model ?? entry.model ?? null
    entry.durationMs = row.durationMs ?? entry.durationMs ?? null
    entry.error = row.error ?? null
    entry.artifacts = Array.isArray(row.artifacts) && row.artifacts.length > 0 ? row.artifacts : entry.artifacts ?? []
    entry.updatedAt = Date.now()
    changed = true
  }
  return changed
}

export function listTasks(ledger, account, limit = 10) {
  const rows = Object.values(ledger.tasks)
    .filter((entry) => account === undefined || entry.account === account)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  return rows.slice(0, limit)
}

export function listAssets(ledger, account, limit = 10) {
  const rows = Object.values(ledger.assets)
    .filter((entry) => account === undefined || entry.account === account)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  return rows.slice(0, limit)
}