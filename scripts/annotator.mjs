import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { bridge } from '../src/preview/bridge.ts'

// Two temporary origins, no workspace, profile, clipboard or host API access.
const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    loader: 'tsx',
    contents: `import React from 'react'
      import { createRoot } from 'react-dom/client'
      import Annotator from './src/client/Annotator.tsx'
      import css from './src/client/sites.css'
      const site = {annotationKey:'test',path:'demo',url:window.url,revision:'1',kind:'static'}
      const draft = text => { if(window.fail) throw Error(); window.result=text }
      Object.defineProperty(navigator,'clipboard',{value:{writeText:draft}})
      const onNavigate = url => window.current = url
      function App(){
        const frame=React.useRef(null), navigation=React.useRef('')
        const [mode,setMode]=React.useState('批注')
        return <div className="sites"><style>{css}</style>
          <button onClick={()=>setMode(mode==='批注'?'预览':'批注')}>切换</button>
          <div className="stage"><div className="preview-scroll"><iframe ref={frame} src={site.url} style={{width:'100%'}} sandbox="allow-scripts allow-same-origin"/></div>
            <Annotator site={site} frame={frame} navigation={navigation} frameKey={0} mode={mode} onNavigate={onNavigate} onCount={()=>{}} call={async()=>site} draft={location.search?undefined:draft}/>
          </div></div> }
      createRoot(document.querySelector('main')).render(<App/>)`,
  },
  loader: { '.css': 'text' },
  bundle: true,
  write: false,
  jsx: 'automatic',
})
let browser
const child = createServer((req, res) =>
  res.end(`<!doctype html><meta charset=utf-8>
  <script>window.received=[];addEventListener('message',e=>received.push(e.data),true);${bridge}</script>
  <h1 id="title">标题</h1><p>段落</p><a href="/second">下一页</a><div style="height:1800px"></div>`),
)
const parent = createServer((req, res) =>
  res.end(
    req.url === '/app.js'
      ? outputFiles[0].contents
      : `<!doctype html><meta charset=utf-8><main style="height:95vh"></main><script>window.url='http://127.0.0.1:${child.address().port}/'</script><script src=/app.js></script>`,
  ),
)
try {
  for (const server of [child, parent]) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
  }
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const p = await browser.newPage()
  p.setDefaultTimeout(4000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const url = 'http://127.0.0.1:' + parent.address().port
  await p.goto(url)
  const field = p.locator('#sites-comment'),
    submit = p.locator('.primary'),
    pin = p.locator('.annotation-pin')
  const content = p.frameLocator('iframe'),
    title = content.locator('h1')
  const ready = () => p.waitForFunction(() => window.current === window.url)
  await ready()
  await p.locator('.annotation-keyboard').click()
  await p.locator('.annotation-outline').first().waitFor()
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Enter')
  await p.getByText('修改「段落」').waitFor()
  assert.ok(await field.evaluate((el) => el === document.activeElement))
  const paragraph = await content.locator('p').boundingBox()
  await p.waitForFunction(({ y, height }) => {
    const outline = document.querySelector('.annotation-outline')?.getBoundingClientRect()
    const panel = document.querySelector('.annotator').getBoundingClientRect()
    return outline && Math.abs(outline.y - y) < 1 && (panel.top > y + height || panel.bottom < y)
  }, paragraph)
  await field.fill('PRIVATE-A')
  await field.press('Control+Enter')
  const initial = await pin.boundingBox()
  await title.evaluate(() => (document.body.style.zoom = '125%'))
  await p.waitForFunction(
    (y) => document.querySelector('.annotation-pin')?.getBoundingClientRect().y > y + 5,
    initial.y,
  )
  await title.evaluate(() => (document.body.style.zoom = '100%'))
  await p.waitForFunction(
    (y) => Math.abs(document.querySelector('.annotation-pin')?.getBoundingClientRect().y - y) < 2,
    initial.y,
  )
  const before = await pin.boundingBox()
  await title.evaluate(() => window.scrollBy(0, 20))
  await p.waitForFunction(
    (y) => document.querySelector('.annotation-pin')?.getBoundingClientRect().y < y - 15,
    before.y,
  )
  await title.evaluate(() => window.scrollTo(0, 0))
  await pin.hover()
  await p.getByRole('tooltip').waitFor()
  assert.equal(await p.getByRole('tooltip').textContent(), 'PRIVATE-A')
  await title.evaluate(() => window.scrollTo(0, 800))
  await pin.waitFor({ state: 'detached' })
  await p.locator('.annotation-locate').click()
  await pin.waitFor()
  await p.locator('.annotation-outline').first().waitFor()
  await title.click()
  await field.fill('PRIVATE-B')
  await field.press('Escape')
  await p.getByLabel('展开批注').click()
  await p.evaluate(() => (window.fail = true))
  await submit.click()
  await p.getByLabel('修改需求', { exact: true }).waitFor()
  assert.equal(await field.inputValue(), 'PRIVATE-B')
  assert.equal(await p.locator('.notes li').count(), 1)
  await p.evaluate(() => (window.fail = false))
  await submit.click()
  await p.waitForFunction(() => window.result?.includes('2. PRIVATE-B'))
  assert.match(await p.evaluate(() => window.result), /1\. PRIVATE-A/)
  await field.waitFor({ state: 'detached' })
  await pin.waitFor({ state: 'detached' })
  assert.doesNotMatch(
    await title.evaluate(() => JSON.stringify(received) + document.documentElement.outerHTML),
    /PRIVATE-/,
  )
  await p.setViewportSize({ width: 365, height: 730 })
  await p.emulateMedia({ colorScheme: 'dark' })
  await title.click({ position: { x: 5, y: 5 } })
  await field.fill('PRIVATE-C')
  await field.press('Meta+Enter')
  assert.equal(await p.getByLabel('展开批注').textContent(), '1')
  await pin.waitFor()
  await p.getByText('切换').click()
  await pin.waitFor({ state: 'detached' })
  await content.locator('a').click()
  await p.waitForFunction(() => window.current.endsWith('/second'))
  await p.getByText('切换').click()
  await p.getByLabel('展开批注').click()
  await p.locator('.annotation-locate').click()
  await ready()
  await pin.waitFor()
  await p.getByLabel('删除批注').click()
  await pin.waitFor({ state: 'detached' })
  await title.click({ position: { x: 5, y: 5 } })
  await field.fill('PRIVATE-STALE')
  await title.evaluate((el) => el.replaceWith(el.cloneNode(true)))
  await p.locator('.comment .relocate').waitFor()
  assert.ok(await submit.isDisabled())
  await p.locator('.comment .relocate').click()
  await title.click({ position: { x: 5, y: 5 } })
  await p.locator('.comment .relocate').waitFor({ state: 'detached' })
  await submit.click()
  await field.waitFor({ state: 'detached' })
  await p.goto(url + '?copy')
  await ready()
  await title.click({ position: { x: 5, y: 5 } })
  await field.fill('PRIVATE-D')
  await submit.click()
  await p.waitForFunction(() => window.result?.includes('1. PRIVATE-D'))
  await p.getByText('已复制 1 条批注。').waitFor()
  assert.deepEqual(errors, [])
  console.log('Edge annotator OK')
} finally {
  await browser?.close()
  child.close()
  parent.close()
}
