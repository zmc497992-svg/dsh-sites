import { localAddress } from './local.ts'
const stripVTControlCharacters = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '')

function html(path: unknown) {
  if (typeof path === 'string' && /\.html?$/i.test(path) && !/^https?:/i.test(path)) return path
}

function patchTarget(input: string) {
  let first: string | undefined
  for (const match of input.matchAll(/^\*\*\* (?:Add|Update) File: (.+)(?:\r?\n\*\*\* Move to: (.+))?/gm)) {
    const path = html((match[2] ?? match[1]).trim())
    if (path && /(?:^|[\\/])index\.html?$/i.test(path)) return path
    first ??= path
  }
  return first
}

const launch =
  /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview)|(?:(?:npx|bunx|pnpm exec)\s+)?(?:vite|next\s+(?:dev|start)|astro\s+(?:dev|preview)|http-server|serve)|python3?\s+-m\s+http\.server|node\s+(?:\.\/)?(?:server|app)\.[cm]?js)(?:\s|$)/i

function normalizeCommand(command: string) {
  const statements = command.split(';').map((s) => s.trim()).filter(Boolean)
  return (statements.at(-1) ?? '')
    .replace(/^cd\s+[^;&\n]+(?:&&|;)\s*/i, '')
    .replace(/^nohup\s+/i, '')
    .replace(/^&\s*/, '')
}
function nodeLaunch(args: string[]) {
  return (
    (/^\$\w+$/.test(args[0] ?? '') || /(?:^|[\\/])node(?:\.exe)?$/i.test(args[0] ?? '')) &&
    /^(?:.*[\\/])?(?:server|app)\.[cm]?js$/i.test(args[1] ?? '')
  )
}
function pythonLaunch(args: string[]) {
  return (
    /^(?:.*[\\/])?(?:python(?:3)?|py)(?:\.exe)?$/i.test(args[0] ?? '') &&
    /^(?:.*[\\/])?(?:serve|server)\.py$/i.test(args[1] ?? '')
  )
}
function probeTarget(command: string, output: string) {
  const status = /\bHTTP(?:\/\d(?:\.\d)?)?\s+200\b|\b(?:status(?:Code)?|status code)\s*[:=]\s*200\b/i.test(output)
  const title = /<title[^>]*>\s*[^<\s][^<]*<\/title>|\btitle\s*[:=]\s*[^\s&]/i.test(output)
  if (!status || !title) return
  let fallback: string | undefined
  for (const match of command.matchAll(/https?:\/\/[^\s"'`<>|;&)]+/gi)) {
    try {
      const url = localAddress(match[0].replace(/[.,;]+$/, ''))
      if (url.pathname === '/') return url.href
      fallback ??= url.href
    } catch {
      // Ignore non-loopback or malformed URLs in the probe command.
    }
  }
  return fallback
}

function shellTarget(command: string, result: any) {
  const value = result.value
  const code = value?.exitCode ?? value?.exit_code ?? result.meta?.exitCode
  if (code != null && code !== 0) return
  const cmd = normalizeCommand(command)
  if (/[;&|\n]/.test(cmd.replace(/\s*&$/, '').replace(/2>&1/g, ''))) return
  const args = cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((s) => s.replace(/["']/g, '')) ?? []
  const tool = args[0]?.toLowerCase()
  if (tool === 'unzip' || tool === 'expand-archive' || tool === 'tar') {
    if (tool === 'tar' && !args.some((s) => /^-?[a-z]*x[a-z]*$|^--extract$/.test(s))) return
    const flag = args.findIndex((s) =>
      tool === 'unzip' ? s === '-d' : tool === 'tar' ? s === '-C' : /^-DestinationPath$/i.test(s),
    )
    const dest = args[flag + 1]
    if (flag > 0 && dest && !/^(-|https?:)/i.test(dest)) return dest
    return
  }
  const page = cmd.match(/(?:^|\s|=)([^\s"'`<>|;&]+\.html?)(?=$|\s)/i)?.[1]
  if (page) return page
  const output = [
    value?.stdout,
    value?.stderr,
    value?.output,
    value,
    ...(result.content ?? []).map((b: any) => b.text),
  ]
    .filter((s) => typeof s === 'string')
    .join('\n')
  const probe = probeTarget(command, output)
  if (probe) return probe
  if ((!launch.test(cmd) && !nodeLaunch(args) && !pythonLaunch(args)) || /^vite\s+(build|optimize)\b/i.test(cmd))
    return
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const url = line.match(
      /^[\s➜➝>\-•]*(?:(?:local|listening(?: on| at)?|(?:dev )?server (?:running|listening)(?: on| at)?|running (?:on|at)|ready (?:on|at)|本地(?:完整|静态)?预览已启动|本地服务(?:已启动|运行中)|服务(?:已启动|运行中)|访问地址|本地地址)\s*[:：]?\s*)?(https?:\/\/[^\s<>"']+)/i,
    )?.[1]
    if (!url) continue
    try {
      return localAddress(url).href
    } catch {
      // A server may print network addresses before its loopback address.
    }
  }
}

export function siteTarget(exec: any, result: any) {
  const args = exec?.arguments
  if (result?.isError !== false || !args) return
  switch (exec.name) {
    case 'write':
    case 'edit':
      return html(args.file_path ?? args.path)
    case 'str_replace_editor':
      if (['create', 'insert', 'str_replace'].includes(args.command)) return html(args.path)
      return
    case 'apply_patch':
      return patchTarget(args.input ?? args.patch ?? '')
    case 'bash':
    case 'pwsh':
    case 'shell':
    case 'powershell':
      if (typeof args.command === 'string') return shellTarget(args.command, result)
  }
  const input = Object.values(args)
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
    .match(/(?:^|[\s"'`(=])([^\s"'`<>|;&)]*\.html?)(?=$|[\s"'`),;&])/i)?.[1]
  if (input) return input
}
