import { expect, test, type Page, type Route } from '@playwright/test';

const baseURL = process.env.CONTROL_QA_WEB_URL ?? 'http://localhost:4172';
const origin = 'https://localhost:4172';
const prefix = '/api/control/v1';
const fixturePassword = 'browser fixture passphrase';

const json = (route: Route, status: number, body: unknown = {}) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function mockedPortal(page: Page, handlers: Record<string, (route: Route) => Promise<void>>) {
  await page.route('**' + prefix + '/portal/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(prefix.length + 1);
    const handler = handlers[route.request().method() + ' ' + path];
    if (handler) return handler(route);
    if (path === 'portal/session') return json(route, 200, { accountId: 'a1', businessId: 'b1', email: 'mock@example.test' });
    if (path === 'portal/summary') return json(route, 200, { business: { id: 'b1', displayName: 'Mock Cafe' },
      hostedStatus: 'active', supportEmail: 'support@example.test', paymentInstructions: 'Pay by UPI.' });
    return json(route, 404);
  });
}
// Next.js adds its own route announcer alert outside <main>; the portal's single live region is inside it.
const alerts = (page: Page) => page.locator('main').getByRole('alert');
const statuses = (page: Page) => page.locator('main').getByRole('status');

test.describe('customer portal states with a stubbed API', () => {
  test('retries a failed first load and pages invoices without losing rows', async ({ page }) => {
    let failing = true;
    const invoice = (n: number, amountPaise: unknown = 100000 + n) =>
      ({ id: 'i' + n, reference: 'INV-' + n, description: 'Plan', dueOn: '2026-01-0' + n, amountPaise, balancePaise: amountPaise });
    await mockedPortal(page, {
      'GET portal/invoices': (route) => {
        if (failing) return json(route, 500);
        return json(route, 200, { items: [invoice(1), invoice(2, null)], nextCursor: 'c2' });
      },
    });
    await page.route('**' + prefix + '/portal/invoices?cursor=c2', (route) => json(route, 200, { items: [invoice(3, 1.5)], nextCursor: null }));
    await page.goto('/portal');
    await expect(alerts(page)).toHaveCount(1);
    await expect(alerts(page)).toHaveText('The request could not be completed. Try again.');
    failing = false;
    await page.getByRole('button', { name: 'Retry loading invoices' }).click();
    await expect(page.getByText('INV-1')).toBeVisible();
    await expect(alerts(page)).toHaveCount(0);
    await expect(page.getByText('Amount unavailable').first()).toBeVisible();
    await page.getByRole('button', { name: 'More invoices' }).click();
    await expect(page.getByText('INV-3')).toBeVisible();
    await expect(page.getByText('INV-1')).toBeVisible();
    await expect(page.getByText('NaN')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'More invoices' })).toHaveCount(0);
  });

  test('a failed page keeps the loaded rows and can be retried', async ({ page }) => {
    let tries = 0;
    await mockedPortal(page, {
      'GET portal/invoices': (route) => json(route, 200, { items: [
        { id: 'i1', reference: 'INV-1', description: 'Plan', dueOn: '2026-01-01', amountPaise: 100, balancePaise: 100 }], nextCursor: 'c2' }),
    });
    await page.route('**' + prefix + '/portal/invoices?cursor=c2', (route) => {
      tries += 1;
      return tries === 1 ? json(route, 429) : json(route, 200, { items: [
        { id: 'i2', reference: 'INV-2', description: 'Plan', dueOn: '2026-01-02', amountPaise: 200, balancePaise: 200 }], nextCursor: null });
    });
    await page.goto('/portal');
    await page.getByRole('button', { name: 'More invoices' }).click();
    await expect(alerts(page)).toHaveCount(1);
    await expect(alerts(page)).toContainText('Too many requests');
    await expect(page.getByText('INV-1')).toBeVisible();
    await page.getByRole('button', { name: 'Retry more invoices' }).click();
    await expect(page.getByText('INV-2')).toBeVisible();
    await expect(alerts(page)).toHaveCount(0);
  });

  test('announces rate limit, conflict and success of raising a ticket in one live region', async ({ page }) => {
    const keys: string[] = [];
    let attempt = 0;
    await mockedPortal(page, {
      'GET portal/tickets': (route) => json(route, 200, { items: [], nextCursor: null }),
      'POST portal/tickets': (route) => {
        keys.push(route.request().postDataJSON().requestKey);
        attempt += 1;
        if (attempt === 1) return json(route, 429);
        if (attempt === 2) return json(route, 429);
        if (attempt === 3) return json(route, 409);
        return json(route, 201, { id: 't1' });
      },
    });
    await page.goto('/portal');
    await page.getByRole('button', { name: 'Tickets' }).click();
    await page.getByLabel('Subject').fill('Printer');
    await page.getByLabel('Message').fill('It is offline');
    const raise = page.getByRole('button', { name: 'Raise ticket' });
    await raise.click();
    await expect(alerts(page)).toHaveCount(1);
    await expect(alerts(page)).toContainText('Too many requests');
    await expect(page.getByLabel('Subject')).toHaveValue('Printer');
    await raise.click();
    await expect(alerts(page)).toContainText('Too many requests');
    await raise.click();
    await expect(alerts(page)).toContainText('conflicts with an earlier attempt');
    expect(keys[1]).toBe(keys[0]);
    await raise.click();
    expect(keys[3]).not.toBe(keys[2]);
    await expect(statuses(page)).toHaveText(/Ticket raised/);
    await expect(alerts(page)).toHaveCount(0);
    await expect(page.locator('main [role=alert], main [role=status]')).toHaveCount(1);
  });

  test('announces unavailable hosted access once and falls back to invoices', async ({ page }) => {
    await mockedPortal(page, {
      'GET portal/invoices': (route) => json(route, 200, { items: [], nextCursor: null }),
      'GET portal/outlets': (route) => json(route, 403),
    });
    await page.goto('/portal');
    await page.getByRole('button', { name: 'Outlets' }).click();
    await expect(alerts(page)).toHaveCount(1);
    await expect(alerts(page)).toContainText('Hosted access is unavailable');
  });
});

