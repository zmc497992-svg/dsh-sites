import { handle, shutdown } from './host/service.ts'
import { projectPath, siteTools, workspaceOf } from './host/tools.ts'

export const name = 'dsh-sites'
export const inject = ['connection', 'sessions', 'sessionPersistence', 'workspaceRegistry', 'tools']
const actions = new Set([
  'open',
  'create',
  'status',
  'close',
  'title',
  'classifyPath',
  'list',
  'forget',
  'removeFile',
  'restoreFile',
  'purgeTrash',
  'bind',
  'importZip',
])

export async function parseRequest(request: Request) {
  if (request.method !== 'POST' || request.headers.get('x-dsh-sites') !== '1') return
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (type === 'application/zip') {
    const sessionId = decodeURIComponent(request.headers.get('x-sites-session') ?? '')
    if (!sessionId.trim() || !request.body || request.headers.get('content-length') === '0') return
    return { sessionId, action: 'importZip', payload: { bytes: request.body } }
  }
  if (type !== 'application/json') return
  if (!request.body) return
  const chunks: Uint8Array[] = []
  let length = 0
  const reader = request.body.getReader()
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > 262144) {
      await reader.cancel()
      return
    }
    chunks.push(value)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  const { sessionId, action, payload = {} } = JSON.parse(raw) ?? {}
  if (action === 'importZip' || !payload || typeof payload !== 'object' || Array.isArray(payload)) return
  return { sessionId, action, payload }
}

export function apply(ctx: any) {
  ctx.effect(() => () => shutdown(), 'Sites preview cleanup')
  for (const tool of siteTools(ctx, handle)) {
    ctx.effect(() => ctx.tools.register(tool), tool.name)
  }
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: '/api/dsh-sites',
        methods: ['POST'],
        requestBody: 'streaming',
        async fetch(request: Request) {
          const reply = (status: number, data: any) =>
            Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
          const invalid = () => reply(400, { error: '站点请求无效' })
          const body = await parseRequest(request).catch(() => undefined)
          if (!body || !actions.has(body.action)) return invalid()
          const { sessionId, action, payload } = body
          try {
            request.signal.throwIfAborted()
            const cwd = await workspaceOf(ctx, sessionId)
            if (action === 'create') projectPath(payload.path)
            if (
              action === 'close' &&
              typeof payload.instanceId !== 'string' &&
              typeof payload.revision !== 'string'
            )
              return invalid()
            const result = await handle(cwd, sessionId, action, payload)
            return reply(200, { result })
          } catch (error) {
            const message = error instanceof Error ? error.message : ''
            return reply(409, {
              error: /[\u4e00-\u9fff]/.test(message) ? message : '站点操作失败，请重试',
            })
          }
        },
      }),
    'Sites session RPC',
  )
}
