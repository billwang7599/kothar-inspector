// The Inspector's tab: whose activity it lists, what the user has open in it, and drawing it again as events come in.
import type { ChatDetail, ExtensionAction, ExtensionHost, ExtensionPanel } from '@kothar/extension-api'
import { activityStore } from './activity.ts'
import { activityView, type Drawing, FIRST_SHOWN, MORE_SHOWN, type Shown } from './activity-view.ts'

// Open tabs draw again at most this often while events come in.
const REDRAW_MS = 300

// The space a chat is in (its top chat) and every chat under it, by id, with names.
function spaceChats(host: ExtensionHost, chat: ChatDetail) {
  let top = chat as Pick<ChatDetail, 'id' | 'parentId' | 'name'>
  for (let parent = top.parentId && host.chat(top.parentId); parent; parent = parent.parentId && host.chat(parent.parentId)) top = parent
  const all = host.chats()
  const inside = new Map<string, string>([[top.id, top.name]])
  for (let grew = true; grew; ) {
    grew = false
    for (const other of all) {
      if (other.parentId && inside.has(other.parentId) && !inside.has(other.id)) {
        inside.set(other.id, other.name)
        grew = true
      }
    }
  }
  return inside
}

function eventsFor(host: ExtensionHost, chat: ChatDetail, scope: Drawing['scope']): Shown[] {
  const from = (chatId: string | undefined, where?: string): Shown[] => {
    try {
      const store = activityStore(chatId === undefined ? host.storage : host.chatStorage(chatId))
      return store.read().map((event) => ({ event, text: store.text, ...(where && { where }) }))
    } catch {
      return []
    }
  }
  if (scope === 'none') return from(undefined)
  if (scope === 'chat') return from(chat.id)
  return [...spaceChats(host, chat)]
    .flatMap(([id, name]) => from(id, id === chat.id ? undefined : name))
    .sort((a, b) => (a.event.at < b.event.at ? -1 : a.event.at > b.event.at ? 1 : 0))
}

type Tab = Omit<Drawing, 'opened'> & { opened: Set<string> }

export function createActivityPanel() {
  const tabs = new Map<string, Tab>()
  // The chats whose tab drew since the last event, so only those draw again (a closed tab doesn't draw, so it drops out).
  const watching = new Set<string>()
  let redraw: ReturnType<typeof setTimeout> | undefined

  const tabOf = (chatId: string): Tab => {
    let tab = tabs.get(chatId)
    if (!tab) tabs.set(chatId, (tab = { scope: 'chat', kind: 'all', limit: FIRST_SHOWN, opened: new Set() }))
    return tab
  }

  const act = ({ name, value }: ExtensionAction, tab: Tab) => {
    if (name === 'scope' && (value === 'chat' || value === 'space' || value === 'none')) Object.assign(tab, { scope: value, kind: 'all', limit: FIRST_SHOWN })
    if (name === 'kind' && typeof value === 'string') Object.assign(tab, { kind: value, limit: FIRST_SHOWN })
    if (name === 'more') tab.limit += MORE_SHOWN
    if (name === 'fold' && value && typeof value === 'object' && 'key' in value) {
      if (value.open) tab.opened.add(String(value.key))
      else tab.opened.delete(String(value.key))
    }
  }

  const panel: ExtensionPanel = {
    id: 'activity',
    title: 'Inspector',
    icon: 'pulse',
    render(chat, { host }) {
      watching.add(chat.id)
      const tab = tabOf(chat.id)
      return activityView(eventsFor(host, chat, tab.scope), tab, host.time)
    },
    onAction: (action, chat) => act(action, tabOf(chat.id)),
  }

  return {
    panel,
    /** Draws the open tabs again, soon. */
    changed(host: ExtensionHost) {
      if (redraw || !watching.size) return
      redraw = setTimeout(() => {
        redraw = undefined
        const chats = [...watching]
        watching.clear()
        for (const chatId of chats) {
          try {
            host.refresh(chatId)
          } catch {
            // Gone.
          }
        }
      }, REDRAW_MS)
      redraw.unref?.()
    },
    chatRemoved(chatId: string) {
      tabs.delete(chatId)
      watching.delete(chatId)
    },
  }
}
