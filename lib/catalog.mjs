/**
 * Capability catalog: which Lovart MCP tools the plugin offers, how they group,
 * and how model ids group by vendor. Used by the panel (to render switches), by
 * the plugin tools (to refuse disabled calls) and by the stdio proxy (to hide
 * disabled tools from DSH entirely).
 */

export const TOOL_GROUPS = [
  { id: 'generation', label: '生成', tools: ['generate_image', 'generate_video'] },
  { id: 'editing', label: '编辑', tools: ['edit_image', 'separate_layers', 'vectorize', 'upscale', 'remove_video_background'] },
  { id: 'assets', label: '素材', tools: ['upload_asset'] },
  { id: 'projects', label: '项目', tools: ['create_project', 'rename_project', 'list_projects'] },
  { id: 'tasks', label: '任务', tools: ['get_task', 'get_task_status', 'cancel_task'] },
  { id: 'models', label: '模型目录', tools: ['list_models', 'describe_model'] },
  { id: 'account', label: '账户', tools: ['get_credits'] },
  { id: 'ranking', label: '评估', tools: ['rank_candidates_with_jev'] },
]

/** The panel only offers the two groups that spend credits; the rest stay on. */
export const PANEL_TOOL_GROUPS = ['generation', 'editing']

/** Model buckets come from the gateway's own `kind` field. */
export const MODEL_CATEGORIES = [
  { id: 'image', label: '图片', kinds: ['image'] },
  { id: 'video', label: '视频', kinds: ['video'] },
  { id: 'image-modify', label: '图片编辑', kinds: ['image-modify', 'image-edit'] },
  { id: 'video-modify', label: '视频编辑', kinds: ['video-modify'] },
]

export function modelCategory(kind) {
  const value = typeof kind === 'string' ? kind.toLowerCase() : ''
  const hit = MODEL_CATEGORIES.find((category) => category.kinds.includes(value))
  return hit === undefined ? 'other' : hit.id
}

export const TOOL_LABELS = {
  generate_image: '生成图片',
  generate_video: '生成视频',
  edit_image: '编辑图片',
  separate_layers: '拆分层',
  vectorize: '矢量化',
  upscale: '放大',
  remove_video_background: '视频去背',
  upload_asset: '上传素材',
  create_project: '新建项目',
  rename_project: '重命名项目',
  list_projects: '项目列表',
  get_task: '任务详情',
  get_task_status: '任务状态',
  cancel_task: '取消任务',
  list_models: '模型列表',
  describe_model: '模型参数',
  get_credits: '积分余额',
  rank_candidates_with_jev: '候选评分',
}

/** Empty switch state. */
export function emptyDisabled() {
  return { tools: [], models: [], groups: [] }
}

/** Normalise whatever the config holds into the three-array shape. */
export function normalizeDisabled(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const list = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item !== '') : [])
  return {
    tools: Array.from(new Set(list(source.tools))),
    models: Array.from(new Set(list(source.models))),
    groups: Array.from(new Set(list(source.groups))),
  }
}

export function groupOfTool(name) {
  const group = TOOL_GROUPS.find((entry) => entry.tools.includes(name))
  return group?.id ?? null
}

/** True when the tool itself or its whole group is switched off. */
export function isToolDisabled(name, disabled) {
  const state = normalizeDisabled(disabled)
  if (state.tools.includes(name)) return true
  const group = groupOfTool(name)
  return group !== null && state.groups.includes(`tool:${group}`)
}

export function modelVendor(name) {
  const text = typeof name === 'string' ? name : ''
  const slash = text.indexOf('/')
  return slash > 0 ? text.slice(0, slash) : 'other'
}

/** True when the model itself or its whole vendor group is switched off. */
export function isModelDisabled(name, disabled, kind) {
  const state = normalizeDisabled(disabled)
  if (state.models.includes(name)) return true
  if (typeof kind === 'string' && kind !== '' && state.groups.includes(`model:${modelCategory(kind)}`)) return true
  return state.groups.includes(`model:${modelVendor(name)}`)
}

