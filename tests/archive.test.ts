import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os, { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { zipSync } from 'fflate'
import { importArchive } from '../src/host/archive.ts'

async function workspace(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), 'archive-test-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  return base
}

function archive(...names: string[]) {
  return Buffer.from(zipSync(Object.fromEntries(names.map((name) => [name, Buffer.from(name)])), { level: 0 }))
}

const central = (zip: Buffer) => zip.readUInt32LE(zip.length - 6)

test('imports nested web sites concurrently into distinct relative directories', async (t) => {
  const base = await workspace(t)
  const zip = Buffer.from(
    zipSync({
      '网站/web/': Buffer.alloc(0),
      '网站/docs/index.html': Buffer.from('docs'),
      '网站/web/index.html': Buffer.from('home'),
      '网站/web/img.png': Buffer.from([0, 255]),
    }),
  )
  const paths = await Promise.all([importArchive(base, zip), importArchive(base, zip)])
  assert.notEqual(paths[0], paths[1])
  for (const path of paths) {
    assert.ok(!isAbsolute(path))
    assert.match(path, /^[^/]+\/网站\/web$/)
    assert.equal(await readFile(join(base, path, 'index.html'), 'utf8'), 'home')
    assert.deepEqual(await readFile(join(base, path, 'img.png')), Buffer.from([0, 255]))
  }
})

test('selects root or nested index directory and returns a custom HTML file directly', async (t) => {
  const base = await workspace(t)
  const root = await importArchive(base, archive('web/index.html', 'index.html'))
  assert.equal(await readFile(join(base, root, 'index.html'), 'utf8'), 'index.html')
  assert.match(await importArchive(base, archive('a/b/index.html')), /\/a\/b$/)
  const file = await importArchive(base, archive('demo/主页.html', 'demo/style.css', '__MACOSX/._主页.html'))
  assert.equal(await readFile(join(base, file), 'utf8'), 'demo/主页.html')
})

test('rejects missing or ambiguous entry points without leaving files', async (t) => {
  const base = await workspace(t)
  for (const zip of [archive('a.js'), archive('a.html', 'b.htm'), archive('a/index.html', 'b/index.html')]) {
    await assert.rejects(importArchive(base, zip), /index\.html/)
  }
  assert.deepEqual(await readdir(base), [])
})

test('rejects traversal, device names, streams, aliases and file-directory conflicts', async (t) => {
  const base = await workspace(t)
  for (const name of [
    '../escape',
    'a/../../x',
    '..\\x',
    '/abs',
    'C:/x',
    'C:x',
    '\\\\host\\x',
    'a:b',
    'NUL.txt',
    'com¹.js',
    'a./x',
    'dir /x',
    'a//b',
    'x\0y',
    'INDEX.HTML',
    'index.html/x',
  ]) {
    await assert.rejects(importArchive(base, archive('index.html', name)), /路径|重名/)
  }
  const duplicate = archive('index.html', 'other.html')
  for (const offset of [duplicate.indexOf('other.html'), duplicate.lastIndexOf('other.html')])
    duplicate.write('index.html', offset)
  await assert.rejects(importArchive(base, duplicate), /重复/)
  assert.deepEqual(await readdir(base), [])
})

test('rejects symlinks, reparse points, encrypted entries and mismatched headers', async (t) => {
  const base = await workspace(t)
  for (const attrs of [0xa1ff0000, 0x400]) {
    const zip = archive('index.html')
    zip.writeUInt32LE(attrs, central(zip) + 38)
    await assert.rejects(importArchive(base, zip), /链接/)
  }
  const zip = archive('index.html')
  zip[30] ^= 1
  await assert.rejects(importArchive(base, zip), /损坏/)
  zip[central(zip) + 8] |= 1
  await assert.rejects(importArchive(base, zip), /加密/)
  await assert.rejects(importArchive(base, zip.subarray(0, -1)), /ZIP/)
  assert.deepEqual(await readdir(base), [])
})

