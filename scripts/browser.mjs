import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdtemp, rm, mkdir, symlink, writeFile, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const root = await mkdtemp(join(tmpdir(), 'ds-ui-'))
process.env.USERPROFILE = root
process.env.HOME = root
const { handle, shutdown } = await import('../src/host/service.ts')
const { outputFiles } = await build({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client';import Panel from './src/client/SitesPanel.tsx';createRoot(document.querySelector('main')).render(<Panel call={window.rpc} session="test" draft={text=>window.draft=text}/>)`,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  jsx: 'automatic',
  loader: { '.css': 'text' },
  bundle: true,
  write: false,
})
const server = createServer((req, res) =>
  res.end(
    req.url === '/test.js'
      ? outputFiles[0].contents
      : '<!doctype html><meta charset=utf-8><main style="height:94vh"></main><script src="/test.js"></script>',
  ),
)
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const p = await browser.newPage()
  p.setDefaultTimeout(4500)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 120))
  })
  await p.exposeFunction('rpc', (a, b) => handle(root, 'test', a, b))
  await p.goto('http://127.0.0.1:' + server.address().port)
  const click = (text) => p.getByText(text, { exact: true }).first().click(),
    h = p.frameLocator('iframe').locator('h1')
  await p.locator('#site-dir').fill('demo')
  await click('新建网站')
  await h.waitFor()
  assert.deepEqual(await p.getByRole('tab').allTextContents(), ['预览', '批注'])
  await click('批注')
  await h.click()
  await p.locator('#sites-comment').fill('降低字号')
  await click('添加批注')
  await click('放入对话草稿')
  await p.waitForFunction(() => window.draft?.includes('降低字号'))
  assert.equal(await p.locator('.stage .annotator').count(), 1)
  assert.equal(await p.locator('.inspector').count(), 0)
  assert.equal(await p.locator('.sites-debug, .debug-toggle').count(), 0)
  const external = p.getByRole('link', { name: '在浏览器打开' })
  assert.equal(await external.count(), 1)
  assert.match(await external.getAttribute('href'), /^http:\/\/127\.0\.0\.1:\d+\/$/)
  await p.setViewportSize({ width: 370, height: 740 })
  await p.emulateMedia({ colorScheme: 'dark' })
  assert.equal(await p.locator('.sites button').filter({ hasText: /发布/ }).count(), 0)
  await p.getByTitle('返回站点列表').click()
  await p.getByRole('button', { name: 'demo/index.html', exact: true }).waitFor()
  await click('demo')
  await h.waitFor()
  assert.equal(await h.textContent(), '我的第一张网页')
  assert.deepEqual(await p.getByRole('tab').allTextContents(), ['预览', '批注'])
  await p.getByTitle('返回站点列表').click()
  await p.getByRole('button', { name: '从最近打开移除 demo', exact: true }).click()
  await p.waitForFunction(
    () => !Array.from(document.querySelectorAll('.site-chip button')).some((b) => b.textContent === 'demo'),
  )
  const v = join(root, 'vite-demo')
  await mkdir(v)
  await symlink(resolve('node_modules'), join(v, 'node_modules'), 'junction')
  await writeFile(join(v, 'package.json'), '{"devDependencies":{"vite":"*"}}')
  await writeFile(join(v, 'index.html'), '<h1>Vite 示例</h1>')
  await p.locator('#site-dir').fill('vite-demo')
  await click('打开项目')
  await p.getByRole('button', { name: '运行并预览', exact: true }).waitFor()
  assert.equal(await p.locator('iframe').count(), 0)
  await click('运行并预览')
  await p.frameLocator('iframe').getByText('Vite 示例').waitFor()
  await writeFile(join(v, 'index.html'), '<h1>外部修改已刷新</h1>')
  await p.frameLocator('iframe').getByText('外部修改已刷新').waitFor()
  await p.getByTitle('返回站点列表').click()
  await writeFile(
    join(root, 'page.html'),
    `<!doctype html><html><head><script>console.warn('early-log');fetch('/missing.json');console.error('missing-chart')</script></head><body><h1>年度计划</h1></body></html>`,
  )
  await p.locator('#site-dir').fill('page.html')
  await p.locator('#site-dir').press('Enter')
  await h.waitFor()
  assert.equal(await p.locator('.debug-toggle').count(), 0)
  assert.equal(await p.locator('.sites-debug').count(), 0)
  assert.equal(await p.locator('.inspector').count(), 0)
  await p.getByTitle('返回站点列表').click()
  await p.setViewportSize({ width: 1000, height: 790 })
  await mkdir(join(root, 'multi'))
  await writeFile(join(root, 'multi/home.html'), '<a href="next.html">下一页</a>')
  const next = join(root, 'multi/next.html')
  const content = '<head><title>详情页</title></head><h1 id="headline">标题甲</h1><p>段落乙</p>'
  await writeFile(next, content)
  await p.locator('#site-dir').fill('multi/home.html')
  await click('打开项目')
  const iframe = p.frameLocator('iframe')
  await iframe.getByText('下一页').click()
  await iframe.getByText('标题甲').waitFor()
  await click('批注')
  const field = p.locator('#sites-comment')
  const pick = (name) => iframe.getByText(name, { exact: true }).click({ position: { x: 5, y: 5 } })
  await pick('标题甲')
  await field.fill('标题改蓝')
  await pick('段落乙')
  await p.getByText('修改「段落乙」').waitFor()
  assert.equal(await field.inputValue(), '')
  assert.match(await p.locator('.notes li').innerText(), /标题改蓝.*[\s\S]*标题甲/)
  await field.fill('段落加粗')
  await p.getByLabel('收起批注').click()
  await p.getByLabel('展开批注').click()
  assert.equal(await field.inputValue(), '段落加粗')
  const panel = p.locator('.annotator')
  const drag = await panel.locator('h3').boundingBox()
  await p.mouse.move(drag.x + 10, drag.y + 6)
  await p.mouse.down()
  await p.mouse.move(drag.x - 130, drag.y + 58, { steps: 5 })
  await p.mouse.up()
  assert.ok((await panel.boundingBox()).x < drag.x - 80)
  await p.getByTitle('刷新预览').click()
  await iframe.getByText('段落乙').waitFor()
  assert.equal(await field.inputValue(), '段落加粗')
  await writeFile(next, content.replace('标题甲', '新标题'))
  await iframe.getByText('新标题').waitFor()
  await p.locator('.notes small').filter({ hasText: '新标题' }).waitFor()
  assert.equal(await field.inputValue(), '段落加粗')
  await writeFile(next, content.replace('段落乙', '另一个段落'))
  await iframe.getByText('另一个段落').waitFor()
  await p.locator('.comment .relocate').click()
  await pick('另一个段落')
  await p.getByText('修改「另一个段落」').waitFor()
  assert.equal(await field.inputValue(), '段落加粗')
  await click('添加批注')
  await click('放入对话草稿')
  await p.waitForFunction(() => window.draft.includes('段落加粗'))
  const result = await p.evaluate(() => window.draft)
  assert.match(result, /标题改蓝[\s\S]+标题甲[\s\S]+段落加粗[\s\S]+另一个段落/)
  assert.ok(result.includes('multi/next.html') && result.includes('详情页') && !result.includes('home.html'))
  await pick('标题甲')
  await field.fill('会话保留')
  await p.reload()
  await iframe.getByText('下一页').click()
  await iframe.getByText('标题甲').waitFor()
  await click('批注')
  assert.equal(await field.inputValue(), '会话保留')
  await p.setViewportSize({ width: 370, height: 740 })
  const rect = await panel.boundingBox()
  assert.ok(rect.x >= 0 && rect.x + rect.width <= 370 && rect.y + rect.height <= 740)
  await p.getByTitle('返回站点列表').click()
  await p.route('https://remote.example/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<h1>远程页面</h1>' }),
  )
  await p.locator('#site-dir').fill('https://remote.example/demo.html')
  await click('打开项目')
  await p.frameLocator('iframe').getByText('远程页面').waitFor()
  assert.equal(await p.locator('.sites-link').count(), 0)
  assert.equal(
    await p.getByRole('link', { name: '在浏览器打开' }).getAttribute('href'),
    'https://remote.example/demo.html',
  )
  await writeFile(join(root, 'trash.html'), '<h1>trash</h1>')
  await p.getByTitle('返回站点列表').click()
  p.once('dialog', (dialog) => dialog.accept())
  await p.getByRole('button', { name: '删除网页文件 trash.html', exact: true }).click()
  await p.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('.site-chip button')).some((b) => b.textContent === 'trash.html'),
  )
  await assert.rejects(readFile(join(root, 'trash.html')), { code: 'ENOENT' })
  await p.locator('.sites-trash summary').click()
  await click('恢复')
  await p.getByRole('button', { name: '删除网页文件 trash.html', exact: true }).waitFor()
  assert.equal(await readFile(join(root, 'trash.html'), 'utf8'), '<h1>trash</h1>')
  await p.locator('#site-dir').fill('file:///C:/secret.html')
  await click('打开项目')
  await p.getByText('仅支持 http:// 或 https:// 网页链接').waitFor()
  assert.deepEqual(errors, [])
  console.log('Edge UI OK')
} finally {
  await browser?.close()
  server.close()
  await shutdown()
  await rm(root, { recursive: true, force: true })
}
