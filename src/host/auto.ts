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
  const statements = command
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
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
type Detection = { path?: string; title?: string; jobId?: string }

function probeTarget(command: string, output: string): Detection | undefined {
  if (!/(?:^|[;{=|\n])\s*(?:curl(?:\.exe)?|wget|iwr|Invoke-WebRequest)\s/i.test(command)) return
  if (!/\bHTTP(?:\/\d(?:\.\d)?)?\s+200\b|\b(?:status(?:Code)?|status code)\s*[:=]\s*200\b/i.test(output))
    return
  const raw =
    output.match(/<title\b[^>]*>([^<]{1,160})<\/title>/i)?.[1] ??
    output.match(/\btitle[ \t]*[:=][ \t]*([^\r\n<]{1,120})/i)?.[1]
  const title = raw?.replace(/\s+/g, ' ').trim()
  if (!title || title.startsWith('&')) return
  // A single status/title pair cannot identify which of several URLs was probed.
  const [url, other] = new Set(command.match(/https?:\/\/[^\s"'`<>|;)]+/gi))
  if (!url || other) return
  try {
    return { path: localAddress(url).href, title }
  } catch {
    return
  }
}

function shellTarget(command: string, output: string, value: any): Detection | undefined {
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
    if (flag > 0 && dest && !/^(-|https?:)/i.test(dest)) return { path: dest }
    return
  }
  // An HTML operand alone is not evidence of a write (ls, cat, Get-Content, ...).
  const redirect = cmd.match(/\s>>?\s*("[^"]+"|'[^']+'|[^\s"'`<>]+)$/)?.[1]
  let page = html(redirect?.replace(/["']/g, ''))
  if (!page && /^(?:set-content|add-content|out-file)$/i.test(tool)) {
    const named = /^-(?:literalpath|path|filepath)$/i.test(args[1])
    page = html(args[named ? 2 : 1])
  }
  if (page) return { path: page }
  const launcher = launch.test(cmd) || nodeLaunch(args) || pythonLaunch(args)
  if (!launcher || /(?:^|\s)vite\s+(build|optimize)\b/i.test(cmd)) return probeTarget(command, output)
  const jobId =
    value?.kind === 'background'
      ? value.jobId
      : output.match(/^\s*started background job\s+([\w.-]*[\w-])(?=[.,:]?(?:\s|$))/i)?.[1]
  if (typeof jobId === 'string' && jobId) return { jobId }
  return launchTarget(output)
}

function launchTarget(output: string): Detection | undefined {
  for (const line of output.split(/\r?\n/)) {
    const url =
      line.match(
        /^[\s➜➝>\-•*]*(?:(?:local|listening(?: on| at)?|(?:dev )?server (?:running|listening)(?: on| at)?|running (?:on|at)|ready (?:on|at)|本地(?:完整|静态)?预览已启动|本地服务(?:已启动|运行中)|服务(?:已启动|运行中)|访问地址|本地地址)\s*[:：]?\s*)?(https?:\/\/[^\s<>"']+)/i,
      )?.[1] ?? line.match(/^\s*Serving HTTP on \S+ port \d+ \((https?:\/\/[^\s)]+)\)/i)?.[1]
    if (!url) continue
    try {
      return { path: localAddress(url).href }
    } catch {
      // A server may print network addresses before its loopback address.
    }
  }
}

export function detectSite(exec: any, result: any, jobs?: ReadonlySet<string>): Detection | undefined {
  const args = exec?.arguments
  if (result?.isError !== false || !args) return
  let path: string | undefined
  switch (exec.name) {
    case 'write':
    case 'edit':
      path = html(args.file_path ?? args.path)
      break
    case 'str_replace_editor':
      if (['create', 'insert', 'str_replace'].includes(args.command)) path = html(args.path)
      break
    case 'apply_patch':
      path = patchTarget(args.input ?? args.patch ?? '')
      break
    case 'bash':
    case 'pwsh':
    case 'shell':
    case 'powershell':
    case 'job_output': {
      const job = exec.name === 'job_output'
      if (job ? !jobs?.has(args.job_id ?? args.jobId) : typeof args.command !== 'string') return
      const { value, meta } = result
      for (const source of [value, meta, result]) {
        const code = source?.exitCode ?? source?.exit_code
        if (code != null && code !== 0) return
      }
      const blocks = Array.isArray(result.content) ? result.content : []
      const output = stripVTControlCharacters(
        [value?.stdout, value?.stderr, value?.output, value, ...blocks.map((b: any) => b?.text)]
          .filter((s) => typeof s === 'string')
          .join('\n'),
      )
      return job ? launchTarget(output) : shellTarget(args.command, output, value)
    }
  }
  if (path) return { path }
}

export function siteTarget(exec: any, result: any) {
  return detectSite(exec, result)?.path
}
