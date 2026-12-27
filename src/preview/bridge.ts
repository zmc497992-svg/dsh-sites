function install() {
  if (window.parent === window) return
  let mode = '预览',
    channel = '',
    origin = '',
    cursor: HTMLElement,
    over: HTMLElement
  // Capture the served document before a router can replace its address.
  const source = location.pathname
  let documentKey = crypto.randomUUID()
  const address = () => location.pathname + location.search + location.hash
  function send(type: string, data = {}) {
    if (channel) parent.postMessage({ channel, type, source, documentKey, path: address(), ...data }, origin)
  }
  let route = address()
  function page() {
    if (route !== address()) {
      route = address()
      documentKey = crypto.randomUUID()
      observer.disconnect()
      tracked.clear()
      keys = []
      cursor = over = undefined
      last = ''
    }
    last = ''
    send('page')
  }
  addEventListener('hashchange', page)
  addEventListener('popstate', page)
  addEventListener('pageshow', page)
  for (const method of ['pushState', 'replaceState'] as const) {
    const original = history[method]
    history[method] = function (...args) {
      const result = original.apply(this, args)
      page()
      return result
    }
  }

  // Exclude sibling order. Only a digest of the context leaves the frame.
  function identity(el: HTMLElement) {
    const parts = []
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const fields = ['role', 'name', 'aria-label', 'alt', 'title', 'type', 'data-testid', 'href', 'src'].map(
        (attr) => node.getAttribute(attr),
      )
      const context =
        node === el || node === el.parentElement
          ? node.textContent
          : Array.from(node.childNodes, (child) =>
              child.nodeType === Node.TEXT_NODE ||
              (child instanceof Element &&
                child.matches('h1,h2,h3,h4,h5,h6,legend,caption,label,span,strong,th'))
                ? child.textContent.trim()
                : '',
            ).filter(Boolean)
      parts.push([node.localName, node.id, fields, context])
    }
    return JSON.stringify(parts)
  }
  function selectorOf(el: HTMLElement) {
    const path = []
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      let index = 1
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling)
        if (s.localName === node.localName) index++
      path.unshift(`${node.localName}:nth-of-type(${index})`)
    }
    return ['html', ...path].join(' > ')
  }
  async function describe(el: HTMLElement) {
    const at = address()
    const title = document.title
    // A value can sit in a separate span or table cell from its field label.
    const context = [
      el.previousElementSibling?.matches('label,span,dt,th,td,strong,b')
        ? el.previousElementSibling.textContent.slice(-32)
        : '',
      el.previousSibling?.nodeType === Node.TEXT_NODE ? el.previousSibling.textContent.slice(-32) : '',
      el.getAttribute('aria-label'),
      el.getAttribute('name'),
      el.id,
    ].join(' ')
    const privateField =
      /姓名|名字|患者|病人|联系人|病历|病案|住院号|门诊号|就诊号|证件|身份证|电话|手机|邮箱|密码|密钥|令牌|token|secret|password|patient|mrn|full.?name|user.?name/i.test(
        context,
      )
    const label =
      privateField || el.matches('input,textarea,select,[contenteditable]')
        ? el.localName
        : el.innerText || el.localName
    const id =
      !privateField &&
      el.id &&
      el.id.length <= 128 &&
      document.querySelectorAll('#' + CSS.escape(el.id)).length === 1
        ? el.id
        : ''
    const tag = el.localName
    let fingerprint = ''
    if (
      !privateField &&
      !el.id &&
      (el.textContent.trim() || el.matches('[aria-label],[alt],[title],[data-testid],[name]'))
    ) {
      const value = identity(el)
      const candidates = document.getElementsByTagName(tag)
      // Require manual confirmation rather than scanning an entire large table on every click.
      const ambiguous =
        candidates.length > 500 ||
        value.length > 16384 ||
        Array.from(candidates).some(
          (other) => other !== el && other instanceof HTMLElement && identity(other) === value,
        )
      if (!ambiguous) {
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
        fingerprint = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
      }
    }
    if (at !== address() || !el.isConnected) return
    return {
      id,
      tag,
      fingerprint,
      label: label.length <= 120 ? label : tag,
      title: title.length <= 160 ? title : '',
      selector: selectorOf(el),
    }
  }
  // Keep live references in this document. Never resolve a mark by index after replacement.
  const tracked = new Map<string, { el: HTMLElement; selector: string; id: string; text: string }>()
  let keys: string[] = [],
    last = '',
    raf = 0
  function remember(key: string, el: HTMLElement, target: Awaited<ReturnType<typeof describe>>) {
    tracked.set(key, { el, selector: target.selector, id: el.id, text: el.innerText })
  }
  function rect(el: HTMLElement) {
    if (!el?.isConnected) return
    const { x, y, width, height } = el.getBoundingClientRect()
    if (width && height) return { x, y, width, height }
  }
  function render() {
    raf = 0
    if (mode !== '批注') return
    const items = keys.map((key) => ({ key, rect: rect(tracked.get(key)?.el) }))
    const layout = { items, hover: rect(cursor || over) }
    const next = JSON.stringify(layout)
    if (last !== next) {
      last = next
      send('layout', layout)
    }
    if (keys.length || cursor || over) schedule()
  }
  function schedule() {
    if (!raf && mode === '批注') raf = requestAnimationFrame(render)
  }
  function verify() {
    for (const key of keys) {
      const entry = tracked.get(key)
      if (!entry) continue
      const { el, selector, id, text } = entry
      if (!el.isConnected || selectorOf(el) !== selector || el.id !== id || (!id && el.innerText !== text)) {
        tracked.delete(key)
        send('lost', { key })
      }
    }
  }
  const observer = new MutationObserver(verify)
  function step(direction: number) {
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        'h1,h2,h3,h4,h5,h6,p,li,a,button,label,input,textarea,select,img,summary,th,td,blockquote,pre,figcaption,[role],div,span',
      ),
    ).filter(
      (el) =>
        el instanceof HTMLElement &&
        (!el.matches('div,span') || (!el.childElementCount && el.textContent.trim())) &&
        el.checkVisibility() &&
        el.getClientRects().length,
    )
    if (!candidates.length) return
    const current = candidates.indexOf(cursor || (document.activeElement as HTMLElement))
    cursor =
      candidates[
        current < 0
          ? direction > 0
            ? 0
            : candidates.length - 1
          : (current + direction + candidates.length) % candidates.length
      ]
    over = undefined
    cursor.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    schedule()
  }
  addEventListener(
    'message',
    (e) => {
      if (!e.isTrusted || e.source !== parent) return
      const data = e.data
      if (data?.type === 'sites-mode') {
        if (
          !e.origin ||
          e.origin === 'null' ||
          typeof data.channel !== 'string' ||
          !/^[\w-]{1,128}$/.test(data.channel) ||
          !['预览', '批注'].includes(data.mode) ||
          (channel && (channel !== data.channel || origin !== e.origin))
        )
          return
        e.stopImmediatePropagation()
        channel = data.channel
        origin = e.origin
        mode = data.mode
        observer.disconnect()
        cursor = over = undefined
        last = ''
        page()
        schedule()
        return
      }
      if (
        !channel ||
        data?.channel !== channel ||
        e.origin !== origin ||
        data.documentKey !== documentKey ||
        data.path !== address()
      )
        return
      e.stopImmediatePropagation()
      if (data.type === 'sites-check' && Array.isArray(data.targets)) {
        for (const item of data.targets) {
          const selector = item.id ? '#' + CSS.escape(item.id) : item.selector
          const found = document.querySelectorAll(selector)
          const el = found[0]
          if (found.length === 1 && el instanceof HTMLElement && el.localName === item.tag)
            void describe(el).then((target) => {
              if (!target || data.documentKey !== documentKey) return
              remember(item.key, el, target)
              send('located', { key: item.key, ...target })
            })
        }
      }
      if (mode !== '批注') return
      if (data.type === 'sites-watch' && Array.isArray(data.keys)) {
        const next = new Set<string>(data.keys)
        for (const key of keys) if (!next.has(key)) tracked.delete(key)
        keys = [...next]
        observer.disconnect()
        if (keys.length)
          observer.observe(document, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['id'],
          })
        verify()
        schedule()
      } else if (data.type === 'sites-scroll' && keys.includes(data.key)) {
        verify()
        cursor = over = undefined
        tracked.get(data.key)?.el.scrollIntoView({ block: 'center', inline: 'nearest' })
        schedule()
      } else if (data.type === 'sites-keyboard') {
        window.focus()
        step(1)
      }
    },
    true,
  )
  addEventListener(
    'pointermove',
    (e) => {
      if (mode !== '批注' || !(e.target instanceof HTMLElement)) return
      if (cursor && !e.movementX && !e.movementY) return
      cursor = undefined
      over = e.target
      schedule()
    },
    true,
  )
  addEventListener(
    'pointerout',
    () => {
      over = undefined
    },
    true,
  )
  let selection = 0
  function select(el: HTMLElement) {
    const request = ++selection,
      doc = documentKey
    cursor = over = undefined
    void describe(el).then((target) => {
      if (!target || request !== selection || doc !== documentKey || mode !== '批注') return
      const key = crypto.randomUUID()
      remember(key, el, target)
      send('select', { key, ...target, rect: rect(el) })
    })
  }
  addEventListener(
    'click',
    (e) => {
      if (mode !== '批注') return
      e.preventDefault()
      e.stopImmediatePropagation()
      let el = e.target as Element
      while (el && !(el instanceof HTMLElement)) el = el.parentElement
      if (el instanceof HTMLElement) select(el)
    },
    true,
  )
  addEventListener(
    'keydown',
    (e) => {
      if (mode !== '批注' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      const el = cursor || document.activeElement
      if (e.key === 'Escape') {
        cursor = undefined
        send('collapse')
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') step(e.key === 'ArrowDown' ? 1 : -1)
      else if ((e.key === 'Enter' || e.key === ' ') && el instanceof HTMLElement && el !== document.body)
        select(el)
      else {
        if (e.key === 'Tab') cursor = undefined
        return
      }
      e.preventDefault()
      e.stopImmediatePropagation()
    },
    true,
  )
}
export const bridge = `(${install.toString()})();`
