import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeneratePayload, detectMode, MODES } from '../lib/payload.mjs'

const LOVART = 'https://a.lovart.ai/artifacts/generator/keyframe.jpg'

test('text to image puts resolution inside params', () => {
  const built = buildGeneratePayload({ kind: 'image', prompt: 'a duck', model: 'vertex/nano-banana-2', resolution: '1K', aspectRatio: '16:9' })
  assert.equal(built.mode, 'text-to-image')
  assert.deepEqual(built.payload, { prompt: 'a duck', model: 'vertex/nano-banana-2', aspect_ratio: '16:9', params: { resolution: '1K' } })
  assert.deepEqual(built.warnings, [])
})

test('reference images ride on ref_images and are validated', () => {
  const built = buildGeneratePayload({ kind: 'image', prompt: 'same character', model: 'vertex/nano-banana-2', refImages: [LOVART], count: '2' })
  assert.equal(built.mode, 'image-with-references')
  assert.deepEqual(built.payload.ref_images, [LOVART])
  assert.equal(built.payload.n, 2)
  assert.throws(() => buildGeneratePayload({ kind: 'image', prompt: 'x', model: 'm', refImages: 'not-a-url' }), /must be an HTTP\(S\) URL/)
})

test('first and last frame video keeps duration numeric', () => {
  const built = buildGeneratePayload({
    kind: 'video',
    prompt: 'slow push in',
    model: 'seedance/seedance-2-5',
    firstFrame: LOVART,
    lastFrame: LOVART,
    duration: '15',
    resolution: '1080P',
    aspectRatio: '9:16',
  })
  assert.equal(built.mode, 'first-last-frame-video')
  assert.equal(built.payload.duration, 15)
  assert.equal(built.payload.first_frame, LOVART)
  assert.equal(built.payload.last_frame, LOVART)
  assert.equal(built.payload.params.resolution, '1080p')
})

test('comma separated media and options merge', () => {
  const built = buildGeneratePayload({
    kind: 'image',
    prompt: 'x',
    model: 'openai/gpt-image-2',
    refImages: `${LOVART}, ${LOVART}?x=1`,
    options: { quality: 'high' },
  })
  assert.equal(built.payload.ref_images.length, 2)
  assert.equal(built.payload.params.quality, 'high')
})

test('external urls get an upload warning and modes are listed', () => {
  const built = buildGeneratePayload({ kind: 'image', prompt: 'x', model: 'm', refImages: ['https://example.com/a.png'] })
  assert.equal(built.warnings.length, 1)
  assert.match(built.warnings[0], /upload_asset/)
  assert.equal(detectMode({ kind: 'video' }), 'text-to-video')
  assert.equal(MODES.length, 6)
})