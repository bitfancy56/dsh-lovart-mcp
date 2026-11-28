/**
 * Organized reads of what a Lovart account exposes over MCP.
 *
 * Lovart answers list_projects with a rendered card and puts the real rows in
 * `_meta['lovart/ui']`, so the raw envelope is what carries project names,
 * covers and image counts. credits/models/tasks come from their own tools.
 */

import { callTool } from './mcp-call.mjs'

const UI_META = 'lovart/ui'

const cleanCover = (url) => (typeof url === 'string' && url !== '' && !url.includes('{{') ? url : null)

export function pickProjects(raw, fallbackTotal = 0) {
  const ui = raw?._meta?.[UI_META]
  const rows = Array.isArray(ui?.projects) ? ui.projects : []
  return {
    total: Number(ui?.total ?? fallbackTotal ?? rows.length),
    projects: rows.map((row) => {
      const rawCover = row.cover_url ?? row.coverUrl ?? null
      return {
        id: row.project_id ?? row.projectId ?? '',
        name: row.name ?? '',
        updatedAt: row.updated_at ?? row.updatedAt ?? null,
        imageCount: typeof row.image_count === 'number' ? row.image_count : row.imageCount ?? null,
        editUrl: row.edit_url ?? row.editUrl ?? null,
        coverUrl: cleanCover(rawCover),
        hasCover: typeof rawCover === 'string' && rawCover !== '',
      }
    }),
  }
}

export function summarizeModels(payload, kindHint = '') {
  const models = Array.isArray(payload?.models) ? payload.models : []
  const kind = kindHint || payload?.kind || models[0]?.kind || ''
  const rows = models.map((model) => ({
    model: model.name ?? model.model ?? model.id ?? '',
    label: model.display_name ?? model.label ?? model.name ?? '',
    description: typeof model.description === 'string' ? model.description.slice(0, 140) : null,
    default: model.default === true,
    membersOnly: model.members_only === true || model.membersOnly === true,
    kind: model.kind ?? kind,
  }))
  const byKind = kind === 'image' ? payload?.default_image_model : kind === 'video' ? payload?.default_video_model : undefined
  return {
    kind,
    defaultModel: byKind ?? payload?.default_model ?? payload?.defaultModel ?? rows.find((row) => row.default)?.model ?? null,
    total: rows.length,
    membersOnly: rows.filter((row) => row.membersOnly).length,
    models: rows,
  }
}

export function summarizeCredits(payload) {
  if (payload === null || typeof payload !== 'object') return null
  return {
    credits: typeof payload.credits === 'number' ? payload.credits : null,
    member: payload.member === true,
    concurrencyLimit: typeof payload.concurrency_limit === 'number' ? payload.concurrency_limit : payload.concurrencyLimit ?? null,
    homeUrl: payload.home_url ?? payload.homeUrl ?? null,
  }
}

export function extractTaskHandles(result) {
  if (result === null || typeof result !== 'object') return { taskIds: [], projectId: null, status: null, artifacts: [] }
  const deep = result.result && typeof result.result === 'object' ? result.result : result
  const ids = []
  for (const candidate of [deep.task_ids, deep.taskIds, deep.task_id, deep.taskId]) {
    if (Array.isArray(candidate)) ids.push(...candidate.filter((id) => typeof id === 'string' && id.length > 0))
    else if (typeof candidate === 'string' && candidate.length > 0) ids.push(candidate)
  }
  const artifacts = []
  for (const candidate of [deep.artifacts, deep.artifact]) {
    if (Array.isArray(candidate)) artifacts.push(...candidate)
    else if (candidate && typeof candidate === 'object') artifacts.push(candidate)
  }
  return {
    taskIds: [...new Set(ids)],
    projectId: deep.project_id ?? deep.projectId ?? null,
    status: typeof deep.status === 'string' ? deep.status : null,
    artifacts: artifacts.filter((item) => item && typeof item === 'object'),
  }
}

export function summarizeTask(payload) {
  if (payload === null || typeof payload !== 'object') return null
  const task = payload.task && typeof payload.task === 'object' ? payload.task : payload
  return {
    taskId: task.task_id ?? task.taskId ?? null,
    status: task.status ?? null,
    tool: task.tool ?? null,
    model: task.model ?? null,
    progress: typeof task.progress === 'number' ? task.progress : null,
    durationMs: typeof task.duration_ms === 'number' ? task.duration_ms : task.durationMs ?? null,
    error: typeof task.error === 'string' ? task.error : null,
    artifacts: (Array.isArray(task.artifacts) ? task.artifacts : task.artifact ? [task.artifact] : []).map((item) => ({
      url: item?.url ?? null,
      format: item?.format ?? null,
      width: item?.width ?? null,
      height: item?.height ?? null,
    })),
  }
}

export async function readCredits(token, options = {}) {
  const payload = await callTool(token, 'get_credits', {}, { timeoutMs: options.timeoutMs ?? 20000 })
  return summarizeCredits(payload)
}

export async function readProjects(token, { limit = 12 } = {}) {
  const raw = await callTool(token, 'list_projects', { limit }, { raw: true, timeoutMs: 60000 })
  const fallback = raw?.structuredContent?.total ?? 0
  return pickProjects(raw, fallback)
}

export async function readModels(token, kind = 'image') {
  const payload = await callTool(token, 'list_models', { kind }, { timeoutMs: 60000 })
  return summarizeModels(payload, kind)
}

export async function readTasks(token, taskIds, options = {}) {
  if (!Array.isArray(taskIds) || taskIds.length === 0) return []
  const payload = await callTool(token, 'get_task_status', { task_ids: taskIds }, { timeoutMs: options.timeoutMs ?? 60000 })
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.tasks) ? payload.tasks : [payload]
  return rows.map(summarizeTask).filter((row) => row !== null)
}