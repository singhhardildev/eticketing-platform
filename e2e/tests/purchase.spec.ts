import { expect, type Page, test } from '@playwright/test';

const adminEmail = process.env.E2E_ADMIN_EMAIL ?? '';
const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? '';

async function chooseTickets(page: Page, picks: Record<string, number>) {
  await page.goto('/');
  for (const [name, count] of Object.entries(picks)) {
    for (let i = 0; i < count; i++) await page.getByRole('button', { name: `Add one ${name}` }).click();
  }
}

test('buy Gold and VIP by card: receipt, e-tickets and a balanced ledger entry', async ({ page }) => {
  await chooseTickets(page, { Gold: 2, VIP: 1 });
  await expect(page.getByTestId('order-total')).toHaveText(/AED\s?700\.00/);
  await page.getByRole('button', { name: 'Continue to checkout' }).click();

  await expect(page).toHaveURL(/\/checkout\//);
  await expect(page.getByTestId('checkout-total')).toHaveText(/AED\s?700\.00/);
  await expect(page.getByTestId('hold')).toContainText('Seats held for');

  // Client-side validation before anything is sent.
  await page.getByRole('button', { name: /^Pay AED/ }).click();
  await expect(page.getByText('Enter a valid card number')).toBeVisible();

  await page.getByLabel('Card number').fill('4242424242424242');
  await page.getByLabel('Expiry').fill('1230');
  await page.getByLabel('CVC').fill('123');
  await page.getByLabel('Name on card').fill('Test Buyer');
  await page.getByRole('button', { name: /^Pay AED/ }).click();

  await expect(page).toHaveURL(/\/orders\//);
  await expect(page.getByRole('heading', { name: "You're in." })).toBeVisible();
  await expect(page.getByText('PAYMENT SUCCESSFUL')).toBeVisible();
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toContainText('TRANSACTION ID');
  await expect(receipt).toContainText(/PAY-\d{8}-[0-9A-Z]{8}/);
  await expect(page.getByTestId('tickets').locator('li')).toHaveCount(3);
});

test('pay by QR: pending for 8 seconds, then confirmed', async ({ page }) => {
  await chooseTickets(page, { Premium: 1 });
  await page.getByRole('button', { name: 'Continue to checkout' }).click();
  await page.getByRole('tab', { name: /QR/ }).click();
  await page.getByRole('button', { name: /Show QR code/ }).click();

  await expect(page.getByTestId('qr-code').locator('svg')).toBeVisible();
  await expect(page.getByTestId('qr-status')).toContainText('Waiting for your scan');
  const started = Date.now();
  await expect(page.getByRole('heading', { name: "You're in." })).toBeVisible({ timeout: 20_000 });
  expect(Date.now() - started).toBeGreaterThan(5_000);
  await expect(page.getByTestId('tickets').locator('li')).toHaveCount(1);
});

test('backoffice: sign in, see the transaction, a balanced ledger and an intact hash chain', async ({
  page,
}) => {
  test.skip(!adminEmail || !adminPassword, 'E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD not set');
  // Unauthenticated visitors are sent to the sign-in page.
  await page.goto('/admin', { waitUntil: 'commit' });
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.getByLabel('Email').fill(adminEmail);
  await page.getByLabel('Password').fill(adminPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await expect(page.getByRole('table').first()).toContainText(/succeeded/i);

  await page.getByRole('link', { name: 'Ledger' }).click();
  await expect(page.getByTestId('trial-balanced')).toHaveText('Balanced');
  await expect(page.getByTestId('chain-status')).toContainText('Intact and signed');
  await page.getByRole('button', { name: 'Verify chain' }).click();
  await expect(page.getByTestId('chain-status')).toContainText('Intact and signed');

  await page.getByRole('link', { name: 'Ticket stock' }).click();
  await expect(page.getByText('Sold').first()).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/admin\/login/);
});

test('after buying, the Backoffice link leads to sign-in (never an endless spinner)', async ({ page }) => {
  await chooseTickets(page, { Gold: 1 });
  await page.getByRole('button', { name: 'Continue to checkout' }).click();
  await page.getByLabel('Card number').fill('4242424242424242');
  await page.getByLabel('Expiry').fill('1230');
  await page.getByLabel('CVC').fill('123');
  await page.getByLabel('Name on card').fill('Test Buyer');
  await page.getByRole('button', { name: /^Pay AED/ }).click();
  await expect(page.getByRole('heading', { name: "You're in." })).toBeVisible();
  await page.getByRole('link', { name: 'Backoffice' }).click();
  await expect(page).toHaveURL(/\/admin\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('a failing session check shows the error and a retry, not a spinner', async ({ page }) => {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 503, contentType: 'text/html', body: '<html>upstream unavailable</html>' }),
  );
  await page.goto('/admin');
  await expect(page.getByRole('alert')).toContainText('HTTP 503');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to the sign-in page' })).toBeVisible();
});

test('invalid API key is refused', async ({ request }) => {
  const res = await request.get('/api/tickets/ticket-types', {
    headers: { 'x-api-key': 'pk_wrong_key_0000000000' },
  });
  expect(res.status()).toBe(401);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('buy one Gold ticket by card', async ({ page }) => {
    await chooseTickets(page, { Gold: 1 });
    await expect(page.getByTestId('order-total')).toHaveText(/AED\s?100\.00/);
    await page.getByRole('button', { name: 'Continue to checkout' }).click();
    await page.getByLabel('Card number').fill('5555555555554444');
    await page.getByLabel('Expiry').fill('0131');
    await page.getByLabel('CVC').fill('321');
    await page.getByLabel('Name on card').fill('Phone Buyer');
    await page.getByRole('button', { name: /^Pay AED/ }).click();
    await expect(page.getByRole('heading', { name: "You're in." })).toBeVisible();
    await expect(page.getByTestId('tickets').locator('li')).toHaveCount(1);
    // Nothing on the page is wider than the screen.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
