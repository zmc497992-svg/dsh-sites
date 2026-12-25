function install() {
  if (window.parent === window) return
  let mode = '预览',
    channel = '',
    origin = '',
    chosen: HTMLElement,
    over: HTMLElement
  const send = (type: string, data = {}) =>
    parent.postMessage(
      { channel, type, path: location.pathname, title: document.title.slice(0, 160), ...data },
      origin,
    )
  function describe(el: HTMLElement) {
    const path = []
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      let index = 1
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling)
        if (s.localName === node.localName) index++
      path.unshift(`${node.localName}:nth-of-type(${index})`)
    }
    const id =
      el.id && el.id.length <= 128 && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1
        ? el.id
        : ''
    return {
      id,
      tag: el.localName,
      label: el.innerText?.slice(0, 120) || el.localName,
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
        for (const item of data.targets) {
          const selector = item.id ? '#' + CSS.escape(item.id) : item.selector
          const found = document.querySelectorAll(selector)
          if (found.length === 1 && found[0] instanceof HTMLElement && found[0].localName === item.tag)
            send('located', { key: item.key, ...describe(found[0]) })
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
    send('select', describe(el))
  }
  addEventListener('click', select, true)
}
export const bridge = `(${install.toString()})();`
