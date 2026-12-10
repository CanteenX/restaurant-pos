import { expect, test } from "@playwright/test";

test("day book shows scoped totals, allows authorized order detail and handles narrowing", async ({ page }) => {
  await page.route("**/api/v1/auth/me", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.user?.permissions) body.user.permissions.push("accounting.daybook.view");
    await route.fulfill({ response, json: body });
  });
  const day = "2026-12-10";
  let currency = "INR";
  const entry = {
    source: "PAYMENT", id: "entry", day, occurredAt: "2026-12-10T12:00:00Z", tender: "CASH",
    orderId: "day-book-test-order", orderNumber: "DAY-TEST-001", amountPaise: 1200, anomaly: false,
  };
  await page.route((url) => url.pathname === "/api/v1/accounting/day-book", (route) => {
    const from = new URL(route.request().url()).searchParams.get("from");
    if (from !== day) return route.fulfill({ status: 413, json: { message: "Day book result exceeds its limit. Narrow the date range." } });
    return route.fulfill({ json: {
      asOf: "2026-12-10T12:30:00Z", timezone: "Asia/Kolkata", currency, partial: true,
      entries: [entry], totals: { tenders: { CASH: 1200 } },
    } });
  });
  await page.route("**/api/v1/orders/day-book-test-order?*", (route) => route.fulfill({ json: {
    orderNumber: entry.orderNumber, totalAmount: "12", items: [{ id: "line", nameSnapshot: "Day book fixture", quantity: 1 }],
  } }));

  await page.goto("/reports");
  await page.getByRole("button", { name: "Accounting day book" }).click();
  await expect(page.getByText(/Historical records may be missing/)).toBeVisible();
  await page.getByLabel("From business date").fill(day);
  await page.getByLabel("Through business date").fill(day);
  await page.getByRole("button", { name: "Show day book" }).click();
  await expect(page.getByText(/permissions limit which sources/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Net payments by tender" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Approved expenses by funding source" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Petty-cash float movements" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Export CSV" })).toBeVisible();
  const link = page.getByRole("button", { name: entry.orderNumber });
  await link.focus();
  await page.keyboard.press("Enter");
  const detail = page.getByRole("dialog", { name: "Order details" });
  await expect(detail.getByText("1 × Day book fixture")).toBeVisible();
  await expect(detail.getByRole("button", { name: /edit|approve|cancel|refund/i })).toHaveCount(0);
  await page.keyboard.press("Escape");
  currency = "₹";
  await page.getByRole("button", { name: "Show day book" }).click();
  await expect(page.getByRole("cell", { name: "12.00", exact: true })).toBeVisible();
  await page.getByLabel("From business date").fill("2026-12-01");
  await page.getByRole("button", { name: "Show day book" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Narrow the date range" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Export CSV" })).toHaveCount(0);
});

test("the default owner cannot open or query the Day Book", async ({ page }) => {
  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Accounting day book" })).toHaveCount(0);
  const response = await page.request.get("/api/v1/accounting/day-book", {
    params: { branchId: "demo-branch", from: "2026-12-10", to: "2026-12-10" },
  });
  expect(response.status()).toBe(403);
});
