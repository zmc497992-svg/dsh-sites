import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'

test('unique HTML association, ambiguity, explicit binding, error recovery', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sites-link-'))
  process.env.HOME = root
  process.env.USERPROFILE = root
  const { handle, shutdown } = await import('../src/host/service.ts')
  const html = '<h1>关联测试</h1>'
  const server = createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(html))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address() as import('node:net').AddressInfo
  t.after(async () => {
    server.close()
    await shutdown()
    await rm(root, { recursive: true, force: true })
  })
  const call = (action: string, payload: any) => handle(root, 'abc', action, payload)
  const url = `http://127.0.0.1:${address.port}/`
  await mkdir(join(root, 'project'))
  await writeFile(join(root, 'project/index.html'), html)
  const first = await call('open', { path: url })
  assert.equal(first.linked, url)
  assert.equal(first.path, 'project')
  assert.equal((await call('status', {})).path, 'project')
  const live = await call('open', { path: url, live: true })
  assert.equal(live.kind, 'local')
  assert.equal(live.url, url)
  assert.equal(live.linked, undefined)
  await writeFile(join(root, 'index.html'), html)
  const duplicate = await call('open', { path: url })
  assert.equal(duplicate.kind, 'local')
  await assert.rejects(call('bind', { path: 'no-such-file', revision: duplicate.revision }), /找不到这个文件/)
  const selected = await call('bind', { path: 'project', revision: duplicate.revision })
  assert.equal(selected.kind, 'html')
  assert.equal(selected.linked, url)
  await assert.rejects(call('bind', { path: '.', revision: duplicate.revision }), /页面已变化/)
  await assert.rejects(call('create', { path: 'project' }), /已存在/)
  const route = url + 'details.html?case=42#viewer'
  const livePage = await call('open', { path: route, live: true })
  const linked = await call('bind', { path: 'project', revision: livePage.revision })
  assert.equal(linked.linked, route)
  const original = await call('open', { path: linked.linked, previewOnly: true })
  assert.equal(original.url, route)
  assert.ok(!JSON.stringify(original.recent).includes('?case'))
})
