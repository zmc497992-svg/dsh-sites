import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const root = await mkdtemp(join(tmpdir(), 'sites-card-'))
process.env.USERPROFILE = root
process.env.HOME = root
const { handle, shutdown } = await import('../src/host/service.ts')
await handle(root, 'test', 'create', { path: 'demo', defer: true })
await writeFile(join(root, 'demo/index.html'), '<title>颅脉明鉴 · 智能辅助诊断</title><h1>卡片测试</h1>')
const { outputFiles } = await build({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client';import plugin from './src/client/index.tsx';
const slots={},id='test';let def;const root=createRoot(document.querySelector('main'))
plugin.apply({effect:f=>f(),uiConversation:{events:{register:d=>def=d}},slots:{inject:(n,f)=>f(),register:(o,view)=>{slots[o.name]={view,props:o.inject(id)}}},sessions:{binding:()=>null},sidebarRightTabs:{register(){}},sidebarRight:{mounted:{getSnapshot:()=>id},registerCloseHandler(){},openTab(){const {view:Panel,props}=slots['sidebar.right.pane.tab'];root.render(<Panel {...props}/>)}}})
let state=def.start(null,{event:{data:{turn:1}}});for(const [i,name,path,isError] of [[1,'sites_create','demo',false],[2,'write','demo/index.html',false],[3,'edit','failed.html',true]]){
state=def.update({state},{event:{type:'tool/call',data:{callId:i,name,arguments:JSON.stringify({path,file_path:path})}}});state=def.update({state},{event:{type:'tool/result',data:{message:{isError,source:{callId:i}}}}})}
const {view:Cards,props}=slots['conversation.chat.turnTail'];const data=def.buildLocationData({state},'turn');const show=(value,empty=false)=>root.render(<Cards {...props} turn={{turn:1,data:{get:key=>empty?null:key===data.key?value:null}}}/>);show(data.value);window.emptyCard=()=>show(undefined,true)
let probe=def.start(null,{event:{data:{turn:2}}});const cmd="Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8080/' -TimeoutSec 5";probe=def.update({state:probe},{event:{type:'tool/call',data:{callId:'p1',name:'pwsh',arguments:JSON.stringify({command:cmd})}}});probe=def.update({state:probe},{event:{type:'tool/result',data:{message:{isError:false,source:{callId:'p1'},content:[{type:'text',text:'HTTP 200 title=颅脉明鉴 · 影像教学工作台\\r\\n\\r\\nFullName : x'}]}}}});const probeData=def.buildLocationData({state:probe},'turn');window.showProbe=()=>root.render(<Cards {...props} turn={{turn:2,data:{get:key=>key===probeData.key?probeData.value:null}}}/>)`,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  jsx: 'automatic',
  loader: { '.css': 'text' },
  bundle: true,
  write: false,
})
let lastOpen
const server = createServer(async (req, res) => {
  if (req.method === 'POST') {
    let body = ''
    for await (const chunk of req) body += chunk
    const { sessionId, action, payload } = JSON.parse(body)
    if (action === 'open') lastOpen = payload
    res.end(JSON.stringify({ result: await handle(root, sessionId, action, payload) }))
    return
  }
  res.end(
    req.url === '/test.js'
      ? outputFiles[0].contents
      : '<!doctype html><meta charset=utf-8><main style="height:92vh"></main><script src="/test.js"></script>',
  )
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ channel: 'msedge' })
  const p = await browser.newPage({ viewport: { width: 660, height: 580 } })
  p.setDefaultTimeout(4500)
  p.on('pageerror', (e) => console.error(e.message))
  await p.goto('http://127.0.0.1:' + server.address().port)
  const card = p.getByRole('button', { name: /颅脉明鉴/ })
  await card.waitFor()
  assert.equal(await p.locator('.ds-web-card').count(), 1)
  assert.equal((await handle(root, 'test', 'status')).url, undefined)
  await card.screenshot({ path: '.sandbox/card.png' })
  for (const [theme, bg, fg] of [
    ['dark', '#1c263b', '#e5eefc'],
    ['light', '#f7fafc', '#182231'],
  ]) {
    await p.evaluate(
      ([scheme, background, color]) => {
        document.body.style.cssText = `color-scheme:${scheme};--dsw-specific-bubble:${background};--dsw-alias-label-primary:${color};background:linear-gradient(110deg,${background},#788e9e)`
      },
      [theme, bg, fg],
    )
    const tint = await card.evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.match(tint, /0\.45/)
    await card.screenshot({ path: `.sandbox/card-${theme}.png` })
  }
  await card.click()
  await p.frameLocator('iframe').getByText('卡片测试').waitFor()
  await p.evaluate(() => window.emptyCard())
  await p.getByRole('button', { name: /颅脉明鉴/ }).waitFor()
  assert.equal(await p.locator('.ds-web-card').count(), 1)
  console.log('Card title, failed write, active fallback, no pre-open and click OK')

  await p.evaluate(() => window.showProbe())
  const probeCard = p.getByRole('button', { name: /颅脉明鉴 · 影像教学工作台/ })
  await probeCard.waitFor()
  assert.equal(await p.locator('.ds-web-card').count(), 1)
  assert.equal(await probeCard.locator('strong').innerText(), '颅脉明鉴 · 影像教学工作台')
  await probeCard.click()
  for (let i = 0; i < 50 && !lastOpen; i++) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(lastOpen?.live, true)
  assert.equal(lastOpen?.path, 'http://127.0.0.1:8080/')
  console.log('Probe card title and live preview OK')
} finally {
  await browser?.close()
  server.close()
  await shutdown()
  await rm(root, { recursive: true, force: true })
}
