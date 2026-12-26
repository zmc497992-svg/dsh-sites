import { mkdir, mkdtemp, open, rename, rm, statfs, type FileHandle } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { basename, dirname, isAbsolute, join, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'

const MiB = 1024 * 1024
const damaged = 'ZIP 已损坏或校验失败，请重新打包后导入'
const unsupported = '请使用未加密、未分卷的普通 ZIP，压缩方式选择存储或 Deflate'
class ArchiveError extends Error {}

function check(ok: boolean, message = damaged) {
  if (!ok) throw new ArchiveError(message)
}

type ArchiveInput = Buffer | string | ReadableStream<Uint8Array>
type Source = Buffer | FileHandle
type Entry = {
  name: string
  directory: boolean
  offset: number
  next: number
  start: number
  packed: number
  method: number
  size: number
  crc: number
}

async function spool(body: ReadableStream<Uint8Array>, file: FileHandle) {
  const reader = body.getReader()
  let available = 0
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      check(value instanceof Uint8Array)
      size += value.byteLength
      // The ZIP32 parser only accepts 32-bit offsets, not ZIP64 archives.
      check(size <= 0xffffffff, unsupported)
      if (available < value.byteLength) {
        const { bavail, bsize } = await statfs(os.tmpdir())
        available = Math.min(32 * MiB, bavail * bsize - 256 * MiB)
        check(
          bavail * bsize - value.byteLength >= 256 * MiB,
          '临时空间不足，请腾出空间或直接输入工作区 ZIP 路径',
        )
      }
      available -= value.byteLength
      await file.writeFile(value)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    if (error instanceof ArchiveError) throw error
    throw new ArchiveError('ZIP 接收失败，请检查连接及临时磁盘空间')
  } finally {
    reader.releaseLock()
  }
}

