import assert from 'node:assert/strict'
import test from 'node:test'
import { quote } from '../lib/pricing.mjs'

test('video quotes keep their kind and measured resolution prices', () => {
  const q720 = quote({ kind: 'video', model: 'seedance/seedance-2-0', resolution: '720p', duration: '5' })
  assert.equal(q720.kind, 'video')
  assert.equal(q720.credits, 90)
  assert.equal(q720.measured, true)
  assert.equal(q720.resolution, '720p')

  const q1080 = quote({ kind: 'video', model: 'seedance/seedance-2-0', resolution: '1080p', duration: '5' })
  assert.equal(q1080.kind, 'video')
  assert.equal(q1080.credits, 250)

  const longer = quote({ kind: 'video', model: 'seedance/seedance-2-0', resolution: '720p', duration: '10' })
  assert.equal(longer.credits, 180, '10 seconds bills as two 5 second units')

  const unknown = quote({ kind: 'video', model: 'seedance/seedance-2-5', resolution: '1080p' })
  assert.equal(unknown.kind, 'video')
  assert.equal(unknown.credits, null)
  assert.equal(unknown.resolution, '1080p')
  assert.equal(unknown.needsConfirmation, true)

  for (const [model, credits] of [
    ['seedance/seedance-2-0-fast', 70],
    ['seedance/seedance-2-0-mini', 50],
    ['seedance/seedance-2-5-flash', 101],
    ['kling/kling-v4-flash', 45],
    ['wan/wan-2-5-preview', 25],
  ]) {
    const priced = quote({ kind: 'video', model, resolution: '720p', duration: '5' })
    assert.equal(priced.credits, credits, model)
    assert.equal(priced.measured, true, model)
    assert.equal(priced.kind, 'video', model)
  }
})

test('per second models price any duration and match their enum casing', () => {
  const hailuo = quote({ kind: 'video', model: 'minimax/minimax-hailuo-02', resolution: '768P', duration: '6' })
  assert.equal(hailuo.credits, 12, 'Hailuo 02 6s 768P measured 12')
  assert.equal(hailuo.measured, true)
  assert.equal(hailuo.seconds, 6)

  const hailuoDefault = quote({ kind: 'video', model: 'minimax/minimax-hailuo-02', duration: '6' })
  assert.equal(hailuoDefault.credits, 12, 'defaults to the model resolution')

  const hailuo10 = quote({ kind: 'video', model: 'minimax/minimax-hailuo-02', resolution: '768p', duration: '10' })
  assert.equal(hailuo10.credits, 20, 'lowercase resolution still matches the enum key')

  const vidu = quote({ kind: 'video', model: 'vidu/vidu-q1', duration: '5' })
  assert.equal(vidu.credits, 28, 'Vidu Q1 5s 1080p measured 28')
  assert.equal(vidu.measured, true)
  assert.equal(vidu.needsConfirmation, false, 'under the confirmation threshold')
})