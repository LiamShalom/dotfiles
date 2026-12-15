import test from 'node:test'
import assert from 'node:assert/strict'
import { prRefs, unreleased, DEFAULT_REPO } from './unreleased-prs.mjs'
import { unreleasedPrs, unreleasedPrompt } from './slack-eyes.mjs'

const NOW = Date.parse('2026-12-15T12:00:00Z')
const states = {
  16626: { state: 'open', mergedAt: null },
  16000: { state: 'closed', mergedAt: '2026-12-14T09:00:00Z' },
  16700: { state: 'closed', mergedAt: '2026-12-15T11:45:00Z' },
  16701: { state: 'closed', mergedAt: null },
}
const lookup = ({ number }) => {
  if (!states[number]) throw new Error('not found')
  return states[number]
}

test('finds PRs by number and by link, once each', () => {
  assert.deepEqual(prRefs('PR #16626 (https://github.com/SideShiftApp/sideshift-monorepo/pull/16626) and https://github.com/SideShiftApp/sideshift-mobile/pull/558'), [
    { repo: 'SideShiftApp/sideshift-monorepo', number: 16626 },
    { repo: 'SideShiftApp/sideshift-mobile', number: 558 },
  ])
  assert.deepEqual(prRefs('channel #general, colour #fff, 2 items'), [])
})

test('open, closed-unmerged, freshly merged and unreadable PRs are not live; an old merge is', () => {
  const found = unreleased([16626, 16000, 16700, 16701, 99999].map((number) => ({ repo: DEFAULT_REPO, number })), lookup, NOW)
  assert.deepEqual(found.map((p) => [p.number, p.why]), [
    [16626, 'it is not merged'],
    [16700, 'it merged under 40 minutes ago and may not be deployed yet'],
    [16701, 'it was closed without merging'],
    [99999, 'its state could not be read'],
  ])
})

test('the Kate thread: a reply resting on an open PR is sent back before it posts', () => {
  const out = {
    status: 'done',
    summary: 'Sidekick kept using an expired key. PR #16626 falls back to SideShift usage; not merged.',
    reply: 'Fixed, Sidekick now switches to your credit by itself when a key stops working.',
  }
  const prs = unreleasedPrs(out, lookup)
  assert.deepEqual(prs.map((p) => p.number), [16626])
  assert.match(unreleasedPrompt(prs), /has not been posted/)
  assert.match(unreleasedPrompt(prs), /#16626: it is not merged/)
})

test('a reply about live work only goes out', () => {
  assert.deepEqual(unreleasedPrs({ status: 'done', summary: 'Merged #16000 yesterday.', reply: 'Fixed and live.' }, lookup), [])
})
