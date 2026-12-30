// Signup-only load test for  you'd need distributed IPs (different machines/proxies) or to wait out the window between batches.
// New site rules: Gmail-only email, password >= 8 chars, matching confirm password,
// and email verification is required before login (so the flow stops after registration).
async function runFullStudentFlow(page, vuContext) {
  const { name, email, password } = vuContext.vars;
  // Gmail-only rule + unique +tag so every bot/run registers a fresh address
  const localPart = email.split('@')[0].split('+')[0].replace(/[^a-zA-Z0-9._-]/g, '');
  const runEmail = `${localPart}+run${Date.now()}${Math.random().toString(36).slice(2, 8)}@gmail.com`;

  // 1. Open AmiTrack (homepage is the Sign In screen)
  await page.goto('https://scfc-grade-cal.vercel.app/', { waitUntil: 'domcontentloaded' });

  // 2. Click "Register" on "Don't have an account? Register"
  const registerLink = page.getByText('Register', { exact: true });
  await registerLink.waitFor({ state: 'visible', timeout: 30000 });
  await registerLink.click();

  // 3. Fill the Create Account form.
  //    Labels are not associated with inputs; email placeholder changed to
  //    "Enter your Gmail address", so target the email input by type.
  await page.getByPlaceholder('Enter your full name').fill(name);
  await page.locator('input[type="email"]').fill(runEmail);
  await page.getByPlaceholder('Minimum 8 characters').fill(password);
  await page.getByPlaceholder('Re-enter your password').fill(password);

  // 4. Submit and wait up to 30s for a real backend response (success or error)
  await page.getByRole('button', { name: 'Create Account' }).click();
  const statusPattern = /created successfully|verify your Gmail inbox|valid Gmail address|already registered|Password must|Passwords do not match|Registration failed|Internal Server Error/i;
  await page.waitForFunction(
    p => new RegExp(p, 'i').test(document.body.innerText),
    statusPattern.source,
    { timeout: 30000 }
  ).catch(() => {});

  const bodyText = await page.locator('body').innerText();
  const ok = /created successfully|verify your Gmail inbox/i.test(bodyText);
  if (!ok) {
    const reason = bodyText.split('\n').map(s => s.trim())
      .find(s => statusPattern.test(s)) || 'No response from backend within 30s';
    throw new Error(`Signup failed (${runEmail}): ${reason}`);
  }
}

module.exports = { runFullStudentFlow };
