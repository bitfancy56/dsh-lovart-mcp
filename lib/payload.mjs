/**
 * Pure builders for Lovart MCP payloads.
 *
 * The gateway's `generate_image` / `generate_video` tools only accept a few
 * top-level fields; every model-specific field (resolution, size, quality, ...)
 * belongs inside `params`. Media arguments must point at files Lovart hosts
 * itself, so anything from elsewhere has to go through `upload_asset` first.
 */

export const MODES = [
  { id: 'text-to-image', kind: 'image', label: '文生图', needs: ['prompt'] },
  { id: 'image-with-references', kind: 'image', label: '参考图生图（图生图）', needs: ['prompt', 'ref_images'] },
  { id: 'text-to-video', kind: 'video', label: '文生视频', needs: ['prompt'] },
  { id: 'first-frame-video', kind: 'video', label: '首帧生视频', needs: ['first_frame'] },
  { id: 'first-last-frame-video', kind: 'video', label: '首尾帧生视频', needs: ['first_frame', 'last_frame'] },
  { id: 'video-with-references', kind: 'video', label: '参考图/参考视频生视频', needs: ['ref_images'] },
]

const MEDIA_FIELDS = ['ref_images', 'first_frame', 'last_frame', 'ref_video']

function asList(value) {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  const text = String(value).trim()
  if (text === '') return []
  if (text.startsWith('[')) {
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('media lists must be a URL, a comma-separated list, or a JSON array of URLs')
    }
    if (!Array.isArray(parsed)) throw new Error('media lists must be a JSON array of URLs')
    return parsed.map((item) => String(item).trim()).filter(Boolean)
  }
  return text.split(',').map((item) => item.trim()).filter(Boolean)
}

function assertUrl(value, field) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${field} must be an HTTP(S) URL, got ${JSON.stringify(value)}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${field} must be an HTTP(S) URL, got ${url.protocol}`)
  }
  return url
}

export function detectMode({ kind = 'image', refImages = [], firstFrame, lastFrame, refVideo } = {}) {
  if (kind === 'video') {
    if (firstFrame !== undefined && lastFrame !== undefined) return 'first-last-frame-video'
    if (firstFrame !== undefined) return 'first-frame-video'
    if (refVideo !== undefined) return 'video-with-references'
    if (refImages.length > 0) return 'video-with-references'
    return 'text-to-video'
  }
  return refImages.length > 0 ? 'image-with-references' : 'text-to-image'
}

export function buildGeneratePayload(input) {
  const kind = input.kind === 'video' ? 'video' : 'image'
  const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  if (prompt.trim() === '') throw new Error('prompt is required')
  if (typeof input.model !== 'string' || input.model === '') throw new Error('model is required')
  const refImages = asList(input.refImages)
  const warnings = []
  const media = { refImages }
  for (const [field, key] of [['firstFrame', 'firstFrame'], ['lastFrame', 'lastFrame'], ['refVideo', 'refVideo']]) {
    const value = input[field]
    if (value !== undefined && value !== null && String(value).trim() !== '') media[key] = String(value).trim()
  }
  for (const list of [refImages, [media.firstFrame, media.lastFrame, media.refVideo].filter(Boolean)].flat()) assertUrl(list, 'media')
  if (media.lastFrame !== undefined && media.firstFrame === undefined) {
    warnings.push('last_frame without first_frame: only some models interpolate from the end frame alone.')
  }
  for (const url of refImages) {
    if (!/(^|\.)lovart\.ai$/.test(new URL(url).hostname)) {
      warnings.push(`${url} is not hosted by Lovart; upload it with lovart_tool(tool:"upload_asset") first, otherwise the gateway rejects the format.`)
    }
  }

  const params = {}
  if (typeof input.resolution === 'string' && input.resolution !== '') {
    params.resolution = kind === 'video' ? input.resolution.toLowerCase() : input.resolution
  }
  if (kind === 'image' && typeof input.size === 'string' && input.size !== '') params.size = input.size
  if (input.options !== undefined && input.options !== null) {
    if (typeof input.options !== 'object' || Array.isArray(input.options)) throw new Error('options must be a JSON object')
    Object.assign(params, input.options)
  }

  const payload = { prompt, model: input.model }
  if (typeof input.aspectRatio === 'string' && input.aspectRatio !== '') payload.aspect_ratio = input.aspectRatio
  if (typeof input.projectId === 'string' && input.projectId !== '') payload.project_id = input.projectId
  if (kind === 'image') {
    const count = Number(input.count ?? 1)
    if (Number.isFinite(count) && count > 1) payload.n = Math.trunc(count)
    if (refImages.length > 0) payload.ref_images = refImages
  } else {
    const duration = Number(input.duration)
    if (Number.isFinite(duration) && duration > 0) payload.duration = Math.trunc(duration)
    if (media.firstFrame !== undefined) payload.first_frame = media.firstFrame
    if (media.lastFrame !== undefined) payload.last_frame = media.lastFrame
    if (refImages.length > 0) payload.ref_images = refImages
    if (media.refVideo !== undefined) payload.ref_video = media.refVideo
  }
  if (Object.keys(params).length > 0) payload.params = params

  return {
    payload,
    mode: detectMode({ kind, refImages, firstFrame: media.firstFrame, lastFrame: media.lastFrame, refVideo: media.refVideo }),
    warnings,
  }
}