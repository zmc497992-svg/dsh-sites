import {
  mkdir,
  realpath,
  readFile,
  writeFile,
  rename,
  stat,
  readdir,
  lstat,
  unlink,
  copyFile,
  constants,
} from 'node:fs/promises'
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
async function fileIdentity(file: string) {
  const meta = await lstat(file, { bigint: true })
  if (!meta.isFile() || meta.nlink !== 1n || (await realpath(file)) !== file)
    throw Error('只能删除工作区内的普通网页文件')
  return keyOf(
    `${file}:${meta.dev}:${meta.ino}:${meta.birthtimeNs}:${meta.ctimeNs}:${meta.mtimeNs}:${meta.size}`,
  )
}
function pagePath(base: string, value: unknown) {
  if (
    typeof value !== 'string' ||
    value
      .split('/')
      .some((part) => !part || part.startsWith('.') || /[\\:\0]/.test(part) || skippedDirs.has(part))
  )
    throw Error('只能删除工作区内的网页文件')
  if (!/\.html?$/i.test(value)) throw Error('只能删除 HTML 网页文件')
  const file = resolve(base, value)
  inside(base, file)
  return file
}
async function workspacePages(base: string) {
  const pages: string[] = []
  const identities: Record<string, string> = {}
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
        if (depth < 4 && !skippedDirs.has(item.name))
          queue.push({ dir: join(dir, item.name), depth: depth + 1 })
        continue
      }
      if (!item.isFile() || !/\.html?$/i.test(item.name)) continue
      const rel = relative(base, join(dir, item.name)).replaceAll('\\', '/')
      if (rel && !rel.startsWith('..')) {
        pages.push(rel)
        const token = await fileIdentity(join(dir, item.name)).catch(() => null)
        if (token) identities[rel] = token
      }
      if (pages.length >= 30) break
    }
  }
  pages.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
  return { pages, identities }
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
export async function handle(
  workspace: string,
  session: string,
  action: string,
  payload: any = {},
): Promise<any> {
  if (!workspace || !isAbsolute(workspace) || !session) throw Error('请先打开带有本地工作区的会话')
  const base = await realpath(workspace),
    key = JSON.stringify([base, session]),
    recentKey = 'recent:' + base,
    trashKey = 'trash:' + base,
    trashDir = join(storage, 'trash', keyOf(base))
  const run = async () => {
    const current = active.get(key)
    const info = async (s: any) => {
      const recent = await read(recentKey, [])
      const consent = consents.get(key)
      if (!s) return { recent, consent }
      return {
        recent,
        path: s.path,
        annotationKey: s.root ? keyOf(JSON.stringify([base, session, s.target])) : undefined,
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
    if (action === 'list') return { ...(await workspacePages(base)), trash: await read(trashKey, []) }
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
      const target = pagePath(base, payload.path)
      const verify = async () => {
        if ((await fileIdentity(target)) !== payload.identity) throw Error('网页已变化，请刷新列表后重新确认')
        for (const site of active.values()) {
          if (site.root && (!relative(join(site.root, site.filename), target) || site.preview.served(target)))
            throw Error('该网页正在预览，请先关闭相关会话中的预览')
        }
      }
      await verify()
      const recent: string[] = await read(recentKey, [])
      const trash = await read(trashKey, [])
      const item = { id: randomUUID(), path: payload.path, time: Date.now() }
      const backup = join(trashDir, item.id)
      await mkdir(trashDir, { recursive: true, mode: 0o700 })
      await copyFile(target, backup, constants.COPYFILE_EXCL)
      try {
        await save(trashKey, [item, ...trash])
        await verify()
        await unlink(target)
      } catch (error) {
        await save(trashKey, trash)
        await unlink(backup)
        throw error
      }
      const next = recent.filter(
        (p) => relative(resolve(base, p), target) && relative(resolve(base, p, 'index.html'), target),
      )
      if (next.length !== recent.length) await save(recentKey, next)
      return info(current)
    }
    if (action === 'restoreFile') {
      const trash = await read(trashKey, [])
      const item = trash.find((entry) => entry.id === payload.id)
      if (!item || !/^[a-f0-9-]{36}$/.test(item.id)) throw Error('未找到该回收记录')
      const target = pagePath(base, item.path)
      if ((await realpath(dirname(target))) !== dirname(target)) throw Error('原目录已变化，无法恢复')
      const backup = join(trashDir, item.id)
      await fileIdentity(backup)
      try {
        await copyFile(backup, target, constants.COPYFILE_EXCL)
      } catch (error) {
        if (error.code === 'EEXIST') throw Error('同名文件已存在，未覆盖，请先重命名后再恢复')
        throw error
      }
      await save(
        trashKey,
        trash.filter((entry) => entry.id !== item.id),
      )
      await unlink(backup)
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
        target = resolve(base, await importArchive(base, target))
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
      if (
        !staticOnly &&
        payload.trustedVite !== true &&
        detectProject(root, filename, false).kind === 'vite'
      ) {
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
  // Previews are per session, but deletion and history must serialize across the workspace.
  const task = (locks.get(base) || Promise.resolve()).then(run, run)
  locks.set(base, task)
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
    if (locks.get(base) === task) locks.delete(base)
  }
}
export async function shutdown() {
  await Promise.allSettled([...locks.values()])
  await Promise.allSettled([...active.values()].map((s) => s.preview.close()))
  active.clear()
  consents.clear()
}
