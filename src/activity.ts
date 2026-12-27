// The Inspector's Activity: what Kothar and its extensions did on their own (the core's onActivity stream), kept per
// chat in the chat's own storage, so it goes with the chat. Events are appended one line each, with every long text
// (what a model was sent, its reply) stored once by hash; the file is compacted to the last turns kept now and then.
// activity-view.ts draws it.
import { createHash } from 'node:crypto'
import type { ActivityEvent, ExtensionStorage } from '@kothar/extension-api'
import type { Fate } from './removed-messages.ts'

export const ACTIVITY_FILE = 'inspector/activity.jsonl'
export const ACTIVITY_TEXT_DIR = 'inspector/activity-text'
// Kept at most, whatever the turns: a chat that's busy outside turns (summaries) can't grow it without bound.
export const MAX_EVENTS = 1000

export type StoredText = { hash: string; chars: number }
export type StoredEvent = Omit<ActivityEvent, 'sections' | 'result'> & {
  sections?: (StoredText & { label: string })[]
  result?: StoredText
  // Its texts were taken out: they may have quoted a message the user deleted.
  stripped?: true
}

/** The event without what was sent and what came back, for one that may quote a message the user deleted. */
export function withoutTexts<E extends Pick<ActivityEvent, 'id'> & { sections?: unknown; result?: unknown; stripped?: true }>(event: E): E {
  if (event.sections === undefined && event.result === undefined) return event
  const { sections: _sections, result: _result, ...rest } = event
  return { ...rest, stripped: true } as E
}

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32)

export function parseEvents(text: string | undefined): StoredEvent[] {
  if (!text) return []
  const events: StoredEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line) as StoredEvent
      if (typeof event?.id === 'string' && typeof event.at === 'string' && typeof event.title === 'string') events.push(event)
    } catch {
      // A line cut off by a crash: skip it.
    }
  }
  return events
}

// The events of the last `turns` turns (and those since, outside any turn), at most MAX_EVENTS.
export function keptOf(events: StoredEvent[], turns: number) {
  const seen: string[] = []
  for (const event of events) if (event.turn && !seen.includes(event.turn)) seen.push(event.turn)
  let from = 0
  if (seen.length > turns) {
    const oldest = seen[seen.length - Math.max(1, turns)]!
    from = events.findIndex((event) => event.turn === oldest)
  }
  return events.slice(from).slice(-MAX_EVENTS)
}

// One storage's activity: a chat's (chatStorage) or the one for model calls not tied to a chat (the extension's own).
export function activityStore(storage: ExtensionStorage) {
  const text = (hash: string) => storage.read(`${ACTIVITY_TEXT_DIR}/${hash}.txt`) ?? ''
  const keep = (body: string): StoredText => {
    const hash = hashOf(body)
    const file = `${ACTIVITY_TEXT_DIR}/${hash}.txt`
    // The same instructions call after call (a summarizer's) are stored once.
    if (storage.read(file) === undefined) storage.write(file, body)
    return { hash, chars: body.length }
  }
  const read = () => parseEvents(storage.read(ACTIVITY_FILE))
  // The whole file again, without the texts nothing in it points at any more.
  const rewrite = (kept: StoredEvent[]) => {
    storage.write(ACTIVITY_FILE, kept.map((event) => JSON.stringify(event) + '\n').join(''))
    const used = new Set(kept.flatMap((event) => [...(event.sections ?? []), ...(event.result ? [event.result] : [])]).map((t) => `${t.hash}.txt`))
    for (const file of storage.list(ACTIVITY_TEXT_DIR)) if (!used.has(file.name)) storage.remove(`${ACTIVITY_TEXT_DIR}/${file.name}`)
  }
  const compact = (turns: number) => rewrite(keptOf(read(), turns))
  // Takes out what goes with messages the user deleted (fateOf); every other event stays as it was.
  const forget = (fate: Fate) => {
    const events = read()
    const fates = events.map(fate)
    if (fates.every((what) => what === 'keep')) return
    rewrite(events.filter((_, i) => fates[i] !== 'drop').map((event) => (fate(event) === 'strip' ? withoutTexts(event) : event)))
  }
  const add = (event: ActivityEvent) => {
    const { sections, result, ...rest } = event
    const stored: StoredEvent = {
      ...rest,
      ...(sections?.length && { sections: sections.map((section) => ({ label: section.label, ...keep(section.text) })) }),
      ...(result !== undefined && { result: keep(result) }),
    }
    storage.append(ACTIVITY_FILE, JSON.stringify(stored) + '\n')
  }
  return { read, text, add, compact, forget }
}
