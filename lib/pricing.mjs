/**
 * Lovart credit pricing and Relax (slow, unlimited) eligibility.
 *
 * Most rows below are the credits Lovart publishes per output. One row is
 * measured locally: openai/gpt-image-2 at 2048x2048 charged 12 credits
 * (observed as 179 -> 167 on lovart-b). Unknown rows stay null on purpose so
 * callers must ask the user instead of guessing.
 */

export const CREDIT_PRICE_USD = {
  starter: 0.0095,
  basic: 0.0091,
  pro: 0.0082,
  ultimate: 0.0074,
}

export const DEFAULT_PLAN = 'pro'
export const DEFAULT_CREDIT_PRICE_USD = CREDIT_PRICE_USD[DEFAULT_PLAN]
export const CONFIRM_THRESHOLD_CREDITS = 50
export const DEFAULT_IMAGE_MODEL = 'vertex/nano-banana-2'
export const DEFAULT_VIDEO_MODEL = 'seedance/seedance-2-0'

/** Relax (unlimited slow generations) is bound to a model and a fixed window. */
export const RELAX_MODELS = {
  'vertex/nano-banana-2': { days: 180, label: 'Nano Banana 2' },
  'vertex/anon-bob': { days: 180, label: 'Nano Banana Pro' },
  'openai/gpt-image-2-5-flare': { days: 31, label: 'GPT Image 2.5 Flare' },
  'openai/gpt-image-2-5-sunburst': { days: 31, label: 'GPT Image 2.5 Sunburst' },
}

export const IMAGE_MODELS = {
  'vertex/nano-banana-2': {
    label: 'Nano Banana 2',
    defaultResolution: '1K',
    resolutions: { 512: 5, '1K': 8, '2K': 12, '4K': null },
  },
  'vertex/anon-bob': {
    label: 'Nano Banana Pro',
    defaultResolution: '1K',
    resolutions: { '1K': 14, '2K': 14, '4K': 24 },
  },
  'openai/gpt-image-2-5-flare': {
    label: 'GPT Image 2.5 Flare',
    defaultResolution: '1K',
    resolutions: { '1K': 6 },
  },
  'openai/gpt-image-2': {
    label: 'GPT Image 2',
    defaultResolution: '2K',
    resolutions: { '2K': 12 },
    measured: true,
  },
}

/** Video prices are per 5 seconds at the listed resolution. */
export const VIDEO_MODELS = {
  'seedance/seedance-2-0': {
    label: 'Seedance 2.0',
    defaultResolution: '720p',
    per5s: { '720p': 90, '1080p': 250 },
    perSecond: { '720p': 18, '1080p': 50 },
    measured: true,
  },
  'seedance/seedance-2-0-fast': {
    label: 'Seedance 2.0 Fast',
    defaultResolution: '720p',
    per5s: { '720p': 70 },
    perSecond: { '720p': 14 },
    measured: true,
  },
  'seedance/seedance-2-0-mini': {
    label: 'Seedance 2.0 Mini',
    defaultResolution: '720p',
    per5s: { '720p': 50 },
    perSecond: { '720p': 10 },
    measured: true,
  },
  'seedance/seedance-2-5-flash': {
    label: 'Seedance 2.5 Flash',
    defaultResolution: '720p',
    per5s: { '720p': 101 },
    perSecond: { '720p': 20.2 },
    measured: true,
  },
  'kling/kling-v4-flash': {
    label: 'Kling 4.0 Flash',
    defaultResolution: '720p',
    per5s: { '720p': 45 },
    perSecond: { '720p': 9 },
    measured: true,
  },
  'wan/wan-2-5-preview': {
    label: 'Wan 2.5',
    defaultResolution: '720p',
    per5s: { '720p': 25 },
    perSecond: { '720p': 5 },
    measured: true,
  },
  'minimax/minimax-hailuo-02': {
    label: 'Hailuo 02',
    defaultResolution: '768p',
    per5s: { '768p': 12 },
    perSecond: { '768p': 2 },
    measured: true,
  },
  'vidu/vidu-q1': {
    label: 'Vidu Q1',
    defaultResolution: '1080p',
    per5s: { '1080p': 28 },
    perSecond: { '1080p': 5.6 },
    measured: true,
  },
}

/** Editing and asset operations, priced per submitted job (measured locally). */
export const EXTRA_TOOLS = {
  edit_image: {
    label: 'Edit image (GPT Image 2, 2048x2048)',
    credits: 17,
    measured: true,
    model: 'openai/gpt-image-2',
  },
  upscale: {
    label: 'Upscale (Wavespeed Image Upscaler)',
    credits: 4,
    measured: true,
    model: 'wavespeed/image-upscaler',
  },
  vectorize: {
    label: 'Vectorize (Image Vectorization API)',
    credits: 9,
    measured: true,
    model: 'vectorizer/vectorizer',
  },
  separate_layers: {
    label: 'Separate layers (Layer Separation)',
    credits: 5,
    measured: true,
    model: 'lovart/layer-separation',
  },
  remove_video_background: {
    label: 'Remove video background',
    credits: null,
    measured: false,
    model: undefined,
  },
}

