import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import css from './sites.css'
import toolsCss from './tools.css'
import Annotator from './Annotator.tsx'
import Welcome from './Welcome.tsx'

type Props = {
  call: (action: string, payload?: any) => Promise<any>
  draft?: (text: string) => void
  session: string
  currentSession?: () => string
}
const paths = {
  back: 'M14.5 5 7.5 12l7 7',
  refresh: 'M20 10a8.2 8.2 0 1 0-.9 6M20 4v6h-6',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  shrink: 'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
  external: 'M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5M14 3h7v7m0-7L10 14',
}
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

export default function SitesPanel(props: Props) {
  return <Workspace key={props.session} {...props} />
}
function Workspace({ call, draft, session, currentSession }: Props) {
  const sequence = useRef(0)
  const [site, setSite] = useState<any>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const fail = useCallback((e: any) => setError(String(e?.message || e)), [])
  const current = useRef(call)
  current.current = call
  const syncRef = useRef<() => void>(() => {})
  const run = async (action: string, payload: any = {}) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await call(action, { ...payload, instanceId: site.instanceId, revision: site.revision })
      sequence.current++
      setSite(result)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    let mounted = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      const serial = ++sequence.current
      try {
        const data = await current.current('status', {})
        if (!mounted || !data || serial !== sequence.current) return
        setSite((old) =>
          old.instanceId !== data.instanceId ||
          old.revision !== data.revision ||
          old.linked !== data.linked ||
          old.consent !== data.consent ||
          !old.recent
            ? data
            : old,
        )
      } catch (e) {
        if (mounted && serial === sequence.current) fail(e)
      }
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(check, 100)
    }
    const onRefresh = (event: CustomEvent) => {
      if (event.detail?.id === (currentSession?.() ?? session)) schedule()
    }
    const onError = (event: CustomEvent) => {
      if (event.detail?.id === (currentSession?.() ?? session) && typeof event.detail.message === 'string')
        setError(event.detail.message)
    }
    syncRef.current = schedule
    window.addEventListener('sites-refresh', onRefresh)
    document.addEventListener('sites-open-error', onError)
    void check()
    return () => {
      mounted = false
      clearTimeout(timer)
      window.removeEventListener('sites-refresh', onRefresh)
      document.removeEventListener('sites-open-error', onError)
      syncRef.current = () => {}
    }
  }, [session, currentSession, fail])
  useEffect(() => {
    if (!site.url || !['html', 'vite'].includes(site.kind)) return
    const source = new EventSource(new URL('/__dsh_sites_events', site.url).href)
    const refresh = () => syncRef.current()
    source.addEventListener('version', refresh)
    source.onerror = refresh
    return () => {
      source.removeEventListener('version', refresh)
      source.close()
    }
  }, [site.url, site.kind])
  const warning = error && (
    <div role="alert" className="status err">
      <span>{error}</span>
      <button onClick={() => setError('')}>关闭</button>
    </div>
  )
  return (
    <div className="sites">
      <style>{css}</style>
      <style>{toolsCss}</style>
      {site.url ? (
        <Preview
          key={site.instanceId || site.url}
          site={site}
          busy={busy}
          run={run}
          fail={fail}
          call={call}
          draft={draft}
          warning={warning}
        />
      ) : (
        <Welcome site={site} busy={busy} run={run} call={call} warning={warning} fail={fail} />
      )}
    </div>
  )
}

