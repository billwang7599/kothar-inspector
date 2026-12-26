// Keeps the Activity as it happens, and takes out what belongs to messages the user deletes: with each deletion, and at
// each start for any deleted while the Inspector was off, or before it removed them.
import type { ActivityEvent, ExtensionHost, ExtensionStorage } from '@kothar/extension-api'
import { activityStore, withoutTexts } from './activity.ts'
import { beganBy, type Fate, fateOf } from './removed-messages.ts'

// Compacted to the turns kept after this many events are added to one chat's Activity.
const COMPACT_EVERY = 100
// The deleted entries of a chat's log that its Activity has already been cleared of.
export const CLEARED_FILE = 'inspector/cleared.json'

export function createActivityLog() {
  // Events added per store since its compaction.
  const added = new Map<string, number>()
  // When the user last deleted messages from a chat: a model call begun before then may still quote them when it ends.
  const deletedAt = new Map<string, string>()
  let stopped = false

  const record = (host: ExtensionHost, event: ActivityEvent, keep: number) => {
    const store = activityStore(event.chatId === undefined ? host.storage : host.chatStorage(event.chatId))
    const key = event.chatId ?? ''
    const deleted = deletedAt.get(key)
    store.add(deleted !== undefined && beganBy(event, deleted) ? withoutTexts(event) : event)
    const count = (added.get(key) ?? 0) + 1
    if (count >= COMPACT_EVERY) store.compact(keep)
    added.set(key, count % COMPACT_EVERY)
  }

  const clearedOf = (storage: ExtensionStorage): Set<number> => {
    try {
      return new Set(JSON.parse(storage.read(CLEARED_FILE) ?? '[]') as number[])
    } catch {
      return new Set()
    }
  }

  // Clears a chat's Activity of what belongs to its deleted messages that hasn't been cleared yet, and says which
  // events that was (fate) and when the oldest of those messages was logged.
  const clear = (host: ExtensionHost, chatId: string): { fate: Fate; since: string } | undefined => {
    const entries = host.read(chatId)
    const removed = entries.flatMap((entry, i) => (entry.type === 'entry.removed' ? [i] : []))
    if (!removed.length) return undefined
    const storage = host.chatStorage(chatId)
    const cleared = clearedOf(storage)
    const left = new Set(removed.filter((entry) => !cleared.has(entry)))
    if (!left.size) return undefined
    const fate = fateOf(entries, (entry) => left.has(entry))
    activityStore(storage).forget(fate)
    storage.write(CLEARED_FILE, JSON.stringify(removed))
    return { fate, since: entries[Math.min(...left)]!.at }
  }

  return {
    record,
    messagesRemoved(host: ExtensionHost, chatId: string) {
      deletedAt.set(chatId, host.now().toISOString())
      clear(host, chatId)
    },
    /** Clears every chat, one at a time so nothing waits on it. found: told of each chat that had something to clear. */
    async clearAll(host: ExtensionHost, found: (chatId: string, fate: Fate, since: string) => void) {
      stopped = false
      for (const { chatId } of host.everyChatStorage()) {
        await new Promise((resolve) => setImmediate(resolve))
        if (stopped) return
        try {
          const cleared = clear(host, chatId)
          if (cleared) found(chatId, cleared.fate, cleared.since)
        } catch {
          // The chat went meanwhile, and its Activity with it.
        }
      }
    },
    stop: () => void (stopped = true),
    chatRemoved(chatId: string) {
      added.delete(chatId)
      deletedAt.delete(chatId)
    },
  }
}
