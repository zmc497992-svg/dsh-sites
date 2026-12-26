function install() {
  if (window.parent === window) return
  let mode = '预览',
    channel = '',
    origin = '',
    chosen: HTMLElement,
    over: HTMLElement
  // Capture the served document before a router can replace its address.
  const source = location.pathname
  const documentKey = crypto.randomUUID()
  const address = () => location.pathname + location.search + location.hash
  function send(type: string, data = {}) {
    if (channel) parent.postMessage({ channel, type, source, documentKey, path: address(), ...data }, origin)
  }
  const page = () => send('page')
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
    const path = []
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      let index = 1
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling)
        if (s.localName === node.localName) index++
      path.unshift(`${node.localName}:nth-of-type(${index})`)
    }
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
      selector: ['html', ...path].join(' > '),
    }
  }
  function paint(node: HTMLElement, on: boolean) {
    if (!node) return
    if (on) node.setAttribute('data-sites-active', '')
    else node.removeAttribute('data-sites-active')
  }
  const css = document.createElement('style')
  css.textContent =
    '[data-sites-active]{outline:2px solid #1967e8!important;outline-offset:2px!important;cursor:crosshair!important}'
  document.documentElement.append(css)
  addEventListener(
    'message',
    (e) => {
      if (!e.isTrusted || e.source !== parent) return
      const data = e.data
      if (data?.type === 'sites-check' && channel && data.channel === channel && e.origin === origin) {
        e.stopImmediatePropagation()
        if (data.documentKey !== documentKey || data.path !== address()) return
        for (const item of data.targets) {
          const selector = item.id ? '#' + CSS.escape(item.id) : item.selector
          const found = document.querySelectorAll(selector)
          if (found.length === 1 && found[0] instanceof HTMLElement && found[0].localName === item.tag)
            void describe(found[0]).then((target) => {
              if (target) send('located', { key: item.key, ...target })
            })
        }
        return
      }
      if (data?.type !== 'sites-mode') return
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
      send('page')
      paint(chosen, false)
      paint(over, false)
      chosen = undefined
    },
    true,
  )
  addEventListener(
    'pointerover',
    (e) => {
      if (mode === '预览' || !(e.target instanceof HTMLElement)) return
      if (over !== chosen) paint(over, false)
      over = e.target
      paint(over, true)
    },
    true,
  )
  addEventListener(
    'pointerout',
    () => {
      if (over !== chosen) paint(over, false)
    },
    true,
  )
  function select(e: MouseEvent) {
    if (mode === '预览') return
    e.preventDefault()
    e.stopImmediatePropagation()
    const el = e.target instanceof HTMLElement ? e.target : (e.target as Element)?.parentElement
    if (!el) return
    paint(chosen, false)
    chosen = el
    paint(el, true)
    void describe(el).then((target) => {
      if (target && chosen === el) send('select', target)
    })
  }
  addEventListener('click', select, true)
}
export const bridge = `(${install.toString()})();`
