import type { ChatEntry } from '@kothar/extension-api'
import { expect, it } from 'vitest'
import { beganBy, fateOf } from './removed-messages.ts'

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()
const entry = (second: number, type: string, more: object = {}) => ({ at: at(second), type, ...more }) as unknown as ChatEntry
const gone = (second: number) => entry(second, 'entry.removed')
const inTurn = (second: number, turn: string) => ({ at: at(second), kind: 'permission', turn })
const rewrite = (second: number) => ({ at: at(second), kind: 'turn' })
const call = (second: number) => ({ at: at(second), kind: 'model' })
const removedIn = (log: ChatEntry[]) => fateOf(log, (i) => log[i]!.type === 'entry.removed')

// Three turns: messages at 10, 20 and 30, each ending 5 seconds later.
const turn = (start: number, message = entry(start, 'user.message', { text: 'x' }), reply = entry(start + 3, 'text.completed')) => [
  message,
  entry(start + 1, 'turn.started'),
  reply,
  entry(start + 5, 'turn.completed'),
]

it('takes the events of the turn a deleted message started, and no other turn’s', () => {
  const fate = removedIn([...turn(10), ...turn(20, gone(20)), ...turn(30)])
  expect([12, 22, 25, 32].map((s) => fate(inTurn(s, 't')))).toEqual(['keep', 'drop', 'drop', 'keep'])
  // A message is rewritten just before its turn is logged.
  expect([10, 20, 30].map((s) => fate(rewrite(s)))).toEqual(['keep', 'drop', 'keep'])
})

it('finds the turn from its deleted reply, a deleted note after it, or a message steered into it', () => {
  const reply = removedIn([...turn(10), ...turn(20, undefined, gone(23)), gone(26), ...turn(30)])
  expect([12, 22, 32].map((s) => reply(inTurn(s, 't')))).toEqual(['keep', 'drop', 'keep'])
  expect([20, 30].map((s) => reply(rewrite(s)))).toEqual(['drop', 'keep'])
  const steered = removedIn([...turn(10), entry(20, 'user.message'), entry(21, 'turn.started'), gone(22), entry(25, 'turn.completed'), ...turn(30)])
  expect([12, 22, 32].map((s) => steered(inTurn(s, 't')))).toEqual(['keep', 'drop', 'keep'])
})

it('takes one of several messages sent together', () => {
  const both = (first: ChatEntry, second: ChatEntry) => removedIn([...turn(10), first, second, entry(21, 'turn.started'), entry(25, 'turn.completed'), ...turn(30)])
  for (const fate of [both(gone(20), entry(20, 'user.message')), both(entry(20, 'user.message'), gone(20))]) {
    expect([12, 22, 32].map((s) => fate(inTurn(s, 't')))).toEqual(['keep', 'drop', 'keep'])
  }
})

it('takes every turn an Undo or Edit cut away, before and after a new message follows', () => {
  const cut = [...turn(10), gone(20), gone(21), gone(23), gone(25), gone(30), gone(31), gone(35)]
  for (const log of [cut, [...cut, ...turn(40)]]) {
    const fate = removedIn(log)
    expect([12, 22, 32].map((s) => fate(inTurn(s, 't')))).toEqual(['keep', 'drop', 'drop'])
  }
  expect(removedIn([...cut, ...turn(40)])(inTurn(42, 't'))).toBe('keep')
})

it('keeps later events but not the texts that may quote the message: a model call’s, not a permission’s', () => {
  const fate = removedIn([...turn(10), ...turn(20, gone(20)), ...turn(30)])
  expect([call(17), call(27), call(37), inTurn(32, 't'), rewrite(30)].map(fate)).toEqual(['keep', 'strip', 'strip', 'keep', 'keep'])
  expect(fateOf(turn(10), () => false)(call(11))).toBe('keep')
})

it('knows a model call that began before a deletion by how long it took', () => {
  expect(beganBy({ ...call(30), detail: '12.3 s, asked for JSON' }, at(20))).toBe(true)
  expect(beganBy({ ...call(30), detail: '2.0 s' }, at(20))).toBe(false)
  expect(beganBy({ ...call(30), detail: 'something else' }, at(20))).toBe(false)
})
