export function localAddress(value: string) {
  const url = new URL(value)
  if (
    !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?:[/?#]|$)/i.test(value) ||
    url.username ||
    url.password ||
    !url.port ||
    Number(url.port) < 1024 ||
    value.includes('\\')
  )
    throw Error('仅支持 localhost、127.0.0.1 或 [::1] 的本地开发端口（1024 以上）')
  return url
}

export function remoteAddress(value: string) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw || raw.length > 2048 || /[\x00-\x1f]/.test(raw)) throw Error('网址格式不正确，请检查后重试')
  const url = new URL(raw)
  if (!/^https?:$/.test(url.protocol)) throw Error('仅支持 http:// 或 https:// 网页链接')
  if (url.username || url.password) throw Error('网址不能包含账号或密码')
  return url
}
