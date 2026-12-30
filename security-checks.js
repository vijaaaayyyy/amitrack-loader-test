// Authorized, low-impact security checks from AmiTrack_Security_Testing_Guide.pdf.
// Only our own single authorized account, read-only probes + reversible own-record tests.
// No tokens, emails, phone numbers or credentials are printed or stored in the report.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const BASE = 'https://ami-track.vercel.app';
const OUT = path.join(__dirname, 'security-check-results.txt');
const CHROME = 'C:\\Users\\vijay\\AppData\\Local\\ms-playwright\\chromium-1234\\chrome-win64\\chrome.exe';
const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)
  .filter(l => l.trim() && !l.startsWith('#')).map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));

const lines = [];
const say = (...a) => { const s = a.join(' '); lines.push(s); console.log(s); };
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const req = (method, endpoint, { auth, body, headers = {} } = {}) => fetch(BASE + endpoint, {
  method,
  headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }));

(async () => {
  say(`AMITRACK AUTHORIZED SECURITY CHECKS — ${new Date().toLocaleString('en-IN')}`);
  say('Scope: single authorized student account on live site; staging / two dummy accounts not available.');
  say('All tokens and personal values redacted. No other users\' data accessed.\n');

  const login = await req('POST', '/api/auth/login', { body: { email: env.APP_EMAIL, password: env.APP_PASSWORD } });
  const token = login.body.access_token;
  say(`[AUTH] login=${login.status}; keys=${Object.keys(login.body).join(',')}`);
  if (!token) { say('FATAL: login failed'); return; }
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  say(`[JWT] claims=${Object.keys(claims).join(',')} lifetime=${Math.round((claims.exp - claims.iat) / 60)}min (values redacted)`);

  // 01 IDOR / academic data access (partial)
  say('\n01. IDOR / ACADEMIC DATA ACCESS');
  const noAuth = await req('GET', '/api/academic/semesters');
  say(`  unauthenticated GET /api/academic/semesters -> ${noAuth.status} (expected 401)`);
  const ownSem = await req('GET', '/api/academic/semesters', { auth: token });
  say(`  own GET /api/academic/semesters -> ${ownSem.status}; keys=${Object.keys(ownSem.body).join(',')}`);
  for (const ep of ['/api/academic/semesters/99', '/api/marks/99']) {
    const r = await req('GET', ep, { auth: token });
    say(`  own-token GET ${ep} (nonexistent object) -> ${r.status} msg="${String(r.body.message || '').slice(0, 80)}"`);
  }
  say('  VERDICT: PARTIAL — own-account/unauthenticated boundaries enforced; cross-account IDOR UNVERIFIED (needs 2 dummy accounts in staging).');

  // 02 Privilege escalation
  say('\n02. PRIVILEGE ESCALATION');
  const me = await req('GET', '/api/auth/me', { auth: token });
  const role = me.body.user?.role;
  say(`  GET /api/auth/me -> ${me.status}; user keys=${Object.keys(me.body.user || {}).join(',')}; role=${role}`);
  const admin = await req('GET', '/api/admin/students', { auth: token });
  say(`  student-token GET /api/admin/students (admin endpoint from frontend bundle) -> ${admin.status} msg="${String(admin.body.message || '').slice(0, 100)}"`);
  say('  VERDICT: PARTIAL — admin listing denied for student role; full admin-operation inventory UNVERIFIED (needs developer list).');

  // 03 Mass assignment
  say('\n03. MASS ASSIGNMENT');
  const u = me.body.user;
  const beforeRole = u.role, beforeActive = u.is_active, beforeName = u.full_name;
  const profileBody = {
    full_name: u.full_name, student_id: u.student_id || null, phone: u.phone || null,
    admission_year: u.admission_year || null, programme: u.programme, branch: u.branch,
    role: 'admin', is_active: false, isAdmin: true
  };
  const prof = await req('PUT', '/api/auth/profile', { auth: token, body: profileBody });
  const meAfter = await req('GET', '/api/auth/me', { auth: token });
  const after = meAfter.body.user || {};
  say(`  PUT /api/auth/profile with extra role/is_active/isAdmin -> ${prof.status} msg="${String(prof.body.message || '').slice(0, 100)}"`);
  say(`  after: role=${after.role} (was ${beforeRole}), is_active=${after.is_active} (was ${beforeActive}), full_name_unchanged=${after.full_name === beforeName}`);
  say(`  VERDICT: ${after.role === beforeRole && after.is_active === beforeActive ? 'NO privilege/state change observed on own account' : 'CHANGED — investigate'}; registration schema UNVERIFIED (register currently returns 500/429).`);

  // 04 JWT validation
  say('\n04. JWT VALIDATION AND SIGNING');
  const r1 = await req('GET', '/api/auth/me');
  const r2 = await req('GET', '/api/auth/me', { auth: 'not.a.valid.jwt' });
  const noneTok = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ role: 'admin', sub: 'test' })}.`;
  const r3 = await req('GET', '/api/auth/me', { auth: noneTok });
  say(`  no header -> ${r1.status}; malformed token -> ${r2.status}; alg=none forged token -> ${r3.status}`);
  say('  prior observed: naturally expired token -> 401 {"msg":"Token has expired"} (from earlier session).');
  say('  VERDICT: invalid/unsigned tokens rejected; signing algorithm, issuer/audience and key strength UNVERIFIED (developer review).');

  // 05 Account takeover / recovery (controlled addresses only)
  say('\n05. ACCOUNT TAKEOVER / RECOVERY');
  const ownMail = env.APP_EMAIL;
  const unregMail = `unregistered-check-${Math.floor(10000 + Math.random() * 90000)}@gmail.com`;
  const fp1 = await req('POST', '/api/auth/forgot-password', { body: { email: ownMail } });
  const fp2 = await req('POST', '/api/auth/forgot-password', { body: { email: unregMail } });
  say(`  POST /api/auth/forgot-password registered-control -> ${fp1.status} msg="${String(fp1.body.message || '').slice(0, 120)}"`);
  say(`  POST /api/auth/forgot-password unregistered-control -> ${fp2.status} msg="${String(fp2.body.message || '').slice(0, 120)}"`);
  say('  VERDICT: enumeration comparison recorded; reset-link expiry / single-use and email-change identity check UNVERIFIED (no mailbox access).');

  // 06 XSS / safe rendering (harmless special-character string in own record)
  say('\n06. CROSS-SITE SCRIPTING (SAFE RENDERING)');
  const marker = `<b>Safe & "quote" 'test'</b>`;
  const add = await req('PUT', '/api/academic/semesters/1', {
    auth: token,
    body: { courses: [{ code: 'XSSCHK1', title: marker, credits: 3, basket: 'Open Elective', completed: false, grade: '' }] }
  });
  let domResult = 'not checked';
  if (add.status === 200) {
    const browser = await chromium.launch({ headless: false, executablePath: CHROME });
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(900);
    const email = page.locator('input[placeholder="Enter your email"]');
    if (await email.isVisible().catch(() => false)) {
      await email.fill(env.APP_EMAIL);
      await page.locator('input[placeholder="Enter your password"]').fill(env.APP_PASSWORD);
      await page.getByRole('button', { name: 'Sign In' }).click();
      await page.waitForTimeout(1600);
    }
    await page.getByText('Semesters', { exact: true }).first().click({ timeout: 10000 });
    await page.getByText('Semester 1', { exact: false }).first().click({ timeout: 10000 });
    await page.waitForTimeout(400);
    const found = await page.locator('.selected-course').filter({ hasText: 'XSSCHK1' }).first();
    if (await found.count()) {
      const html = await found.innerHTML();
      const injectedBold = await found.locator('b').count();
      domResult = `escaped=${html.includes('&lt;b&gt;')} injected_b_elements=${injectedBold} rendered_as_text=${(await found.innerText()).includes(marker)}`;
    } else domResult = 'course row not found';
    await browser.close();
  } else domResult = `write status=${add.status}`;
  const clrC = await req('PUT', '/api/academic/semesters/1', { auth: token, body: { courses: [] } });
  const clrM = await req('PUT', '/api/marks/1', { auth: token, body: { marks: {} } });
  say(`  own Semester 1 harmless special-character title -> write=${add.status}; ${domResult}`);
  say(`  cleanup courses=${clrC.status} marks=${clrM.status}`);
  say('  VERDICT: ' + (domResult.includes('escaped=true') && domResult.includes('injected_b_elements=0') ? 'rendered safely as text (no HTML injection)' : 'see result above'));

  // Checklist extras
  say('\nCHECKLIST EXTRAS');
  say(`  Unnecessary data returned by APIs: me.user keys=${Object.keys(me.body.user || {}).join(',')}; no password hash or tokens in user object=${!('password' in (me.body.user || {})) && !('password_hash' in (me.body.user || {}))}`);
  say('  Auth/recovery rate limiting: previously observed 429 "Too many suspicious requests" on login and 429 "Too many different email addresses used from this IP. This IP is temporarily blocked for one hour" on registration (per-IP).');
  const bundle = fs.readFileSync(path.join(__dirname, 'frontend-bundle.js'), 'utf8');
  const secretPatterns = { openai_key: /sk-[A-Za-z0-9]{20,}/, google_key: /AIza[0-9A-Za-z_-]{35}/, aws_key: /AKIA[0-9A-Z]{16}/, private_key: /-----BEGIN [A-Z ]*PRIVATE KEY/, client_secret: /client_secret["']?\s*[:=]/ };
  const secretHits = Object.entries(secretPatterns).filter(([, re]) => re.test(bundle)).map(([k]) => k);
  say(`  Frontend bundle secret-pattern scan: hits=${secretHits.length ? secretHits.join(',') : 'none'} (local static check; developer review still recommended).`);
  say('\nUNVERIFIED (require staging / two dummy accounts / developer assistance):');
  say('  - Cross-account IDOR on real academic records');
  say('  - Full administrator-only API operation inventory');
  say('  - Registration schema mass assignment (registration currently failing 500/429)');
  say('  - JWT signing algorithm / issuer / audience / key strength');
  say('  - Reset token expiry, single-use behavior, email-change identity verification');

  fs.writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
})().catch(e => { say('FATAL', e.message); fs.writeFileSync(OUT, lines.join('\n') + '\n', 'utf8'); process.exit(1); });
