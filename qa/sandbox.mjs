// Node 20.6+. Read only the latest sandbox message list. Never open links.
import { pathToFileURL } from 'node:url'

export async function check(env, request = fetch) {
  const { MAILTRAP_ACCOUNT_ID: account, MAILTRAP_INBOX_ID: inbox,
    MAILTRAP_API_TOKEN: token, QA_SUBJECT: subject, QA_TO: to } = env
  if (!/^\d+$/.test(account) || !/^\d+$/.test(inbox) ||
      !token?.trim() || !subject?.trim() || !to?.trim()) return 'missing_configuration'
  try {
    const response = await request(
      `https://mailtrap.io/api/accounts/${account}/inboxes/${inbox}/messages`,
      { headers: { 'Api-Token': token, Accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(10000) })
    if (response.status === 429) return 'rate_limited'
    if (!response.ok) return 'http_' + response.status
    const messages = await response.json()
    if (!Array.isArray(messages)) return 'invalid_response'
    const matches = messages.filter(m => m?.to_email === to && m.subject === subject)
    return matches.length > 1 ? 'ambiguous' : matches.length ? 'matched' : 'no_match'
  } catch {
    return 'request_failed'
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === '--live') {
  const result = await check(process.env)
  console.log('sandbox_check,result\nmessage_metadata,' + result)
  if (result !== 'matched') process.exitCode = 1
}
