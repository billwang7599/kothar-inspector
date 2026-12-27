// The Activity as the Inspector's tab draws it: a line for each event, newest first. A chat can hold a thousand events
// with long texts, and the tab draws again as they come in, so only the newest are drawn at first, and an event's body
// and each text in it are made only once the user opens them.
import type { ActivityKind, ExtensionView, TimeWords } from '@kothar/extension-api'
import type { StoredEvent, StoredText } from './activity.ts'
import { localTime } from './time.ts'

// The newest events drawn at first, and how many more each Show more adds.
export const FIRST_SHOWN = 50
export const MORE_SHOWN = 200

export const KIND_LABELS: Record<ActivityKind, string> = {
  model: 'Model call',
  permission: 'Permission',
  turn: 'Turn changed',
  worker: 'Subagent',
  tool: 'Tool call',
  retry: 'Carried on',
  account: 'Account',
  other: 'Other',
}

// An event as the Activity shows it: one stored before labels, with the old kind 'browser', reads as the Browser
// extension's 'other' event it is now.
export const shownEvent = <E extends { kind: string; label?: string }>(event: E): E =>
  event.kind === 'browser' ? { ...event, kind: 'other', label: event.label ?? 'Browser' } : event
// What the Kind filter groups by and calls it: an event's own label, else its kind's.
export const filterOf = (event: { kind: string; label?: string }) => {
  const shown = shownEvent(event)
  return shown.label ? `label:${shown.label}` : shown.kind
}
const filterLabel = (filter: string) => (filter.startsWith('label:') ? filter.slice('label:'.length) : (KIND_LABELS[filter as ActivityKind] ?? filter))

const short = (chars: number) => {
  const tokens = Math.ceil(chars / 4)
  return tokens >= 1000 ? `~${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k` : `~${tokens}`
}

export type Shown = { event: StoredEvent; text: (hash: string) => string; where?: string }
export type Scope = 'chat' | 'space' | 'none'
// limit: how many events to draw. opened: the keys of the events and texts the user has open.
export type Drawing = { scope: Scope; kind: string; limit: number; opened: ReadonlySet<string> }

// A part that folds, with what's inside made only while it's open. Folding sends 'fold' with { key, open }.
const folding = (
  part: { key: string; title: string; badges: Extract<ExtensionView, { type: 'section' }>['badges'] },
  opened: ReadonlySet<string>,
  inside: () => ExtensionView[],
): ExtensionView => {
  const open = opened.has(part.key)
  return { type: 'section', ...part, fold: 'fold', open, children: open ? inside() : [] }
}

function eventBody({ event, text, where }: Shown, opened: ReadonlySet<string>, time: TimeWords): ExtensionView[] {
  const line = (value: string, tone: 'muted' | 'normal' | 'warning' = 'muted'): ExtensionView => ({ type: 'text', text: value, small: true, tone })
  const kept = (key: string, title: string, { hash, chars }: StoredText, maxLines: number) =>
    folding(
      { key: `${event.id}/${key}`, title, badges: [{ text: `${short(chars)} tokens`, tone: 'faint', hint: 'A rough estimate: about 4 characters a token' }] },
      opened,
      () => [{ type: 'code', text: text(hash), maxLines }],
    )
  return [
    line([filterLabel(filterOf(event)), ...(where ? [`in ${where}`] : []), localTime(time, event.at).full].join(' · ')),
    ...(event.rule ? [line(`Decided by: ${event.rule}`, 'normal')] : []),
    ...(event.model ? [line(`Model: ${event.model}`)] : []),
    ...(event.detail ? [{ type: 'code' as const, text: event.detail, maxLines: 8 }] : []),
    ...(event.sections ?? []).map((section, i) => kept(String(i), section.label, section, 40)),
    ...(event.result ? [kept('result', 'Result', event.result, 20)] : []),
    ...(event.stripped ? [line('What was sent is gone: it may have quoted a message you deleted.')] : []),
    ...(event.error ? [line(`Failed: ${event.error}`, 'warning')] : []),
  ]
}

function eventView(shown: Shown, opened: ReadonlySet<string>, time: TimeWords): ExtensionView {
  const { event } = shown
  const allowed = event.decision === 'allowed'
  const at = localTime(time, event.at, { seconds: true, today: false })
  return folding(
    {
      key: event.id,
      title: event.title,
      badges: [
        { text: event.by.name, tone: event.by.extension ? 'normal' : 'accent', hint: event.by.extension ? 'An extension' : 'Kothar itself' },
        ...(event.decision ? [{ text: allowed ? 'Allowed' : 'Denied', tone: allowed ? ('success' as const) : ('warning' as const) }] : []),
        ...(event.error ? [{ text: 'Failed', tone: 'warning' as const }] : []),
        { text: at.short, tone: 'faint', hint: at.full },
      ],
    },
    opened,
    () => eventBody(shown, opened, time),
  )
}

export const SCOPES: { scope: Scope; label: string; hint: string }[] = [
  { scope: 'chat', label: 'This chat', hint: 'What happened in this chat' },
  { scope: 'space', label: 'Whole space', hint: 'This space and its subagents' },
  { scope: 'none', label: 'Other', hint: 'Not tied to a chat: calls no chat asked for' },
]

export function activityView(events: Shown[], { scope, kind, limit, opened }: Drawing, time: TimeWords): ExtensionView {
  const filtered = events.filter(({ event }) => kind === 'all' || filterOf(event) === kind)
  const shown = filtered.slice(-limit).reverse()
  const left = filtered.length - shown.length
  const kinds = [...new Set(events.map(({ event }) => filterOf(event)))]
  return {
    type: 'stack',
    gap: 'normal',
    children: [
      { type: 'text', text: 'What Kothar and its extensions did on their own, outside the agent’s tool calls.', small: true, tone: 'muted' },
      {
        type: 'segmented',
        label: 'Whose activity',
        value: scope,
        action: 'scope',
        options: SCOPES.map(({ scope: s, label, hint }) => ({ value: s, label, hint })),
      },
      ...(kinds.length > 1
        ? [
            {
              type: 'segmented' as const,
              label: 'Kind of activity',
              value: kind,
              action: 'kind',
              options: [{ value: 'all', label: 'All' }, ...kinds.map((k) => ({ value: k, label: filterLabel(k) }))],
            },
          ]
        : []),
      ...(shown.length
        ? shown.map((event) => eventView(event, opened, time))
        : [{ type: 'empty' as const, text: 'Nothing yet. Model calls, permission answers and what extensions do on their own show here.' }]),
      ...(left
        ? [
            {
              type: 'row' as const,
              justify: 'between' as const,
              children: [
                { type: 'text' as const, text: `The newest ${shown.length} of ${filtered.length}`, small: true, tone: 'muted' as const },
                { type: 'button' as const, label: `Show ${Math.min(left, MORE_SHOWN)} more`, variant: 'ghost' as const, action: { name: 'more' } },
              ],
            },
          ]
        : []),
    ],
  }
}
