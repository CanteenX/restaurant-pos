import { expect, test } from '@playwright/test';

// Shared Control UI components in a real browser, on the fixture page that
// e2e/control-qa.sh routes with CONTROL_UI_FIXTURES=1.
test.beforeEach(async ({ page }) => {
  await page.goto('/ui-fixtures');
});

test('password toggle flips the field type and keeps one fixed, pressed-state name', async ({ page }) => {
  const field = page.getByLabel('Fixture password', { exact: true });
  const toggle = page.getByRole('button', { name: 'Show password' });
  await field.fill('secret value');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(field).toHaveAttribute('type', 'text');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(field).toHaveValue('secret value');
  await toggle.click();
  await expect(field).toHaveAttribute('type', 'password');
});

test('confirm dialog closes on Escape and returns focus to its opener', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Delete demo role' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Delete demo role?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('a busy confirm dialog ignores Escape and Cancel until the write settles, then restores focus', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Delete demo role' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Delete demo role?' });
  await dialog.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(dialog.getByRole('button', { name: 'Confirm delete' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('fixture-result')).toHaveText('Confirmed');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});
