import { localAddress } from '../host/local.ts'

export function htmlLink(path: string, cwd?: string) {
  const value = path.replaceAll('\\', '/')
  if (!/\.html?$/i.test(value) || /^\/\/|[\x00-\x1f?]/.test(value) || value.split('/').includes('..')) return
  const windows = /^[a-z]:\//i.test(value)
  if (value.slice(windows ? 2 : 0).includes(':')) return
  if (windows || value.startsWith('/')) {
    if (!cwd) return
    const root = cwd.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
    if (windows ? !value.toLowerCase().startsWith(root.toLowerCase()) : !value.startsWith(root)) return
  }
  return { path, staticOnly: !/(?:^|\/)index\.html$/i.test(value) }
}

export function localLink(path: string) {
  try {
    localAddress(path)
    return { path }
  } catch {
    return undefined
  }
}

// rc.4's resource claims also run for non-click navigation and have no modifier state.
export function clickedLink(event: MouseEvent, directory: () => string | undefined) {
  if (
    !event.isTrusted ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !(event.target instanceof Element)
  )
    return
  const control = event.target.closest('button, a, [role="button"]')
  if (!control || control.matches(':disabled, [aria-disabled="true"], [download]')) return
  if (control.closest('[data-slot="main.conversation"] [data-chat-flow]')) {
    // MarkdownFileLink already decoded the path and removed line references.
    if (control.matches('button[type="button"][title]'))
      return htmlLink(control.getAttribute('title')!, directory())
    if (control.matches('a[href]')) return localLink(control.getAttribute('href')!)
    return
  }
  if (control.matches('[data-files-navigator] [data-files-entry="file"][data-files-path] > div > button')) {
    return htmlLink(control.closest('[data-files-path]')!.getAttribute('data-files-path')!, directory())
  }
}
