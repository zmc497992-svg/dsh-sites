function install() {
  if (window.parent === window) return
  let mode = '预览',
    channel = '',
    origin = '',
    chosen: HTMLElement,
    over: HTMLElement
  const send = (type: string, data = {}) => parent.postMessage({ channel, type, ...data }, origin)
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
      if (!e.isTrusted || e.source !== parent || e.data?.type !== 'sites-mode') return
      const data = e.data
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
    const path = []
    for (let n = el; n?.parentElement && path.length < 8; n = n.parentElement)
      path.unshift(
        n.localName + ':nth-child(' + (Array.from(n.parentElement?.children || []).indexOf(n) + 1) + ')',
      )
    send('select', {
      id: el.dataset.dshId || null,
      tag: el.localName,
      label: el.innerText?.slice(0, 120) || el.localName,
      selector: path.join(' > '),
    })
  }
  addEventListener('click', select, true)
}
export const bridge = `(${install.toString()})();`
