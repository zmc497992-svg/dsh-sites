import { build } from 'esbuild'
const options = { bundle: true, charset: 'utf8', legalComments: 'inline', minify: true }
await Promise.all([
  build({
    ...options,
    entryPoints: ['src/client/index.tsx'],
    outfile: 'client.js',
    jsx: 'automatic',
    format: 'iife',
    globalName: 'client',
    loader: { '.css': 'text' },
    external: ['react', 'react/*', '@deepseek-ai/*'],
    banner: { js: `window.__ModuleLoader__.load({id:'dsh-sites',factory(require){` },
    footer: { js: 'return client.default}})' },
  }),
  build({
    ...options,
    entryPoints: ['src/index.ts'],
    outfile: 'index.js',
    platform: 'node',
    target: 'node22',
    format: 'esm',
    external: ['@deepseek-ai/*', 'vite'],
    banner: {
      js: `import {createRequire as sitesRequire} from 'node:module';const require=sitesRequire(import.meta.url);`,
    },
  }),
])
