import assert from 'node:assert/strict'
import test from 'node:test'
import { clickedLink, htmlLink, localLink } from '../src/client/links.ts'

test('workspace links detect Vite only on index.html and keep other files static', () => {
  assert.deepEqual(htmlLink('demo/index.html'), { path: 'demo/index.html', staticOnly: false })
  for (const [path, cwd] of [
    ['./site/a b.html', undefined],
    ['D:\\Work\\目录\\index.HTM', 'd:/work/'],
    ['/work/page.html', '/work'],
  ]) {
    assert.deepEqual(htmlLink(path!, cwd), { path, staticOnly: true })
  }
  for (const path of [
    '../outside.html',
    'a\\..\\b.html',
    'https://example.com/a.html',
    '//host/a.html',
    '/work2/a.html',
    'C:/other.html',
    'index.html.txt',
    'file:///work/index.html',
  ]) {
    assert.equal(htmlLink(path, '/work'), undefined)
  }
})

test('only explicit development URLs accepted by the service are routed', () => {
  for (const path of ['http://localhost:5173/a?q=1#x', 'https://127.0.0.1:8443/', 'http://[::1]:3000']) {
    assert.deepEqual(localLink(path), { path })
  }
  for (const path of [
    'http://localhost:80',
    'http://localhost.example:8080',
    'http://localhost:8000@evil.test',
    'javascript:alert(1)',
    'http://localhost:65536',
  ]) {
    assert.equal(localLink(path), undefined)
  }
})

test('modified, secondary, synthetic and consumed clicks bypass routing before DOM lookup', () => {
  for (const override of [
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
    { button: 1 },
    { defaultPrevented: true },
    { isTrusted: false },
  ]) {
    const event = { isTrusted: true, button: 0, ...override } as MouseEvent
    assert.equal(
      clickedLink(event, () => assert.fail()),
      undefined,
    )
  }
})
