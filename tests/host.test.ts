import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { apply } from '../src/index.ts'
import { projectPath, siteTools, workspaceOf } from '../src/host/tools.ts'

function fixture() {
  const cwd = resolve('.')
  const session = { id: 'abc', header: { cwd } }
  const ctx = {
    sessions: { get: (id: string) => (id === session.id ? session : undefined) },
    workspaceRegistry: { archivedSessionIds: [] as string[] },
    get: (_name: string): any => undefined,
  }
  return { ctx, cwd, session, exec: { agent: { session }, signal: new AbortController().signal } }
}

test('tools use the calling session and only return the project path', async () => {
  const { ctx, cwd, exec } = fixture()
  const calls = []
  const tools = siteTools(ctx, async (...args) => {
    calls.push(args)
  })
  assert.deepEqual(
    tools.map((t) => t.name),
    ['sites_create', 'sites_open'],
  )
  for (const tool of tools) {
    await assert.rejects(tool.execute({ path: 'foo', action: 'other' }, exec))
    assert.deepEqual(await tool.execute({ path: 'foo' }, exec), { path: 'foo' })
  }
  assert.deepEqual(
    calls,
    ['create', 'open'].map((action) => [cwd, 'abc', action, { path: 'foo', defer: true }]),
  )
})

test('invalid paths, stale sessions and remote working directories fail closed', async () => {
  const { ctx, session, cwd } = fixture()
  for (const path of ['', '..', '../outside', 'a\\..\\b', '/abs', 'D:\\x', 'https://example.org', null]) {
    assert.throws(() => projectPath(path))
  }
  await assert.rejects(workspaceOf(ctx, 'unknown'))
  await assert.rejects(workspaceOf(ctx, 'abc', { ...session }))
  const cold = {
    ...ctx,
    sessions: { get: () => undefined },
    get: (name: string) =>
      name === 'sessionPersistence' ? { list: async () => [{ header: { id: 'cold-session', cwd } }] } : undefined,
  }
  assert.equal(await workspaceOf(cold, 'cold-session'), cwd)
  ctx.get = () => ({ host: () => 'ssh' })
  await assert.rejects(workspaceOf(ctx, 'abc'))
})

test('host registers a guarded POST route and releases its registrations', async () => {
  const { ctx } = fixture()
  const cleanup = [],
    tools = new Set()
  let route: any
  apply({
    ...ctx,
    effect: (fn) => cleanup.push(fn()),
    tools: {
      register(tool) {
        tools.add(tool)
        return () => tools.delete(tool)
      },
    },
    connection: {
      fetch: {
        register(value) {
          route = value
          return () => {
            route = undefined
          }
        },
      },
    },
  })
  assert.equal(tools.size, 2)
  assert.equal(route.path, '/api/dsh-sites')
  const request = (sessionId: string, marker = '1', action = 'status') =>
    route.fetch(
      new Request('http://localhost/api/dsh-sites', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-sites': marker },
        body: JSON.stringify({ sessionId, action, workspace: '/forged' }),
      }),
    )
  assert.equal((await request('abc', '')).status, 400)
  assert.equal((await request('other')).status, 409)
  assert.equal((await request('abc')).status, 200)
  for (const removed of ['edit', 'undo', 'redo', 'source', 'publish', 'credentials'])
    assert.equal((await request('abc', '1', removed)).status, 400)
  for (const dispose of cleanup.reverse()) await dispose()
  assert.equal(tools.size, 0)
  assert.equal(route, undefined)
})
