// Which of the Activity's events go with messages the user deleted. The log keeps a deleted entry's place and time
// (entry.removed), so the turn it was part of can still be found.
import type { ChatEntry } from '@kothar/extension-api'

type Dated = { at: string; kind: string; turn?: string; detail?: string }

// before: when the last entry ahead of the turn was logged. end: when the turn ended; undefined while it hasn't.
type Span = { before?: string; start: string; end?: string; removed: boolean }

const startsTurn = (entry: ChatEntry) => (entry.type === 'user.message' && !entry.midTurn) || (entry.type === 'worker.report' && !entry.quiet)

// The log's turns, each from its messages (logged together, so at one time) to its end. Removed entries after a turn's
// end begin a span of their own, which the next turn joins if they were its message: they may be a whole undone turn.
export function turnSpans(entries: readonly ChatEntry[], isRemoved: (entry: number) => boolean): Span[] {
  const spans: Span[] = []
  let open = false
  let before: string | undefined
  entries.forEach((entry, i) => {
    const last = spans.at(-1)
    const begins = startsTurn(entry) ? !(open && last?.start === entry.at) : !open && (entry.type === 'entry.removed' || entry.type === 'turn.started')
    if (begins) {
      spans.push({ before, start: entry.at, removed: false })
      open = true
    }
    const span = spans.at(-1)
    if (span && open) {
      span.end = entry.at
      if (isRemoved(i)) span.removed = true
      if (entry.type === 'turn.completed') open = false
    }
    before = entry.at
  })
  if (open) spans.at(-1)!.end = undefined
  return spans
}

export type Fate = (event: Dated) => 'drop' | 'strip' | 'keep'

/**
 * What to do with an event now that the entries isRemoved names are gone. 'drop': it's of a turn they were part of.
 * 'strip': it came later, and what a model was sent then may quote them. 'keep': neither.
 */
export function fateOf(entries: readonly ChatEntry[], isRemoved: (entry: number) => boolean): Fate {
  const since = entries.find((_, i) => isRemoved(i))?.at
  if (since === undefined) return () => 'keep'
  const gone = turnSpans(entries, isRemoved).filter((span) => span.removed)
  return (event) => {
    const inTurn = gone.some((span) =>
      event.turn
        ? event.at >= span.start && (span.end === undefined || event.at <= span.end)
        : // A message is rewritten just before its turn is logged, so that event names no turn yet.
          event.kind === 'turn' && event.at >= (span.before ?? '') && event.at <= span.start,
    )
    if (inTurn) return 'drop'
    return event.at >= since && mayQuote(event) ? 'strip' : 'keep'
  }
}

// A permission answer and a later message's own rewrite show what's still in the chat; other texts (a summary's prompt,
// a subagent's task) are written from the chat so far.
const mayQuote = (event: Dated) => event.kind !== 'permission' && event.kind !== 'turn'

/** Whether a model call that just ended had begun by `at`, going by how long it says it took ("12.3 s, …"). */
export function beganBy(event: Dated, at: string): boolean {
  const took = event.kind === 'model' ? /^([\d.]+) s\b/.exec(event.detail ?? '')?.[1] : undefined
  // Its time is rounded to a tenth of a second.
  return took !== undefined && Date.parse(event.at) - Number(took) * 1000 - 100 <= Date.parse(at)
}
