export async function rpc(sessionId: string, action: string, payload: any = {}) {
  const response = await fetch(
    '/api/dsh-sites',
    action === 'importZip'
      ? {
          method: 'POST',
          headers: {
            'content-type': 'application/zip',
            'x-dsh-sites': '1',
            'x-sites-session': encodeURIComponent(sessionId),
          },
          body: payload.file,
        }
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-sites': '1' },
          body: JSON.stringify({ sessionId, action, payload }),
        },
  )
  if (response.status === 413) throw Error('压缩包超过宿主上传限制，请在工作区内输入 ZIP 路径打开。')
  const data = await response.json().catch(() => {
    throw Error('站点服务未响应，请检查 Harness 是否已加载新版插件。')
  })
  if (!response.ok) throw Error(data.error || '站点连接失败')
  return data.result
}

type Send = typeof rpc
const lostSession = /对话已失效|找不到该对话|缺少对话 ID|该对话已归档|请先打开工作区/

export function sessionLost(error: unknown) {
  return lostSession.test(String((error as Error)?.message || error))
}

export function panelActions(ctx: any, id: string, send: Send = rpc) {
  let adopted = ''
  const mounted = () => ctx.sidebarRight.mounted.getSnapshot()
  const inputForSession = (target: string) => {
    const binding = ctx.sessions.binding(target)
    if (binding?.sessionId === target && !binding.session.getSnapshot().removed) {
      return ctx.get('conversation')?.input?.for(binding.ctx)
    }
  }
  return {
    currentSession: () => adopted || id,
    async call(action: string, payload: any = {}) {
      // Panel cleanup also runs on session switches. Explicit close carries the revision.
      if (action === 'close' && !Object.hasOwn(payload, 'revision')) return {}
      const active = mounted()
      const target = adopted || id
      if ((action === 'status' || action === 'list') && active && target !== active) {
        try {
          return await send(target, action, payload)
        } catch (error) {
          if (target !== id || !sessionLost(error) || mounted() !== active || (adopted && adopted !== active))
            throw error
          adopted = active
          return send(active, action, payload)
        }
      }
      if (active !== target) throw Error('请切回原对话')
      return send(target, action, payload)
    },
    draft: (text: string) => {
      const target = adopted || id
      const input = inputForSession(target)
      const state = input?.state.getSnapshot()
      if (mounted() !== target || state?.phase !== 'plain') throw Error('对话输入框不可用')
      input.setDraft(state.draft ? `${state.draft}\n\n${text}` : text)
      input.focus()
    },
  }
}
