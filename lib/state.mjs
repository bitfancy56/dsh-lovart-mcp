/**
 * Portable task/asset state for the plugin ledger.
 *
 * Unlike the credential bundle this file carries no tokens: it is the record of
 * what each account produced, so it can be moved between machines freely.
 */

export const STATE_FORMAT = 'dsh-lovart-state'
export const STATE_VERSION = 1

const MAX_ITEMS = 400

export function buildState(ledger, { account } = {}) {
  const tasks = Object.values(ledger.tasks)
    .filter((entry) => account === undefined || entry.account === account)
    .map((entry) => ({
      taskId: entry.taskId,
      account: entry.account,
      tool: entry.tool,
      status: entry.status ?? null,
      model: entry.model ?? null,
      projectId: entry.projectId ?? null,
      prompt: entry.prompt ?? null,
      createdAt: entry.createdAt ?? null,
      updatedAt: entry.updatedAt ?? null,
      durationMs: entry.durationMs ?? null,
      error: entry.error ?? null,
      artifacts: Array.isArray(entry.artifacts) ? entry.artifacts : [],
    }))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const assets = Object.values(ledger.assets)
    .filter((entry) => account === undefined || entry.account === account)
    .map((entry) => ({
      url: entry.url,
      account: entry.account,
      tool: entry.tool,
      filename: entry.filename ?? null,
      createdAt: entry.createdAt ?? null,
    }))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))

  return {
    format: STATE_FORMAT,
    version: STATE_VERSION,
    exportedAt: new Date().toISOString(),
    account: account ?? null,
    counts: { tasks: tasks.length, assets: assets.length },
    tasks,
    assets,
  }
}

export function parseState(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('state file is not valid JSON')
  }
  if (parsed === null || typeof parsed !== 'object') throw new Error('state file is not a Lovart state export')
  if (parsed.format !== STATE_FORMAT) throw new Error('not a Lovart state export')
  if (parsed.version !== STATE_VERSION) throw new Error(`unsupported state version ${parsed.version}`)
  return {
    account: parsed.account ?? null,
    tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
    assets: Array.isArray(parsed.assets) ? parsed.assets : [],
  }
}

function trim(entries, limit) {
  const rows = Object.entries(entries).sort((a, b) => (b[1]?.createdAt ?? 0) - (a[1]?.createdAt ?? 0))
  if (rows.length <= limit) return entries
  const kept = {}
  for (const [key, value] of rows.slice(0, limit)) kept[key] = value
  return kept
}

export function mergeState(ledger, payload) {
  let addedTasks = 0
  let updatedTasks = 0
  let addedAssets = 0
  for (const task of payload.tasks) {
    if (typeof task?.taskId !== 'string' || task.taskId === '') continue
    const existing = ledger.tasks[task.taskId]
    if (existing === undefined) {
      ledger.tasks[task.taskId] = {
        taskId: task.taskId,
        account: task.account,
        tool: task.tool ?? null,
        status: task.status ?? null,
        model: task.model ?? null,
        projectId: task.projectId ?? null,
        prompt: task.prompt ?? null,
        createdAt: task.createdAt ?? Date.now(),
        updatedAt: task.updatedAt ?? task.createdAt ?? Date.now(),
        durationMs: task.durationMs ?? null,
        error: task.error ?? null,
        artifacts: Array.isArray(task.artifacts) ? task.artifacts : [],
      }
      addedTasks += 1
      continue
    }
    if ((task.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
      existing.status = task.status ?? existing.status
      existing.model = task.model ?? existing.model
      existing.durationMs = task.durationMs ?? existing.durationMs
      existing.error = task.error ?? null
      if (Array.isArray(task.artifacts) && task.artifacts.length > 0) existing.artifacts = task.artifacts
      existing.updatedAt = task.updatedAt
      updatedTasks += 1
    }
  }
  for (const asset of payload.assets) {
    if (typeof asset?.url !== 'string' || asset.url === '') continue
    if (ledger.assets[asset.url] !== undefined) continue
    ledger.assets[asset.url] = {
      url: asset.url,
      account: asset.account,
      tool: asset.tool ?? null,
      filename: asset.filename ?? null,
      createdAt: asset.createdAt ?? Date.now(),
    }
    addedAssets += 1
  }
  ledger.tasks = trim(ledger.tasks, MAX_ITEMS)
  ledger.assets = trim(ledger.assets, MAX_ITEMS)
  return { addedTasks, updatedTasks, addedAssets, tasks: Object.keys(ledger.tasks).length, assets: Object.keys(ledger.assets).length }
}