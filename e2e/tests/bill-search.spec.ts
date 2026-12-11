import { expect, test } from "@playwright/test";

test("settled bill presets, pagination, detail, empty and error states are read-only", async ({ page }) => {
  await page.route("**/api/v1/auth/me", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.user?.permissions) body.user.permissions.push("reports.bills.read");
    await route.fulfill({ response, json: body });
  });
  const today = { from: "2026-12-10", to: "2026-12-10" };
  const year = { from: "2026-01-01", to: "2026-12-10" };
  const bill = {
    id: "fixture-bill", orderNumber: "REPORT-2026", billedAt: "2026-12-09T20:10:00Z", status: "PAID",
    subtotal: "100", discountAmount: "0", taxAmount: "10", totalAmount: "100",
  };
  await page.route((url) => url.pathname.startsWith("/api/v1/report-bills"), async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith("/presets")) {
      return route.fulfill({ json: {
        timezone: "Asia/Kolkata", dates: { today, yesterday: today, week: today, month: today, year },
      } });
    }
    if (pathname.endsWith("/fixture-bill")) {
      return route.fulfill({ json: { ...bill, items: [{
        nameSnapshot: "Historical item", quantity: 1, unitPriceSnapshot: "100", taxRateSnapshot: "10", lineTotal: "100",
      }] } });
    }
    if (searchParams.get("number") === "FAIL") {
      return route.fulfill({ status: 503, json: { message: "Bill query timed out" } });
    }
    if (searchParams.has("cursor") || searchParams.get("number") === "UNKNOWN") {
      return route.fulfill({ json: { bills: [], nextCursor: null } });
    }
    return route.fulfill({ json: { bills: [bill], nextCursor: "next-page", missingBilledAt: 2 } });
  });

  await page.goto("/reports");
  await page.getByRole("button", { name: "Settled bill search" }).click();
  await page.getByLabel("Billed date preset").selectOption("year");
  await expect(page.getByLabel("Billed from")).toHaveValue(year.from);
  await expect(page.getByLabel("Billed through")).toHaveValue(year.to);
  await page.getByRole("button", { name: "Search bills" }).click();
  await expect(page.getByText(/2 settled bills in this branch/)).toBeVisible();
  const result = page.getByRole("button", { name: bill.orderNumber });
  await result.focus();
  await page.keyboard.press("Enter");
  const detail = page.getByRole("region", { name: "Bill details" });
  await expect(detail.getByText("Historical item")).toBeVisible();
  await expect(detail.getByRole("button", { name: /edit|cancel|delete|refund/i })).toHaveCount(0);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("No settled bills match.")).toBeVisible();
  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(result).toBeVisible();
  await page.getByLabel("Bill number").fill("UNKNOWN");
  await page.getByRole("button", { name: "Search bills" }).click();
  await expect(page.getByText("No settled bills match.")).toBeVisible();
  await page.getByLabel("Bill number").fill("FAIL");
  await page.getByRole("button", { name: "Search bills" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Bill query timed out" })).toBeVisible();
});


test("the default owner has no settled bill search grant", async ({ page }) => {
  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Settled bill search" })).toHaveCount(0);
});
