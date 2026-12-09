import { expect, test } from "@playwright/test";

test("scan uses the active branch menu and blocks ambiguous codes", async ({ page }) => {
  let duplicate = false;
  await page.route("**/api/v1/menu/items?branchId=*", async (route) => {
    const response = await route.fetch();
    const items = await response.json();
    const first = items.find((item: { isActive: boolean }) => item.isActive);
    first.barcode = "000381";
    first.sku = "000381";
    if (duplicate) items.push({ ...first, id: "duplicate-381", name: "Duplicate 381" });
    await route.fulfill({ response, json: items });
  });
  await page.goto("/pos");
  await page.getByRole("button", { name: "Table 6" }).click();
  const search = page.getByPlaceholder(/search/i).first();
  await search.fill("000381");
  await search.press("Enter");
  const scan = page.getByLabel("Scan barcode or SKU");
  await expect(scan).toHaveValue("");
  await search.clear();
  await scan.fill("000381");
  await scan.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: /Selected/ })).toBeVisible();
  await expect(scan).toHaveValue("");
  await expect(scan).toBeFocused();

  duplicate = true;
  await page.keyboard.type("000381");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: /matches multiple items/ })).toBeVisible();

  await scan.fill("not-a-real-code");
  await scan.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: /No active item matches/ })).toBeVisible();

  await page.context().setOffline(true);
  await scan.fill("000381");
  await scan.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: /unavailable offline/ })).toBeVisible();
  await page.context().setOffline(false);
});

test("a pending scan cannot add to a different table", async ({ page }) => {
  let holdNextLookup = false;
  let releaseLookup!: () => void;
  const lookupGate = new Promise<void>((resolve) => { releaseLookup = resolve; });
  await page.route("**/api/v1/menu/items?branchId=*", async (route) => {
    const hold = holdNextLookup;
    if (hold) holdNextLookup = false;
    const response = await route.fetch();
    if (!hold) return route.fulfill({ response });
    const items = await response.json();
    const item = items.find((entry: { isActive: boolean; modifierGroups: unknown[]; halfPrice: unknown }) =>
      entry.isActive && entry.modifierGroups.length === 0 && entry.halfPrice == null);
    item.barcode = "000381";
    await lookupGate;
    await route.fulfill({ response, json: items });
  });

  await page.goto("/pos");
  await page.getByRole("button", { name: "Table 6" }).click();
  const table = page.getByRole("combobox").filter({ hasText: /Table 6|Table 5/ });
  const scan = page.getByLabel("Scan barcode or SKU");
  await expect(page.getByText("Cart is empty")).toBeVisible();
  await expect(page.getByPlaceholder(/search/i).first()).toBeVisible();
  const response = page.waitForResponse("**/api/v1/menu/items?branchId=*");
  try {
    holdNextLookup = true;
    await scan.fill("000381");
    await scan.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: /Checking current menu/ })).toBeVisible();
    await table.click();
    await page.getByRole("option", { name: "Table 5", exact: true }).click();
    await expect(table).toContainText("Table 5");
  } finally {
    releaseLookup();
  }
  await (await response).finished();
  await expect(scan).toBeEditable();
  await expect(page.getByText("Cart is empty")).toBeVisible();
});
