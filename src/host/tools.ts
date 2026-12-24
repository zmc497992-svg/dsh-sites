import { isAbsolute, win32 } from 'node:path'

export type Handle = (workspace: string, session: string, action: string, payload: any) => Promise<any>
const coldDirectories = new Map<string, string>()

export async function workspaceOf(ctx: any, id: string, caller?: any): Promise<string> {
  if (typeof id !== 'string' || !id.trim()) throw Error('缺少对话 ID')
  const live = ctx.sessions.get(id)
  if (caller && live && caller !== live) throw Error('对话调用来源不符')
  if (ctx.workspaceRegistry.archivedSessionIds.includes(id)) throw Error('该对话已归档，请恢复后重试')
  let cwd: unknown
  if (live) {
    const working = ctx.get('workingDirectory')
    if (working?.host?.(live)) throw Error('站点预览仅支持本地工作区')
    cwd = working?.get(live) ?? live.header?.cwd
  } else {
    cwd = coldDirectories.get(id)
    if (typeof cwd !== 'string') {
      const snapshots = (await ctx.get('sessionPersistence')?.list?.()) ?? []
      const header = snapshots.find((s: any) => s?.header?.id === id)?.header
      if (!header) throw Error('找不到该对话，请刷新页面后重试')
      cwd = header.cwd
      if (typeof cwd !== 'string') throw Error('请先打开工作区')
      coldDirectories.set(id, cwd)
    }
  }
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw Error('请先打开工作区')
  return cwd
}

export function projectPath(path: unknown): string {
  if (
    typeof path !== 'string' ||
    !path.trim() ||
    win32.isAbsolute(path) ||
    /[:\0]/.test(path) ||
    path.split(/[\\/]/).includes('..')
  )
    throw Error('请输入工作区内的相对目录')
  return path
}

// DSH ToolDefinition uses JSON Schema directly. Only project paths reach the model.
export function siteTools(ctx: any, handle: Handle) {
  const schema = {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project directory relative to the current workspace.' },
    },
    required: ['path'],
    additionalProperties: false,
  }
  return (['create', 'open'] as const).map((action) => ({
    name: `sites_${action}`,
    description:
      action === 'create'
        ? 'Create a local website in a new directory and provide a clickable Website card. Continue building the requested pages with file tools.'
        : 'Provide a clickable Website card after generating HTML, extracting a website or starting a local web server. Pass a workspace HTML file, trusted Vite project directory, http://localhost:port/ or an http(s) page URL. Prefer source files so live edits are reflected. Preview starts only when clicked.',
    parameters: schema,
    output: {
      schema,
      render: (_args: unknown, value: { path: string }) => [
        { type: 'text', text: `Website card (click to preview): ${value.path}` },
      ],
    },
    async execute(args: any, exec: any) {
      exec.signal.throwIfAborted()
      if (!args || Object.keys(args).length !== 1) throw Error('只接受项目路径')
      const path = action === 'open' && typeof args.path === 'string' ? args.path : projectPath(args.path)
      const session = exec.agent.session
      const cwd = await workspaceOf(ctx, session.id, session)
      await handle(cwd, session.id, action, { path, defer: true })
      return { path }
    },
  }))
}
