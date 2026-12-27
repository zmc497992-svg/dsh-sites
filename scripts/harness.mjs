import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { copyFile, mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { zipSync } from 'fflate'

async function stage(home) {
  const root = resolve(import.meta.dirname, '..')
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const profile = join(home, 'profiles/web')
  const dir = join(profile, 'node_modules/dsh-sites')
  await mkdir(dir, { recursive: true })
  for (const file of ['package.json', ...pkg.files]) await copyFile(join(root, file), join(dir, file))
  const manifest = {
    name: 'dsh-profile-web',
    private: true,
    dependencies: { 'dsh-sites': pkg.version },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-sites'] } },
  }
  await writeFile(join(profile, 'package.json'), JSON.stringify(manifest))
}

const app = resolve(process.env.DSH_INSTALL_DIR || 'D:/大肥鱼')
const home = await mkdtemp(join(tmpdir(), 'dsh-sites-'))
const cwd = join(home, 'sites-test')
const workspace = join(home, 'Documents/deepseek-harness/default-workspace')
let server, browser
let logs = ''
function interrupt(signal) {
  process.exitCode = signal === 'SIGINT' ? 130 : 143
  server?.kill()
  void browser?.close().catch(() => {})
}
process.once('SIGINT', interrupt)
process.once('SIGTERM', interrupt)
try {
  await stage(home)
  await mkdir(cwd, { recursive: true })
  await mkdir(workspace, { recursive: true })
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    DSH_HOME: home,
    USERPROFILE: home,
    HOME: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    APPDATA: join(home, 'AppData/Roaming'),
    LOCALAPPDATA: join(home, 'AppData/Local'),
  }
  if (process.exitCode) throw Error('Test interrupted')
  server = spawn(
    join(app, 'DeepSeek Harness.exe'),
    [
      join(app, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'),
      'web',
      '--no-open',
      '--port',
      '0',
    ],
    { cwd, env, windowsHide: true },
  )
  const url = await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(Error('Startup timeout')), 18000)
    server.once('error', (err) => {
      clearTimeout(timer)
      fail(err)
    })
    server.once('exit', (code) => {
      clearTimeout(timer)
      fail(Error('DSH exit ' + code))
    })
    for (const stream of [server.stdout, server.stderr])
      stream.on('data', (s) => {
        logs += s
        const m = logs.match(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/)
        if (m) {
          clearTimeout(timer)
          ok(m[0])
        }
      })
  })
  browser = await chromium.launch({
    channel: 'msedge',
    env: { ...process.env, TEMP: home, TMP: home, TMPDIR: home },
    handleSIGINT: false,
    handleSIGTERM: false,
  })
  if (process.exitCode) throw Error('Test interrupted')
  const p = await browser.newPage({ viewport: { width: 1440, height: 940 } })
  p.setDefaultTimeout(6000)
  p.on('pageerror', (e) => console.log('page', e.message.slice(0, 170)))
  p.on('console', (m) => {
    if (m.type() === 'error') console.log('error', m.text().slice(0, 170))
  })
  p.on('response', (r) => {
    if (r.url().includes('dsh-sites')) console.log('sites', r.status())
  })
  await p.goto(url, { waitUntil: 'domcontentloaded' })
  await p.locator('button').first().waitFor()
  const click = (t) => p.getByText(t, { exact: true }).last().click()
  // First-run dialogs and the sidebar mount independently on a fresh profile.
  const field = p.locator('#site-dir')
  const controls = [
    p.getByText('继续', { exact: true }).last(),
    p.getByRole('button', { name: '关闭', exact: true }).last(),
    p.getByRole('button', { name: '打开右侧边栏' }),
    p.getByText('站点', { exact: true }).first(),
  ]
  const deadline = Date.now() + 15000
  while (!(await field.isVisible()) && Date.now() < deadline) {
    for (const control of controls) {
      if (await field.isVisible()) break
      if (await control.isVisible()) await control.click({ timeout: 800 }).catch(() => {})
    }
    await field.waitFor({ timeout: 400 }).catch(() => {})
  }
  await field.waitFor()
  {
    const folder = 'portfolio-' + String(Date.now()).slice(-5)
    await p.locator('#site-dir').fill(folder)
    await click('新建网站')
    const h = p.frameLocator('iframe[title=网站预览]').locator('h1')
    await h.waitFor()
    if ((await p.locator('.sites [role=tab]').allTextContents()).join(',') !== '预览,批注')
      throw Error('批注标签缺失')
    await click('批注')
    await h.click()
    await p.locator('#sites-comment').fill('把标题改为深蓝色')
    await click('添加批注')
    const expand = p.locator('.sites').getByRole('button', { name: '展开批注' })
    if (await expand.isVisible()) await expand.click()
    await click('放入对话草稿')
    const composer = p.locator('[role=textbox][contenteditable=true]:visible')
    try {
      await composer.filter({ hasText: '把标题改为深蓝色' }).waitFor()
    } catch (cause) {
      if (await p.getByLabel('修改需求', { exact: true }).isVisible())
        throw Error('批注仅出现在复制区，未进入对话输入框', { cause })
      throw cause
    }
    await writeFile(join(workspace, folder, 'index.html'), '<h1>自动刷新</h1>')
    await p.frameLocator('iframe[title=网站预览]').getByText('自动刷新').waitFor({ timeout: 4000 })
  }
  if (await p.locator('.sites button').filter({ hasText: /发布/ }).count()) throw Error('发布入口仍然可见')
  await p.screenshot({ path: join(home, 'screen.png') })
  await p.getByTitle('返回站点列表').click()
  await p.locator('#site-dir').waitFor()
  await p.route('https://remote.example/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<h1>远程页面</h1>' }),
  )
  await p.locator('#site-dir').fill('https://remote.example/demo.html')
  await click('打开网页')
  await p.frameLocator('iframe[title=网站预览]').getByText('远程页面').waitFor({ timeout: 5000 })
  if (await p.locator('.sites-link').count()) throw Error('远程预览不应显示源码关联区')
  await p.getByTitle('返回站点列表').click()
  await p.locator('#site-dir').waitFor()
  const largeZip = Buffer.from(
    zipSync(
      { 'index.html': Buffer.from('<h1>大包预览</h1>'), 'data.bin': Buffer.alloc(17 * 1024 * 1024) },
      { level: 0 },
    ),
  )
  await p
    .locator('input[type=file][accept*=zip]')
    .setInputFiles({ name: 'large.zip', mimeType: 'application/zip', buffer: largeZip })
  await p.frameLocator('iframe[title=网站预览]').getByText('大包预览').waitFor({ timeout: 15000 })
  await p.getByTitle('返回站点列表').click()
  await p.locator('#site-dir').waitFor()
  if (process.env.SITES_TEST_ZIP) {
    await p.locator('#site-dir').fill('missing-123.html')
    await click('打开项目')
    await p.getByText(/找不到这个文件/).waitFor()
    await p.locator('input[type=file][accept*=zip]').setInputFiles(resolve(process.env.SITES_TEST_ZIP))
    const login = p.frameLocator('iframe[title=网站预览]').getByText('登录工作台', { exact: true }).first()
    try {
      await login.waitFor({ timeout: 12000 })
    } catch (e) {
      console.log('导入结果', await p.locator('.sites').innerText())
      throw e
    }
    if ((await p.locator('.sites [role=tab]').allTextContents()).join(',') !== '预览,批注')
      throw Error('批注标签缺失')
    if (await p.locator('.debug-toggle').count()) throw Error('调试入口仍然可见')
    await p.screenshot({ path: join(home, 'zip-test.png'), animations: 'disabled' })
    await p.getByTitle('返回站点列表').click()
    await p.locator('#site-dir').fill('http://127.0.0.1:8080/')
    await click('打开网页')
    await login.waitFor()
    if (await p.locator('input[aria-label=源码路径]').count()) {
      await p.getByTitle('返回站点列表').click()
      const candidate = await p
        .locator('.sites-welcome button')
        .filter({ hasText: /site-.*lumai-site\/web/ })
        .first()
        .innerText()
      await p.locator('#site-dir').fill('http://127.0.0.1:8080/')
      await click('打开网页')
      await p.getByLabel('源码路径').fill(candidate)
      await click('关联源码')
    }
    await p.getByText('查看原服务').waitFor()
    if ((await p.locator('.sites [role=tab]').allTextContents()).join(',') !== '预览,批注')
      throw Error('批注标签缺失')
    await login.waitFor()
    await p.screenshot({ path: join(home, 'source-test.png'), animations: 'disabled' })
    console.log('ZIP, 8080 and preview OK')
  }
  console.log('Harness UI OK')
} finally {
  try {
    await browser?.close()
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exited = new Promise((done) => server.once('exit', done))
      server.kill()
      await exited
    }
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', interrupt)
    await rm(home, { recursive: true, force: true, maxRetries: 8 })
  }
  console.log(
    logs
      .split('\n')
      .filter((l) => /error|dsh-sites|failed/i.test(l))
      .map((l) => l.slice(0, 230))
      .slice(-12),
  )
}
