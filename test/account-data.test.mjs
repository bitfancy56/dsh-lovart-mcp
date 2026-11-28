import assert from 'node:assert/strict'
import test from 'node:test'

import { extractTaskHandles, pickProjects, summarizeCredits, summarizeModels, summarizeTask } from '../lib/account-data.mjs'
import { applyTaskStatus, emptyLedger, listAssets, listTasks, recordAsset, recordTasks } from '../lib/ledger.mjs'

test('projects come out of the card meta envelope', () => {
  const raw = {
    _meta: {
      'lovart/ui': {
        total: 24,
        projects: [
          { project_id: 'p1', name: 'A', edit_url: 'https://open/p1', image_count: 20, cover_url: 'https://c/1.png', updated_at: '2026-11-28T08:34:21Z' },
          { project_id: 'p2', name: 'B' },
        ],
      },
    },
    structuredContent: { total: 24, projects: [], hint: 'card' },
  }
  const picked = pickProjects(raw, 24)
  assert.equal(picked.total, 24)
  assert.equal(picked.projects.length, 2)
  assert.deepEqual(picked.projects[0], {
    id: 'p1',
    name: 'A',
    updatedAt: '2026-11-28T08:34:21Z',
    imageCount: 20,
    editUrl: 'https://open/p1',
    coverUrl: 'https://c/1.png',
    hasCover: true,
  })
  assert.equal(picked.projects[1].imageCount, null)
  assert.equal(picked.projects[1].coverUrl, null)
  assert.equal(picked.projects[1].hasCover, false)
})

test('models are summarized with member gating', () => {
  const payload = {
    default_image_model: 'openai/gpt-image-2',
    default_video_model: 'seedance/seedance-2-0',
    models: [
      { name: 'seedance/seedance-2-0', display_name: 'Seedance 2.0', kind: 'video', default: true, members_only: true },
      { name: 'wan/wan-2-6', display_name: 'Wan 2.6', kind: 'video', members_only: false },
    ],
  }
  const summary = summarizeModels(payload, 'video')
  assert.equal(summary.total, 2)
  assert.equal(summary.membersOnly, 1)
  assert.equal(summary.defaultModel, 'seedance/seedance-2-0')
  assert.equal(summary.kind, 'video')
  assert.equal(summary.models[0].label, 'Seedance 2.0')
})

test('credits and task handles normalize', () => {
  assert.deepEqual(summarizeCredits({ credits: 6500, member: true, concurrency_limit: 10, home_url: 'https://www.lovart.ai/' }), {
    credits: 6500,
    member: true,
    concurrencyLimit: 10,
    homeUrl: 'https://www.lovart.ai/',
  })
  assert.equal(summarizeCredits(null), null)
  const handles = extractTaskHandles({
    status: 'pending',
    project_id: 'proj-1',
    task_ids: ['t1', 't1', 't2'],
  })
  assert.deepEqual(handles.taskIds, ['t1', 't2'])
  assert.equal(handles.projectId, 'proj-1')
  assert.equal(handles.status, 'pending')
  const single = extractTaskHandles({ result: { task_id: 't9', artifact: { url: 'https://a/1.png' } } })
  assert.deepEqual(single.taskIds, ['t9'])
  assert.equal(single.artifacts[0].url, 'https://a/1.png')
})

test('task status payloads flatten into rows with artifacts', () => {
  const row = summarizeTask({
    task_id: 't1',
    status: 'completed',
    model: 'x',
    artifacts: [{ url: 'https://a/1.png', format: 'png', width: 1024, height: 1024 }],
  })
  assert.equal(row.status, 'completed')
  assert.equal(row.artifacts[0].width, 1024)
})

test('ledger records tasks and assets per account and updates status', () => {
  const ledger = emptyLedger()
  const ids = recordTasks(ledger, 'a', 'generate_image', { taskIds: ['t1'], status: 'pending', projectId: 'p' }, 'a red apple')
  assert.deepEqual(ids, ['t1'])
  recordTasks(ledger, 'b', 'generate_video', { taskIds: ['t2'], status: 'pending' }, 'clip')
  recordAsset(ledger, 'a', 'upload_asset', 'https://a/1.png', { filename: '1.png' })

  assert.equal(listTasks(ledger, 'a', 10).length, 1)
  assert.equal(listTasks(ledger, undefined, 10).length, 2)
  assert.equal(listAssets(ledger, 'a', 10)[0].filename, '1.png')

  const changed = applyTaskStatus(ledger, [{ taskId: 't1', status: 'completed', artifacts: [{ url: 'https://a/out.png' }] }])
  assert.equal(changed, true)
  const row = listTasks(ledger, 'a', 1)[0]
  assert.equal(row.status, 'completed')
  assert.equal(row.artifacts[0].url, 'https://a/out.png')
})