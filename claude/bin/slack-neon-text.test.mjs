import assert from 'node:assert/strict'
import test from 'node:test'
import { draftInterim, parseInterim } from './slack-eyes.mjs'
import { draftVoiceProfile } from './csm-eyes.mjs'
import { SLACK_TEXT_MODEL } from './slack-neon-text.mjs'

test('interim output cannot omit the decision flag or supply it as text', () => {
  assert.throws(() => parseInterim('{"reply":"still looking"}'))
  assert.throws(() => parseInterim('{"reply":"still looking","asks_liam_to_decide":"false"}'))
  assert.deepEqual(parseInterim('```json\n{"reply":"","asks_liam_to_decide":true}\n```'), { reply: '', asks_liam_to_decide: true })
})

test(`both text jobs run on ${SLACK_TEXT_MODEL}`, { skip: process.env.SLACK_NEON_SMOKE !== '1' }, () => {
  assert.match(draftVoiceProfile('Write the Markdown heading # Synthetic voice and one fictional sentence.'), /^# Synthetic voice/)
  const result = draftInterim('Synthetic test: a fictional teammate asked for an update. Set reply to still looking and asks_liam_to_decide to false.')
  assert.match(result.reply, /looking/)
  assert.equal(result.asks_liam_to_decide, false)
})
