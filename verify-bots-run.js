// 10 email-verification bots, 10 tries per bot per round, non-stop until user stop.
// Each bot uses its own Webshare proxy IP; no login calls, only /api/auth/register.
// Fast mode: click "Create Account", read response status, immediately start next attempt
// (no waiting for account creation / verification email / success UI).
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = 'https://ami-track.vercel.app';
const CHROME = 'C:\\Users\\vijay\\AppData\\Local\\ms-playwright\\chromium-1234\\chrome-win64\\chrome.exe';
const LOG_FILE = path.join(__dirname, 'verify-bots-run.log');
const ALERT_FILE = path.join(__dirname, 'verify-bots-run-alert.txt');
const BOTS = Number(process.env.BOTS || 10);
const TRIES_PER_BOT = Number(process.env.TRIES || 10);
const GAP_MS = Number(process.env.GAP_MS || 250);

const PROXIES = fs.readFileSync('C:\\Users\\vijay\\Downloads\\Webshare 10 proxies.txt', 'utf8')
  .split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(line => {
    const [ip, port, username, password] = line.split(':');
    return { server: `http://${ip}:${port}`, username, password, ip };
  });

const FIRST_NAMES = ['Ravi', 'Mani', 'Vijay', 'Teja', 'Arjun', 'Neha', 'Sara', 'Kiran', 'Asha', 'Rahul', 'Ananya', 'Karthik', 'Sneha', 'Nikhil', 'Priya', 'Rohan'];
const LAST_NAMES = ['Kumar', 'Reddy', 'Sharma', 'Rao', 'Nair', 'Patel', 'Singh', 'Gupta', 'Varma', 'Iyer'];
const EMAIL_WORDS = ['student', 'scholar', 'campus', 'code', 'study', 'amitrack', 'future', 'bytes', 'quest', 'learner'];
const DIGITS = '0123456789';
const PASSWORD = 'Pass@1234';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => {
  const s = `[${new Date().toLocaleTimeString()}] ${a.join(' ')}`;
  fs.appendFileSync(LOG_FILE, s + '\n', 'utf8');
};
const lastAlerts = new Map();
const alert = (key, ...a) => {
  const now = Date.now();
  if (lastAlerts.has(key) && now - lastAlerts.get(key) < 20000) return;
  lastAlerts.set(key, now);
  const s = `[${new Date().toLocaleTimeString()}] WEBSITE ISSUE: ${a.join(' ')}`;
  fs.appendFileSync(ALERT_FILE, s + '\n', 'utf8');
  fs.appendFileSync(LOG_FILE, s + '\n', 'utf8');
  console.log(s);
};
fs.writeFileSync(LOG_FILE, '', 'utf8');
fs.writeFileSync(ALERT_FILE, '', 'utf8');

