import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { readFileSync, copyFileSync } from 'node:fs'
const dir = resolve('.sandbox/profiles/web/node_modules/dsh-sites')
const pkg = JSON.parse(readFileSync('package.json'))
for (const name of ['package.json', ...pkg.files]) copyFileSync(name, resolve(dir, name))
execFileSync(process.execPath, ['scripts/harness.mjs'], { stdio: 'inherit' })
