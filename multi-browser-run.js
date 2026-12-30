// THREE visible browsers (Chromium, Google Chrome, Microsoft Edge), each with its own
// login and full-details ADD + DELETE loop (courses, marks, grades, open elective, timetable).
// No query limit. Stops only on user kill; alerts written on any crash / no response / 5xx / 429.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = 'https://ami-track.vercel.app';
const LOG_FILE = path.join(__dirname, 'multi-browser-run.log');
const ALERT_FILE = path.join(__dirname, 'multi-browser-run-alert.txt');
const PACE_MS = Number(process.env.PACE_MS || 150);
const VISUAL_HOLD_MS = Number(process.env.VISUAL_HOLD_MS || 500);
const CYCLE_GAP_MS = Number(process.env.CYCLE_GAP_MS || 800);
const TOKEN_REFRESH_MS = 12 * 60 * 1000; // JWT lifetime is 15 min; renew well before expiry without excess logins

const PROXIES = fs.readFileSync('C:\\Users\\vijay\\Downloads\\Webshare 10 proxies.txt', 'utf8')
  .split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(line => {
    const [ip, port, username, password] = line.split(':');
    return { server: `http://${ip}:${port}`, username, password, ip };
  });

const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)
  .filter(l => l.trim() && !l.startsWith('#')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
const curriculum = JSON.parse(fs.readFileSync(path.join(__dirname, 'app-curriculum.json'), 'utf8'));
const pdf = JSON.parse(fs.readFileSync(path.join(__dirname, 'curriculum-courses.json'), 'utf8'));

const BROWSERS = [
  { name: 'CHROMIUM', exe: 'C:\\Users\\vijay\\AppData\\Local\\ms-playwright\\chromium-1234\\chrome-win64\\chrome.exe' },
  { name: 'CHROME', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { name: 'EDGE', exe: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (tag, ...a) => {
  const s = `[${new Date().toLocaleTimeString()}] [${tag}] ${a.join(' ')}`;
  fs.appendFileSync(LOG_FILE, s + '\n', 'utf8'); console.log(s);
};
const lastAlerts = new Map();
const alert = (tag, ...a) => {
  const key = tag + '|' + a.join(' ').replace(/\d+/g, '#');
  const now = Date.now();
  if (lastAlerts.has(key) && now - lastAlerts.get(key) < 20000) return;
  lastAlerts.set(key, now);
  const s = `[${new Date().toLocaleTimeString()}] [${tag}] WEBSITE ISSUE: ${a.join(' ')}`;
  fs.appendFileSync(ALERT_FILE, s + '\n', 'utf8');
  fs.appendFileSync(LOG_FILE, s + '\n', 'utf8'); console.log(s);
};
fs.writeFileSync(LOG_FILE, '', 'utf8');
fs.writeFileSync(ALERT_FILE, '', 'utf8');

const global = { api: {}, siteFailures: 0, lastSuccessAt: Date.now(), backoffUntil: 0, loginCooldownUntil: 0 };
let refreshChain = Promise.resolve();
const singleFlight = fn => {
  const run = refreshChain.then(fn, fn);
  refreshChain = run.catch(() => {});
  return run;
};
// All browsers share one Semester 1 row: serialize writes so concurrent PUTs don't trigger 500s.
let lockChain = Promise.resolve();
const withWriteLock = fn => {
  const run = lockChain.then(fn, fn);
  lockChain = run.catch(() => {});
  return run;
};
const THEORY_SLOTS = ['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1', 'A2', 'B2', 'C2', 'D2', 'E2', 'F2', 'G2'];
const EXTRA_SLOTS = ['TA1', 'TB1', 'TC1', 'TA2', 'TB2', 'TC2'];
const FACULTY = ['Dr. A Sharma', 'Dr. B Rao', 'Dr. C Nair', 'Dr. D Menon', 'Dr. E Kumar', 'Dr. F Singh'];
const GRADES = ['S', 'A', 'B', 'C', 'D', 'E', 'F'];
const labSlot = n => `L${2 * n + 1}+L${2 * n + 2}`;

const makePayload = cycle => curriculum.map((c, idx) => {
  const type = idx % 5 === 0 ? 'Lab' : idx % 3 === 0 ? 'Theory + Lab' : 'Theory';
  const tSlot = THEORY_SLOTS[(idx + cycle) % THEORY_SLOTS.length];
  const labN = (idx + cycle) % 20;
  const labDur = idx % 2 === 0 ? '4' : '2';
  const grade = GRADES[(idx + cycle) % GRADES.length];
  const completed = (idx + cycle) % 4 === 0;
  const out = {
    code: c.code, title: c.title, credits: c.credits, basket: c.basket,
    completed, grade: completed ? grade : '',
    ...(completed && ['E', 'F'].includes(grade) ? { resultStatus: grade === 'F' ? 'Fail' : 'Pass' } : {})
  };
  if (type !== 'Lab') {
    out.courseType = type;
    out.theoryFaculty = FACULTY[(idx + cycle) % FACULTY.length];
    out.theorySlot = (cycle % 4 === 3 && idx === 0) ? 'A1' : tSlot;
    out.additionalTheorySlot = (idx + cycle) % 3 === 0
      ? (tSlot.endsWith('1') ? EXTRA_SLOTS[(idx + cycle) % 3] : EXTRA_SLOTS[3 + ((idx + cycle) % 3)])
      : '';
  }
  if (type !== 'Theory') {
    out.labFaculty = FACULTY[(idx + cycle + 2) % FACULTY.length];
    out.labDuration = type === 'Lab' ? '2' : labDur;
    out.labSlot = labSlot(labN);
    if (type === 'Theory + Lab' && labDur === '4') out.labSlot2 = labSlot((labN + 1) % 20);
  }
  return out;
});
const makeMarks = (cycle, courses) => Object.fromEntries(
  courses.filter(c => c.courseType !== 'Lab').map((c, idx) => [c.code, {
    ca1: (idx * 7 + cycle * 3) % 51,
    ca2: (idx * 5 + cycle * 2 + 10) % 51,
    ca3: (idx * 3 + cycle + 20) % 51
  }])
);

const setSelect = async (row, labels, value) => {
  const wanted = Array.isArray(labels) ? labels : [labels];
  const selects = row.locator('select');
  const n = await selects.count();
  for (let i = 0; i < n; i++) {
    const lbl = await selects.nth(i).evaluate(e => e.previousElementSibling?.tagName === 'LABEL' ? e.previousElementSibling.textContent.trim() : '');
    if (wanted.includes(lbl)) { await selects.nth(i).selectOption(value); return true; }
  }
  throw new Error(`select not found: ${wanted.join('/')}`);
};
const setInput = async (row, labelText, value) => {
  const inputs = row.locator('input[type="text"]');
  const n = await inputs.count();
  for (let i = 0; i < n; i++) {
    const lbl = await inputs.nth(i).evaluate(e => e.previousElementSibling?.tagName === 'LABEL' ? e.previousElementSibling.textContent.trim() : '');
    if (lbl === labelText) { await inputs.nth(i).fill(value); return true; }
  }
  throw new Error(`input not found: ${labelText}`);
};

const runWorker = async (browserCfg, index, bootAttempt = 1) => {
  const TAG = browserCfg.name;
  const stats = { api: {}, queries: 0, adds: 0, deletes: 0, marksAdds: 0, marksDeletes: 0, cycles: 0, ui: 0, errors: [], generated: 0, conflicts: 0, sessionRefreshes: 0 };
  let browser, page, token = null, loggedInAt = Date.now(), needsRefresh = false;
  try {
    // Direct home IP for the 3 logged-in browsers: keeps login traffic separate from
    // the 10 Webshare proxy IPs used by the email-verification bots (no shared-IP 429s).
    browser = await chromium.launch({ headless: false, executablePath: browserCfg.exe });
    page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
    log(TAG, 'VISIBLE BROWSER LAUNCHED (direct IP)');
    page.on('response', async r => {
      if (!r.url().includes('/api/')) return;
      stats.queries++;
      const st = r.status();
      const method = r.request().method();
      const url = r.url().replace(BASE, '');
      stats.api[st] = (stats.api[st] || 0) + 1;
      global.api[st] = (global.api[st] || 0) + 1;
      if (method === 'POST' && url === '/api/auth/login') {
        if (st === 200) { try { token = (await r.json()).access_token; } catch (e) {} }
        if (st === 429) { global.loginCooldownUntil = Date.now() + 60000; }
      }
      if (st >= 200 && st < 400) global.lastSuccessAt = Date.now();
      if (st === 401) needsRefresh = true;
      if (st >= 500 || st === 429) {
        global.siteFailures++;
        global.backoffUntil = Date.now() + 10000;
        alert(TAG, `PAGE/API ${st} on ${method} ${url}`);
      }
    });
    page.on('requestfailed', req => {
      const errText = req.failure()?.errorText || 'unknown';
      if (errText.includes('ERR_ABORTED') || errText.includes('ERR_BLOCKED_BY_CLIENT')) return;
      if (!req.url().includes('/api/') && req.resourceType() !== 'document') return;
      global.siteFailures++;
      alert(TAG, `PAGE REQUEST FAILED ${req.url().replace(BASE, '')}: ${errText}`);
    });
    page.on('dialog', d => { log(TAG, 'DIALOG:', d.message()); d.accept(); });

    const clickNav = sec => page.getByText(sec, { exact: true }).first().click({ timeout: 10000 });
    const showSemester1 = async label => {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
      await clickNav('Semesters'); await sleep(100);
      await page.getByText('Semester 1', { exact: false }).first().click({ timeout: 10000 }); await sleep(100);
      const count = await page.locator('.selected-course').count();
      log(TAG, `VISIBLE ${label}: Semester 1 shows ${count} courses`);
      return count;
    };
    const login = async force => {
      let lastErr;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const cd = global.loginCooldownUntil - Date.now();
        if (cd > 0) { log(TAG, 'LOGIN COOLDOWN', Math.round(cd / 1000) + 's'); await sleep(cd + 500); }
        const spacing = 10000 - (Date.now() - (global.lastLoginAt || 0));
        if (spacing > 0) await sleep(spacing);
        const before = global.loginCooldownUntil;
        try {
          if (force) {
            await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
            await page.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} }).catch(() => {});
          }
          await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
          const email = page.locator('input[placeholder="Enter your email"]');
          if (await email.count() && await email.first().isVisible()) {
            await email.first().fill(env.APP_EMAIL);
            await page.locator('input[placeholder="Enter your password"]').fill(env.APP_PASSWORD);
            global.lastLoginAt = Date.now();
            await page.getByRole('button', { name: 'Sign In' }).click();
            await page.waitForTimeout(1800);
          }
          if (token) {
            loggedInAt = Date.now(); global.lastSuccessAt = Date.now(); needsRefresh = false;
            log(TAG, 'LOGGED IN');
            return;
          }
          if (global.loginCooldownUntil > before) {
            lastErr = new Error('Login 429 cooldown');
            break; // honor rate limit, do not retry-storm
          }
          lastErr = new Error('Login did not return token');
        } catch (e) {
          lastErr = e;
          log(TAG, 'LOGIN RETRY', attempt, e.message.split('\n')[0]);
          await sleep(2500 * attempt);
        }
      }
      throw lastErr;
    };
    const refreshSession = async reason => singleFlight(async () => {
      log(TAG, 'SESSION REFRESH:', reason);
      stats.sessionRefreshes++; token = null;
      await login(true);
      await showSemester1('AFTER SESSION REFRESH');
    });
    const callApi = async (method, endpoint, body, isRetry = false) => {
      let r, text;
      try {
        r = await page.request.fetch(BASE + endpoint, {
          method,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          data: body ? JSON.stringify(body) : undefined,
          timeout: 15000
        });
        text = await r.text();
      } catch (e) {
        stats.queries++; global.siteFailures++; global.backoffUntil = Date.now() + 8000;
        alert(TAG, `NO RESPONSE / TIMEOUT on ${method} ${endpoint}: ${e.message.split('\n')[0]}`);
        return { status: 0, text: '' };
      }
      stats.queries++;
      const st = r.status();
      stats.api[st] = (stats.api[st] || 0) + 1;
      if (st === 401 && !isRetry) {
        log(TAG, 'SESSION 401 -> re-login + retry');
        await refreshSession('401');
        return callApi(method, endpoint, body, true);
      } else if (st >= 500 || st === 429) {
        global.siteFailures++; global.backoffUntil = Date.now() + 8000;
        alert(TAG, `SERVER ${st} on ${method} ${endpoint}: ${text.slice(0, 140)}`);
      } else if (st >= 400) {
        log(TAG, 'HTTP', st, method, endpoint, text.slice(0, 100));
      } else {
        global.lastSuccessAt = Date.now();
      }
      return { status: st, text };
    };
    await login(true);
    if (index === 0) {
      const c = await callApi('PUT', '/api/academic/semesters/1', { courses: [] });
      const m = await callApi('PUT', '/api/marks/1', { marks: {} });
      log(TAG, 'STARTUP CLEANUP courses=', c.status, 'marks=', m.status);
    }
    await showSemester1('INITIAL');

    const search = page.locator('input[placeholder="Search by course name or course code..."]');
    const uiDetailsCycle = async cycle => {
      try {
      const picked = [0, 1, 2].map(i => curriculum[(cycle * 3 + i + index * 17) % curriculum.length]);
      for (const c of picked) {
        await search.fill(c.code); await sleep(180);
        await page.locator('.course-suggestion').first().click({ timeout: 8000 });
        await page.getByRole('button', { name: '+ Add Course' }).click({ timeout: 8000 });
        await sleep(180);
        const msg = (await page.locator('.course-message').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
        log(TAG, 'UI ADDED', c.code, '->', msg, 'rows=', await page.locator('.selected-course').count());
      }
      const grade = GRADES[(cycle + index) % GRADES.length];
      for (let i = 0; i < 2; i++) {
        const row = page.locator('.selected-course').filter({ hasText: picked[i].code }).first();
        if (!(await row.count())) continue;
        await row.locator('input[type="checkbox"]').check({ timeout: 6000 });
        await row.locator('select').first().selectOption(grade, { timeout: 6000 });
        await sleep(100);
        const res = row.locator('select').nth(1);
        if (await res.count()) await res.selectOption(grade === 'F' ? 'Fail' : 'Pass', { timeout: 6000 });
      }
      log(TAG, 'UI DETAILS completed + grade ' + grade);
      const oeCode = `OEL${index}00${cycle % 100}`;
      await page.getByRole('button', { name: '+ Add Open Elective' }).first().click({ timeout: 6000 }); await sleep(100);
      await page.locator('input[placeholder="Course Code"]').fill(oeCode);
      await page.locator('input[placeholder="Course Name"]').fill(`Open Elective ${TAG} ${cycle}`);
      await page.locator('input[placeholder="Credits"]').fill('3');
      await page.locator('input[placeholder="Offering School / Department"]').fill('CSE');
      await page.getByRole('button', { name: '+ Add Open Elective' }).last().click({ timeout: 6000 }); await sleep(180);
      log(TAG, 'UI OPEN ELECTIVE ADDED', oeCode);
      await page.getByRole('button', { name: 'Make Timetable' }).click({ timeout: 8000 }); await sleep(180);
      const rows = page.locator('.timetable-course');
      const nRows = await rows.count();
      for (let i = 0; i < nRows; i++) {
        const row = rows.nth(i);
        const type = i % 3 === 0 ? 'Theory + Lab' : i % 3 === 1 ? 'Lab' : 'Theory';
        const slot = THEORY_SLOTS[(i + cycle + index) % THEORY_SLOTS.length];
        await setSelect(row, 'Course Type', type); await sleep(40);
        if (type !== 'Lab') {
          await setInput(row, 'Theory Faculty Name', FACULTY[(i + cycle + index) % FACULTY.length]);
          await setSelect(row, 'Main Theory Slot (Compulsory)', slot);
          await setSelect(row, 'Additional T Slot (Optional)', slot.endsWith('1') ? 'TA1' : 'TA2');
        }
        if (type !== 'Theory') {
          await setInput(row, 'Lab Faculty Name', FACULTY[(i + cycle + index + 3) % FACULTY.length]);
          if (type === 'Theory + Lab') await setSelect(row, 'Lab Duration', '4');
          await setSelect(row, type === 'Theory + Lab' ? ['Lab Slot 1'] : ['Lab Slot (2 Hours)'], labSlot((i + cycle) % 20));
          if (type === 'Theory + Lab') await setSelect(row, 'Lab Slot 2', labSlot((i + cycle + 1) % 20));
        }
        await sleep(40);
      }
      await page.getByRole('button', { name: 'Generate Timetable' }).click({ timeout: 8000 }); await sleep(280);
      const grid = await page.locator('.timetable-grid').count();
      const conf = await page.locator('.timetable-conflict').count();
      if (grid) stats.generated++;
      stats.conflicts += conf;
      log(TAG, 'UI TIMETABLE rows=', nRows, 'grid=', grid, 'conflicts=', conf);
      const oeRow = page.locator('.selected-course').filter({ hasText: oeCode });
      if (await oeRow.count()) await oeRow.getByRole('button', { name: 'Remove', exact: true }).first().click({ timeout: 6000 });
      for (let i = 0; i < picked.length + 3; i++) {
        const rm = page.getByRole('button', { name: 'Remove', exact: true }).first();
        if (!(await rm.count())) break;
        await rm.click({ timeout: 8000 }); await sleep(160);
      }
      log(TAG, 'UI REMOVED all details + courses rows=', await page.locator('.selected-course').count());
      await sleep(400);
      } catch (e) {
        log(TAG, 'UI DETAIL ISSUE (continuing bulk):', e.message.split('\n')[0].slice(0, 120));
        await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      }
    };

    log(TAG, `ENDLESS FULL-DETAILS LOOP START (PDF=${pdf.length}, APP=${curriculum.length})`);
    while (true) {
      try {
        if (needsRefresh || Date.now() - loggedInAt > TOKEN_REFRESH_MS) {
          await refreshSession(needsRefresh ? 'UI 401' : '9-min token renewal');
        }
        const backoff = global.backoffUntil - Date.now();
        if (backoff > 0) { await sleep(backoff + 500); continue; }
        stats.cycles++;
        await withWriteLock(async () => {
          await uiDetailsCycle(stats.cycles);
          const payload = makePayload(stats.cycles + index * 3);
          if ((await callApi('PUT', '/api/academic/semesters/1', { courses: payload })).status === 200) stats.adds++;
          if ((await callApi('PUT', '/api/marks/1', { marks: makeMarks(stats.cycles, payload) })).status === 200) stats.marksAdds++;
          await showSemester1('AFTER BULK ADD + DETAILS + MARKS');
          await sleep(VISUAL_HOLD_MS);
          await callApi('PUT', '/api/marks/1', { marks: {} }); stats.marksDeletes++;
          if ((await callApi('PUT', '/api/academic/semesters/1', { courses: [] })).status === 200) stats.deletes++;
          await showSemester1('AFTER BULK DELETE');
        });
        log(TAG, `PROGRESS cycles=${stats.cycles} adds=${stats.adds} deletes=${stats.deletes} marksAdd=${stats.marksAdds} marksDel=${stats.marksDeletes} generated=${stats.generated} conflicts=${stats.conflicts} queries=${stats.queries} refreshes=${stats.sessionRefreshes}`);
        await sleep(CYCLE_GAP_MS + PACE_MS);
      } catch (e) {
        global.siteFailures++;
        alert(TAG, `CYCLE EXCEPTION: ${e.message.split('\n')[0]}`);
        await sleep(3000);
      }
    }
  } catch (e) {
    alert(TAG, 'WORKER RESTART: ' + (e.stack || e.message).split('\n').slice(0, 2).join(' | '));
    if (browser) await browser.close().catch(() => {});
    await sleep(3000);
    return runWorker(browserCfg, index, bootAttempt + 1);
  }
};

setInterval(() => {
  const idle = Math.round((Date.now() - global.lastSuccessAt) / 1000);
  if (idle >= 45) {
    const s = `[${new Date().toLocaleTimeString()}] [ALL] WEBSITE ISSUE: NO SUCCESSFUL RESPONSE for ${idle}s (site may be down/hung)`;
    fs.appendFileSync(ALERT_FILE, s + '\n', 'utf8'); fs.appendFileSync(LOG_FILE, s + '\n', 'utf8'); console.log(s);
  }
}, 15000).unref();

log('ALL', `START ${BROWSERS.length} VISIBLE BROWSERS; PDF=${pdf.length} APP=${curriculum.length} pace=${PACE_MS}ms`);
Promise.allSettled(BROWSERS.map((b, i) => runWorker(b, i))).then(results => {
  results.forEach((r, i) => { if (r.status === 'rejected') log(BROWSERS[i].name, 'EXITED:', r.reason?.message); });
});
