import test from 'node:test'
import assert from 'node:assert/strict'
import { panelActions, sessionLost } from '../src/client/session.ts'

function mountedCtx(active: string) {
  const drafts: string[] = []
  let focused = false
  const draft = { phase: 'plain', draft: '已有草稿' }
  const input = {
    state: { getSnapshot: () => draft },
    setDraft(value: string) {
      drafts.push(value)
      draft.draft = value
    },
    focus() {
      focused = true
    },
  }
  const ctx = {
    sidebarRight: { mounted: { getSnapshot: () => active } },
    sessions: {
      binding: (id: string) =>
        id === 'live'
          ? { sessionId: 'live', session: { getSnapshot: () => ({ removed: false }) }, ctx: 'conv' }
          : null,
    },
    get: (name: string) =>
      name === 'conversation'
        ? { input: { for: (target: unknown) => (target === 'conv' ? input : undefined) } }
        : undefined,
  }
  return { ctx, drafts, focused: () => focused }
}

test('stale session errors are recognised so the panel can adopt the mounted session', () => {
  for (const message of [
    '对话已失效',
    '找不到该对话，请刷新页面后重试',
    '缺少对话 ID',
    '该对话已归档，请恢复后重试',
    '请先打开工作区',
  ])
    assert.ok(sessionLost(Error(message)))
  for (const message of ['草稿已变化，请刷新后重新选择', '站点预览仅支持本地工作区', ''])
    assert.ok(!sessionLost(Error(message)))
})

test('panel adopts the mounted session when the cached session is gone', async () => {
  const { ctx } = mountedCtx('live')
  const seen: string[][] = []
  const send = async (sessionId: string, action: string) => {
    seen.push([sessionId, action])
    if (sessionId === 'stale') throw Error('找不到该对话，请刷新页面后重试')
    return { path: 'demo' }
  }
  const actions = panelActions(ctx, 'stale', send)
  assert.deepEqual(await actions.call('status'), { path: 'demo' })
  assert.deepEqual(seen, [
    ['stale', 'status'],
    ['live', 'status'],
  ])
  await actions.call('status')
  assert.deepEqual(seen.at(-1), ['live', 'status'])
  assert.deepEqual(await actions.call('list'), { path: 'demo' })
  assert.deepEqual(seen.at(-1), ['live', 'list'])
})

test('concurrent status and list both recover in either order without redirecting writes', async () => {
  for (const first of ['status', 'list']) {
    const { ctx } = mountedCtx('live')
    const actions = panelActions(ctx, 'old', async (id, method) => {
      if (id === 'old') throw Error('找不到该对话')
      return `${id}:${method}`
    })
    const second = first === 'status' ? 'list' : 'status'
    assert.equal(actions.currentSession(), 'old')
    await assert.rejects(actions.call('removeFile'), /原对话/)
    assert.deepEqual(await Promise.all([actions.call(first), actions.call(second)]), [
      `live:${first}`,
      `live:${second}`,
    ])
    assert.equal(actions.currentSession(), 'live')
  }
})

test('non-session errors propagate and unrevisioned close is skipped', async () => {
  const { ctx } = mountedCtx('live')
  const seen: string[] = []
  const send = async (sessionId: string, action: string) => {
    seen.push(`${sessionId}:${action}`)
    if (sessionId === 'stale') throw Error('草稿已变化，请刷新后重新选择')
    return {}
  }
  const actions = panelActions(ctx, 'stale', send)
  await assert.rejects(actions.call('status'), /草稿已变化/)
  assert.deepEqual(seen, ['stale:status'])
  const live = panelActions(ctx, 'live', send)
  assert.deepEqual(await live.call('close', {}), {})
  assert.deepEqual(seen, ['stale:status'])
  await live.call('close', { revision: 'r1' })
  assert.deepEqual(seen, ['stale:status', 'live:close'])
})

test('draft appends to the plain input of the adopted session', async () => {
  const { ctx, drafts, focused } = mountedCtx('live')
  const actions = panelActions(ctx, 'stale', async (sessionId) => {
    if (sessionId === 'stale') throw Error('找不到该对话，请刷新页面后重试')
    return {}
  })
  await actions.call('status')
  actions.draft('新内容')
  assert.deepEqual(drafts, ['已有草稿\n\n新内容'])
  assert.ok(focused())
})
