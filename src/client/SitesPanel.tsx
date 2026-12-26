import React, { useEffect, useRef, useState } from 'react'
import css from './sites.css'
import toolsCss from './tools.css'
import Annotator from './Annotator.tsx'

type Props = {
  call: (action: string, payload?: any) => Promise<any>
  draft?: (text: string) => void
  session: string
  currentSession?: () => string
}
export default function SitesPanel(props: Props) {
  return <Workspace key={props.session} {...props} />
}
function Workspace({ call, draft, session, currentSession }: Props) {
  const sessionId = () => currentSession?.() ?? session
  const sequence = useRef(0)
  const zip = useRef<HTMLInputElement>(null)
  const [binding, setBinding] = useState(''),
    [dragging, setDragging] = useState(false)
  useEffect(() => {
    const onError = (event: CustomEvent) => {
      if (event.detail?.id === sessionId() && typeof event.detail.message === 'string')
        setError(event.detail.message)
    }
    document.addEventListener('sites-open-error', onError)
    return () => document.removeEventListener('sites-open-error', onError)
  }, [session])
  function upload(file: File) {
    setDragging(false)
    if (!file || !file.name.toLowerCase().endsWith('.zip')) return setError('请选择一个 ZIP 网站压缩包。')
    void run('importZip', { file })
  }
  const [site, setSite] = useState<any>({}),
    [error, setError] = useState(''),
    [frameKey, setFrameKey] = useState(0),
    [width, setWidth] = useState(0),
    [busy, setBusy] = useState(false),
    [listing, setListing] = useState<{
      pages: string[]
      identities: Record<string, string>
      trash: { id: string; path: string; time: number; size: number }[]
    }>({ pages: [], identities: {}, trash: [] }),
    [listRevision, reloadList] = useState(0),
    [expanded, expand] = useState(false),
    [search, setSearch] = useState(''),
    [path, setPath] = useState(''),
    [mode, setMode] = useState('预览'),
    [noteCount, setNoteCount] = useState(0)
  const stage = useRef<HTMLDivElement>(null),
    frame = useRef<HTMLIFrameElement>(null),
    navigation = useRef('')
  const local = site.kind === 'local'
  const canAnnotate = site.kind === 'html' || site.kind === 'vite'
  const current = useRef(call)
  const syncRef = useRef<() => void>(() => {})
  current.current = call
  const fail = (e: any) => setError(String(e?.message || e))
  function reset() {
    setFrameKey((k) => k + 1)
  }
  const frameUrl = React.useMemo(() => {
    if (canAnnotate && navigation.current && new URL(navigation.current).origin === new URL(site.url).origin)
      return navigation.current
    return site.url
  }, [site.url, site.revision, frameKey])
  async function run(action: string, payload: any = {}) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await call(action, { ...payload, instanceId: site.instanceId, revision: site.revision })
      sequence.current++
      setSite(result)
      reset()
      if (['create', 'open', 'close'].includes(action)) setWidth(0)
    } catch (e) {
      fail(e)
    } finally {
      if (['removeFile', 'restoreFile', 'purgeTrash'].includes(action)) reloadList((n) => n + 1)
      setBusy(false)
    }
  }
  useEffect(() => {
    let mounted = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      if (!mounted) return
      const serial = ++sequence.current
      current
        .current('status', {})
        .then((data) => {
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
        })
        .catch((e) => {
          if (mounted && serial === sequence.current) fail(e)
        })
    }
    const schedule = () => {
      if (!mounted) return
      clearTimeout(timer)
      timer = setTimeout(check, 100)
    }
    syncRef.current = schedule
    const onRefresh = (event: Event) => {
      if ((event as CustomEvent).detail?.id === sessionId()) schedule()
    }
    window.addEventListener('sites-refresh', onRefresh)
    void check()
    return () => {
      mounted = false
      clearTimeout(timer)
      window.removeEventListener('sites-refresh', onRefresh)
      syncRef.current = () => {}
      void current.current('close', {}).catch(() => {})
    }
  }, [])
  useEffect(() => {
    const url = site.url
    if (!url || (site.kind !== 'html' && site.kind !== 'vite')) return
    let closed = false
    const source = new EventSource(new URL('__dsh_sites_events', url).href)
    const refresh = () => {
      if (!closed) syncRef.current()
    }
    source.addEventListener('version', refresh)
    source.onopen = refresh
    source.onerror = refresh
    return () => {
      closed = true
      source.removeEventListener('version', refresh)
      source.close()
    }
  }, [site.url, site.kind])
  useEffect(() => {
    setMode('预览')
    navigation.current = ''
    if (!canAnnotate) setNoteCount(0)
  }, [site.url])
  useEffect(() => {
    if (site.url || site.consent) return
    let live = true
    current
      .current('list', { expanded })
      .then((data) => {
        if (live) setListing(data)
      })
      .catch((e) => {
        if (live) {
          setListing({ pages: [], identities: {}, trash: [] })
          fail(e)
        }
      })
    return () => {
      live = false
    }
  }, [site.url, site.consent, listRevision, expanded])
  const warning = error && (
    <div role="alert" className="status err">
      <span>{error}</span>
      <button
        onClick={() => {
          setError('')
          if (!site.url) reloadList((n) => n + 1)
        }}
      >
        关闭
      </button>
    </div>
  )
  const available = listing.pages.filter((p) => !site.recent?.includes(p))
  const otherPages = expanded
    ? available.filter((p) => p.toLowerCase().includes(search.trim().toLowerCase()))
    : available.slice(0, 12)
  const purge = (ids: string[], label: string) => {
    if (!window.confirm(`永久删除${label}？只清理回收区备份，无法恢复。`)) return
    void run('purgeTrash', { ids, confirm: true })
  }
  if (!site.url)
    return (
      <div
        className="sites"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            e.stopPropagation()
            setDragging(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          upload(e.dataTransfer.files[0])
        }}
      >
        <style>{css}</style>
        <style>{toolsCss}</style>
        <header className="sites-head">
          <strong>站点</strong>
        </header>
        {site.consent ? (
          <section className="sites-welcome" role="alert">
            <span className="mark" aria-hidden="true">
              !
            </span>
            <h2>预览将运行 Vite 构建</h2>
            <p>
              「{site.consent}」使用 Vite
              构建配置。预览会以当前用户权限运行该项目的构建代码，请仅打开可信项目。
            </p>
            <div className="entry consent-actions">
              <button
                className="primary"
                disabled={busy}
                onClick={() => run('open', { path: site.consent, trustedVite: true })}
              >
                运行并预览
              </button>
              <button disabled={busy} onClick={() => run('open', { path: site.consent, staticOnly: true })}>
                仅静态预览
              </button>
              <button disabled={busy} onClick={() => run('close')}>
                取消
              </button>
            </div>
            {busy && <p>正在准备预览…</p>}
            {warning}
          </section>
        ) : (
          <section className="sites-welcome">
            <h2>从一个网页开始</h2>
            <p>在左侧描述你想做的网站，或导入已有项目。</p>
            <div className="entry">
              <label htmlFor="site-dir">HTML 文件、项目文件夹或本地网址</label>
              <input
                id="site-dir"
                value={path}
                placeholder="demo.html、. 或 http://127.0.0.1:8080/"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && path.trim() && !e.nativeEvent.isComposing)
                    void run('open', { path: path.trim() })
                }}
                onChange={(e) => setPath(e.target.value)}
              />
              <button
                disabled={busy || !path.trim() || /\.(html?|zip)$|:|^\.$|^\.\/$/i.test(path.trim())}
                className="primary"
                onClick={() => run('create', { path: path.trim() })}
              >
                新建网站
              </button>{' '}
              <button disabled={busy || !path.trim()} onClick={() => run('open', { path: path.trim() })}>
                打开项目
              </button>
            </div>
            <input
              hidden
              ref={zip}
              aria-label="选择网站压缩包"
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) upload(file)
                e.target.value = ''
              }}
            />
            <button
              className="sites-drop"
              data-active={dragging}
              disabled={busy}
              onClick={() => zip.current?.click()}
            >
              {dragging ? '松开导入' : '导入 ZIP · 点击或拖到这里'}
            </button>
            {busy && <p>正在准备预览…</p>}
            {warning}
            {!!site.recent?.length && (
              <>
                <h3>最近打开</h3>
                <div className="chip-list">
                  {site.recent.map((p) => (
                    <span className="site-chip" key={p}>
                      <button disabled={busy} title={p} onClick={() => run('open', { path: p })}>
                        {p}
                      </button>
                      <button
                        className="chip-remove"
                        aria-label={`从最近打开移除 ${p}`}
                        title="从最近打开移除"
                        disabled={busy}
                        onClick={() => run('forget', { path: p })}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </>
            )}
            <div className="pages-heading">
              <h3>工作区网页</h3>
              <button disabled={busy} onClick={() => reloadList((n) => n + 1)}>
                刷新列表
              </button>
              <button
                disabled={busy}
                aria-expanded={expanded}
                onClick={() => {
                  expand(!expanded)
                  setSearch('')
                }}
              >
                {expanded ? '收起' : '查看更多'}
              </button>
            </div>
            {expanded && (
              <input
                type="search"
                aria-label="搜索工作区网页"
                placeholder="按名称或路径搜索"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            {expanded && !otherPages.length && <p className="note">没有匹配的网页</p>}
            {expanded && listing.pages.length === 300 && (
              <p className="note">仅展示扫描到的前 300 个网页，可在上方直接输入路径。</p>
            )}
            {!!otherPages.length && (
              <>
                <div className="chip-list">
                  {otherPages.map((p) => (
                    <span className="site-chip" key={p}>
                      <button disabled={busy} title={p} onClick={() => run('open', { path: p })}>
                        {p}
                      </button>
                      <button
                        className="chip-remove"
                        aria-label={`删除网页文件 ${p}`}
                        title="移入插件回收区"
                        disabled={busy || !listing.identities[p]}
                        onClick={() => {
                          if (!window.confirm(`将网页文件「${p}」移入插件回收区？可从站点列表恢复。`)) return
                          void run('removeFile', { path: p, identity: listing.identities[p] })
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </>
            )}
            {!!listing.trash.length && (
              <details className="sites-trash">
                <summary>回收区（{listing.trash.length}）</summary>
                <div>
                  <small>
                    占用 {listing.trash.reduce((sum, item) => sum + item.size, 0).toLocaleString()} 字节
                  </small>
                  <button
                    disabled={busy}
                    onClick={() =>
                      purge(
                        listing.trash.map((item) => item.id),
                        `回收区内这 ${listing.trash.length} 项`,
                      )
                    }
                  >
                    清空回收区
                  </button>
                </div>
                {listing.trash.map((item) => (
                  <div key={item.id}>
                    <span>
                      {item.path}
                      <small>{new Date(item.time).toLocaleString()}</small>
                    </span>
                    <button disabled={busy} onClick={() => run('restoreFile', { id: item.id })}>
                      恢复
                    </button>
                    <button
                      disabled={busy}
                      className="purge"
                      onClick={() => purge([item.id], `「${item.path}」`)}
                    >
                      永久删除
                    </button>
                  </div>
                ))}
              </details>
            )}
          </section>
        )}
      </div>
    )
  return (
    <div className="sites">
      <style>{css}</style>
      <style>{toolsCss}</style>
      <header className="sites-head">
        <div className="title">
          <button title="返回站点列表" aria-label="返回站点列表" onClick={() => run('close')}>
            ‹
          </button>
          <strong title={site.path}>{site.name || site.path}</strong>
        </div>
        <div className="actions">
          <button title="刷新预览" aria-label="刷新预览" onClick={reset}>
            ↻
          </button>
          <button
            title="全屏预览"
            aria-label="全屏预览"
            onClick={() => stage.current?.requestFullscreen().catch(fail)}
          >
            ⤢
          </button>
          <a
            href={frameUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="在浏览器打开"
            aria-label="在浏览器打开"
          >
            ↗
          </a>
        </div>
      </header>
      <div className="toolbar">
        <div role="tablist" aria-label="工作模式">
          {(canAnnotate ? ['预览', '批注'] : ['预览']).map((m) => (
            <button role="tab" aria-selected={mode === m} key={m} onClick={() => setMode(m)}>
              {m}
              {m === '批注' && noteCount ? ` ${noteCount}` : ''}
            </button>
          ))}
        </div>
        {site.canSwitch && (
          <button disabled={busy} onClick={() => run('open', { path: site.path, chooseMode: true })}>
            {site.kind === 'vite' ? 'Vite · 切换' : '静态 · 切换'}
          </button>
        )}
        <select aria-label="预览宽度" value={width} onChange={(e) => setWidth(Number(e.target.value))}>
          <option value={0}>适应窗口</option>
          <option value={1440}>桌面 1440</option>
          <option value={768}>平板 768</option>
          <option value={390}>手机 390</option>
        </select>
      </div>
      {local && (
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
      <div className="workspace">
        <div className="stage" ref={stage}>
          <div className="preview-scroll">
            <iframe
              key={site.revision + frameKey}
              ref={frame}
              title="网站预览"
              src={frameUrl}
              sandbox="allow-scripts allow-same-origin allow-forms"
              style={{ width: width || '100%', minWidth: width }}
            />
          </div>
          {canAnnotate && (
            <Annotator
              key={site.annotationKey}
              site={site}
              frame={frame}
              frameKey={frameKey}
              navigation={navigation}
              mode={mode}
              call={call}
              draft={draft}
              onCount={setNoteCount}
            />
          )}
        </div>
      </div>
      {warning}
    </div>
  )
}
