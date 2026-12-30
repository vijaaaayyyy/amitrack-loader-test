import test from 'node:test'
import assert from 'node:assert/strict'
import { check } from './sandbox.mjs'
const config = { MAILTRAP_ACCOUNT_ID: '1', MAILTRAP_INBOX_ID: '2',
  MAILTRAP_API_TOKEN: 'dummy', QA_SUBJECT: 'QA run 42', QA_TO: 'one@example.test' }
const mail = { to_email: config.QA_TO, subject: config.QA_SUBJECT }
const other = { ...mail, to_email: 'two@example.test' }
for (const [name, body, expected] of [
  ['single', [mail], 'matched'], ['multiple recipients', [other, mail], 'matched'],
  ['wrong recipient', [other], 'no_match'], ['different run', [{ ...mail, subject: 'old' }], 'no_match'],
  ['duplicates', [mail, mail], 'ambiguous'], ['bad response', {}, 'invalid_response']
]) test(name, async () => assert.equal(await check(config, async () => Response.json(body)), expected))
test('stop on rate limit', async () => {
  let calls = 0
  assert.equal(await check(config, async () => {
    calls++
    return new Response(null, { status: 429 })
  }), 'rate_limited')
  assert.equal(calls, 1)
})
test('no request without configuration', async () => {
  assert.equal(await check({}, () => assert.fail()), 'missing_configuration')
})
