import React, { useEffect, useRef, useState } from 'react'
import css from './welcome.css'

type Listing = {
  pages: string[]
  identities: Record<string, string>
  trash: { id: string; path: string; time: number; size: number }[]
}

function storageSize(bytes: number) {
  if (bytes < 1024) return `${bytes} 字节`
  const units = ['KB', 'MB', 'GB']
  let size = bytes / 1024,
    unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${units[unit]}`
}

export default function Welcome({
  site,
  busy,
  run,
  call,
  warning,
  fail,
}: {
  site: any
  busy: boolean
  run: (action: string, payload?: any) => Promise<void>
  call: (action: string, payload?: any) => Promise<any>
  warning: React.ReactNode
  fail: (e: any) => void
}) {
  const zip = useRef<HTMLInputElement>(null)
  const current = useRef(call)
  current.current = call
  const [dragging, setDragging] = useState(false)
  const [path, setPath] = useState('')
  const [check, setCheck] = useState<{ path: string; missing?: boolean; error?: string }>()
  const [listing, setListing] = useState<Listing>({ pages: [], identities: {}, trash: [] })
  const [revision, reload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [expanded, expand] = useState(false)
  const [search, setSearch] = useState('')
  const value = path.trim()
  const web = /^https?:\/\//i.test(value)
  const archive = !web && /\.zip$/i.test(value)
  const candidate =
    !site.consent &&
    !!value &&
    !/^[\\/]|:|\0|\.(html?|zip)[\\/]*$|^\.[\\/]*$/i.test(value) &&
    !value.split(/[\\/]/).includes('..')
  const checking = candidate && check?.path !== value
  const canCreate = candidate && !checking && check?.missing === true
  const openLabel = web ? '打开网页' : archive ? '导入 ZIP' : '打开项目'

  useEffect(() => {
    setCheck(undefined)
    if (!candidate) return
    let live = true
    const timer = setTimeout(async () => {
      try {
        const result = await current.current('classifyPath', { path: value })
        if (live) setCheck({ path: value, missing: result.kind === 'missing' })
      } catch (error) {
        if (live) setCheck({ path: value, error: String(error?.message || error) })
      }
    }, 180)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [value, candidate, revision])

  useEffect(() => {
    if (site.consent) return
    let live = true
    setLoading(true)
    setListError('')
    current
      .current('list', { expanded })
      .then((data) => {
        if (live) setListing(data)
      })
      .catch((error) => {
        if (!live) return
        setListing({ pages: [], identities: {}, trash: [] })
        setListError(String(error?.message || error))
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [site.consent, revision, expanded])

  function upload(file?: File) {
    setDragging(false)
    if (busy || site.consent) return
    if (!file || !/\.zip$/i.test(file.name)) return fail(new Error('请选择一个 ZIP 网站压缩包。'))
    void run('importZip', { file })
  }
  function refresh() {
    reload((n) => n + 1)
  }
  async function changeFiles(action: 'removeFile' | 'restoreFile' | 'purgeTrash', payload: any) {
    await run(action, payload)
    refresh()
  }
  function purge(ids: string[], label: string) {
    if (!window.confirm(`永久删除${label}？只清理回收区备份，无法恢复。`)) return
    void changeFiles('purgeTrash', { ids, confirm: true })
  }

  const recent = new Set<string>(site.recent || [])
  const query = search.trim().toLowerCase()
  const shown = expanded
    ? listing.pages.filter((p) => p.toLowerCase().includes(query))
    : listing.pages.filter((p) => !recent.has(p)).slice(0, 12)
  const { trash } = listing
  function chip(p: string, history: boolean) {
    const marked = !history && recent.has(p)
    return (
      <span className="site-chip" key={p}>
        <button
          disabled={busy}
          title={p}
          aria-label={p}
          aria-description={marked ? '最近打开' : undefined}
          onClick={() => run('open', { path: p })}
        >
          <span>{p}</span>
          {marked && <small>最近</small>}
        </button>
        <button
          className="chip-remove"
          aria-label={`${history ? '从最近打开移除' : '删除网页文件'} ${p}`}
          title={history ? '从最近打开移除' : '移入插件回收区'}
          disabled={busy || (!history && (loading || !listing.identities[p]))}
          onClick={() => {
            if (history) return void run('forget', { path: p })
            if (!window.confirm(`将网页文件「${p}」移入插件回收区？可从站点列表恢复。`)) return
            void changeFiles('removeFile', { path: p, identity: listing.identities[p] })
          }}
        >
          <span>×</span>
        </button>
      </span>
    )
  }
  return (
    <div
      className="sites-start"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.stopPropagation()
        setDragging(!busy && !site.consent)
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
      <header className="sites-head">
        <strong>站点</strong>
      </header>
      {site.consent ? (
        <section className="sites-welcome" role="alert" aria-busy={busy}>
          <span className="mark" aria-hidden="true">
            !
          </span>
          <h2>预览将运行 Vite 构建</h2>
          <p>
            「{site.consent}」使用 Vite 构建配置。预览会以当前用户权限运行该项目的构建代码，请仅打开可信项目。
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
          {busy && <p role="status">正在准备预览…</p>}
          {warning}
        </section>
      ) : (
        <section className="sites-welcome">
          <h2>从一个网页开始</h2>
          <p>在左侧描述你想做的网站，或导入已有项目。</p>
          <div className="entry" aria-busy={busy || checking}>
            <div className="entry-label">
              <label htmlFor="site-dir">网页地址或项目路径</label>
              {checking && <small role="status">正在检查路径…</small>}
            </div>
            <input
              id="site-dir"
              value={path}
              placeholder="demo.html、. 或 http://127.0.0.1:8080/"
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.repeat || busy || !value) return
                e.preventDefault()
                void run(canCreate ? 'create' : 'open', { path: value })
              }}
              onChange={(e) => setPath(e.target.value)}
            />
            <div className="entry-actions">
              <button
                disabled={busy || !canCreate}
                className={!value || canCreate ? 'primary' : undefined}
                onClick={() => run('create', { path: value })}
              >
                新建网站
              </button>
              <button
                disabled={busy || !value}
                className={value && !canCreate ? 'primary' : undefined}
                onClick={() => run('open', { path: value })}
              >
                {openLabel}
              </button>
            </div>
            {check?.path === value && check.error && (
              <p role="alert" className="note err">
                {check.error}
              </p>
            )}
          </div>
          <input
            hidden
            ref={zip}
            aria-label="选择网站压缩包"
            type="file"
            accept=".zip,application/zip"
            disabled={busy}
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
          {busy && <p role="status">正在处理…</p>}
          {warning}
          {!expanded && recent.size > 0 && (
            <>
              <h3>最近打开</h3>
              <div className="chip-list">{Array.from(recent, (p) => chip(p, true))}</div>
            </>
          )}
          <div className="pages-heading">
            <h3>工作区网页</h3>
            <button disabled={busy || loading} onClick={refresh}>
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
          {loading && (
            <p className="note" role="status">
              正在加载列表…
            </p>
          )}
          {listError && (
            <p className="note err" role="alert">
              {listError}
            </p>
          )}
          <div aria-busy={loading || busy}>
            {!loading && !listError && !shown.length && (
              <p className="note" role="status">
                {query ? '没有匹配的网页' : '没有更多网页'}
              </p>
            )}
            {expanded && listing.pages.length === 300 && (
              <p className="note">仅展示扫描到的前 300 个网页，可在上方直接输入路径。</p>
            )}
            {shown.length > 0 && <div className="chip-list">{shown.map((p) => chip(p, false))}</div>}
            {trash.length > 0 && (
              <details className="sites-trash">
                <summary>回收区（{trash.length}）</summary>
                <div>
                  <small>占用 {storageSize(trash.reduce((sum, item) => sum + item.size, 0))}</small>
                  <button
                    disabled={busy || loading}
                    onClick={() =>
                      purge(
                        trash.map((item) => item.id),
                        `回收区内这 ${trash.length} 项`,
                      )
                    }
                  >
                    清空回收区
                  </button>
                </div>
                {trash.map((item) => {
                  const split = item.path.lastIndexOf('/') + 1
                  return (
                    <div key={item.id}>
                      <span className="trash-info" title={item.path}>
                        <bdi>{item.path.slice(split)}</bdi>
                        {split > 0 && <small>{item.path.slice(0, split)}</small>}
                        <small>{new Date(item.time).toLocaleString()}</small>
                      </span>
                      <button
                        disabled={busy || loading}
                        aria-label={`恢复 ${item.path}`}
                        onClick={() => changeFiles('restoreFile', { id: item.id })}
                      >
                        恢复
                      </button>
                      <button
                        disabled={busy || loading}
                        className="purge"
                        aria-label={`永久删除 ${item.path}`}
                        onClick={() => purge([item.id], `「${item.path}」`)}
                      >
                        永久删除
                      </button>
                    </div>
                  )
                })}
              </details>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
