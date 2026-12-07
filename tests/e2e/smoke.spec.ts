// Browser smoke and XSS tests against the alpha workspace.
//   - signing in through the real form lands on the dashboard
//   - no page throws and the enforced Content-Security-Policy blocks nothing
//     (a violation means either a CSP gap or injected markup)
//   - a lead whose name is an XSS payload is shown as text on the leads
//     list and the lead page, and never runs
import { expect, test, type Page } from '@playwright/test';
import { ALPHA } from '../integration/env.ts';
import { closeDb, createLead, signIn as apiSignIn, sql } from '../integration/helpers.ts';

const PAYLOAD_FIRST = '<img src=x onerror="window.__xss=1">';
const PAYLOAD_LAST = '"><script>window.__xss=1</script>';
let leadId = 0;

test.beforeAll(async () => {
  // The workspace admin is created with a temporary password.
  await sql(`UPDATE \`${ALPHA.db}\`.crm_employee SET must_change_password = 0 WHERE username = ?`, [ALPHA.admin]);
  // Created through the API, then renamed in the database: the API refuses
  // such names today, but older rows, imports and integrations may hold them.
  const api = await apiSignIn(ALPHA);
  const email = `xss-e2e-${Date.now()}@example.com`;
  leadId = await createLead(api, ALPHA, { fname: 'Browser', lname: 'Payload', email, phone: `+97152${String(Date.now()).slice(-7)}` }, {
    fname: PAYLOAD_FIRST, lname: PAYLOAD_LAST,
  });
  expect(leadId).toBeGreaterThan(0);
});

test.afterAll(async () => {
  await closeDb();
});

type Watch = { errors: string[] };

/** Records page errors and CSP violations, and fails on any alert/confirm. */
async function watch(page: Page): Promise<Watch> {
  const found: Watch = { errors: [] };
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      // Only the enforced policy counts: the strict report-only policy
      // (next.config.ts) still reports Next's inline scripts by design.
      if (event.disposition !== 'enforce') return;
      (window as unknown as { __csp: string[] }).__csp.push(`${event.violatedDirective} ${event.blockedURI} at ${event.sourceFile}:${event.lineNumber}:${event.columnNumber}`);
    });
  });
  page.on('pageerror', (error) => found.errors.push(`page error: ${error.message}`));
  page.on('dialog', async (dialog) => {
    found.errors.push(`unexpected ${dialog.type()}: ${dialog.message()}`);
    await dialog.dismiss();
  });
  return found;
}

async function expectClean(page: Page, found: Watch) {
  const state = await page.evaluate(() => ({
    csp: (window as unknown as { __csp?: string[] }).__csp ?? [],
    xss: (window as unknown as { __xss?: unknown }).__xss,
  }));
  expect(state.xss, 'injected script ran').toBeUndefined();
  expect(state.csp, 'Content-Security-Policy violations').toEqual([]);
  expect(found.errors).toEqual([]);
}

async function signIn(page: Page) {
  await page.goto('/login');
  await page.locator('#username').fill(ALPHA.admin);
  await page.locator('#password').fill(ALPHA.password);
  await page.locator('#password').press('Enter');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: process.env.TEST_SERVER_MODE === 'dev' ? 240_000 : 60_000 });
}

test('signing in reaches the dashboard without errors or CSP violations', async ({ page }) => {
  const found = await watch(page);
  await signIn(page);
  await expect(page.locator('body')).toContainText(ALPHA.adminName);
  await page.waitForLoadState('networkidle');
  await expectClean(page, found);
});

test('an XSS payload in a lead name is shown as text', async ({ page }) => {
  const found = await watch(page);
  await signIn(page);

  await page.goto('/admin/leads');
  await expect(page.getByText(PAYLOAD_FIRST, { exact: false }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expectClean(page, found);
  expect(await page.locator('img[src="x"]').count()).toBe(0);

  // The lead page is a form: the name is in an input's value or in the text.
  await page.goto(`/admin/leads/${leadId}/edit`);
  await expect.poll(() => page.evaluate((payload) =>
    document.body.innerText.includes(payload)
    || Array.from(document.querySelectorAll('input, textarea')).some((el) => (el as HTMLInputElement).value.includes(payload)),
  PAYLOAD_FIRST), { timeout: process.env.TEST_SERVER_MODE === 'dev' ? 120_000 : 30_000 }).toBe(true);
  await page.waitForLoadState('networkidle');
  await expectClean(page, found);
  expect(await page.locator('img[src="x"]').count()).toBe(0);
});
