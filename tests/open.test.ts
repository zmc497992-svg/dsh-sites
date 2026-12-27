import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir, readdir } from 'node:fs/promises'
import { symlinkSync } from 'node:fs'
import { zipSync } from 'fflate'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { localAddress, remoteAddress } from '../src/host/local.ts'
test('local preview rejects remote hosts and embedded credentials', () => {
  for (const target of [
    'http://example.org:8080/',
    'file:///a',
    'http://localhost:8080@evil.com',
    'http://127.0.0.1:22',
    'http://localhost:8080.evil.example',
  ])
    assert.throws(() => localAddress(target))
  assert.equal(localAddress('http://127.0.0.1:8080/').port, '8080')
})
test('remote preview accepts only credential-free http(s) links', () => {
  assert.equal(remoteAddress('https://waylee.net/tlbb/fanqie/index.html').hostname, 'waylee.net')
  assert.equal(remoteAddress(' http://example.com/a?b=1 ').href, 'http://example.com/a?b=1')
  for (const target of [
    'file:///a',
    'javascript:alert(1)',
    'ftp://example.com/',
    'https://user:pass@example.com/',
    'data:text/html,x',
  ])
    assert.throws(() => remoteAddress(target))
})
test('single HTML, web subfolder, source and local URL boundaries', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'sites-open-'))
  process.env.USERPROFILE = base
  process.env.HOME = base
  const { handle, shutdown } = await import('../src/host/service.ts')
  t.after(async () => {
    await shutdown()
    await rm(base, { recursive: true, force: true })
  })
  const call = (action: string, payload?: any) => handle(base, 'demo', action, payload)
  const file = join(base, '作品 展示.html'),
    page = '<!doctype html><head><script>console.log(42)</script></head><h1>OK</h1>'
  await writeFile(file, page)
  await writeFile(join(base, 'vite.config.ts'), 'throw Error("not trusted")')
  const s = await call('open', { path: file })
  const html = await (await fetch(s.url)).text()
  assert.ok(html.includes('sites-mode'))
  assert.ok(html.indexOf('sites-mode') < html.indexOf('console.log(42)'))
  for (const removed of ['edit', 'undo', 'redo', 'source', 'publish'])
    await assert.rejects(call(removed, { revision: s.revision, id: 'x', text: 'y' }), /当前操作不可用/)
  await mkdir(join(base, 'web'))
  await writeFile(join(base, 'web/index.html'), page)
  await mkdir(join(base, 'node_modules'))
  await writeFile(join(base, 'node_modules/skip.html'), '<h1>skip</h1>')
  await mkdir(join(base, '.hidden'))
  await writeFile(join(base, '.hidden/skip.html'), '<h1>skip</h1>')
  assert.equal((await call('open', { path: '.' })).path, 'web')
  const listed = await call('list', {})
  assert.deepEqual(listed.pages, ['作品 展示.html', 'web/index.html'])
  const local = await call('open', { path: 'http://localhost:8080/' })
  assert.equal(local.kind, 'local')
  await assert.rejects(call('open', { path: '../demo.html' }))
  const remoteUrl = 'https://waylee.net/tlbb/fanqie/index.html?from=test#top'
  const remote = await call('open', { path: remoteUrl })
  assert.equal(remote.kind, 'remote')
  assert.equal(remote.url, remoteUrl)
  assert.equal(remote.path, remoteUrl)
  assert.equal(remote.linked, undefined)
  for (const bad of [
    'file:///C:/secret.html',
    'javascript:alert(1)',
    'data:text/html,hi',
    'ftp://example.com/',
    'https://user:pass@example.com/',
  ])
    await assert.rejects(call('open', { path: bad }))
  await assert.rejects(call('removeFile', { path: 'vite.config.ts' }), /HTML/)
  await assert.rejects(call('removeFile', { path: '../outside.html' }), /工作区内/)
  await assert.rejects(call('removeFile', { path: 'missing.html' }), /找不到/)
  await call('removeFile', { path: 'web/index.html', identity: listed.identities['web/index.html'] })
  assert.deepEqual((await call('list', {})).pages, ['作品 展示.html'])
})
test('Vite preview requires explicit consent before running project config', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'sites-vite-'))
  process.env.USERPROFILE = base
  process.env.HOME = base
  const { handle, shutdown } = await import('../src/host/service.ts')
  t.after(async () => {
    await shutdown()
    await rm(base, { recursive: true, force: true })
  })
  const call = (action: string, payload?: any) => handle(base, 'vite', action, payload)
  const project = join(base, 'app')
  await mkdir(project)
  await writeFile(join(project, 'index.html'), '<h1>Vite App</h1>')
  await writeFile(join(project, 'package.json'), '{"devDependencies":{"vite":"*"}}')
  await writeFile(join(project, 'vite.config.js'), 'throw Error("config executed")')
  symlinkSync(join(import.meta.dirname, '../node_modules'), join(project, 'node_modules'), 'junction')
  const gated = await call('open', { path: 'app' })
  assert.equal(gated.consent, 'app')
  assert.equal(gated.url, undefined)
  assert.equal((await call('status', {})).consent, 'app')
  await assert.rejects(call('open', { path: 'app', trustedVite: true }), /确认运行/)
  const trusted = await call('open', { path: 'app', trustedVite: true, instanceId: gated.instanceId })
  assert.equal(trusted.kind, 'vite')
  assert.ok(trusted.url)
  assert.equal(trusted.consent, undefined)
  const response = await fetch(trusted.url)
  assert.equal(response.status, 500)
  assert.match(await response.text(), /Vite 构建失败/)
  await call('close')
  assert.equal((await call('status', {})).consent, undefined)
  const byFile = await call('open', { path: 'app/index.html' })
  assert.equal(byFile.consent, 'app')
  await assert.rejects(
    call('open', { path: 'app', instanceId: gated.instanceId, trustedVite: true }),
    /确认运行/,
  )
  const staticPage = await call('open', {
    path: byFile.consent,
    instanceId: byFile.instanceId,
    staticOnly: true,
  })
  assert.equal(staticPage.kind, 'html')
  await call('close')
  assert.equal((await call('open', { path: 'app/index.html' })).kind, 'html')
  assert.equal((await call('open', { path: 'app', chooseMode: true })).consent, 'app')
  const bytes = Buffer.from(
    zipSync({ 'index.html': Buffer.from('home'), 'vite.config.js': Buffer.from('throw Error()') }),
  )
  const imported = await call('importZip', { bytes })
  assert.equal(imported.kind, 'html')
  assert.equal(imported.canSwitch, true)
  await call('close')
  const reopened = await call('open', { path: imported.path })
  assert.equal(reopened.kind, 'html')
  assert.equal((await call('open', { path: imported.path, chooseMode: true })).consent, imported.path)
})

