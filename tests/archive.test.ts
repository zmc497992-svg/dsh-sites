import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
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

test('accepts ZIP files larger than the old 16 MB input cap', async (t) => {
  const base = await workspace(t)
  const big = Buffer.alloc(17 * 1024 * 1024)
  const zip = Buffer.from(zipSync({ 'index.html': big }))
  assert.ok(zip.length < big.length)
  const root = await importArchive(base, zip)
  const html = await readFile(join(base, root, 'index.html'))
  assert.equal(html.length, big.length)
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