/** Tools that cost nothing and must never trigger a credit gate. */
export const FREE_TOOLS = new Set([
  'get_credits',
  'get_task',
  'get_task_status',
  'cancel_task',
  'list_models',
  'list_projects',
  'create_project',
  'rename_project',
  'describe_model',
  'rank_candidates_with_jev',
  'upload_asset',
])

export function normalizeResolution(value) {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const text = String(value).toUpperCase()
  if (text.includes('4K') || text.includes('3840') || text.includes('2160')) return '4K'
  if (text.includes('2K') || text.includes('2048')) return '2K'
  if (text.includes('1K') || text.includes('1024') || text.includes('1536')) return '1K'
  if (text.includes('512')) return '512'
  return undefined
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

export function recommendedModel(kind = 'image') {
  return kind === 'video' ? DEFAULT_VIDEO_MODEL : DEFAULT_IMAGE_MODEL
}

export function estimateImage({ model, resolution, count = 1 }) {
  const chosen = model && model !== '' ? model : DEFAULT_IMAGE_MODEL
  const entry = IMAGE_MODELS[chosen]
  if (entry === undefined) return { model: chosen, credits: null, perOutput: null, resolution: undefined, known: false }
  const res = normalizeResolution(resolution) ?? entry.defaultResolution
  const perOutput = entry.resolutions[res]
  const units = Math.max(1, Number(count) || 1)
  const credits = typeof perOutput === 'number' ? perOutput * units : null
  return {
    model: chosen,
    label: entry.label,
    credits,
    perOutput: typeof perOutput === 'number' ? perOutput : null,
    resolution: res,
    count: units,
    measured: entry.measured === true,
    known: credits !== null,
  }
}

export function estimateVideo({ model, resolution, duration, count = 1 }) {
  const chosen = model && model !== '' ? model : DEFAULT_VIDEO_MODEL
  const entry = VIDEO_MODELS[chosen]
  if (entry === undefined) {
    return {
      model: chosen,
      label: chosen,
      credits: null,
      perOutput: null,
      resolution: resolution === undefined || String(resolution).trim() === '' ? undefined : String(resolution).toLowerCase(),
      seconds: Math.max(1, Number(duration) || 5),
      count: Math.max(1, Number(count) || 1),
      measured: false,
      known: false,
    }
  }
  const res = resolution === undefined || String(resolution).trim() === '' || /K$/ui.test(String(resolution))
    ? entry.defaultResolution
    : String(resolution).toLowerCase()
  const pickRate = (table) => {
    if (table === undefined) return undefined
    const key = Object.keys(table).find((candidate) => candidate.toLowerCase() === res.toLowerCase())
    return key === undefined ? undefined : table[key]
  }
  const per5s = pickRate(entry.per5s)
  const perSecond = pickRate(entry.perSecond)
  const seconds = Math.max(1, Number(duration) || 5)
  const countUnits = Math.max(1, Number(count) || 1)
  const perOutput = typeof perSecond === 'number'
    ? Math.round(perSecond * seconds)
    : typeof per5s === 'number'
      ? per5s * Math.max(1, Math.ceil(seconds / 5))
      : null
  const credits = perOutput === null ? null : perOutput * countUnits
  return {
    model: chosen,
    label: entry.label,
    credits,
    perOutput,
    resolution: res,
    seconds,
    count: countUnits,
    measured: entry.measured === true,
    known: credits !== null,
  }
}

export function quote({ kind = 'image', model, resolution, size, duration, count = 1, plan } = {}) {
  const k = kind === 'video' ? 'video' : 'image'
  const chosen = model && model !== '' ? model : recommendedModel(k)
  const units = Math.max(1, Number(count) || 1)
  const estimate = k === 'video'
    ? estimateVideo({ model: chosen, resolution: resolution ?? size, duration, count: units })
    : estimateImage({ model: chosen, resolution: resolution ?? size, count: units })

  const planKey = String(plan ?? DEFAULT_PLAN).toLowerCase()
  const creditPrice = CREDIT_PRICE_USD[planKey] ?? DEFAULT_CREDIT_PRICE_USD
  const usd = estimate.credits === null ? null : round4(estimate.credits * creditPrice)
  const relax = k === 'image' ? RELAX_MODELS[estimate.model] : undefined

  const reasons = []
  if (estimate.credits === null) reasons.push('credit cost for this model/resolution is not published — confirm before spending')
  const notRelax = k === 'image' && relax === undefined
  if (notRelax) reasons.push('this model has no Relax (unlimited slow) lane, so every output charges credits')
  if (typeof estimate.credits === 'number' && estimate.credits >= CONFIRM_THRESHOLD_CREDITS) {
    reasons.push(`estimated cost reaches ${CONFIRM_THRESHOLD_CREDITS} credits or more`)
  }

  return {
    kind: k,
    model: estimate.model,
    label: estimate.label,
    resolution: estimate.resolution,
    seconds: estimate.seconds,
    count: estimate.count ?? units,
    perOutputCredits: estimate.perOutput,
    credits: estimate.credits,
    measured: estimate.measured === true,
    plan: CREDIT_PRICE_USD[planKey] === undefined ? DEFAULT_PLAN : planKey,
    creditPriceUsd: creditPrice,
    usd,
    relax: relax === undefined
      ? { eligible: false }
      : { eligible: true, windowDays: relax.days, note: `Relax window is ${relax.days} days and runs once per account; slow queue, subscription must stay active` },
    needsConfirmation: reasons.length > 0,
    notice: reasons.length > 0
      ? reasons.join('; ')
      : `Relax-eligible and ${estimate.credits ?? '?'} credits estimated`,
  }
}

export function quoteExtra(tool, { plan } = {}) {
  const entry = EXTRA_TOOLS[tool]
  if (entry === undefined) return undefined
  const planKey = String(plan ?? DEFAULT_PLAN).toLowerCase()
  const creditPrice = CREDIT_PRICE_USD[planKey] ?? DEFAULT_CREDIT_PRICE_USD
  const usd = entry.credits === null ? null : round4(entry.credits * creditPrice)
  const reasons = []
  if (entry.credits === null) {
    reasons.push('credit cost for this operation is not published — confirm before spending')
  } else if (entry.credits >= CONFIRM_THRESHOLD_CREDITS) {
    reasons.push(`estimated cost reaches ${CONFIRM_THRESHOLD_CREDITS} credits or more`)
  }
  return {
    kind: 'extra',
    tool,
    label: entry.label,
    model: entry.model,
    credits: entry.credits,
    measured: entry.measured === true,
    plan: CREDIT_PRICE_USD[planKey] === undefined ? DEFAULT_PLAN : planKey,
    creditPriceUsd: creditPrice,
    usd,
    needsConfirmation: true,
    notice: reasons.length > 0
      ? reasons.join('; ')
      : `${entry.credits} credits per job (${entry.measured === true ? 'measured locally' : 'published'})`,
  }
}

export function catalog() {
  return {
    policy: `Default to Relax models (${DEFAULT_IMAGE_MODEL} at 1K) and the smallest resolution that still fits. Non-Relax models, or an estimate at ${CONFIRM_THRESHOLD_CREDITS} credits or more, need explicit confirmation before generating.`,
    creditPriceUsd: CREDIT_PRICE_USD,
    defaultPlan: DEFAULT_PLAN,
    confirmThresholdCredits: CONFIRM_THRESHOLD_CREDITS,
    image: Object.entries(IMAGE_MODELS).map(([id, entry]) => ({
      model: id,
      label: entry.label,
      defaultResolution: entry.defaultResolution,
      resolutionCredits: entry.resolutions,
      relaxWindowDays: RELAX_MODELS[id]?.days,
      measured: entry.measured === true,
      default: id === DEFAULT_IMAGE_MODEL,
    })),
    video: Object.entries(VIDEO_MODELS).map(([id, entry]) => ({
      model: id,
      label: entry.label,
      defaultResolution: entry.defaultResolution,
      creditsPer5s: entry.per5s,
      relaxWindowDays: undefined,
      default: id === DEFAULT_VIDEO_MODEL,
    })),
    relax: Object.entries(RELAX_MODELS).map(([id, entry]) => ({ model: id, label: entry.label, windowDays: entry.days })),
    extraTools: Object.entries(EXTRA_TOOLS).map(([tool, entry]) => ({
      tool,
      label: entry.label,
      credits: entry.credits,
      measured: entry.measured === true,
      model: entry.model,
      free: FREE_TOOLS.has(tool),
    })),
    freeTools: [...FREE_TOOLS],
    notes: [
      'Relax eligibility and window come from Lovart plan documentation; a model with no Relax row has no unlimited lane.',
      'GPT Image 2 at 2048x2048 was measured at 12 credits locally; other rows are Lovart-published credits.',
      'Credits reset each billing cycle and do not roll over; top-up packs are the exception.',
    ],
  }
}
