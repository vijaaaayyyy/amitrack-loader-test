// Email-verification stress flow for https://ami-track.vercel.app/
// No accounts.csv: each attempt generates fresh shuffled data with a standard @gmail.com pattern
// (AmiTrack only accepts Gmail addresses). No login calls — verification-email requests only.
const ATTEMPTS_PER_BOT = Number(process.env.ATTEMPTS_PER_BOT || 10);
const PROXY_ROTATE_URL = process.env.PROXY_ROTATE_URL || 'http://127.0.0.1:8899/rotate';

const FIRST_NAMES = ['Ravi', 'Mani', 'Vijay', 'Teja', 'Arjun', 'Neha', 'Sara', 'Kiran', 'Asha', 'Rahul', 'Ananya', 'Karthik', 'Sneha', 'Nikhil', 'Priya', 'Rohan'];
const LAST_NAMES = ['Kumar', 'Reddy', 'Sharma', 'Rao', 'Nair', 'Patel', 'Singh', 'Gupta', 'Varma', 'Iyer'];
const EMAIL_WORDS = ['student', 'scholar', 'campus', 'code', 'study', 'amitrack', 'future', 'bytes', 'quest', 'learner'];
const DIGITS = '0123456789';
const PASSWORD = 'Pass@1234'; // common standard password, >= 8 chars

function shuffle(list) {
  const arr = Array.from(list);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickSample(list, count) {
  return shuffle(list).slice(0, count).join('');
}

function generatedData(botTag, attempt) {
  const [first, last] = shuffle(FIRST_NAMES);
  const [wordA, wordB] = shuffle(EMAIL_WORDS);
  return {
    name: `${first} ${last}`,
    email: `${wordA}${wordB}${pickSample(DIGITS, 4)}${botTag}${attempt}@gmail.com`,
    password: PASSWORD
  };
}

function rotateUpstream() {
  return new Promise(resolve => {
    try {
      const http = require('http');
      const req = http.get(PROXY_ROTATE_URL, { timeout: 2000 }, res => { res.resume(); resolve(true); });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    } catch (e) { resolve(false); }
  });
}

async function runAmiTrackVerifyLoop(page, vuContext, events) {
  const botTag = String(vuContext.vars.$uuid || Math.random().toString(36).slice(2, 10))
    .replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase();

  events.emit('counter', 'custom.bots.started', 1);
  page.setDefaultTimeout(20000);

  await page.goto('https://ami-track.vercel.app/', { waitUntil: 'domcontentloaded', timeout: 60000 });

  for (let attempt = 1; attempt <= ATTEMPTS_PER_BOT; attempt++) {
    const data = generatedData(botTag, attempt);
    events.emit('counter', 'custom.attempts.total', 1);

    try {
      // Switch to Register tab from the login screen
      const registerLink = page.getByText('Register', { exact: true });
      if (await registerLink.isVisible().catch(() => false)) {
        await registerLink.click({ timeout: 8000 });
      }
      await page.locator('input[placeholder="Enter your full name"]').waitFor({ state: 'visible', timeout: 10000 });

      await page.locator('input[placeholder="Enter your full name"]').fill(data.name);
      await page.locator('input[placeholder="Enter your Gmail address"]').fill(data.email);
      await page.locator('input[placeholder="Minimum 8 characters"]').fill(data.password);
      await page.locator('input[placeholder="Re-enter your password"]').fill(data.password);

      let status = 'no_response';
      let body = {};
      let retryAfterHeader = null;
      const [resp] = await Promise.all([
        page.waitForResponse(r => r.url().includes('/api/auth/register'), { timeout: 45000 }).catch(() => null),
        page.getByRole('button', { name: 'Create Account' }).click({ timeout: 10000 }).catch(() => null)
      ]);
      if (resp) {
        status = resp.status();
        retryAfterHeader = resp.headers()['retry-after'];
        try { body = await resp.json(); } catch (e) { body = {}; }
      }

      const success = await page.locator('.auth-success').textContent().catch(() => '');
      const error = await page.locator('.auth-error').textContent().catch(() => '');
      const outcome = success ? 'verify_email_sent' : error ? 'error' : 'no_ui_outcome';

      events.emit('counter', `custom.register.status.${status}`, 1);
      events.emit('counter', `custom.register.outcome.${outcome}`, 1);
      if (retryAfterHeader && Number.isFinite(Number(retryAfterHeader))) {
        events.emit('histogram', 'custom.register.retry_after_header_seconds', Number(retryAfterHeader));
      }
      if (Number.isFinite(Number(body.retryAfterSeconds))) {
        events.emit('histogram', 'custom.register.retry_after_body_seconds', Number(body.retryAfterSeconds));
      }
      if (outcome !== 'verify_email_sent') {
        console.log(`[bot ${botTag} #${attempt}] status=${status} outcome=${outcome} msg="${(error || success).trim().slice(0, 140)}"`);
      }
    } catch (err) {
      events.emit('counter', 'custom.register.attempt_exception', 1);
      console.log(`[bot ${botTag} #${attempt}] exception: ${err.message.split('\n')[0].slice(0, 140)}`);
    }

    await rotateUpstream();
    await page.waitForTimeout(150 + Math.floor(Math.random() * 450));
  }

  events.emit('counter', 'custom.bots.completed', 1);
}

module.exports = { runAmiTrackVerifyLoop };
