import { expect, test, type Page } from '@playwright/test';

/**
 * Synthetic orders only: fictitious client data, real IKEA Israel catalog
 * article numbers, real IKEA prices / stock / locations fetched live.
 */
const ADMIN = { email: 'admin@e2e.test', password: 'e2e-admin-password' };

async function login(page: Page) {
  await page.goto('/orders');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('E-mail').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: /orders$/i })).toBeVisible();
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test('operator: create a synthetic order, work it and send the client message', async ({ page }, info) => {
  const clientName = `E2E Synthetic ${info.project.name} ${Date.now()}`;
  await login(page);
  await page.goto('/orders/new');
  await page.getByLabel('Client name').fill(clientName);
  await page.getByLabel('Phone').fill('050-000-0000');
  await page.getByLabel('Delivery address').fill('1 Synthetic St, Testville');
  await page.getByRole('button', { name: 'Article numbers' }).click();
  await page.getByLabel('Article numbers').fill('202.074.10 x4\ns595.527.87\n002.145.05 x2');
  await page.getByRole('button', { name: 'Create order' }).click();

  await expect(page.getByRole('heading', { name: clientName })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Items · 3' })).toBeVisible();
  // The PAX/BERGSBO set is expanded into its articles in the pick list.
  await expect(page.getByText(/part of 595\.527\.87/).first()).toBeVisible();
  await noHorizontalOverflow(page);

  // Pick an article; the tick survives a reload.
  const firstBox = page.locator('.pick input[type=checkbox]').first();
  await firstBox.check();
  await expect(page.getByRole('heading', { name: /Pick list · 1\// })).toBeVisible();
  await page.reload();
  await expect(page.locator('.pick input[type=checkbox]').first()).toBeChecked();

  // Adjust the service fee; the client message follows.
  await page.getByRole('button', { name: 'Adjust' }).click();
  await page.getByLabel('Service / delivery fee, ₪').fill('250');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByLabel('Message preview')).toContainText('Delivery: ₪250');
  await expect(page.getByLabel('Message preview')).toContainText(/Order #\d+/);
  await expect(page.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/972500000000\?text=/);

  // Lifecycle: confirm → it is now in the Work queue.
  await page.getByRole('button', { name: 'Confirm order' }).click();
  await expect(page.locator('.detail-title .badge')).toHaveText('Confirmed');
  await page.goto('/orders?queue=work');
  await expect(page.getByRole('link', { name: new RegExp(clientName) })).toBeVisible();

  // Cancelling asks for a reason and records it.
  await page.getByRole('link', { name: new RegExp(clientName) }).click();
  await page.getByRole('button', { name: 'Cancel order' }).click();
  await page.getByLabel('Reason (saved in history)').fill('Synthetic E2E cancellation');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.locator('.detail-title .badge')).toHaveText('Cancelled');
  await expect(page.getByText('“Synthetic E2E cancellation”')).toBeVisible();
});

test('public form: Hebrew UI, link validation and a real IKEA "list not found"', async ({ page }) => {
  await page.goto('/order');
  await page.getByRole('button', { name: 'עב' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await noHorizontalOverflow(page);
  await page.getByRole('button', { name: 'שליחת הזמנה' }).click();
  await expect(page.getByText('שדה חובה').first()).toBeVisible();

  await page.getByLabel('קישור לרשימת איקאה').fill('https://www.ikea.com/us/en/favourites/lists/share/ABC123/');
  await page.getByLabel('שם מלא').fill('Synthetic Customer');
  await page.getByLabel('טלפון').fill('052-000-0000');
  await page.getByLabel('כתובת למשלוח').fill('5 Synthetic Rd');
  await page.getByRole('button', { name: 'שליחת הזמנה' }).click();
  await expect(page.getByText('נא לשתף רשימה מאיקאה ישראל')).toBeVisible();

  // A well-formed but non-existent share code is checked against the real IKEA API.
  await page.getByLabel('קישור לרשימת איקאה').fill('https://www.ikea.com/il/he/favourites/lists/share/ZZ0000/');
  await page.getByRole('button', { name: 'שליחת הזמנה' }).click();
  await expect(page.getByText('איקאה לא מצאה את הרשימה')).toBeVisible();
});

test('settings: admin changes pricing rules', async ({ page }) => {
  await login(page);
  await page.goto('/settings');
  await page.getByLabel('Service / delivery fee, ₪').fill('320');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText(/Settings saved/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Service / delivery fee, ₪')).toHaveValue('320');
  await page.getByLabel('Service / delivery fee, ₪').fill('300');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText(/Settings saved/)).toBeVisible();
});
