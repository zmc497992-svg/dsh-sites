import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { watch } from 'node:fs'
import { readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { detectProject, localVite, projectFile } from './projects.ts'

const types = new Map(
  Object.entries({
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css',
    js: 'text/javascript',
    mjs: 'text/javascript',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    avif: 'image/avif',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    json: 'application/json',
    map: 'application/json',
    txt: 'text/plain; charset=utf-8',
    xml: 'application/xml',
    csv: 'text/csv; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    pdf: 'application/pdf',
    ogg: 'audio/ogg',
    wasm: 'application/wasm',
    webmanifest: 'application/manifest+json',
  }),
)

export async function startPreview(
  root: string,
  filename = 'index.html',
  staticOnly = false,
  bridge?: string,
) {
  const project = detectProject(root, filename, staticOnly)
  root = project.root
  const vite = project.kind === 'vite' ? await localVite(root) : null
  const script = bridge ? `<script>${bridge.replace(/<\/script/gi, '<\\/script')}</script>` : ''
  const key = (file: string) => (process.platform === 'win32' ? file.toLowerCase() : file)
  const requested = new Set([key(project.entry)])
  let publicDir = path.join(root, 'public')
  let dependencies = new Set<string>()
  let graphReady = false
  function relevant(name: string) {
    const file = path.resolve(root, name)
    if (requested.has(key(file))) return true
    if (!vite || /(^|[\\/])node_modules([\\/]|$)/i.test(name)) return false
    if (dependencies.has(key(file)) || (publicDir && key(file).startsWith(key(publicDir) + path.sep)))
      return true
    if (
      /^(?:\.env(?:\..+)?|package(?:-lock)?\.json|[jt]sconfig.*\.json|(?:vite|postcss|tailwind)\.config\.[cm]?[jt]s)$/i.test(
        name,
      )
    )
      return true
    // Before the first successful build or after an error, imports may still be unresolved.
    return (
      !graphReady &&
      !/(^|[\\/])(dist|build|\.[^\\/]+|sites-build-[^\\/]+)([\\/]|$)/.test(name) &&
      /\.(html?|[cm]?[jt]sx?|vue|svelte|json|s?css|sass|less|styl|svg|png|jpe?g|webp)$/i.test(name)
    )
  }
  let assets = new Map<string, string | Uint8Array>()
  let closed = false
  let version = 0
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const eventClients = new Set<ServerResponse>()
  const publish = () => {
    const message = `event: version\ndata: ${version}\n\n`
    for (const client of eventClients) client.write(message)
  }
  const check = () => {
    if (closed || path.relative(root, realpathSync.native(root))) throw Error('预览已关闭或项目路径已变化')
  }
  async function render() {
    check()
    const inputs = new Set<string>()
    const track = (id: string) => {
      if (path.isAbsolute(id)) inputs.add(key(path.normalize(id.split('?')[0])))
    }
    const output = await vite.build({
      root,
      base: '/',
      logLevel: 'silent',
      build: { write: false, watch: null, minify: false, sourcemap: false },
      plugins: [
        {
          name: 'dsh-preview',
          enforce: 'pre',
          configResolved(config) {
            publicDir = config.publicDir && path.resolve(config.publicDir)
            config.configFileDependencies?.forEach(track)
          },
          generateBundle() {
            for (const id of this.getModuleIds()) track(id)
            for (const id of this.getWatchFiles()) track(id)
          },
        },
      ],
    })
    const next = new Map<string, string | Uint8Array>()
    for (const result of [output].flat())
      for (const item of result.output)
        next.set(item.fileName, item.type === 'chunk' ? item.code : item.source)
    if (!next.has('index.html')) throw Error('Vite 构建缺少 index.html')
    assets = next
    dependencies = inputs
    graphReady = true
  }
  const servedPages = new Set<string>()
  let pending: Promise<void> | undefined
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "worker-src 'none'; object-src 'none'")
    if (
      req.headers.host !== `127.0.0.1:${req.socket.localPort}` ||
      !['GET', 'HEAD'].includes(req.method ?? '') ||
      req.headers['service-worker']
    ) {
      res.writeHead(403).end()
      return
    }
    try {
      check()
      if ((req.url ?? '').split('?')[0] === '/__dsh_sites_events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          'Access-Control-Allow-Origin': '*',
        })
        res.write(`event: version\ndata: ${version}\n\n`)
        eventClients.add(res)
        res.once('close', () => eventClients.delete(res))
        return
      }
      let name = decodeURIComponent((req.url ?? '').split('?')[0].slice(1))
      if (name.endsWith('/') || !name) name += 'index.html'
      if (
        name
          .split('/')
          .some(
            (p) =>
              !p ||
              /^\.|[\\:\0]|[ .]$|^(node_modules|package(-lock)?\.json|vite\.config\..*|tsconfig.*\.json)$/i.test(
                p,
              ),
          )
      )
        throw Error()
      if (vite && !path.extname(name)) name = 'index.html'
      const mime = types.get(path.extname(name).slice(1).toLowerCase())
      if (!mime) throw Error()
      const html = mime.startsWith('text/html')
      if (vite && html) {
        try {
          await (pending ??= render().finally(() => {
            pending = undefined
          }))
        } catch (e) {
          graphReady = false
          res
            .writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end(`Vite 构建失败，请修正后刷新\n${e.message}`)
          return
        }
      }
      let content = assets.get(name)
      if (content === undefined) {
        if (vite && !publicDir) throw Error()
        const target = path.resolve(vite ? publicDir : root, name)
        // Track valid requests even on 404, without granting served-page protection.
        if (!vite) requested.add(key(target))
        const file = projectFile(root, target)
        content = html ? readFileSync(file, 'utf8') : readFileSync(file)
      }
      if (html) servedPages.add(path.resolve(root, name))
      if (html && script) {
        const page = typeof content === 'string' ? content : Buffer.from(content).toString('utf8')
        const head = /<head(?:\s[^>]*)?>/i.exec(page)
        const pos = head
          ? head.index + head[0].length
          : page.match(/^\s*(?:<!doctype[^>]*>\s*)?(?:<html\b[^>]*>\s*)?/i)?.[0].length || 0
        content = page.slice(0, pos) + script + page.slice(pos)
      }
      res.writeHead(200, { 'Content-Type': mime }).end(content)
    } catch {
      res.writeHead(404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('无法启动预览')
  heartbeat = setInterval(() => {
    for (const client of eventClients) client.write(': ping\n\n')
  }, 25000)
  heartbeat.unref()
  let refresh: ReturnType<typeof setTimeout> | undefined
  const watcher = watch(root, { recursive: true }, (_, name) => {
    if (closed || !name || !relevant(name)) return
    // Invalidate stale revisions immediately; coalesce only the SSE notification.
    version++
    clearTimeout(refresh)
    refresh = setTimeout(publish, 120)
  })
  watcher.on('error', () => watcher.close())
  return {
    version: () => version,
    served: (file: string) => [...servedPages].some((page) => !path.relative(page, file)),
    url: `http://127.0.0.1:${address.port}/${filename === 'index.html' ? '' : encodeURIComponent(filename)}`,
    kind: project.kind,
    async close() {
      if (closed) return
      closed = true
      if (heartbeat) clearInterval(heartbeat)
      clearTimeout(refresh)
      watcher.close()
      for (const client of eventClients) client.end()
      eventClients.clear()
      const done = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await done
      await pending?.catch(() => {})
      assets.clear()
    },
  }
}
