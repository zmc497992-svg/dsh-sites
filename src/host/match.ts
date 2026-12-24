import { readdir, lstat, readFile, realpath } from 'node:fs/promises'
import { join, relative, basename, dirname, isAbsolute } from 'node:path'
import { localAddress } from './local.ts'

export async function matchSource(base: string, address: string) {
  const url = localAddress(address)
  if (url.search || url.hash || !/(\/|\.html?)$/i.test(url.pathname)) return
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(2400),
    headers: { Accept: 'text/html' },
  }).catch(() => null)
  if (!response?.ok || !response.body || !response.headers.get('content-type')?.includes('text/html')) {
    await response?.body?.cancel()
    return
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 2 * 1024 * 1024) return
    chunks.push(chunk)
  }
  if (!size) return
  const html = Buffer.concat(chunks),
    filename = url.pathname.endsWith('/') ? 'index.html' : decodeURIComponent(basename(url.pathname))
  const queue = [base],
    matches: string[] = []
  for (let i = 0; i < queue.length; i++) {
    if (i >= 450) return
    const dir = queue[i]
    if ((await realpath(dir).catch(() => null)) !== dir) continue
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const item of entries) {
      if (
        item.name.startsWith('.') ||
        item.isSymbolicLink() ||
        ['node_modules', 'vendor', 'coverage', '__pycache__'].includes(item.name)
      )
        continue
      const file = join(dir, item.name)
      if (item.isDirectory() && relative(base, dir).split(/[\\/]/).length < 5) {
        queue.push(file)
        continue
      }
      if (!item.isFile() || item.name !== filename) continue
      const meta = await lstat(file).catch(() => null)
      if (!meta?.isFile() || meta.size !== size || meta.nlink !== 1) continue
      if ((await readFile(file).catch(() => null))?.equals(html)) matches.push(file)
      if (matches.length > 1) return
    }
  }
  if (matches.length !== 1) return
  const path = relative(base, filename === 'index.html' ? dirname(matches[0]) : matches[0]) || '.'
  if (!isAbsolute(path) && !path.startsWith('..')) return path
}
