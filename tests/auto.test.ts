import test from 'node:test'
import assert from 'node:assert/strict'
import { detectSite, siteTarget } from '../src/host/auto.ts'
import { apply, parseRequest } from '../src/index.ts'

const success = { isError: false }

test('only successful HTML mutations reveal the generated file', () => {
  for (const name of ['write', 'edit']) {
    const exec = { name, arguments: { file_path: 'docs/page.HTML' } }
    assert.equal(siteTarget(exec, success), 'docs/page.HTML')
    assert.equal(siteTarget(exec, { isError: true }), undefined)
    assert.equal(siteTarget({ name, arguments: { file_path: 'page.html.txt' } }, success), undefined)
  }
  const editor = (command: string) =>
    siteTarget({ name: 'str_replace_editor', arguments: { command, path: 'a.htm' } }, success)
  assert.equal(editor('view'), undefined)
  for (const command of ['create', 'insert', 'str_replace']) assert.equal(editor(command), 'a.htm')
  const patch = (input: string) => siteTarget({ name: 'apply_patch', arguments: { input } }, success)
  assert.equal(patch('*** Delete File: index.html\n+*** Add File: fake.html'), undefined)
  assert.equal(patch('*** Update File: old.html\n*** Move to: moved.html'), 'moved.html')
  assert.equal(patch('*** Add File: about.html\n*** Update File: web/index.html'), 'web/index.html')
})

test('shell output requires a plausible local launch or explicit extraction destination', () => {
  const url = 'http://localhost:5173/app/'
  const shell = (command: string, text = url, exitCode = 0) =>
    siteTarget(
      { name: 'bash', arguments: { command } },
      { ...success, value: { exitCode }, content: [{ type: 'text', text }] },
    )
  assert.equal(shell('npm run dev', `Docs: http://localhost:4000/\n  ➜  Local:   \x1b[32m${url}\x1b[0m`), url)
  assert.equal(shell('cd web && pnpm dev'), url)
  for (const cmd of ['npm test', 'curl ' + url, 'echo npm run dev', 'vite build', 'npm run dev; echo ' + url])
    assert.equal(shell(cmd), undefined)
  for (const text of [
    'Docs: ' + url,
    'https://example.org/',
    'http://localhost:5555@evil.org/',
    'http://localhost:22/',
  ])
    assert.equal(shell('npm run dev', text), undefined)
  assert.equal(shell('npm run dev', url, 1), undefined)
  assert.equal(shell('unzip app.zip'), undefined)
  assert.equal(shell('unzip app.zip -d "my site"'), 'my site')
  assert.equal(shell('tar -xzf site.tar.gz -C web'), 'web')
  assert.equal(shell('tar -cf site.tar -C web .'), undefined)
  assert.equal(
    siteTarget(
      { name: 'pwsh', arguments: { command: 'Expand-Archive app.zip -DestinationPath .\\web' } },
      success,
    ),
    '.\\web',
  )
})

test('HTML inputs, listings and log text are not shell writes or page probes', () => {
  const shell = (command: string) =>
    siteTarget({ name: 'shell', arguments: { command } }, { ...success, value: 'HTTP 200 title=日志' })
  for (const cmd of [
    'ls foo.html',
    'cat foo.html',
    'Get-Content page.htm',
    'dir web/index.html',
    'echo test.html',
    'git diff index.html',
    'rm stale.html',
    'echo http://localhost:8080/',
    'ls http://localhost:8080/a.html',
    'curl http://localhost:8080/ http://localhost:8081/',
  ]) assert.equal(shell(cmd), undefined, cmd)
  assert.equal(shell('printf hello > "my site/index.html"'), 'my site/index.html')
  assert.equal(shell('Set-Content -Path demo.htm -Value hello'), 'demo.htm')
})

