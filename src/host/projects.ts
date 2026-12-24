import path from 'node:path'
import { lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function projectFile(root: string, name: string) {
  const file = path.resolve(root, name)
  const rel = path.relative(root, file)
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep).some((part) => /^\.|[\\:\0]|[ .]$/.test(part)))
    throw Error('项目路径无效')
  if (path.relative(file, realpathSync.native(file)) || !lstatSync(file).isFile())
    throw Error('拒绝项目外文件或链接')
  return file
}

export function detectProject(directory: string, filename = 'index.html', staticOnly = false) {
  if (!path.isAbsolute(directory)) throw Error('请选择项目绝对路径')
  const root = realpathSync.native(directory)
  if (root === path.parse(root).root) throw Error('请选择具体项目目录')
  const files = readdirSync(root)
  if (!/^[^/\\]+\.html?$/i.test(filename)) throw Error('请选择 HTML 文件')
  const entry = projectFile(root, filename)
  if (staticOnly || filename !== 'index.html') return { root, entry, kind: 'html' as const }
  const config = files.find((f) => /^vite\.config\.[cm]?[jt]s$/.test(f))
  if (config) projectFile(root, config)
  const pkg = files.includes('package.json')
    ? JSON.parse(readFileSync(projectFile(root, 'package.json'), 'utf8'))
    : {}
  const lock = files.find((f) =>
    ['pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'bun.lock', 'bun.lockb'].includes(f),
  )
  const kind =
    config || pkg.dependencies?.vite || pkg.devDependencies?.vite || /\bvite\b/.test(pkg.scripts?.dev ?? '')
      ? 'vite'
      : 'html'
  return { root, entry, config, lock, kind }
}

export async function localVite(root: string) {
  const entry = path.join(root, 'node_modules/vite/dist/node/index.js')
  if (!lstatSync(entry, { throwIfNoEntry: false })?.isFile()) throw Error('请先安装项目本地 Vite 依赖')
  return import(pathToFileURL(entry).href)
}
