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
import {panelActions} from './src/client/session.ts';import Panel from './src/client/SitesPanel.tsx';
const slots={},id='test';let def;const root=createRoot(document.querySelector('main'))
window.recovery=()=>{
  window.checks=0
  const actions=panelActions({sidebarRight:{mounted:{getSnapshot:()=>id}}},'old',async(target,action)=>{
    if(target==='old') throw Error('找不到该对话')
    if(action==='status') window.checks++
    return {recent:[],pages:[],identities:{},trash:[]}
  })
  root.render(<Panel session="old" {...actions}/>)
}
plugin.apply({effect:f=>f(),uiConversation:{events:{register:d=>def=d}},slots:{inject:(n,f)=>f(),register:(o,view)=>{slots[o.name]={view,props:o.inject(id)}}},sessions:{binding:()=>null},sidebarRightTabs:{register(){}},sidebarRight:{mounted:{getSnapshot:()=>id},registerCloseHandler(){},openTab(){const {view:Panel,props}=slots['sidebar.right.pane.tab'];root.render(<Panel {...props}/>)}}})
let state=def.start(null,{event:{data:{turn:1}}});for(const [i,name,path,isError] of [[1,'sites_create','demo',false],[2,'write','demo/index.html',false],[3,'edit','failed.html',true]]){
state=def.update({state},{event:{type:'tool/call',data:{callId:i,name,arguments:JSON.stringify({path,file_path:path})}}});state=def.update({state},{event:{type:'tool/result',data:{message:{isError,source:{callId:i}}}}})}
const {view:Cards,props}=slots['conversation.chat.turnTail'];const data=def.buildLocationData({state},'turn');const show=(value,empty=false)=>root.render(<Cards {...props} turn={{turn:1,data:{get:key=>empty?null:key===data.key?value:null}}}/>);show(data.value);window.emptyCard=()=>root.render(<div id="empty-turns">{[1,2,3,4,5].map(i=><Cards key={i} {...props} turn={{turn:i,data:new Map()}}/>)}</div>)
const url = location.origin + '/preview/'
let callId = 10
function run(state, name, args, text, extra = {}) {
  callId++
  state = def.update({state}, {event:{type:'tool/call',data:{callId,name,arguments:JSON.stringify(args)}}})
  const message = {isError:false,source:{callId},content:[{type:'text',text}],...extra}
  return def.update({state}, {event:{type:'tool/result',data:{message}}})
}
let probe = def.start(null,{event:{data:{turn:2}}})
const job = {job_id:'pwsh-123'}
const ready = '本地完整预览已启动：' + url
probe = run(probe, 'shell', {command:'ls foo.html'}, 'foo.html')
probe = run(probe, 'pwsh', {command:'node server.mjs 8080'}, 'started background job pwsh-123')
probe = run(probe, 'job_output', {job_id:'pwsh-1234'}, ready)
probe = run(probe, 'job_output', job, ready, {isError:true})
probe = run(probe, 'job_output', job, ready, {value:{exitCode:1}})
probe = run(probe, 'job_output', job, 'Docs: ' + url)
if (def.buildLocationData({state:probe}, 'turn')) throw Error('Unconfirmed card')
probe = run(probe, 'job_output', job, ready)
const launched = def.buildLocationData({state:probe}, 'turn')
if (launched?.value.length !== 1 || launched.value[0].path !== url || !launched.value[0].live) throw Error('Missing job card')
const cmd = "Invoke-WebRequest -UseBasicParsing '" + url + "' -TimeoutSec 5"
probe = run(probe, 'pwsh', {command:cmd}, 'HTTP 200 title=颅脉明鉴 · 影像教学工作台\\r\\n\\r\\nFullName : x')
probe = run(probe, 'job_output', job, ready + '\\ntitle=unrelated log')
probe = run(probe, 'bash', {command:'python serve.py'}, 'Listening on ' + url)
const next = run(def.start(null,{event:{data:{turn:3}}}), 'job_output', job, ready)
if (def.buildLocationData({state:next}, 'turn')) throw Error('Job leaked across turns')
const probeData=def.buildLocationData({state:probe},'turn');window.showProbe=()=>root.render(<Cards {...props} turn={{turn:2,data:{get:key=>key===probeData.key?probeData.value:null}}}/>)`,
    loader: 'tsx',
    resolveDir: process.cwd(),
  },
  jsx: 'automatic',
  loader: { '.css': 'text' },
  bundle: true,
  write: false,
})
let previewRequests = 0
const server = createServer(async (req, res) => {
  if (req.url === '/preview/') {
    previewRequests++
    res.end('<title>Live preview</title>')
    return
  }
  if (req.method === 'POST') {
    let body = ''
    for await (const chunk of req) body += chunk
    const { sessionId, action, payload } = JSON.parse(body)
    if (action === 'open' && payload.live) previewRequests++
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
  await p.locator('#empty-turns').waitFor({ state: 'attached' })
  await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  assert.equal(await p.locator('.ds-web-card').count(), 0)
  console.log('Card title, failed write, no unrelated history cards, no pre-open and click OK')

  await p.evaluate(() => window.recovery())
  await p.waitForFunction(() => window.checks === 1)
  await p.evaluate(() => window.dispatchEvent(new CustomEvent('sites-refresh', { detail: { id: 'test' } })))
  await p.waitForFunction(() => window.checks === 2)
  await p.evaluate(() => window.showProbe())
  const probeCard = p.getByRole('button', { name: /颅脉明鉴 · 影像教学工作台/ })
  await probeCard.waitFor()
  assert.equal(await p.locator('.ds-web-card').count(), 1)
  assert.equal(await probeCard.locator('strong').innerText(), '颅脉明鉴 · 影像教学工作台')
  assert.equal(previewRequests, 0)
  const [request] = await Promise.all([
    p.waitForRequest((req) => req.method() === 'POST' && req.postDataJSON()?.action === 'open'),
    probeCard.click(),
  ])
  const { payload } = request.postDataJSON()
  assert.equal(payload.live, true)
  assert.equal(payload.path, `http://127.0.0.1:${server.address().port}/preview/`)
  console.log('Background job isolation, retained probe title and click-only live preview OK')
} finally {
  await browser?.close()
  server.close()
  await shutdown()
  await rm(root, { recursive: true, force: true })
}
