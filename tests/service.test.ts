import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'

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
  await assert.rejects(
    handle(root, 'a', 'edit', { revision: a.revision, id: 'x', text: 'right' }),
    /当前操作不可用/,
  )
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

test('recycling keeps exact paths, verifies file identity and protects all sessions and visited pages', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sites-trash-'))
  const { handle, shutdown } = await import('../src/host/service.ts')
  t.after(async () => {
    await shutdown()
    await rm(root, { recursive: true, force: true })
  })
  const call = (action: string, data = {}) => handle(root, 'b', action, data)
  for (const path of ['index.html', ' a.html', 'a.html']) await writeFile(join(root, path), path)
  const { identities } = await call('list')
  const remove = (path: string) => call('removeFile', { path, identity: identities[path] })
  const site = await handle(root, 'a', 'open', { path: '.' })
  await assert.rejects(remove('index.html'), /正在预览/)
  await fetch(site.url + 'a.html')
  await assert.rejects(remove('a.html'), /正在预览/)
  await handle(root, 'a', 'close')
  assert.deepEqual((await remove('index.html')).recent, [])
  await remove(' a.html')
  assert.equal(await readFile(join(root, 'a.html'), 'utf8'), 'a.html')
  await assert.rejects(readFile(join(root, ' a.html')), { code: 'ENOENT' })
  const { trash } = await call('list')
  assert.equal(trash[0].path, ' a.html')
  await call('restoreFile', { id: trash[0].id })
  assert.equal(await readFile(join(root, ' a.html'), 'utf8'), ' a.html')
  await writeFile(join(root, 'a.html'), 'replacement')
  await assert.rejects(remove('a.html'), /已变化/)
  await writeFile(join(root, 'index.html'), 'do not overwrite')
  await assert.rejects(call('restoreFile', { id: trash[1].id }), /同名文件/)
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), 'do not overwrite')
  await assert.rejects(call('restoreFile', { id: '../index.html' }), /回收记录/)
  const ids = [trash[1].id]
  await assert.rejects(call('purgeTrash', { ids }), /请确认/)
  await assert.rejects(call('purgeTrash', { ids: ['not-in-list'], confirm: true }), /已变化/)
  const updated = await call('list')
  await call('removeFile', { path: 'a.html', identity: updated.identities['a.html'] })
  await call('purgeTrash', { ids, confirm: true })
  const remaining = (await call('list')).trash
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].path, 'a.html')
  assert.equal(remaining[0].size, 11)
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), 'do not overwrite')
  await call('purgeTrash', { ids: [remaining[0].id], confirm: true })
  assert.deepEqual((await call('list')).trash, [])
})

test('stale close never discards a newer instance, including a reopened URL', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sites-instances-'))
  const { handle, shutdown } = await import('../src/host/service.ts')
  t.after(async () => {
    await shutdown()
    await rm(root, { recursive: true, force: true })
  })
  const call = (a: string, p = {}) => handle(root, 'test', a, p)
  const path = 'https://example.org/'
  const first = await call('open', { path })
  const next = await call('open', { path })
  assert.notEqual(first.instanceId, next.instanceId)
  assert.equal((await call('close', { instanceId: first.instanceId })).instanceId, next.instanceId)
  assert.equal((await call('close', { revision: first.revision })).instanceId, next.instanceId)
  assert.equal((await call('close', { instanceId: next.instanceId })).url, undefined)
})

test(
  'paused ZIP upload does not block another session or expose partial files',
  { timeout: 6000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'sites-stream-'))
    const { handle, shutdown } = await import('../src/host/service.ts')
    function barrier() {
      let resolve: () => void
      const promise = new Promise<void>((done) => {
        resolve = done
      })
      return { promise, resolve }
    }
    const started = barrier()
    const finish = barrier()
    t.after(async () => {
      finish.resolve()
      await shutdown()
      await rm(root, { recursive: true, force: true })
    })
    const bytes = new ReadableStream(
      {
        async pull(controller) {
          started.resolve()
          await finish.promise
          controller.enqueue(zipSync({ 'index.html': Buffer.from('ok') }))
          controller.close()
        },
      },
      { highWaterMark: 0 },
    )
    const upload = handle(root, 'a', 'importZip', { bytes })
    await started.promise
    try {
      const other = await handle(root, 'b', 'create', { path: 'other' })
      assert.equal((await handle(root, 'b', 'status')).url, other.url)
      assert.deepEqual((await handle(root, 'b', 'list')).pages, ['other/index.html'])
    } finally {
      finish.resolve()
    }
    const site = await upload
    assert.ok(site.recent.includes('other'))
    assert.ok((await fetch(site.url)).ok)
    const zipFile = join(root, 'demo.zip')
    await writeFile(zipFile, zipSync({ 'index.html': Buffer.from('path') }))
    assert.equal((await handle(root, 'a', 'open', { path: 'demo.zip' })).kind, 'html')
  },
)

test('expanded scan finds pages beyond the initial limit', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sites-more-'))
  const { handle, shutdown } = await import('../src/host/service.ts')
  t.after(async () => {
    await shutdown()
    await rm(root, { recursive: true, force: true })
  })
  await Promise.all(Array.from({ length: 35 }, (_, i) => writeFile(join(root, `test-${i}.html`), 'ok')))
  assert.equal((await handle(root, 'a', 'list')).pages.length, 30)
  assert.equal((await handle(root, 'a', 'list', { expanded: true })).pages.length, 35)
})
