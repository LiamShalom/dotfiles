import assert from 'node:assert/strict'
import test from 'node:test'
import { draftInterim, parseInterim } from './slack-eyes.mjs'
import { draftVoiceProfile } from './csm-eyes.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SLACK_TEXT_MODEL, slackRunner } from './slack-neon-text.mjs'

test('the next Slack draft follows the saved Board runner without a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'slack-runner-test-'))
  try {
    const file = join(dir, 'config.json')
    assert.equal(slackRunner(file), 'claude')
    for (const runner of ['agy', 'claude']) {
      writeFileSync(file, JSON.stringify({ slackTriage: { runner } }))
      assert.equal(slackRunner(file), runner)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('interim output cannot omit the decision flag or supply it as text', () => {
  assert.throws(() => parseInterim('{"reply":"still looking"}'))
  assert.throws(() => parseInterim('{"reply":"still looking","asks_liam_to_decide":"false"}'))
  assert.deepEqual(parseInterim('```json\n{"reply":"","asks_liam_to_decide":true}\n```'), { reply: '', asks_liam_to_decide: true })
})

test(`both text jobs run on ${SLACK_TEXT_MODEL}`, { skip: process.env.SLACK_NEON_SMOKE !== '1' }, () => {
  assert.match(draftVoiceProfile('Write the Markdown heading # Synthetic voice and one fictional sentence.', 'agy'), /^# Synthetic voice/)
  const result = draftInterim('Synthetic test: a fictional teammate asked for an update. Set reply to still looking and asks_liam_to_decide to false.', 'agy')
  assert.match(result.reply, /looking/)
  assert.equal(result.asks_liam_to_decide, false)
})
