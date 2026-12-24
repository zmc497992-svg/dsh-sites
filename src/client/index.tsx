import { definition, WebsiteCards } from './WebsiteCard.tsx'
import React, { useMemo } from 'react'
import SitesPanel from './SitesPanel.tsx'
import { clickedLink } from './links.ts'
import { panelActions, rpc } from './session.ts'

const name = 'dsh-sites'

export default {
  name,
  inject: ['uiConversation', 'slots', 'sidebarRightTabs', 'sidebarRight', 'sessions'],
  apply(ctx: any) {
    const right = ctx.sidebarRight
    const title = () => '站点'
    ctx.effect(
      () =>
        ctx.sidebarRightTabs.register({
          id: name,
          kind: name,
          title,
          keepMounted: true,
          guide: [
            {
              id: name,
              order: 45,
              title,
              description: () => '新建或打开 HTML、Vite 项目，预览网页',
            },
          ],
        }),
      'Sites guide',
    )
    ctx.effect(
      () =>
        ctx.slots.inject('sidebar.right.pane.tab', () =>
          ctx.slots.register(
            {
              name: 'sidebar.right.pane.tab',
              key: name,
              inject: (sessionId: string) => ({ sessionId }),
            },
            function SitesTab({ sessionId }: { sessionId: string }) {
              const actions = useMemo(() => panelActions(ctx, sessionId), [sessionId])
              return <SitesPanel session={sessionId} {...actions} />
            },
          ),
        ),
      'Sites tab',
    )
    ctx.effect(
      () =>
        right.registerCloseHandler(name, (id: string) => {
          void rpc(id, 'close').catch(console.warn)
        }),
      'Sites close',
    )
    ctx.effect(() => {
      let disposed = false
      const onClick = (event: MouseEvent) => {
        const id = right.mounted.getSnapshot()
        if (!id) return
        const payload = clickedLink(event, () => {
          const session = ctx.sessions.binding(id)?.session
          const live = session?.projections?.faceOf('workingDirectory')?.getSnapshot()
          if (typeof live === 'string') return live
          const list = ctx.sessions.list.getSnapshot()
          return (
            list.projectionsBySession[id]?.values?.workingDirectory ??
            list.byId[id]?.projectionValues?.workingDirectory ??
            list.byId[id]?.cwd
          )
        })
        if (!payload) return
        event.preventDefault()
        event.stopPropagation()
        void rpc(id, 'open', payload)
          .then(() => {
            window.dispatchEvent(new CustomEvent('sites-refresh', { detail: { id } }))
            if (!disposed && right.mounted.getSnapshot() === id) right.openTab(name, { revealIfOpened: true })
          })
          .catch((error) => {
            if (disposed || right.mounted.getSnapshot() !== id) return
            right.openTab(name, { revealIfOpened: true })
            window.setTimeout(
              () =>
                document.dispatchEvent(
                  new CustomEvent('sites-open-error', { detail: { id, message: error.message } }),
                ),
              200,
            )
          })
      }
      document.addEventListener('click', onClick, true)
      return () => {
        disposed = true
        document.removeEventListener('click', onClick, true)
      }
    }, 'Sites workspace links')
    ctx.uiConversation.events.register(definition)
    ctx.slots.inject('conversation.chat.turnTail', () =>
      ctx.slots.register(
        {
          name: 'conversation.chat.turnTail',
          id: 'dsh-sites-cards',
          inject: () => ({
            readActive: () => {
              const current = right.mounted.getSnapshot()
              return current ? rpc(current, 'status', {}) : null
            },
            readTitle: (path: string) => {
              const current = right.mounted.getSnapshot()
              return current ? rpc(current, 'title', { path }) : Promise.resolve(null)
            },
            openSite: async ({ path, staticOnly, live }) => {
              const current = right.mounted.getSnapshot()
              if (!current) throw Error('请打开一个对话')
              await rpc(current, 'open', { path, staticOnly, live })
              window.dispatchEvent(new CustomEvent('sites-refresh', { detail: { id: current } }))
              if (right.mounted.getSnapshot() === current) right.openTab(name, { revealIfOpened: true })
            },
          }),
        },
        WebsiteCards,
      ),
    )
  },
}