type PreviewProps = Pick<Props, 'call' | 'draft'> & {
  site: any
  run: (action: string, payload?: any) => Promise<void>
  busy: boolean
  fail: (e: unknown) => void
  warning: React.ReactNode
}
function Preview({ site, busy, run, fail, call, draft, warning }: PreviewProps) {
  const [binding, setBinding] = useState('')
  const [frameKey, setFrameKey] = useState(0)
  const [width, setWidth] = useState(0)
  const [mode, setMode] = useState('预览')
  const [noteCount, setNoteCount] = useState(0)
  const [external, setExternal] = useState<string>(site.url)
  const [fullscreen, setFullscreen] = useState(false)
  const [remoteStatus, setRemoteStatus] = useState<'loading' | 'unknown' | 'timeout'>('loading')
  const shell = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const navigation = useRef('')
  const id = useId()
  const remote = site.kind === 'remote'
  const canAnnotate = site.kind === 'html' || site.kind === 'vite'
  const modes = canAnnotate ? ['预览', '批注'] : ['预览']
  // Navigating inside the frame must update the external link without reloading the frame.
  const frameUrl = useMemo(() => {
    if (canAnnotate && navigation.current && new URL(navigation.current).origin === new URL(site.url).origin)
      return navigation.current
    return site.url
  }, [site.url, site.revision, frameKey])
  const reset = () => {
    setRemoteStatus('loading')
    setFrameKey((k) => k + 1)
  }
  useEffect(() => {
    if (!remote || remoteStatus !== 'loading') return
    const timer = setTimeout(() => setRemoteStatus('timeout'), 8000)
    return () => clearTimeout(timer)
  }, [remote, frameKey, remoteStatus])
  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === shell.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === shell.current) await document.exitFullscreen()
      else await shell.current.requestFullscreen()
    } catch (e) {
      fail(e)
    }
  }
  const fullscreenTitle = fullscreen ? '退出全屏' : '全屏预览'
  const changeTab = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const to = {
      ArrowLeft: (index + modes.length - 1) % modes.length,
      ArrowRight: (index + 1) % modes.length,
      Home: 0,
      End: modes.length - 1,
    }[e.key]
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    setMode(modes[to])
    e.currentTarget.parentElement.querySelectorAll('button')[to].focus()
  }
  return (
    <div className="sites-preview" ref={shell}>
      <header className="sites-head preview-head" data-switch={!!site.canSwitch}>
        <div className="title">
          <button title="返回站点列表" aria-label="返回站点列表" disabled={busy} onClick={() => run('close')}>
            <Icon name="back" />
          </button>
          <strong title={site.path}>{site.name || site.path}</strong>
        </div>
        {canAnnotate && (
          <div role="tablist" aria-label="工作模式">
            {modes.map((m, index) => (
              <button
                role="tab"
                key={m}
                id={`${id}-tab-${index}`}
                aria-selected={mode === m}
                aria-controls={`${id}-page`}
                tabIndex={mode === m ? 0 : -1}
                onClick={() => setMode(m)}
                onKeyDown={(e) => changeTab(e, index)}
              >
                {m}
                {m === '批注' && noteCount ? ` ${noteCount}` : ''}
              </button>
            ))}
          </div>
        )}
        {site.canSwitch && (
          <button
            className="mode-switch"
            disabled={busy}
            onClick={() => run('open', { path: site.path, chooseMode: true })}
          >
            {site.kind === 'vite' ? 'Vite · 切换' : '静态 · 切换'}
          </button>
        )}
        <select aria-label="预览宽度" value={width} onChange={(e) => setWidth(Number(e.target.value))}>
          <option value={0}>适应窗口</option>
          <option value={1440}>桌面 1440</option>
          <option value={768}>平板 768</option>
          <option value={390}>手机 390</option>
        </select>
        <div className="actions">
          <button title="刷新预览" aria-label="刷新预览" onClick={reset}>
            <Icon name="refresh" />
          </button>
          <button title={fullscreenTitle} aria-label={fullscreenTitle} onClick={toggleFullscreen}>
            <Icon name={fullscreen ? 'shrink' : 'expand'} />
          </button>
          <a
            href={external}
            target="_blank"
            rel="noopener noreferrer"
            title="在浏览器打开"
            aria-label="在浏览器打开"
          >
            <Icon name="external" />
          </a>
        </div>
      </header>
      {site.kind === 'local' && (
        <div className="sites-link">
          <span>正在预览本地服务。可尝试匹配工作区源码，或手动指定编辑副本。</span>
          <button type="button" disabled={busy} onClick={() => run('open', { path: site.url })}>
            匹配源码
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void run('bind', { path: binding.trim(), vite: new FormData(e.currentTarget).has('vite') })
            }}
          >
            <input
              required
              aria-label="源码路径"
              placeholder="例：my-site/web 或 demo.html"
              value={binding}
              onChange={(e) => setBinding(e.target.value)}
            />
            <button disabled={busy || !binding.trim()}>关联源码</button>
            <label>
              <input type="checkbox" name="vite" /> 运行可信 Vite 配置
            </label>
          </form>
        </div>
      )}
      {site.linked && (
        <div className="sites-link">
          <span>编辑副本 · {site.path}</span>
          <button onClick={() => run('open', { path: site.linked, previewOnly: true })}>查看原服务</button>
        </div>
      )}
      <div
        className="workspace"
        role={canAnnotate ? 'tabpanel' : undefined}
        id={`${id}-page`}
        aria-labelledby={canAnnotate ? `${id}-tab-${modes.indexOf(mode)}` : undefined}
        aria-busy={busy || (remote && remoteStatus === 'loading')}
      >
        <div className="stage">
          <div className="preview-scroll">
            <iframe
              key={site.revision + frameKey}
              ref={frame}
              title="网站预览"
              src={frameUrl}
              sandbox="allow-scripts allow-same-origin allow-forms"
              style={{ width: width || '100%', minWidth: width }}
              onLoad={remote ? () => setRemoteStatus('unknown') : undefined}
              onError={remote ? () => setRemoteStatus('timeout') : undefined}
            />
          </div>
          {canAnnotate && (
            <Annotator
              key={site.annotationKey}
              site={site}
              frame={frame}
              frameKey={frameKey}
              navigation={navigation}
              onNavigate={setExternal}
              mode={mode}
              call={call}
              draft={draft}
              onCount={setNoteCount}
            />
          )}
        </div>
      </div>
      {remote && (
        <div className="remote-help">
          <span role="status">
            {remoteStatus === 'loading'
              ? '正在加载网页…'
              : remoteStatus === 'timeout'
                ? '暂未确认加载，请重试或在浏览器打开。'
                : '页面空白？网站可能不允许嵌入。'}
          </span>
          <button onClick={reset}>重新加载</button>
          <a href={site.url} target="_blank" rel="noopener noreferrer">
            在浏览器打开
          </a>
        </div>
      )}
      {warning}
    </div>
  )
}