test('imports actual ZIPs above 16 MiB from Buffer, absolute path and chunked Web stream', async (t) => {
  const base = await workspace(t)
  const temp = await workspace(t)
  t.mock.method(os, 'tmpdir', () => temp)
  const size = 17 * 1024 * 1024
  const bytes = zipSync({ 'index.html': Buffer.from('home'), 'big.bin': Buffer.alloc(size, 42) }, { level: 0 })
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
  assert.ok(zip.length > 16 * 1024 * 1024)
  const path = join(base, '网站.zip')
  await writeFile(path, zip)
  let offset = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= zip.length) return controller.close()
      const chunk = zip.subarray(offset, offset + 60001)
      controller.enqueue(chunk)
      offset += chunk.length
    },
  })
  for (const input of [zip, path, body]) {
    const root = await importArchive(base, input)
    assert.equal(await readFile(join(base, root, 'index.html'), 'utf8'), 'home')
    assert.equal((await stat(join(base, root, 'big.bin'))).size, size)
  }
  assert.equal((await stat(path)).size, zip.length)
  assert.equal(body.locked, false)
  assert.deepEqual(await readdir(temp), [])
})

test('reads a maximum ZIP comment and validates Deflate and local headers on disk', async (t) => {
  const base = await workspace(t)
  const path = join(base, 'site.zip')
  const html = Buffer.alloc(1024 * 1024, 65)
  const zip = Buffer.from(zipSync({ 'index.html': html }))
  zip.writeUInt16LE(65535, zip.length - 2)
  await writeFile(path, Buffer.concat([zip, Buffer.alloc(65535)]))
  const root = await importArchive(base, path)
  assert.deepEqual(await readFile(join(base, root, 'index.html')), html)
  await assert.rejects(importArchive(base, 'site.zip'), /绝对路径/)
  zip[30] ^= 1
  await writeFile(path, Buffer.concat([zip, Buffer.alloc(65535)]))
  await assert.rejects(importArchive(base, path), /损坏/)
  assert.deepEqual((await readdir(base)).sort(), [root, 'site.zip'].sort())
})

test('cleans up interrupted uploads, unsafe paths and late CRC failures from request bodies', async (t) => {
  const base = await workspace(t)
  const temp = await workspace(t)
  t.mock.method(os, 'tmpdir', () => temp)
  const first = archive('index.html')
  let saved = 0
  const interrupted = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controller.enqueue(first)
      },
      async pull() {
        const [dir] = await readdir(temp)
        const [file] = await readdir(join(temp, dir))
        saved = (await stat(join(temp, dir, file))).size
        throw new Error('disconnect')
      },
    },
    { highWaterMark: 0 },
  )
  await assert.rejects(importArchive(base, interrupted), /接收失败/)
  assert.equal(saved, first.length)
  assert.equal(interrupted.locked, false)
  const corrupt = archive('index.html', 'assets/main.js')
  corrupt[central(corrupt) - 1] ^= 1
  const body = (zip: Buffer) => new Request('http://localhost/', { method: 'POST', body: new Uint8Array(zip) }).body!
  await assert.rejects(importArchive(base, body(archive('index.html', '../escape'))), /不安全/)
  await assert.rejects(importArchive(base, body(corrupt)), /校验/)
  assert.deepEqual(await readdir(base), [])
  assert.deepEqual(await readdir(temp), [])
})

test('rejects extra bytes inside the declared Deflate range even if size and CRC match', async (t) => {
  const base = await workspace(t)
  const zip = Buffer.from(zipSync({ 'index.html': Buffer.alloc(1024) }))
  const at = central(zip)
  const padded = Buffer.concat([zip.subarray(0, at), Buffer.from([1]), zip.subarray(at)])
  const packed = zip.readUInt32LE(18) + 1
  padded.writeUInt32LE(packed, 18)
  padded.writeUInt32LE(packed, at + 1 + 20)
  padded.writeUInt32LE(at + 1, padded.length - 6)
  await assert.rejects(importArchive(base, padded), /校验/)
  assert.deepEqual(await readdir(base), [])
})

test('limits expansion even with forged sizes and rolls back late CRC failures', async (t) => {
  const base = await workspace(t)
  const zip = Buffer.from(zipSync({ 'index.html': Buffer.alloc(2 ** 21) }))
  zip.writeUInt32LE(64 * 1024 * 1024 + 1, 22)
  zip.writeUInt32LE(64 * 1024 * 1024 + 1, central(zip) + 24)
  await assert.rejects(importArchive(base, zip), /超限/)
  zip.writeUInt32LE(10, 22)
  zip.writeUInt32LE(10, central(zip) + 24)
  await assert.rejects(importArchive(base, zip), /校验/)
  const corrupt = archive('index.html', 'assets/main.js')
  corrupt[central(corrupt) - 1] ^= 1
  await assert.rejects(importArchive(base, corrupt), /校验/)
  assert.deepEqual(await readdir(base), [])
})