const shuffle = list => {
  const a = Array.from(list);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const pickSample = (list, n) => shuffle(list).slice(0, n).join('');
const generatedData = (botTag, round, attempt) => {
  const [first, last] = shuffle(FIRST_NAMES);
  const [wordA, wordB] = shuffle(EMAIL_WORDS);
  return {
    name: `${first} ${last}`,
    email: `${wordA}${wordB}${pickSample(DIGITS, 4)}${botTag}${round}${attempt}@gmail.com`,
    password: PASSWORD
  };
};

const global = { statuses: {}, attempts: 0, lastResponseAt: Date.now(), backoffUntil: 0 };
const noteStatus = st => { global.statuses[st] = (global.statuses[st] || 0) + 1; global.lastResponseAt = Date.now(); };

setInterval(() => {
  const idle = Math.round((Date.now() - global.lastResponseAt) / 1000);
  if (idle >= 45) alert('NO_RESPONSE', `NO RESPONSE from /api/auth/register for ${idle}s (site may be down/hung)`);
}, 15000).unref();

(async () => {
  log(`START ${BOTS} EMAIL-VERIFICATION BOTS x ${TRIES_PER_BOT} TRIES PER ROUND, NON-STOP (fast Create Account, 10 proxy IPs)`);
  const browser = await chromium.launch({ headless: false, executablePath: CHROME });

  const runBot = async (botIndex, proxy) => {
    const TAG = `B${botIndex + 1}`;
    const botTag = `${botIndex + 1}${Math.random().toString(36).slice(2, 5)}`.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const context = await browser.newContext({ proxy, viewport: { width: 800, height: 600 } });
    await context.route(/\.(png|jpg|jpeg|gif|svg|woff2?|css)$/i, r => r.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const fullName = page.locator('input[placeholder="Enter your full name"]');
    const registerLink = page.getByText('Register', { exact: true });

    const ensureForm = async () => {
      for (let i = 0; i < 4; i++) {
        if (await fullName.isVisible().catch(() => false)) return true;
        if (await registerLink.isVisible().catch(() => false)) {
          await registerLink.click({ timeout: 4000 }).catch(() => {});
        } else {
          await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await registerLink.first().click({ timeout: 5000 }).catch(() => {});
        }
        if (await fullName.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) return true;
      }
      return false;
    };

    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
    await ensureForm();
    log(TAG, 'READY via proxy IP', proxy.ip, 'form=', await fullName.isVisible().catch(() => false));

    let round = 0;
    while (true) {
      round++;
      const rStart = { attempts: 0, s201: 0, s429: 0, s5xx: 0 };
      for (let attempt = 1; attempt <= TRIES_PER_BOT; attempt++) {
        const backoff = global.backoffUntil - Date.now();
        if (backoff > 0) { await sleep(backoff + 200); }
        const data = generatedData(botTag, round, attempt);
        global.attempts++; rStart.attempts++;
        try {
          if (!(await ensureForm())) throw new Error('Register form not available');
          await fullName.fill(data.name);
          await page.locator('input[placeholder="Enter your Gmail address"]').fill(data.email);
          await page.locator('input[placeholder="Minimum 8 characters"]').fill(data.password);
          await page.locator('input[placeholder="Re-enter your password"]').fill(data.password);
          const onRegister = page.waitForResponse(r => r.url().includes('/api/auth/register'), { timeout: 15000 }).catch(() => null);
          await page.getByRole('button', { name: 'Create Account' }).click({ timeout: 6000, noWaitAfter: true });
          const resp = await onRegister;
          let status = 'no_response', msg = '';
          if (resp) {
            status = resp.status();
            noteStatus(status);
            try { msg = (await resp.json()).message || ''; } catch (e) { msg = ''; }
            if (status === 201) rStart.s201++;
            if (status === 429) {
              const ra = Number(resp.headers()['retry-after']) || 30;
              global.backoffUntil = Date.now() + Math.max(30, ra) * 1000;
              rStart.s429++;
              alert('429-' + TAG, TAG, `RATE LIMITED 429 retry-after=${ra}s msg="${msg.slice(0, 100)}"`);
            } else if (status >= 500) {
              rStart.s5xx++;
              alert('500-register', TAG, `SERVER ERROR ${status} msg="${msg.slice(0, 100)}"`);
            }
          } else {
            noteStatus('no_response');
            alert('no-response', TAG, 'NO RESPONSE on /api/auth/register (15s timeout)');
          }
          log(TAG, `R${round} #${attempt} status=${status} msg="${msg.trim().slice(0, 90)}"`);
        } catch (e) {
          noteStatus('exception');
          log(TAG, `R${round} #${attempt} LOCAL ISSUE: ${e.message.split('\n')[0].slice(0, 120)}`);
        }
        await sleep(GAP_MS + Math.floor(Math.random() * 250));
      }
      log(`ROUND DONE ${TAG} R${round} attempts=${rStart.attempts} 201=${rStart.s201} 429=${rStart.s429} 5xx=${rStart.s5xx} | GLOBAL attempts=${global.attempts} statuses=${JSON.stringify(global.statuses)}`);
    }
  };

  await Promise.allSettled(Array.from({ length: BOTS }, (_, i) => runBot(i, PROXIES[i % PROXIES.length])));
})().catch(e => {
  alert('FATAL', 'FATAL: ' + (e.stack || e.message).split('\n').slice(0, 3).join(' | '));
  process.exit(1);
});