async function withArchive(input: ArchiveInput, use: (source: Source, length: number) => Promise<string>) {
  if (Buffer.isBuffer(input)) return use(input, input.length)
  let temp: string | undefined
  let file: FileHandle | undefined
  try {
    if (typeof input === 'string') {
      check(isAbsolute(input), '请选择 ZIP 文件的绝对路径')
      try {
        file = await open(input, 'r')
      } catch {
        throw new ArchiveError('无法读取 ZIP 文件，请检查路径和读取权限')
      }
    } else {
      check(typeof input?.getReader === 'function', '请选择一个有效的 ZIP 压缩包')
      temp = await mkdtemp(join(os.tmpdir(), 'dsh-sites-zip-'))
      file = await open(join(temp, 'upload.zip'), 'wx+', 0o600)
      await spool(input, file)
    }
    const stat = await file.stat()
    check(stat.isFile(), '请选择一个有效的 ZIP 文件')
    return await use(file, stat.size)
  } finally {
    try {
      await file?.close()
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

async function readAt(source: Source, at: number, length: number) {
  if (Buffer.isBuffer(source)) {
    check(at + length <= source.length)
    return source.subarray(at, at + length)
  }
  const buffer = Buffer.allocUnsafe(length)
  for (let n = 0; n < length;) {
    const { bytesRead } = await source.read(buffer, n, length - n, at + n)
    check(bytesRead > 0)
    n += bytesRead
  }
  return buffer
}

async function readEntries(source: Source, length: number) {
  check(length > 0, '请选择一个有效的 ZIP 压缩包')
  // The end record can be followed only by its declared comment.
  const first = Math.max(0, length - 22 - 65535)
  const tail = await readAt(source, first, length - first)
  let e = tail.length - 22
  while (
    e >= 0 &&
    (tail.readUInt32LE(e) !== 0x06054b50 || e + 22 + tail.readUInt16LE(e + 20) !== tail.length)
  )
    e--
  check(e >= 0, '无法识别 ZIP，请选择完整的 ZIP 压缩包')
  const end = first + e
  const count = tail.readUInt16LE(e + 10)
  const central = tail.readUInt32LE(e + 16)
  check(tail.readUInt32LE(e + 4) === 0 && tail.readUInt16LE(e + 8) === count && count !== 65535, unsupported)
  check(central + tail.readUInt32LE(e + 12) === end)
  check(count <= 4096, 'ZIP 最多包含 4096 个文件和目录，请精简后重试')

  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const names = new Set<string>()
  const files = new Set<string>()
  const entries: Entry[] = []
  let total = 0
  let p = central
  for (let i = 0; i < count; i++) {
    check(p + 46 <= end)
    const header = await readAt(source, p, 46)
    check(header.readUInt32LE(0) === 0x02014b50)
    const flags = header.readUInt16LE(8),
      method = header.readUInt16LE(10)
    const crc = header.readUInt32LE(16),
      packed = header.readUInt32LE(20),
      size = header.readUInt32LE(24)
    const length = header.readUInt16LE(28),
      attrs = header.readUInt32LE(38),
      offset = header.readUInt32LE(42)
    check(!(flags & ~0x080e) && (method === 0 || method === 8) && header.readUInt16LE(34) === 0, unsupported)
    total += size
    check(
      size <= 64 * MiB && total <= 256 * MiB,
      '解压大小超限，请精简资源（单文件最多 64 MiB，合计最多 256 MiB）',
    )
    check(method !== 0 || packed === size)
    const nameAt = p + 46
    p = nameAt + length + header.readUInt16LE(30) + header.readUInt16LE(32)
    check(p <= end)
    check(length <= 1024, 'ZIP 路径过长，请缩短文件名或减少目录层级')
    const raw = await readAt(source, nameAt, length)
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
    check(offset + 30 + length <= central)
    const local = await readAt(source, offset, 30 + length)
    check(local.readUInt32LE(0) === 0x04034b50)
    check(
      local.readUInt16LE(6) === flags &&
        local.readUInt16LE(8) === method &&
        local.readUInt16LE(26) === length,
    )
    check(raw.equals(local.subarray(30)))
    const start = offset + 30 + length + local.readUInt16LE(28)
    let next = start + packed
    check(next <= central)
    const matches = (record: Buffer, at: number) =>
      record.readUInt32LE(at) === crc &&
      record.readUInt32LE(at + 4) === packed &&
      record.readUInt32LE(at + 8) === size
    if (flags & 8) {
      check(next + 12 <= central)
      const descriptor = await readAt(source, next, Math.min(16, central - next))
      const skip = descriptor.readUInt32LE(0) === 0x08074b50 && !matches(descriptor, 0) ? 4 : 0
      check(skip + 12 <= descriptor.length && matches(descriptor, skip))
      next += skip + 12
    } else check(matches(local, 14))
    entries.push({ name, directory, offset, next, start, packed, method, size, crc })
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

function sitePath(entries: Entry[]) {
  const pages = entries.filter(
    (e) => !e.directory && /\.html?$/i.test(e.name) && !/(^|\/)(__MACOSX\/|\._)/i.test(e.name),
  )
  const indexes = pages.filter((e) => posix.basename(e.name) === 'index.html')
  if (!indexes.length && pages.length === 1) return pages[0].name
  check(pages.length > 0, '未找到 HTML 页面，请打包包含 index.html 的网站目录')
  const depth = (name: string) => name.split('/').length
  indexes.sort((a, b) => depth(a.name) - depth(b.name))
  const closest = indexes.filter((e) => depth(e.name) === depth(indexes[0].name))
  const candidates =
    closest.length > 1 ? closest.filter((e) => /(^|\/)web\/index\.html$/i.test(e.name)) : closest
  check(candidates.length === 1, '检测到多个页面，无法确定入口，请将主页命名为 index.html 并放在 ZIP 根目录')
  return posix.dirname(candidates[0].name)
}

async function* packedChunks(source: Source, { start, packed }: Entry) {
  const end = start + packed
  for (let at = start; at < end; at += 65536) {
    yield await readAt(source, at, Math.min(65536, end - at))
  }
}

async function extract(source: Source, entry: Entry, root: string) {
  const path = join(root, entry.name)
  await mkdir(entry.directory ? path : dirname(path), { recursive: true })
  const file = entry.directory ? undefined : await open(path, 'wx', 0o600)
  const save = async (chunks: AsyncIterable<Buffer>) => {
    let size = 0
    let crc = 0
    for await (const chunk of chunks) {
      size += chunk.length
      check(size <= entry.size)
      crc = crc32(chunk, crc)
      await file?.writeFile(chunk)
    }
    check(size === entry.size && crc === entry.crc)
  }
  try {
    const chunks = packedChunks(source, entry)
    if (entry.method === 0) await save(chunks)
    else {
      const inflate = createInflateRaw({ rejectGarbageAfterEnd: true })
      await pipeline(chunks, inflate, save)
      check(inflate.bytesWritten === entry.packed)
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code?.startsWith('Z_') || code === 'ERR_TRAILING_JUNK_AFTER_STREAM_END')
      throw new ArchiveError(damaged)
    throw error
  } finally {
    await file?.close()
  }
}

export async function importArchive(base: string, input: ArchiveInput): Promise<string> {
  let root: string | undefined
  try {
    return await withArchive(input, async (source, length) => {
      const entries = await readEntries(source, length)
      const target = sitePath(entries)
      root = await mkdtemp(join(base, '.sites-import-'))
      for (const entry of entries) await extract(source, entry, root)
      const ready = join(base, 'site-' + randomUUID().slice(0, 13))
      await rename(root, ready)
      root = ready
      return posix.join(basename(ready), target)
    })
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
