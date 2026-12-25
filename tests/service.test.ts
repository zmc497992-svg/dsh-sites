import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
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
})
