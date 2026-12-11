import { expect, test } from '@playwright/test';

test('a billing refresh replaces the previous load error with a loading state', async ({ page }) => {
  const business = { id: 'billing-fixture', displayName: 'Billing Fixture', legalName: 'Billing Fixture' };
  const invoice = {
    id: 'invoice-fixture', businessId: business.id, reference: 'REFRESH-FIXTURE',
    description: 'Billing fixture', dueOn: '2026-12-01', amountPaise: 12345,
    paidPaise: 0, balancePaise: 12345, overdue: false,
  };
  const invoicePath = '/businesses/' + business.id + '/invoices';
  let invoiceSaved = false;
  let finishRefresh!: () => void;
  const refresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
  await page.route('**/api/control/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice('/api/control/v1'.length);
    if (path === '/staff/session') return route.fulfill({ json: {
      staffId: 'billing-staff', verifiedAt: new Date().toISOString(),
      grants: ['cc.business.read', 'cc.billing.read', 'cc.billing.manage'],
    } });
    if (path === '/businesses') return route.fulfill({ json: { items: [business], nextCursor: null } });
    if (path === invoicePath) {
      if (request.method() === 'POST') {
        invoiceSaved = true;
        return route.fulfill({ status: 201, json: invoice });
      }
      if (!invoiceSaved) return route.fulfill({ status: 500, json: {} });
      await refresh;
      return route.fulfill({ json: { items: [invoice], nextCursor: null } });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: business.displayName }).click();
  const billing = page.getByRole('region', { name: 'Invoices and payments' });
  const error = billing.getByText('Could not load invoices. Reload the page to try again.', { exact: true });
  await expect(error).toBeVisible();
  await billing.getByRole('button', { name: 'Record invoice' }).click();
  await billing.getByLabel('Invoice reference').fill(invoice.reference);
  await billing.getByLabel('Description').fill(invoice.description);
  await billing.getByLabel('Invoice amount (INR)').fill('123.45');
  await billing.getByLabel('Due date').fill(invoice.dueOn);
  try {
    const started = page.waitForRequest((request) =>
      request.method() === 'GET' && new URL(request.url()).pathname.endsWith(invoicePath));
    await billing.getByRole('button', { name: 'Save invoice' }).click();
    await started;
    await expect(error).toBeHidden();
    await expect(billing).toHaveAttribute('aria-busy', 'true');
  } finally {
    finishRefresh();
  }
  const saved = billing.getByRole('row').filter({ hasText: invoice.reference });
  await expect(saved).toContainText('₹123.45');
  await expect(billing).toHaveAttribute('aria-busy', 'false');
});
