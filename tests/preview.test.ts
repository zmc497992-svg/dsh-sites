import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startPreview } from '../src/host/preview.ts'
import { projectFile } from '../src/host/projects.ts'

function fixture(t, html: string) {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-sites-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'index.html'), html)
  return root
}

test('HTML preview serves the original page untouched', async (t) => {
  const original = '<!doctype html><head><title>预览</title></head><p>Same</p>'
  const root = fixture(t, original)
  const file = path.join(root, 'index.html')
  const preview = await startPreview(root)
  t.after(() => preview.close())
  assert.equal(preview.kind, 'html')
  const page = await (await fetch(preview.url)).text()
  assert.equal(page, original)
  assert.equal(readFileSync(file, 'utf8'), original)
  assert.equal('edit' in preview, false)
  assert.equal('undo' in preview, false)
  writeFileSync(path.join(root, 'robots.txt'), 'User-agent: *')
  const robots = await fetch(new URL('robots.txt', preview.url))
  assert.equal(robots.status, 200)
  assert.match(robots.headers.get('content-type'), /^text\/plain/)
})

test('rejects external files, junctions, hidden files and HTTP writes', async (t) => {
  const root = fixture(t, 'local'),
    other = fixture(t, 'external')
  symlinkSync(other, path.join(root, 'outside'), 'junction')
  writeFileSync(path.join(root, '.private.js'), 'secret')
  assert.throws(() => projectFile(root, path.join(other, 'index.html')))
  await assert.rejects(startPreview('.'))
  const p = await startPreview(root)
  t.after(() => p.close())
  for (const name of ['outside/index.html', '.private.js', '..%2Findex.html', '%5cindex.html', '%'])
    assert.equal((await fetch(p.url + name)).status, 404)
  assert.equal((await fetch(p.url, { method: 'POST' })).status, 403)
})

test('preview SSE pushes version changes', async (t) => {
  const root = fixture(t, '<h1>SSE</h1>')
  const preview = await startPreview(root)
  t.after(() => preview.close())
  const controller = new AbortController()
  const response = await fetch(new URL('__dsh_sites_events', preview.url), {
    signal: controller.signal,
    headers: { origin: 'http://127.0.0.1:9080' },
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const until = async (pattern: RegExp) => {
    const deadline = Date.now() + 4000
    while (!pattern.test(text)) {
      if (Date.now() > deadline) throw Error(`SSE timeout: ${text}`)
      const { value, done } = await reader.read()
      if (done) throw Error('SSE closed early')
      text += decoder.decode(value, { stream: true })
    }
  }
  await until(/event: version\r?\ndata: 0/)
  writeFileSync(path.join(root, 'index.html'), '<h1>Changed</h1>')
  await until(/event: version\r?\ndata: [1-9]/)
  controller.abort()
  await reader.cancel().catch(() => {})
})

test('HTML preview can inject the annotation bridge', async (t) => {
  const root = fixture(t, '<!doctype html><head><script>window.pageReady=1</script></head><h1>OK</h1>')
  const preview = await startPreview(root, 'index.html', false, 'window.bridgeReady=true')
  t.after(() => preview.close())
  const page = await (await fetch(preview.url)).text()
  assert.ok(page.includes('window.bridgeReady=true'))
  assert.ok(page.indexOf('window.bridgeReady=true') < page.indexOf('window.pageReady=1'))
})

test('Vite preview builds JSX without changing original markup', async (t) => {
  const root = fixture(t, '<script type="module" src="/main.jsx"></script>')
  symlinkSync(path.join(import.meta.dirname, '../node_modules'), path.join(root, 'node_modules'), 'junction')
  writeFileSync(path.join(root, 'package.json'), '{"devDependencies":{"vite":"*"}}')
  const file = path.join(root, 'main.jsx')
  writeFileSync(file, 'window.view = <h1>Hello</h1>')
  const p = await startPreview(root)
  t.after(() => p.close())
  assert.equal(p.kind, 'vite')
  const page = await (await fetch(p.url)).text()
  const js = page.match(/src="([^"]+\.js)"/)![1]
  const code = await (await fetch(new URL(js, p.url))).text()
  assert.match(code, /Hello/)
  assert.ok(!code.includes('<h1>Hello</h1>'))
  assert.equal(readFileSync(file, 'utf8'), 'window.view = <h1>Hello</h1>')
})
