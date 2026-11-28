import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EXTRA_TOOLS, FREE_TOOLS, catalog, quoteExtra } from '../lib/pricing.mjs'

test('extra tools quote their measured credit cost', () => {
  const upscale = quoteExtra('upscale')
  assert.equal(upscale.credits, 4)
  assert.equal(upscale.measured, true)
  assert.equal(upscale.usd, 0.0328)
  assert.equal(upscale.needsConfirmation, true)

  const edit = quoteExtra('edit_image', { plan: 'ultimate' })
  assert.equal(edit.credits, 17)
  assert.equal(edit.creditPriceUsd, 0.0074)
  assert.equal(edit.usd, 0.1258)
})

test('an unpublished operation still quotes and forces confirmation', () => {
  const removal = quoteExtra('remove_video_background')
  assert.equal(removal.credits, null)
  assert.equal(removal.usd, null)
  assert.equal(removal.needsConfirmation, true)
  assert.match(removal.notice, /not published/)
})

test('non-paid tools have no extra quote and the catalog lists both groups', () => {
  assert.equal(quoteExtra('get_task_status'), undefined)
  assert.equal(quoteExtra('generate_image'), undefined)
  assert.equal(FREE_TOOLS.has('get_credits'), true)
  const listed = catalog().extraTools.map((entry) => entry.tool)
  assert.deepEqual(listed.sort(), Object.keys(EXTRA_TOOLS).sort())
})