export function filterToolList(tools, disabled) {
  if (!Array.isArray(tools)) return tools
  return tools.filter((tool) => !isToolDisabled(tool?.name, disabled))
}

/** Flat list of every tool switched off, groups expanded. */
export function expandToolNames(disabled) {
  const state = normalizeDisabled(disabled)
  const names = new Set(state.tools)
  for (const group of TOOL_GROUPS) {
    if (state.groups.includes(`tool:${group.id}`)) for (const tool of group.tools) names.add(tool)
  }
  return Array.from(names)
}

/** Panel payload: switch groups plus every individual entry. */
export function switchBoard(models, disabled) {
  const state = normalizeDisabled(disabled)
  const toolGroups = TOOL_GROUPS.filter((group) => PANEL_TOOL_GROUPS.includes(group.id)).map((group) => ({
    id: `tool:${group.id}`,
    kind: 'tool',
    label: group.label,
    disabled: state.groups.includes(`tool:${group.id}`),
    items: group.tools.map((name) => ({
      id: name,
      kind: 'tool',
      label: TOOL_LABELS[name] ?? name,
      disabled: state.tools.includes(name),
    })),
  }))

  const buckets = new Map()
  for (const model of Array.isArray(models) ? models : []) {
    const name = model?.name ?? model?.model ?? model?.id
    if (typeof name !== 'string' || name === '') continue
    const category = modelCategory(model?.kind)
    if (!buckets.has(category)) buckets.set(category, [])
    const membersOnly = model?.members_only === true || model?.membersOnly === true
    const isDefault = model?.default === true
    buckets.get(category).push({
      id: name,
      kind: 'model',
      label: model?.display_name ?? model?.label ?? name,
      detail: `${membersOnly ? '会员' : '可用'}${isDefault ? ' · 默认' : ''}`,
      disabled: state.models.includes(name) || state.groups.includes(`model:${category}`),
    })
  }
  const order = [...MODEL_CATEGORIES.map((category) => category.id), 'other']
  const labelOf = (id) => MODEL_CATEGORIES.find((category) => category.id === id)?.label ?? '其他'
  const modelGroups = order
    .filter((id) => buckets.has(id))
    .map((id) => ({
      id: `model:${id}`,
      kind: 'model',
      label: labelOf(id),
      disabled: state.groups.includes(`model:${id}`),
      items: (buckets.get(id) ?? []).sort((a, b) => a.id.localeCompare(b.id)),
    }))

  const groupCount = [...toolGroups, ...modelGroups].filter((group) => group.disabled).length
  return {
    disabled: state,
    groups: [...toolGroups, ...modelGroups],
    totals: {
      tools: toolGroups.reduce((sum, group) => sum + group.items.length, 0),
      models: modelGroups.reduce((sum, group) => sum + group.items.length, 0),
      disabledGroups: groupCount,
      disabledItems:
        state.tools.length +
        state.models.length +
        toolGroups.filter((group) => group.disabled).reduce((sum, group) => sum + group.items.length, 0) +
        modelGroups.filter((group) => group.disabled).reduce((sum, group) => sum + group.items.length, 0),
    },
  }
}

/**
 * Dispatch a single toggle against the stored state. A group toggle clears the
 * per-item flags inside it so the two levels cannot contradict each other.
 */
export function applyToggle(disabled, { id, kind, groupId } = {}) {
  const state = normalizeDisabled(disabled)
  if (typeof groupId === 'string' && groupId !== '') {
    const isGroup = groupId.startsWith('tool:') || groupId.startsWith('model:')
    const exists = state.groups.includes(groupId)
    state.groups = exists ? state.groups.filter((item) => item !== groupId) : [...state.groups, groupId]
    if (exists === false) {
      if (groupId.startsWith('tool:')) {
        state.tools = state.tools.filter((item) => `tool:${groupOfTool(item)}` !== groupId)
      }
    }
    return isGroup ? state : state
  }
  if (typeof id !== 'string' || id === '') return state
  const bucket = kind === 'model' ? 'models' : 'tools'
  const exists = state[bucket].includes(id)
  state[bucket] = exists ? state[bucket].filter((item) => item !== id) : [...state[bucket], id]
  return state
}