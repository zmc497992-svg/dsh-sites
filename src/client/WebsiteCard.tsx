import React, { useState, useEffect } from 'react'
import { siteTarget } from '../host/auto.ts'
import css from './website.css'

type Site = { path: string; title: string; staticOnly: boolean; live?: boolean }
function card(path: string, title: string, staticOnly: boolean): Site {
  const parts = path.replaceAll('\\', '/').split('/').filter(Boolean)
  const last = parts.at(-1) || ''
  const fallback = /^index\.html?$/i.test(last) ? parts.at(-2) : last.replace(/\.html?$/i, '')
  return {
    path,
    staticOnly,
    live: /^https?:/i.test(path) || undefined,
    title: (title || (/^https?:/i.test(path) ? path.split('/')[2] : fallback) || '我的网站').slice(0, 100),
  }
}
function resultTitle(msg: any) {
  const text = (Array.isArray(msg?.content) ? msg.content : [])
    .map((block: any) => (typeof block?.text === 'string' ? block.text : ''))
    .join('\n')
  const raw =
    text.match(/<title\b[^>]*>([^<]{1,160})<\/title>/i)?.[1] ??
    text.match(/^[^\r\n]*\btitle\s*[:=]\s*([^\r\n<]{1,120})/im)?.[1]
  return raw?.replace(/\s+/g, ' ').trim().slice(0, 100) || ''
}
function add(sites: Site[], item: Site) {
  const key = (path: string) =>
    path
      .replaceAll('\\', '/')
      .replace(/(?:^|\/)index\.html?$/i, '')
      .replace(/\/$/, '') || '.'
  const prior = sites.find((s) => key(s.path) === key(item.path))
  if (prior && !prior.staticOnly) {
    item.path = prior.path
    item.staticOnly = false
  }
  return [...sites.filter((s) => s !== prior), item]
}
export const definition = {
  kind: 'dsh-sites-cards',
  match(event: any) {
    if (!['turn/start', 'tool/call', 'tool/result'].includes(event.type)) return null
    return { id: String(event.data.turn), role: event.type === 'turn/start' ? 'start' : 'update' }
  },
  start(_: any, { event }: any) {
    return { turn: event.data.turn, calls: new Map(), sites: [] }
  },
  update({ state }: any, { event }: any) {
    const data = event.data
    if (event.type === 'tool/call') {
      if (
        ![
          'sites_create',
          'sites_open',
          'write',
          'edit',
          'apply_patch',
          'str_replace_editor',
          'bash',
          'shell',
          'pwsh',
          'powershell',
        ].includes(data.name)
      )
        return state
      try {
        const args = JSON.parse(data.arguments)
        if (!args || typeof args !== 'object') return state
        const title =
          typeof args.content === 'string'
            ? args.content.match(/<title\b[^>]*>([^<]{1,150})<\/title>/i)?.[1]?.trim()
            : ''
        const { file_path, path, command, input, patch } = args
        return {
          ...state,
          calls: new Map(state.calls).set(String(data.callId), {
            name: data.name,
            arguments: { file_path, path, command, input, patch },
            title,
          }),
        }
      } catch {
        return state
      }
    }
    const msg = data.message,
      call = state.calls.get(String(msg?.source?.callId))
    if (!call || !msg || msg.isError) return state
    const explicit = call.name === 'sites_create' || call.name === 'sites_open'
    const content = Array.isArray(msg.content) ? msg.content : []
    const path = explicit ? call.arguments.path : siteTarget(call, { isError: false, content })
    if (typeof path !== 'string' || !path.trim()) return state
    const title = call.title || (/^https?:/i.test(path) ? resultTitle(msg) : '')
    return { ...state, sites: add(state.sites, card(path, title, !explicit)) }
  },
  buildLocationData({ state }: any, scope: string, previous: any) {
    if (scope !== 'turn' || !state?.sites.length) return null
    if (previous?.value === state.sites) return previous
    return { kind: 'turn', turn: state.turn, key: 'dsh-sites-cards', value: state.sites }
  },
}
export function WebsiteCards({ turn, openSite, readTitle, readActive }: any) {
  let sites: Site[] = turn.data.get('dsh-sites-cards') || []
  const [active, setActive] = useState<Site | null>(null)
  useEffect(() => {
    setActive(null)
    if (sites.length) return
    let live = true
    Promise.resolve(readActive?.())
      .then((data: any) => {
        if (live && data?.path) setActive(card(data.path, data.name || '', !!data.staticOnly))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [sites.length, turn.turn])
  for (const file of turn.data.get('deliverables')?.presented || []) {
    if (
      typeof file.path === 'string' &&
      /\.html?$/i.test(file.path) &&
      !sites.some(
        (s) =>
          s.path === file.path || file.path.replaceAll('\\', '/').endsWith('/' + s.path.replaceAll('\\', '/')),
      )
    )
      sites = add(sites, card(file.path, '', true))
  }
  const list = sites.length ? sites : active ? [active] : []
  if (!list.length) return null
  return (
    <div className="ds-web-cards">
      <style>{css}</style>
      {list.map((site) => (
        <WebsiteCard key={site.path} site={site} openSite={openSite} readTitle={readTitle} />
      ))}
    </div>
  )
}
function WebsiteCard({
  site,
  openSite,
  readTitle,
}: {
  site: Site
  openSite: (s: Site) => Promise<void>
  readTitle: (path: string) => Promise<string | null>
}) {
  const [title, setTitle] = useState('')
  useEffect(() => {
    let live = true
    if (!/^https?:/i.test(site.path))
      void readTitle(site.path)
        .then((t) => {
          if (live && t) setTitle(t)
        })
        .catch(() => {})
    return () => {
      live = false
    }
  }, [site.path])
  const [loading, setLoading] = useState(false),
    [error, setError] = useState('')
  async function open() {
    if (loading) return
    setLoading(true)
    setError('')
    try {
      await openSite(site)
    } catch (e) {
      setError(e.message || '无法打开网站，请重试')
    } finally {
      setLoading(false)
    }
  }
  return (
    <div>
      <button
        type="button"
        className="ds-web-card"
        disabled={loading}
        onClick={open}
        aria-label={'打开网站 ' + (title || site.title)}
      >
        <svg aria-hidden="true" viewBox="0 0 54 64" width="54" height="64">
          <path d="M1 64V8Q1 1 8 1H35Q53 4 53 22V64" fill="var(--paper)" stroke="var(--line)" />
          <path fill="var(--fold)" d="M34 1Q50 3 53 20H39Q34 20 34 15Z" />
          <path fill="#f5ac29" d="M16 23H38L36 44L27 47L18 44Z" />
          <path
            fill="white"
            d="M20 27H34L33.7 30H23.6L23.8 32.5H33.5L32.8 40.5L27 42.5L21 40.5L20.7 36.8H24L24.2 38.4L27 39.3L29.8 38.4L30 35.5H20.5Z"
          />
        </svg>
        <span>
          <strong>{title || site.title}</strong>
          <small>{loading ? '正在打开…' : 'Website'}</small>
        </span>
      </button>
      {error && <div role="alert">{error}</div>}
    </div>
  )
}
