import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, posix } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'

const MiB = 1024 * 1024
const damaged = 'ZIP 已损坏或校验失败，请重新打包后导入'
const unsupported = '请使用未加密、未分卷的普通 ZIP，压缩方式选择存储或 Deflate'
class ArchiveError extends Error {}

function check(ok: boolean, message = damaged) {
  if (!ok) throw new ArchiveError(message)
}

function readEntries(zip: Buffer) {
  const u16 = (at: number) => zip.readUInt16LE(at)
  const u32 = (at: number) => zip.readUInt32LE(at)
  // The end record can be followed only by its declared comment.
  let end = zip.length - 22
  const first = Math.max(0, end - 65535)
  while (end >= first && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== zip.length)) end--
  check(end >= first, '无法识别 ZIP，请选择完整的 ZIP 压缩包')
  const count = u16(end + 10)
  const central = u32(end + 16)
  check(u32(end + 4) === 0 && u16(end + 8) === count && count !== 65535, unsupported)
  check(central + u32(end + 12) === end)
  check(count <= 4096, 'ZIP 最多包含 4096 个文件和目录，请精简后重试')

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const names = new Set<string>()
  const files = new Set<string>()
  const entries: {
    name: string
    directory: boolean
    offset: number
    next: number
    data: Buffer
    method: number
    size: number
    crc: number
  }[] = []
  let total = 0
  let p = central
  for (let i = 0; i < count; i++) {
    check(p + 46 <= end && u32(p) === 0x02014b50)
    const flags = u16(p + 8),
      method = u16(p + 10)
    const crc = u32(p + 16),
      packed = u32(p + 20),
      size = u32(p + 24)
    const length = u16(p + 28),
      attrs = u32(p + 38),
      offset = u32(p + 42)
    check(!(flags & ~0x080e) && (method === 0 || method === 8) && u16(p + 34) === 0, unsupported)
    total += size
    check(size <= 64 * MiB && total <= 256 * MiB, '解压大小超限，请精简资源（单文件最多 64 MiB，合计最多 256 MiB）')
    check(method !== 0 || packed === size)
    const raw = zip.subarray(p + 46, p + 46 + length)
    p += 46 + length + u16(p + 30) + u16(p + 32)
    check(p <= end)
    check(length <= 1024, 'ZIP 路径过长，请缩短文件名或减少目录层级')
    let path: string
    try {
      path = decoder.decode(raw)
    } catch {
      throw new ArchiveError('请用 UTF-8 文件名重新打包 ZIP')
    }
    const directory = path.endsWith('/')
    const name = directory ? path.slice(0, -1) : path
    const parts = name.split('/')
    check(
      parts.length <= 32 &&
        parts.every(
          (part) =>
            part.length > 0 &&
            part.length <= 255 &&
            !/[\x00-\x1f<>:"\\|?*]|[. ]$/.test(part) &&
            !/^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(part),
        ),
      'ZIP 包含不安全的路径，请使用相对路径并移除 Windows 保留名称和特殊字符',
    )
    const type = (attrs >>> 16) & 0xf000
    check(
      !(attrs & 0x400) && (!type || type === (directory ? 0x4000 : 0x8000)),
      '请移除 ZIP 中的符号链接和特殊文件后重试',
    )
    check(!directory || size === 0)
    const key = name.normalize('NFC').toUpperCase()
    check(!names.has(key), 'ZIP 包含重复路径，请检查文件名及大小写')
    names.add(key)
    if (!directory) files.add(key)

    // Match the local header and optional streaming descriptor before writing anything.
    check(offset + 30 <= central && u32(offset) === 0x04034b50)
    check(u16(offset + 6) === flags && u16(offset + 8) === method && u16(offset + 26) === length)
    check(raw.equals(zip.subarray(offset + 30, offset + 30 + length)))
    const start = offset + 30 + length + u16(offset + 28)
    let next = start + packed
    check(next <= central)
    const data = zip.subarray(start, next)
    const matches = (at: number) => u32(at) === crc && u32(at + 4) === packed && u32(at + 8) === size
    if (flags & 8) {
      if (u32(next) === 0x08074b50 && !matches(next)) next += 4
      check(next + 12 <= central && matches(next))
      next += 12
    } else check(matches(offset + 14))
    entries.push({ name, directory, offset, next, data, method, size, crc })
  }
  check(p === end)
  let cursor = 0
  for (const entry of entries.sort((a, b) => a.offset - b.offset)) {
    check(entry.offset === cursor)
    cursor = entry.next
  }
  check(cursor === central)
  for (const key of names) {
    for (let i = key.indexOf('/'); i >= 0; i = key.indexOf('/', i + 1)) {
      check(!files.has(key.slice(0, i)), 'ZIP 文件与目录重名，请修改名称后重试')
    }
  }
  return entries
}

function sitePath(entries: ReturnType<typeof readEntries>) {
  const pages = entries.filter(
    (e) => !e.directory && /\.html?$/i.test(e.name) && !/(^|\/)(__MACOSX\/|\._)/i.test(e.name),
  )
  const indexes = pages.filter((e) => posix.basename(e.name) === 'index.html')
  if (!indexes.length && pages.length === 1) return pages[0].name
  check(pages.length > 0, '未找到 HTML 页面，请打包包含 index.html 的网站目录')
  const depth = (name: string) => name.split('/').length
  indexes.sort((a, b) => depth(a.name) - depth(b.name))
  const closest = indexes.filter((e) => depth(e.name) === depth(indexes[0].name))
  const candidates = closest.length > 1 ? closest.filter((e) => /(^|\/)web\/index\.html$/i.test(e.name)) : closest
  check(candidates.length === 1, '检测到多个页面，无法确定入口，请将主页命名为 index.html 并放在 ZIP 根目录')
  return posix.dirname(candidates[0].name)
}

export async function importArchive(base: string, bytes: Buffer): Promise<string> {
  check(Buffer.isBuffer(bytes) && bytes.length > 0, '请选择一个有效的 ZIP 压缩包')
  const entries = readEntries(bytes)
  const target = sitePath(entries)
  let root: string | undefined
  try {
    root = await mkdtemp(join(base, 'site-'))
    for (const { name, directory, method, size, data, crc } of entries) {
      let content: Buffer
      try {
        content =
          method === 0
            ? data
            : inflateRawSync(data, {
                maxOutputLength: Math.max(1, size),
                rejectGarbageAfterEnd: true,
              })
      } catch {
        throw new ArchiveError(damaged)
      }
      check(content.length === size && crc32(content) === crc)
      const path = join(root, name)
      await mkdir(directory ? path : dirname(path), { recursive: true })
      if (!directory) await writeFile(path, content, { flag: 'wx', mode: 0o600 })
    }
    return posix.join(basename(root), target)
  } catch (error) {
    if (root) {
      try {
        await rm(root, { recursive: true, force: true, maxRetries: 3 })
      } catch {
        throw new ArchiveError(`导入失败，请手动清理工作区中的 ${basename(root)} 后重试`)
      }
    }
    if (error instanceof ArchiveError) throw error
    throw new ArchiveError('无法写入工作区，请检查目录权限、路径长度和磁盘空间')
  }
}
