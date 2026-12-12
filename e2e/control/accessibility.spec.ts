import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { checkLayout, layoutWidths } from '../layout-check';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { base32Decode, hotp, stepAt } from '../../packages/types/dist/node/totp';

// Use the axe engine already installed through Next's lint configuration.
const controlRequire = createRequire(require.resolve('../../apps/control/package.json'));
const nextLintRequire = createRequire(controlRequire.resolve('eslint-config-next'));
const jsxA11yRequire = createRequire(nextLintRequire.resolve('eslint-plugin-jsx-a11y'));
const { source: axeSource } = jsxA11yRequire('axe-core') as { source: string };

async function checkAccessibility(page: Page, screen: string) {
  const original = page.viewportSize()!;
  try {
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(axeSource);
      const violations = await page.evaluate(async () => {
        type Axe = { run: () => Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> };
        const { violations } = await (window as typeof window & { axe: Axe }).axe.run();
        return violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
          .map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }));
      });
      expect.soft(violations, `${screen} at ${width}px`).toEqual([]);
      if (process.env.CONTROL_A11Y_SCREENSHOTS) {
        await page.screenshot({ path: join(process.env.CONTROL_A11Y_SCREENSHOTS, `polish-${width}-${screen.replaceAll(' ', '-')}.png`),
          fullPage: true, animations: 'disabled' });
      }
    }
  } finally {
    await page.setViewportSize(original);
  }
}

type CheckScreen = (page: Page, screen: string) => Promise<void>;