test('classifyPath only checks local entries and never opens or creates a project', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sites-classify-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const base = join(root, 'workspace')
  const app = join(base, '作品 展示')
  await mkdir(app, { recursive: true })
  await writeFile(join(app, 'index.html'), 'test')
  await writeFile(join(app, 'vite.config.js'), 'throw Error("must not execute")')
  await writeFile(join(base, 'archive.zip'), 'not an archive')
  symlinkSync(root, join(base, 'outside'), 'junction')
  const { handle } = await import('../src/host/service.ts')
  const classify = (path: unknown) => handle(base, 'classify', 'classifyPath', { path })
  const before = await readdir(base)
  assert.deepEqual(await classify('.'), { kind: 'directory' })
  assert.deepEqual(await classify(' ./作品 展示/ '), { kind: 'directory' })
  assert.deepEqual(await classify('作品 展示/index.html'), { kind: 'file' })
  assert.deepEqual(await classify('archive.zip'), { kind: 'file' })
  assert.deepEqual(await classify('作品 展示/new'), { kind: 'missing' })
  assert.deepEqual(await classify('new'), { kind: 'missing' })
  for (const path of [
    null,
    123,
    '',
    '  ',
    'a\0b',
    '../escape',
    'a\\..\\b',
    join(root, 'other'),
    '//host/share',
    '\\\\host\\share',
    'C:relative',
    'page:stream',
    'http://localhost:8080/',
    'https://example.org/page.html',
    'file:///tmp',
    'outside',
    'outside/new',
    'outside/workspace',
    'no-parent/new',
    'archive.zip/new',
    'a/.. /b',
    'NUL',
    'CON.txt',
    '作品 展示/COM1',
  ])
    await assert.rejects(classify(path), /工作区|路径|找不到|文件夹|链接/)
  assert.deepEqual(await readdir(base), before)
  assert.deepEqual((await readdir(app)).sort(), ['index.html', 'vite.config.js'])
})
