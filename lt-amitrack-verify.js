// AmiTrack verification-email loop on LambdaTest / TestMu AI cloud browsers.
// Each cloud session egresses from a LambdaTest IP — no local proxies needed.
// Reads LT_USERNAME and LT_ACCESS_KEY from environment or .env in this folder.
// Usage: node lt-amitrack-verify.js
// Env: LT_SESSIONS (default 10), ATTEMPTS_PER_BOT (default 3),
//      TARGET_201 (default 100), ROUND_GAP_MS (default 3000)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { runAmiTrackVerifyLoop } = require('./bot-flow-amitrack-verify');

// Load .env without extra dependencies
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const USER = process.env.LT_USERNAME || 'vijaypeddenti434';
const KEY = process.env.LT_ACCESS_KEY || '';
const SESSIONS = Number(process.env.LT_SESSIONS || 10);
const ATTEMPTS_PER_BOT = Number(process.env.ATTEMPTS_PER_BOT || 3);
const TARGET_201 = Number(process.env.TARGET_201 || 0); // 0 = unlimited (run as long as possible)
const ROUND_GAP_MS = Number(process.env.ROUND_GAP_MS || 3000);
const SUMMARY_FILE = path.join(__dirname, 'lt-amitrack-summary.log');

if (!KEY || KEY.includes('PASTE_YOUR')) {
  console.error('Missing LT_ACCESS_KEY. Put LT_USERNAME and LT_ACCESS_KEY in .env or environment variables.');
  process.exit(1);
}

const totals = { attempts: 0, s201: 0, s429: 0, s500: 0, other: 0, exceptions: 0 };
let round = 0;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function log(msg) {
  const line = `[${new Date().toLocaleTimeString('en-IN', { hour12: false })}] ${msg}`;
  console.log(line);
  fs.appendFileSync(SUMMARY_FILE, line + '\n', 'utf8');
}
function makeEvents() {
  const m = { attempts: 0, s201: 0, s429: 0, s500: 0, other: 0, exceptions: 0 };
  const events = {
    emit(type, name, value) {
      if (type !== 'counter') return;
      if (name === 'custom.attempts.total') m.attempts += value;
      else if (name === 'custom.register.status.201') m.s201 += value;
      else if (name === 'custom.register.status.429') m.s429 += value;
      else if (name === 'custom.register.status.500') m.s500 += value;
      else if (name === 'custom.register.attempt_exception') m.exceptions += value;
      else if (name.startsWith('custom.register.status.')) m.other += value;
    }
  };
  return { m, events };
}

async function runSession(sessionIndex) {
  const capabilities = {
    browserName: 'Chrome',
    browserVersion: 'latest',
    'LT:Options': {
      platform: 'Windows 11',
      build: 'AmiTrack Verification Load',
      name: `ami-verify-r${round}-s${sessionIndex + 1}`,
      user: USER,
      accessKey: KEY,
      network: true,
      video: false,
      console: false,
      playwrightClientVersion: '1.66.1'
    }
  };
  const wsEndpoint = `wss://cdp.lambdatest.com/playwright?capabilities=${encodeURIComponent(JSON.stringify(capabilities))}`;
  let browser;
  try {
    browser = await chromium.connect({ wsEndpoint, timeout: 90000 });
    const page = await browser.newPage();
    const ip = await page.evaluate(async () => {
      try { return (await (await fetch('https://api.ipify.org?format=json')).json()).ip; }
      catch (e) { return 'n/a'; }
    }).catch(() => 'n/a');
    const { m, events } = makeEvents();
    process.env.ATTEMPTS_PER_BOT = String(ATTEMPTS_PER_BOT);
    await runAmiTrackVerifyLoop(page, { vars: { $uuid: `lt${round}${sessionIndex}` } }, events);
    return { ip, ...m };
  } catch (e) {
    log(`  session ${sessionIndex + 1} CONNECT/RUN ERROR: ${e.message.split('\n')[0].slice(0, 160)}`);
    return { ip: 'error', attempts: 0, s201: 0, s429: 0, s500: 0, other: 0, exceptions: 1 };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

(async () => {
  fs.writeFileSync(SUMMARY_FILE, '', 'utf8');
  log(`LambdaTest AmiTrack clicker: ${SESSIONS} cloud browsers x ${ATTEMPTS_PER_BOT} tries/round, target ${TARGET_201}x201`);
  while (true) {
    round++;
    const t0 = Date.now();
    const results = await Promise.all(Array.from({ length: SESSIONS }, (_, i) => runSession(i)));
    const sum = results.reduce((a, r) => ({
      attempts: a.attempts + r.attempts, s201: a.s201 + r.s201,
      s429: a.s429 + r.s429, s500: a.s500 + r.s500,
      other: a.other + r.other, exceptions: a.exceptions + r.exceptions
    }), { attempts: 0, s201: 0, s429: 0, s500: 0, other: 0, exceptions: 0 });
    totals.attempts += sum.attempts; totals.s201 += sum.s201;
    totals.s429 += sum.s429; totals.s500 += sum.s500;
    totals.other += sum.other; totals.exceptions += sum.exceptions;
    const ips = [...new Set(results.map(r => r.ip))];
    const perSession = results.map(r => `${r.ip}:${r.s201}x201`).join(' ');
    log(`ROUND ${round} (${((Date.now() - t0) / 1000).toFixed(0)}s) attempts=${sum.attempts} 201=${sum.s201} 429=${sum.s429} 500=${sum.s500} errors=${sum.exceptions} | uniqueIPs=${ips.length} | ${perSession}`);
    log(`CUMULATIVE attempts=${totals.attempts} 201=${totals.s201} 429=${totals.s429} 500=${totals.s500} errors=${totals.exceptions}`);
    if (TARGET_201 > 0 && totals.s201 >= TARGET_201) {
      log(`TARGET REACHED: ${totals.s201} verification emails sent. Stopping.`);
      break;
    }
    await sleep(ROUND_GAP_MS);
  }
})().catch(e => { log('FATAL ' + e.message); process.exit(1); });
