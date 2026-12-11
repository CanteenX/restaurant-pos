import { expect, test, type Page, type Route } from '@playwright/test';

const prefix = '/api/control/v1';
const json = (route: Route, status: number, body: unknown = {}) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// Count staff sign-in attempts; each one spends the per-account rate limit.
async function countChallenges(page: Page) {
  const calls: unknown[] = [];
  await page.route('**' + prefix + '/staff/session/challenge', async (route) => {
    calls.push(route.request().postDataJSON());
    await json(route, 401);
  });
  return calls;
}

test.describe('staff sign-in: hidden enrollment proof', () => {
  test('a value set in the collapsed proof field opens the disclosure on submit instead of signing in', async ({ page }) => {
    const calls = await countChallenges(page);
    await page.goto('/');
    await page.getByLabel('Email').fill('owner@example.test');
    await page.getByLabel('Password', { exact: true }).fill('browser fixture passphrase');
    // A password manager can fill the hidden field without any visible change.
    await page.locator('input[name="proof"]').evaluate((input: HTMLInputElement) => { input.value = 'stale-proof'; });
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('button', { name: 'First-time setup?' })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByLabel('Enrollment proof')).toBeVisible();
    await expect(page.getByLabel('Enrollment proof')).toHaveValue('stale-proof');
    await expect(page.getByLabel('Enrollment proof')).toBeFocused();
    expect(calls).toHaveLength(0);
    // With the proof now visible, the next submit is sent as before.
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('main').getByRole('alert')).toHaveText('Sign-in failed.');
    expect(calls).toEqual([{ email: 'owner@example.test', password: 'browser fixture passphrase', enrollmentProof: 'stale-proof' }]);
  });

  test('autofill input in the collapsed proof field opens the disclosure at once', async ({ page }) => {
    await page.goto('/');
    await page.locator('input[name="proof"]').evaluate((input: HTMLInputElement) => {
      input.value = 'autofilled';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.getByRole('button', { name: 'First-time setup?' })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByLabel('Enrollment proof')).toBeVisible();
  });

  test('collapsing a filled proof keeps a visible cue without renaming the toggle', async ({ page }) => {
    await page.goto('/');
    const toggle = page.getByRole('button', { name: 'First-time setup?', exact: true });
    await toggle.click();
    await page.getByLabel('Enrollment proof').fill('typed-proof');
    await toggle.click();
    await expect(page.getByLabel('Enrollment proof')).toBeHidden();
    await expect(page.getByText('Proof entered', { exact: true })).toBeVisible();
    await toggle.click();
    await page.getByLabel('Enrollment proof').fill('');
    await toggle.click();
    await expect(page.getByText('Proof entered', { exact: true })).toHaveCount(0);
  });
});

test('staff sign-out resets the first-time setup disclosure', async ({ page }) => {
  let signedIn = false;
  await page.route('**' + prefix + '/staff/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(prefix.length + 1);
    if (path === 'staff/session/challenge') return json(route, 200, { challenge: 'fixture-challenge' });
    if (path === 'staff/session/verify') {
      signedIn = true;
      return json(route, 200);
    }
    if (path === 'staff/session/logout') {
      signedIn = false;
      return json(route, 200);
    }
    if (path === 'staff/session' && signedIn) {
      return json(route, 200, { staffId: 'staff-fixture', grants: [], verifiedAt: '2026-12-11T00:00:00Z' });
    }
    return json(route, 401);
  });
  await page.goto('/');
  const setup = page.getByRole('button', { name: 'First-time setup?' });
  await setup.click();
  await expect(setup).toHaveAttribute('aria-expanded', 'true');
  await page.getByLabel('Email').fill('owner@example.test');
  await page.getByLabel('Password', { exact: true }).fill('browser fixture passphrase');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Verification code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(setup).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Enrollment proof')).toBeHidden();
});

test('portal live regions stay the same nodes from sign-in into the workspace', async ({ page }) => {
  let signIns = 0;
  await page.route('**' + prefix + '/portal/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(prefix.length + 1);
    const method = route.request().method();
    if (path === 'portal/session' && method === 'GET') return json(route, 401);
    if (path === 'portal/session' && method === 'POST') {
      signIns += 1;
      return signIns === 1 ? json(route, 401) : json(route, 200, { accountId: 'a1', businessId: 'b1', email: 'mock@example.test' });
    }
    if (path === 'portal/summary') return json(route, 200, { business: { id: 'b1', displayName: 'Mock Cafe' },
      hostedStatus: 'active', supportEmail: 'support@example.test', paymentInstructions: 'Pay by UPI.' });
    if (path === 'portal/invoices') return json(route, 200, { items: [], nextCursor: null });
    return json(route, 404);
  });
  await page.goto('/portal');
  await expect(page.getByRole('heading', { name: 'Customer portal sign-in' })).toBeVisible();
  await page.locator('main [role=alert], main [role=status]').evaluateAll((nodes) => nodes.forEach((node) => {
    (node as HTMLElement).dataset.persist = 'yes';
  }));
  await page.getByLabel('Email').fill('mock@example.test');
  await page.getByLabel('Password', { exact: true }).fill('synthetic portal password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('Sign-in failed');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Mock Cafe' })).toBeVisible();
  await expect(page.locator('main [role=alert][data-persist="yes"]')).toHaveCount(1);
  await expect(page.locator('main [role=status][data-persist="yes"]')).toHaveCount(1);
});
