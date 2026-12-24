import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('separate sessions, unavailable editing actions, preview shutdown and reopening', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-'))
  process.env.USERPROFILE = root
  process.env.HOME = root
  const { handle, shutdown } = await import('../src/host/service.ts')
  t.after(async () => {
    await shutdown()
    await rm(root, { recursive: true, force: true })
  })
  const a = await handle(root, 'a', 'create', { path: 'demo' }),
    b = await handle(root, 'b', 'open', { path: 'demo' })
  assert.ok('revision' in a && 'revision' in b)
  assert.notEqual(a.url, b.url)
  const html = await (await fetch(a.url)).text()
  assert.ok(html.includes('我的第一张网页'))
  await assert.rejects(handle(root, 'a', 'edit', { revision: b.revision, id: 'x', text: 'wrong' }), /草稿/)
  await assert.rejects(handle(root, 'a', 'edit', { revision: a.revision, id: 'x', text: 'right' }), /当前操作不可用/)
  await handle(root, 'a', 'close')
  await assert.rejects(fetch(a.url))
  assert.ok((await fetch(b.url)).ok)
  await shutdown()
  await assert.rejects(fetch(b.url))
  assert.equal((await handle(root, 'a', 'status')).url, undefined)
  assert.ok((await handle(root, 'a', 'open', { path: 'demo' })).url)
  await handle(root, 'a', 'forget', { path: 'demo' })
  assert.ok(!(await handle(root, 'a', 'status')).recent.includes('demo'))
  await handle(root, 'a', 'open', { path: 'demo' })
  await handle(root, 'a', 'forget', { all: true })
  assert.deepEqual((await handle(root, 'a', 'status')).recent, [])
})
