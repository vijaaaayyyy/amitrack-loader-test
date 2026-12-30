// Node 20+. Run node qa/gmail-check.mjs from the project root.
// Only requests the Gmail profile. No tokens are saved.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'

async function connect() {
  const { installed } = JSON.parse(await readFile('credentials.json', 'utf8'))
  if (!installed?.client_id || !installed.client_secret) throw Error()
  const { client_id, client_secret } = installed
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const redirect_uri = 'http://127.0.0.1:' + server.address().port + '/'
  let timer
  try {
    const query = new URLSearchParams({
      client_id, redirect_uri, state, response_type: 'code', access_type: 'online',
      scope: 'https://www.googleapis.com/auth/gmail.metadata',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url')
    })
    console.log('Open this link locally and choose the QA account within three minutes:')
    console.log('https://accounts.google.com/o/oauth2/v2/auth?' + query)
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error()), 180000)
      server.on('request', (req, res) => {
        const url = URL.canParse(req.url, redirect_uri) ? new URL(req.url, redirect_uri) : null
        res.setHeader('Cache-Control', 'no-store')
        if (req.method !== 'GET' || url?.href.split('?')[0] !== redirect_uri ||
            url.searchParams.get('state') !== state) {
          res.writeHead(400).end('Invalid callback')
          return
        }
        res.end('Return to the terminal for the result.')
        const code = url.searchParams.get('code')
        if (!code || url.searchParams.has('error')) reject(Error())
        else resolve(code)
      })
    })
    const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(15000) })
    const token = await fetch('https://oauth2.googleapis.com/token', {
      ...options(), method: 'POST', body: new URLSearchParams({
        client_id, client_secret, code, redirect_uri, code_verifier: verifier,
        grant_type: 'authorization_code'
      })
    })
    if (!token.ok) return 'OAuth exchange failed. Check the Desktop client.'
    const { access_token } = await token.json()
    if (!access_token) throw Error()
    const profile = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress', {
      ...options(), headers: { Authorization: 'Bearer ' + access_token }
    })
    if (!profile.ok) return 'Gmail HTTP ' + profile.status + '. Check Gmail API enablement and consent.'
    if (!(await profile.json()).emailAddress) throw Error()
    return 'Gmail connected'
  } finally {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
  }
}
const result = await connect().catch(() => 'Check credentials.json, test user access, consent and connection.')
console.log(result)
if (result !== 'Gmail connected') process.exitCode = 1