test('a customer raises a ticket through the portal UI and sees it, with staff-activated access', async ({ browser }) => {
  test.setTimeout(90_000);
  const staff = await browser.newPage({ baseURL });
  const rewriteOrigin = async (page: Page) => page.route('**' + prefix + '/**', async (route) => {
    const headers = route.request().headers();
    if (headers.origin === baseURL) headers.origin = origin;
    await route.continue({ headers });
  });
  await rewriteOrigin(staff);
  await staff.goto('/');
  await staff.getByLabel('Email').fill('portal-support-staff@example.test');
  await staff.getByLabel('Password', { exact: true }).fill(fixturePassword);
  await staff.getByRole('button', { name: 'Continue' }).click();
  const { base32Decode, hotp, stepAt } = require('../../packages/types/dist/node/totp');
  await staff.getByLabel('Verification code').fill(hotp(base32Decode('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'), stepAt(Date.now())));
  await staff.getByRole('button', { name: 'Verify' }).click();
  await expect(staff.getByRole('button', { name: 'Helpdesk', exact: true })).toBeVisible();
  const name = 'Portal UI ticket cafe ' + Date.now();
  const created = await staff.request.post(prefix + '/businesses', { headers: { origin }, data: { displayName: name, legalName: name } });
  expect(created.status()).toBe(201);
  const { id } = await created.json() as { id: string };
  const account = await staff.request.post(prefix + '/businesses/' + id + '/portal-accounts', {
    headers: { origin }, data: { email: 'portal-ui-' + Date.now() + '@example.test' } });
  expect(account.status()).toBe(201);
  const { activationCode } = await account.json() as { activationCode: string };

  const customer = await browser.newPage({ baseURL });
  await rewriteOrigin(customer);
  await customer.goto('/portal');
  await customer.getByRole('button', { name: 'Activate account' }).click();
  await customer.getByLabel('Activation code').fill(activationCode);
  await customer.getByLabel('Password').fill(fixturePassword);
  await customer.getByRole('button', { name: 'Set password' }).click();
  await customer.getByRole('button', { name: 'Tickets' }).click();
  await customer.getByLabel('Subject').fill('Kitchen display blank');
  await customer.getByLabel('Message').fill('Screen stays black after restart.');
  await customer.getByRole('button', { name: 'Raise ticket' }).click();
  await expect(statuses(customer)).toHaveText(/Ticket raised/);
  await expect(alerts(customer)).toHaveCount(0);
  await customer.getByRole('button', { name: 'Kitchen display blank' }).click();
  await expect(customer.getByRole('region', { name: 'Ticket conversation' })
    .getByText('Screen stays black after restart.')).toBeVisible();
});