async function staffScreens(page: Page, checkScreen: CheckScreen, email = 'accessibility-admin@example.test') {
  await page.route('**/api/control/v1/**', (route) => {
    const headers = route.request().headers();
    if (headers.origin === 'http://localhost:4172') headers.origin = 'https://localhost:4172';
    return route.continue({ headers });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Staff sign-in' })).toBeVisible();
  await checkScreen(page, 'staff-sign-in');
  const firstSetup = page.getByRole('button', { name: 'First-time setup?' });
  await firstSetup.click();
  await expect(page.getByLabel('Enrollment proof')).toBeVisible();
  await checkScreen(page, 'staff-first-time-setup');
  await firstSetup.click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(process.env.CONTROL_FIXTURE_PASSPHRASE!);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Two-factor verification' })).toBeVisible();
  await checkScreen(page, 'staff-verification');
  await page.getByLabel('Verification code').fill(hotp(base32Decode(process.env.CONTROL_FIXTURE_TOTP_SEED!), stepAt(Date.now())));
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  for (const name of ['Client operations', 'Helpdesk', 'Audit log', 'Team', 'Roles']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true }).first()).toBeVisible();
    await checkScreen(page, name.toLowerCase().replaceAll(' ', '-'));
    if (name === 'Client operations') {
      await page.getByRole('button', { name: 'Overdue invoices', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Overdue invoices' })).toBeVisible();
      await checkScreen(page, 'overdue-invoices');
      await page.getByRole('button', { name: 'Upcoming renewals', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Upcoming renewals' })).toBeVisible();
      await checkScreen(page, 'upcoming-renewals');
      await page.getByRole('button', { name: 'Fixture Bistro', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Market Outlet' })).toBeVisible();
      await checkScreen(page, 'business-details');
      await page.getByRole('button', { name: 'Market Outlet' }).click();
      await expect(page.getByRole('heading', { name: 'Market Outlet' })).toBeVisible();
      await checkScreen(page, 'outlet-details');
    }
    if (name === 'Helpdesk') {
      await page.getByRole('button', { name: /Printer support/ }).first().click();
      await expect(page.getByRole('heading', { name: 'Printer support' })).toBeVisible();
      await checkScreen(page, 'ticket-details');
    }
    if (name === 'Team' || name === 'Roles') {
      const editor = name === 'Team' ? 'Invite staff' : 'Create role';
      await page.getByRole('button', { name: editor, exact: true }).click();
      await expect(page.getByRole('button', { name: 'Cancel editing' })).toBeVisible();
      await checkScreen(page, editor);
      await page.getByRole('button', { name: 'Cancel editing' }).click();
    }
  }
}

async function portalScreens(page: Page, checkScreen: CheckScreen) {
  let signedIn = false;
  let failInvoices = true;
  const subject = 'Receipt printer stops printing during the evening service';
  const invoice = { id: 'invoice', reference: 'INV-2026-CUSTOMER-PORTAL-000001', description: 'Annual service plan',
    dueOn: '2026-12-25', amountPaise: 12345678, balancePaise: 12345678 };
  const summary = { business: { id: 'fixture', displayName: 'Venkataraman Family Restaurant and Celebration Garden' }, hostedStatus: 'active',
    supportEmail: 'support@example.test', paymentInstructions: 'Contact support to restore access.' };
  await page.route('**/api/control/v1/portal/**', async (route) => {
    const request = route.request();
    const endpoint = new URL(request.url()).pathname.split('/portal/')[1];
    if (endpoint === 'session') {
      if (request.method() === 'POST') signedIn = true;
      return route.fulfill({ status: signedIn ? 200 : 401, json: { accountId: 'case', businessId: 'fixture', email: 'contact@example.test' } });
    }
    if (endpoint === 'summary') return route.fulfill({ json: summary });
    if (endpoint === 'logout') {
      signedIn = false;
      return route.fulfill({ json: {} });
    }
    if (endpoint === 'invoices') return failInvoices
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { items: [invoice], nextCursor: null } });
    if (endpoint === 'tickets') return route.fulfill({ json: { items: [{ id: 'ticket', subject, status: 'open' }], nextCursor: null } });
    if (endpoint === 'tickets/ticket') return route.fulfill({ json: { id: 'ticket', subject, status: 'open',
      messages: { items: [{ id: 'message', direction: 'inbound', text: 'The printer is offline during the evening service.' }], nextCursor: null } } });
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto('/portal');
  await expect(page.getByRole('heading', { name: 'Customer portal sign-in' })).toBeVisible();
  await checkScreen(page, 'portal-sign-in');
  await page.getByRole('button', { name: 'Activate account' }).click();
  await checkScreen(page, 'portal-activation');
  await page.getByRole('button', { name: 'Back to sign-in' }).click();
  await page.getByLabel('Email').fill('contact@example.test');
  await page.getByLabel('Password', { exact: true }).fill('synthetic portal fixture');
  await page.getByRole('button', { name: 'Sign in' }).click();
  for (const [tab, heading] of [['Invoices', 'Invoices'], ['Outlets', 'Outlets and service plans'], ['Downloads', 'Downloads'], ['Tickets', 'Support tickets']]) {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    if (tab === 'Invoices') {
      const retry = page.getByRole('button', { name: 'Retry loading invoices' });
      await expect(retry).toBeVisible();
      await checkScreen(page, 'portal-invoices-error');
      failInvoices = false;
      await retry.click();
      await expect(page.getByText(invoice.reference)).toBeVisible();
    }
    if (tab === 'Tickets') {
      await page.getByRole('button', { name: subject, exact: true }).click();
      await expect(page.getByRole('region', { name: 'Ticket conversation' })).toBeVisible();
    }
    await checkScreen(page, 'portal-' + tab.toLowerCase());
  }
  await page.getByRole('button', { name: 'Customer account' }).click();
  await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
  await checkScreen(page, 'portal-account-menu');
  await page.keyboard.press('Escape');
  summary.hostedStatus = 'suspended';
  await page.getByRole('button', { name: 'Refresh access' }).click();
  await expect(page.getByRole('heading', { name: 'Hosted access suspended' })).toBeVisible();
  await checkScreen(page, 'portal-suspended');
  await page.getByRole('button', { name: 'Customer account' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Customer portal sign-in' })).toBeVisible();
  await checkScreen(page, 'portal-signed-out');
  expect((await page.goto('/portal/unknown'))?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Portal page not found' })).toBeVisible();
  await checkScreen(page, 'portal-not-found');
}

function layoutScreen(info: TestInfo): CheckScreen {
  return async (page, screen) => {
    const original = page.viewportSize()!;
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const width of layoutWidths) {
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: width <= 768 });
        await page.setViewportSize({ width, height: 900 });
        await checkLayout(page, info, screen);
      }
    } finally {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await cdp.detach();
      await page.setViewportSize(original);
    }
  };
}

test('staff sign-in, verification and workspaces have no serious or critical axe violations', async ({ page }) => {
  test.setTimeout(90_000);
  await staffScreens(page, checkAccessibility);
});

test('portal sign-in, activation and sections have no serious or critical axe violations', async ({ page }) => {
  test.setTimeout(90_000);
  await portalScreens(page, checkAccessibility);
});

test('staff screens fit every viewport', async ({ page }, info) => {
  test.setTimeout(180_000);
  await staffScreens(page, layoutScreen(info), 'layout-admin-with-an-intentionally-long-email@example.test');
});

test('portal screens fit every viewport', async ({ page }, info) => {
  test.setTimeout(180_000);
  await portalScreens(page, layoutScreen(info));
});
