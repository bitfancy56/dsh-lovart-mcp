import test from 'node:test'
import assert from 'node:assert/strict'
import { buildState, mergeState, parseState } from '../lib/state.mjs'

const ledgerOf = () => ({
  version: 1,
  tasks: {
    t1: {
      taskId: 't1',
      account: 'a',
      tool: 'generate_image',
      status: 'completed',
      projectId: 'p1',
      prompt: 'red apple',
      createdAt: 1000,
      updatedAt: 2000,
      artifacts: [{ url: 'https://a/1.png', format: 'png' }],
    },
    t2: {
      taskId: 't2',
      account: 'b',
      tool: 'generate_video',
      status: 'pending',
      createdAt: 1500,
      updatedAt: 1500,
      artifacts: [],
    },
  },
  assets: {
    'https://a/up.png': { url: 'https://a/up.png', account: 'a', tool: 'upload_asset', filename: 'up.png', createdAt: 1200 },
  },
})

test('buildState filters by account and keeps counts', () => {
  const all = buildState(ledgerOf())
  assert.equal(all.counts.tasks, 2)
  assert.equal(all.counts.assets, 1)
  assert.equal(all.tasks.length, 2)
  const onlyB = buildState(ledgerOf(), { account: 'b' })
  assert.equal(onlyB.counts.tasks, 1)
  assert.equal(onlyB.tasks[0].taskId, 't2')
  assert.equal(onlyB.counts.assets, 0)
})

test('parseState rejects foreign or broken files', () => {
  assert.throws(() => parseState('{oops'), /not valid JSON/)
  assert.throws(() => parseState('{"format":"other"}'), /not a Lovart state export/)
  assert.throws(() => parseState('{"format":"dsh-lovart-state","version":9}'), /unsupported state version/)
  const good = parseState(JSON.stringify(buildState(ledgerOf(), { account: 'a' })))
  assert.equal(good.tasks.length, 1)
})

test('mergeState adds new rows and dedupes by id and url', () => {
  const ledger = ledgerOf()
  const incoming = buildState({
    version: 1,
    tasks: {
      t1: { ...ledgerOf().tasks.t1, status: 'completed', updatedAt: 2000 },
      t3: { taskId: 't3', account: 'a', tool: 'generate_image', status: 'completed', createdAt: 3000, updatedAt: 3000, artifacts: [] },
    },
    assets: {
      'https://a/up.png': { url: 'https://a/up.png', account: 'a', createdAt: 1200 },
      'https://a/new.png': { url: 'https://a/new.png', account: 'a', tool: 'upload_asset', createdAt: 4000 },
    },
  })
  const result = mergeState(ledger, parseState(JSON.stringify(incoming)))
  assert.equal(result.addedTasks, 1)
  assert.equal(result.updatedTasks, 0)
  assert.equal(result.addedAssets, 1)
  assert.equal(ledger.tasks.t3.status, 'completed')
  assert.ok(ledger.assets['https://a/new.png'])
})

test('mergeState lets newer remote status win', () => {
  const ledger = ledgerOf()
  const incoming = parseState(
    JSON.stringify(
      buildState({
        version: 1,
        tasks: { t2: { ...ledgerOf().tasks.t2, status: 'completed', updatedAt: 9000, artifacts: [{ url: 'https://a/v.mp4' }] } },
        assets: {},
      }),
    ),
  )
  const result = mergeState(ledger, incoming)
  assert.equal(result.updatedTasks, 1)
  assert.equal(ledger.tasks.t2.status, 'completed')
  assert.equal(ledger.tasks.t2.artifacts[0].url, 'https://a/v.mp4')
  assert.equal(ledger.tasks.t2.createdAt, 1500)
})