test('only a successful known launcher can authorize its own job_output startup URL', () => {
  const url = 'http://127.0.0.1:8421/demo/'
  const start = (command: string, result = { ...success, value: 'started background job pwsh-123' }) =>
    detectSite({ name: 'pwsh', arguments: { command } }, result)
  assert.deepEqual(start('node server.mjs 8080'), { jobId: 'pwsh-123' })
  assert.deepEqual(start('python serve.py'), { jobId: 'pwsh-123' })
  assert.equal(start('npm test'), undefined)
  assert.equal(start('echo node server.mjs'), undefined)
  assert.equal(start('npx vite build'), undefined)
  assert.equal(start('python serve.py', { isError: true, value: 'started background job pwsh-123' }), undefined)
  const background = detectSite(
    { name: 'bash', arguments: { command: 'python serve.py' } },
    { ...success, value: { kind: 'background', jobId: 'bash-1' } },
  )
  assert.deepEqual(background, { jobId: 'bash-1' })
  const jobs = new Set(['pwsh-123', 'bash-1'])
  const output = (text: string, job_id = 'pwsh-123', extra = {}) =>
    detectSite({ name: 'job_output', arguments: { job_id } }, { ...success, content: [{ text }], ...extra }, jobs)
  for (const text of [
    'listening on port 8080',
    'Docs: ' + url,
    'http://localhost:22/',
    'https://example.org/',
    'http://localhost:9000@evil.org/',
  ]) assert.equal(output(text), undefined, text)
  assert.deepEqual(output('', 'bash-1', { value: { stdout: 'Running on ' + url } }), { path: url })
  assert.equal(output(url, 'pwsh-1234'), undefined)
  assert.equal(output(url, 'pwsh-123', { isError: true }), undefined)
  assert.equal(output(url, 'pwsh-123', { value: { exit_code: 1 } }), undefined)
  assert.equal(output(url, 'pwsh-123', { meta: { exitCode: 2 } }), undefined)
  assert.deepEqual(output('running\n本地完整预览已启动：' + url), { path: url })
  assert.deepEqual(output('Serving HTTP on 127.0.0.1 port 8421 (' + url + ') ...'), { path: url })
  assert.deepEqual(output(url), { path: url })
})

test('recognises local launchers, Chinese startup lines and successful page probes', () => {
  const shell = (command: string, text: string) =>
    siteTarget(
      { name: 'pwsh', arguments: { command } },
      { isError: false, content: [{ type: 'text', text }] },
    )
  assert.equal(
    shell('python serve.py', '本地静态预览已启动: http://127.0.0.1:8080/'),
    'http://127.0.0.1:8080/',
  )
  assert.equal(
    shell('node server.mjs 8080 --no-open', '本地完整预览已启动: http://127.0.0.1:8080/'),
    'http://127.0.0.1:8080/',
  )
  const ps = `$node = 'C:\\...\\node.exe'; & $node server.mjs 8080 --no-open`
  assert.equal(shell(ps, '本地完整预览已启动: http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/')
  assert.equal(shell(ps, 'started background job pwsh-123'), undefined)
  const probe =
    `try { $r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8080/' -TimeoutSec 5; ` +
    `"HTTP $($r.StatusCode) title=$([regex]::Match($r.Content,'<title>(.*?)</title>').Groups[1].Value)" } catch {}`
  assert.equal(shell(probe, 'HTTP 200 title=颅脉明鉴 · 影像教学工作台'), 'http://127.0.0.1:8080/')
  assert.equal(shell(probe, 'HTTP 500 title=错误'), undefined)
  assert.equal(shell(probe, 'HTTP 200 ok'), undefined)
  assert.equal(shell(probe, '<title>只有标题没有状态</title>'), undefined)
  assert.equal(
    shell('Start-Sleep 1', '本地完整预览已启动: http://127.0.0.1:8080/'),
    undefined,
  )
})

test('ZIP RPC passes the unread stream and rejects JSON imports', async () => {
  let route: any
  apply({
    effect: (fn) => fn(),
    tools: { register() {} },
    connection: { fetch: { register: (r) => (route = r) } },
    sessions: { get: () => undefined },
    workspaceRegistry: { archivedSessionIds: [] },
    get: () => undefined,
  })
  const id = '会话/%'
  const request = (body: BodyInit, session = encodeURIComponent(id), type = 'application/zip', marker = '1') =>
    new Request('http://localhost/api/dsh-sites', {
      method: 'POST',
      body,
      headers: { 'content-type': type, 'x-sites-session': session, 'x-dsh-sites': marker },
    })
  const bytes = Buffer.alloc(20 * 1024 * 1024, 255)
  const upload = request(bytes)
  const parsed = await parseRequest(upload)
  assert.equal(route.requestBody, 'streaming')
  assert.equal(parsed?.sessionId, id)
  assert.equal(parsed?.action, 'importZip')
  assert.equal(parsed?.payload.bytes, upload.body)
  assert.equal(upload.bodyUsed, false)
  await upload.body.cancel()
  for (const req of [
    request('x', ''),
    request('x', '%'),
    request('x', 'a', 'application/zip', '0'),
    request(JSON.stringify({ action: 'importZip', sessionId: id }), '', 'application/json'),
  ])
    assert.equal((await route.fetch(req)).status, 400)
  assert.equal((await route.fetch(request(new Uint8Array(bytes.length + 1)))).status, 409)
  assert.equal(
    (await route.fetch(request(JSON.stringify({ action: 'bind', sessionId: id }), '', 'application/json'))).status,
    409,
  )
})
