import { expect, test } from '@playwright/test';
import { captureStaffScreen } from './staff-screenshots';

const rowCount = 26;
const staff = Array.from({ length: rowCount }, (_, index) => ({
  id: '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
  name: 'Customer Operations Specialist ' + (index + 1),
  email: 'customer-operations-specialist-' + (index + 1) + '@fixture.example.test',
  enabled: true,
  twoFactorEnabled: true,
  lastSignInAt: '2026-12-11T00:00:00Z',
  roleId: null,
  grants: [],
}));

test('Team action buttons stay on one line with 26 staff rows at desktop width', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/control/v1/staff/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/session')) {
      return route.fulfill({ json: {
        staffId: '00000000-0000-4000-8000-000000000100',
        grants: ['cc.staff.manage', 'cc.staff.read'],
        verifiedAt: '2026-12-11T00:00:00Z',
      } });
    }
    if (path.endsWith('/roles')) return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path.endsWith('/users')) return route.fulfill({ json: { items: staff, nextCursor: null } });
    return route.abort();
  });

  await page.goto('/');
  const table = page.getByRole('region', { name: 'Team table' });
  const rows = table.getByRole('row');
  await expect(rows).toHaveCount(rowCount + 1);
  await captureStaffScreen(page, 'team-table-26-staff-desktop');

  for (const member of staff) {
    const row = rows.filter({ has: page.getByRole('cell', { name: member.email, exact: true }) });
    const buttons = row.getByRole('button');
    await expect(buttons).toHaveText(['Edit access', 'Reset 2FA', 'Sign out everywhere', 'Deactivate']);
    const distinctRows = await buttons.evaluateAll((elements) =>
      new Set(elements.map((element) => Math.round(element.getBoundingClientRect().top))).size);
    expect(distinctRows, member.email).toBe(1);
  }

  const first = rows.nth(1);
  const action = await first.getByRole('button', { name: 'Deactivate' }).boundingBox();
  const tableBox = await table.boundingBox();
  expect(action).not.toBeNull();
  expect(tableBox).not.toBeNull();
  expect(action!.x + action!.width).toBeLessThanOrEqual(tableBox!.x + tableBox!.width);
  await first.getByRole('button', { name: 'Edit access' }).focus();
  await page.keyboard.press('Tab');
  await expect(first.getByRole('button', { name: 'Reset 2FA' })).toBeFocused();
});
