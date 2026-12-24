import { mkdir, realpath, readFile, writeFile, rename, stat, readdir, lstat, unlink } from 'node:fs/promises'
import { resolve, relative, isAbsolute, basename, join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { startPreview } from './preview.ts'
import { bridge } from '../preview/bridge.ts'
import { detectProject } from './projects.ts'
import { localAddress, remoteAddress } from './local.ts'
import { matchSource } from './match.ts'
import { importArchive } from './archive.ts'
const active = new Map<string, any>(),
  locks = new Map<string, Promise<any>>(),
  consents = new Map<string, string>()
const storage = join(homedir(), '.dsh-sites')
const skippedDirs = new Set(['node_modules', 'dist', 'build', 'vendor', 'coverage', '__pycache__'])
async function workspacePages(base: string) {
  const pages: string[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: base, depth: 0 }]
  const seen = new Set<string>()
  let visited = 0
  while (queue.length && pages.length < 30 && visited < 200) {
    const { dir, depth } = queue.shift()!
    if (seen.has(dir)) continue
    seen.add(dir)
    visited++
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const item of entries) {
      if (item.name.startsWith('.') || item.isSymbolicLink()) continue
      if (item.isDirectory()) {
        if (depth < 4 && !skippedDirs.has(item.name)) queue.push({ dir: join(dir, item.name), depth: depth + 1 })
        continue
      }
      if (!item.isFile() || !/\.html?$/i.test(item.name)) continue
      const rel = relative(base, join(dir, item.name)).replaceAll('\\', '/')
      if (rel && !rel.startsWith('..')) pages.push(rel)
      if (pages.length >= 30) break
    }
  }
  return pages.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
}
function inside(base: string, target: string) {
  const rel = relative(base, target)
  if (rel.startsWith('..') || isAbsolute(rel)) throw Error('请选择当前工作区内的项目')
}
const keyOf = (s: string) => createHash('sha256').update(s).digest('hex')
async function read(key: string, fallback: any) {
  try {
    return JSON.parse(await readFile(join(storage, keyOf(key) + '.json'), 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
}
async function save(key: string, value: any) {
  await mkdir(storage, { recursive: true, mode: 0o700 })
  const file = join(storage, keyOf(key) + '.json'),
    tmp = file + randomUUID()
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  await rename(tmp, file)
}
const starter = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>我的网站</title><style>body{font:18px/1.7 system-ui;color:#162f49;background:#f8fafc;margin:0}main{max-width:840px;margin:auto;padding:18vh 8vw}small{color:#2363b4;letter-spacing:.18em}h1{font-size:clamp(36px,6vw,70px);line-height:1.2;letter-spacing:-.04em}p{color:#53677d;max-width:32em}</style></head><body><main><small>01 / HOME</small><h1>我的第一张网页</h1><p>在对话里描述你想要的网站，或继续修改这个页面。</p></main></body></html>`
export async function handle(workspace: string, session: string, action: string, payload: any = {}): Promise<any> {
  if (!workspace || !isAbsolute(workspace) || !session) throw Error('请先打开带有本地工作区的会话')
  const base = await realpath(workspace),
    key = JSON.stringify([base, session]),
    recentKey = 'recent:' + base
  const run = async () => {
    const current = active.get(key)
    const info = async (s: any) => {
      const recent = await read(recentKey, [])
      const consent = consents.get(key)
      if (!s) return { recent, consent }
      return {
        recent,
        path: s.path,
        name: s.name || basename(s.root),
        linked: s.linked,
        staticOnly: !!s.staticOnly,
        standalone: !!s.standalone,
        url: s.preview.url,
        kind: s.preview.kind,
        revision: s.rev,
        consent,
      }
    }
    if (current && current.version !== current.preview.version()) {
      current.version = current.preview.version()
      current.rev = randomUUID()
    }
    if (action === 'status') return info(current)
    if (action === 'list') return { pages: await workspacePages(base) }
    if (action === 'forget') {
      if (payload.all === true) {
        await save(recentKey, [])
      } else {
        const path = typeof payload.path === 'string' ? payload.path : ''
        if (!path.trim()) throw Error('请选择要移除的最近记录')
        await save(
          recentKey,
          (await read(recentKey, [])).filter((p: string) => p !== path),
        )
      }
      return info(current)
    }
    if (action === 'removeFile') {
      const value = payload.path
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        value.includes('\0') ||
        /^[\\/]|^[a-zA-Z]:/.test(value.trim()) ||
        value.trim().split(/[\\/]/).includes('..')
      )
        throw Error('只能删除工作区内的网页文件')
      const rel = value.trim().replaceAll('\\', '/')
      if (!/\.html?$/i.test(rel)) throw Error('只能删除 HTML 网页文件')
      const target = resolve(base, rel)
      inside(base, target)
      let real: string
      try {
        real = await realpath(target)
      } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw Error('找不到这个网页文件')
        throw e
      }
      inside(base, real)
      const meta = await lstat(target)
      if (meta.isSymbolicLink() || !meta.isFile() || real !== target)
        throw Error('只能删除工作区内的普通网页文件')
      if (current && (target === current.target || (current.root && target === join(current.root, current.filename))))
        throw Error('请先关闭当前预览后再删除')
      await unlink(target)
      const normalized = relative(base, target).replaceAll('\\', '/')
      const dir = normalized.replace(/\/?index\.html?$/i, '')
      const recent = await read(recentKey, [])
      const next = recent.filter((p: string) => p !== normalized && p !== dir)
      if (next.length !== recent.length) await save(recentKey, next)
      return info(current)
    }
    if (action === 'close') {
      active.delete(key)
      consents.delete(key)
      await current?.preview.close()
      return info(null)
    }
    if (action === 'title') {
      const value = payload.path
      if (typeof value !== 'string' || !value || /^[\\/]{2}|^https?:|\.zip$|\0/i.test(value)) return null
      let target = resolve(base, value)
      inside(base, target)
      try {
        if ((await stat(target)).isDirectory())
          target = join(
            target,
            (await stat(join(target, 'index.html')).catch(() => null)) ? 'index.html' : 'web/index.html',
          )
        inside(base, target)
        if (!/\.html?$/i.test(target) || (await realpath(target)) !== target) return null
        const meta = await stat(target)
        if (!meta.isFile() || meta.nlink !== 1 || meta.size > 2097152) return null
        const title = (await readFile(target, 'utf8')).match(/<title\b[^>]*>([^<]{1,160})<\/title>/i)?.[1]
        return title?.replace(/\s+/g, ' ').trim() || null
      } catch {
        return null
      }
    }
    let linked: string | undefined
    if (action === 'importZip') {
      payload = {
        path: await importArchive(base, payload.bytes),
        staticOnly: true,
      }
      action = 'open'
    }
    if (action === 'bind') {
      if (!current || current.rev !== payload.revision || current.preview.kind !== 'local')
        throw Error('页面已变化，请重新选择源码')
      linked = current.path
      action = 'open'
      payload = { path: payload.path, staticOnly: !payload.vite, trustedVite: !!payload.vite }
    }
    if (action === 'create' || action === 'open') {
      if (typeof payload.path !== 'string' || !payload.path.trim() || payload.path.includes('\0'))
        throw Error('请输入工作区内的 HTML 文件或目录')
      const raw = payload.path.trim()
      if (action === 'open' && /^[a-zA-Z][a-zA-Z\d+.-]+:/.test(raw)) {
        const scheme = raw.slice(0, raw.indexOf(':')).toLowerCase()
        if (scheme !== 'http' && scheme !== 'https') throw Error('仅支持 http:// 或 https:// 网页链接')
        if (linked) throw Error('请输入本地源码目录，不要输入网址')
        const parsed = remoteAddress(raw)
        const localHost = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname)
        const url = localHost ? localAddress(raw) : parsed
        if (payload.defer) return { path: raw }
        const attach = async (kind: 'local' | 'remote') => {
          const next = {
            name: url.host,
            path: kind === 'remote' ? url.href : url.origin + url.pathname,
            preview: {
              url: url.href,
              kind,
              version: () => 0,
              close: async () => {},
            },
            version: 0,
            rev: randomUUID(),
          }
          consents.delete(key)
          active.set(key, next)
          await current?.preview.close()
          return info(next)
        }
        if (!localHost) return attach('remote')
        const match =
          payload.previewOnly || payload.live
            ? undefined
            : await matchSource(base, url.href).catch(() => undefined)
        if (!match) return attach('local')
        linked = url.origin + url.pathname
        payload = { path: match, staticOnly: true }
      }
      if (/^[\\/]{2}|:.*:/.test(payload.path) || payload.path.split(/[\\/]/).includes('..'))
        throw Error('请选择工作区内的路径')
      const path = resolve(base, payload.path)
      inside(base, path)
      if (action === 'create') {
        inside(base, await realpath(dirname(path)))
        await mkdir(path)
        await writeFile(join(path, 'index.html'), starter, { flag: 'wx' })
      }
      let target = await realpath(path).catch((e) => {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR')
          throw Error('找不到这个文件或文件夹，请核对当前工作区和路径，或拖入 ZIP。')
        throw e
      })
      inside(base, target)
      if (
        (await stat(target)).isDirectory() &&
        !(await stat(join(target, 'index.html')).catch(() => null)) &&
        (await stat(join(target, 'web', 'index.html')).catch(() => null))?.isFile()
      )
        target = await realpath(join(target, 'web'))
      inside(base, target)
      let file = (await stat(target)).isFile()
      if (file && /\.zip$/i.test(target)) {
        if (payload.defer) return { path: payload.path }
        target = resolve(base, await importArchive(base, await readFile(target)))
        inside(base, target)
        payload.staticOnly = true
        file = (await stat(target)).isFile()
      }
      if (file && !/\.html?$/i.test(target)) throw Error('请选择 HTML、ZIP 或网站项目目录')
      if (!file && !(await stat(join(target, 'index.html')).catch(() => null))?.isFile())
        throw Error('目录中没有 index.html 或 web/index.html，请选择网站文件夹或具体的 HTML 文件。')
      if (payload.defer) return { path: payload.path }
      const root = file ? dirname(target) : target,
        filename = file ? basename(target) : 'index.html'
      inside(base, root)
      const staticOnly = !!payload.staticOnly || file
      if (current?.target === target && current.staticOnly === staticOnly) {
        if (linked) current.linked = linked
        return info(current)
      }
      if (!staticOnly && payload.trustedVite !== true && detectProject(root, filename, false).kind === 'vite') {
        active.delete(key)
        consents.set(key, payload.path)
        await current?.preview.close()
        return info(null)
      }
      const preview = await startPreview(root, filename, staticOnly, bridge)
      consents.delete(key)
      const next = {
        root,
        target,
        filename,
        staticOnly,
        linked,
        name: file ? filename : undefined,
        standalone: file,
        path: relative(base, target).replaceAll('\\', '/') || '.',
        preview,
        rev: randomUUID(),
        version: 0,
      }
      active.set(key, next)
      await current?.preview.close()
      await save(recentKey, [...new Set([next.path, ...(await read(recentKey, []))])].slice(0, 6))
      return info(next)
    }
    if (!current || payload.revision !== current.rev) throw Error('草稿已变化，请刷新后重新选择')
    throw Error('当前操作不可用')
  }
  const task = (locks.get(key) || Promise.resolve()).then(run, run)
  locks.set(key, task)
  try {
    return await task
  } catch (e) {
    const errors = {
      ENOENT: '找不到站点文件，请检查路径后重试。',
      ENOTDIR: '所选路径不是文件夹，请直接选择 HTML 文件。',
      EACCES: '没有权限访问该文件夹，请选择可读写的工作区。',
      EPERM: '文件被占用或无权访问，请关闭占用它的程序后重试。',
      EEXIST: '文件夹已存在，请点击「打开项目」或换一个名称。',
      EINVAL: '路径格式不正确，请使用工作区内的相对路径。',
      ERR_INVALID_URL: '网址格式不正确，例如 https://example.com/ 或 http://127.0.0.1:8080/',
    }
    if (Object.hasOwn(errors, e.code)) throw Error(errors[e.code])
    throw e
  } finally {
    if (locks.get(key) === task) locks.delete(key)
  }
}
export async function shutdown() {
  await Promise.allSettled([...locks.values()])
  await Promise.allSettled([...active.values()].map((s) => s.preview.close()))
  active.clear()
  consents.clear()
}
