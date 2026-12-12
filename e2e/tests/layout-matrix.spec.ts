import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { checkLayout, layoutWidths } from "../layout-check";
import { LOGGED_OUT } from "./helpers";

const longName = "Ananya Venkataraman Subramanian Narayanaswamy";
const longEmail = "ananya.venkataraman.subramanian.narayanaswamy@example.test";
const longTable = "Covered Veranda beside the South Garden Entrance";

async function addLayoutFixtures(page: Page) {
  await page.route(/\/api\/v1\/(customers|users|tables\/floors|menu\/items)(?:\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const rows = await response.json();
    if (!Array.isArray(rows)) return route.fulfill({ response });
    if (rows.length === 0 && !new URL(route.request().url()).pathname.endsWith("/customers")) {
      return route.fulfill({ response });
    }

    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/tables/floors")) {
      rows[0].tables = rows[0].tables.map((table: { number: string; name: string }) =>
        table.number === "2" ? { ...table, name: `Table 2 — ${longTable}` } : table);
    } else if (path.endsWith("/menu/items")) {
      rows.unshift(
        { ...rows[0], id: "layout-english", name: "Virgin Mango Mint Cooler with Fresh Lime", price: "123456.78", halfPrice: "61728.39" },
        { ...rows[0], id: "layout-hindi", name: "तंदूरी मसाला पनीर टिक्का हरी चटनी के साथ", price: "420.00" },
      );
    } else if (path.endsWith("/users")) {
      const staff = rows.find((row) => row.email !== "owner@demo.local");
      if (staff) Object.assign(staff, { name: longName, email: longEmail });
    } else {
      rows.unshift({
        id: "layout-customer", name: longName, email: longEmail, phone: "+919000000001",
        loyaltyPoints: 125, walletBalance: "0",
      });
    }
    await route.fulfill({ response, json: rows });
  });
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

async function checkOpenNavigation(page: Page, info: TestInfo, screen: string) {
  await page.getByRole("button", { name: "Open navigation" }).click();
  const navigation = page.getByRole("dialog", { name: "Navigation" });
  await expect(navigation).toBeVisible();
  await checkLayout(page, info, `${screen}-navigation-open`);
  await page.keyboard.press("Escape");
  await expect(navigation).toBeHidden();
}

const screens = [
  ["tables", "Tables"],
  ["orders", "Orders"],
  ["kds", "Kitchen"],
  ["customers", "Customers"],
  ["menu", "Menu"],
  ["inventory", "Inventory"],
  ["reports", "Reports"],
  ["settings", "Mobile app"],
  ["accounting", "Accounting"],
  ["settings/staff", "Staff accounts"],
] as const;

for (const width of layoutWidths) {
  test.describe(`POS layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width <= 768 });

    test.describe("signed out", () => {
      test.use({ storageState: LOGGED_OUT });
      test("login", async ({ page }, info) => {
        await page.goto("/login");
        await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
        await checkLayout(page, info, "login");
      });
    });

    test("table picker, order menu and cart", async ({ page }, info) => {
      await addLayoutFixtures(page);
      await page.goto("/pos");
      const table = page.getByRole("button", { name: /Table 2\b/ });
      await expect(table).toBeVisible();
      await checkLayout(page, info, "pos-table-picker");
      await table.click();
      await expect(page.getByRole("button", { name: /Virgin Mango Mint Cooler/ })).toBeVisible();
      await checkLayout(page, info, "pos-menu");
      if (width < 1024) await checkOpenNavigation(page, info, "pos-menu");
      await page.getByRole("button", { name: /Paneer\s*Tikka/ }).first().click();
      if (width < 1024) await page.getByRole("button", { name: /View cart/ }).click();
      await expect(page.getByRole("button", { name: /Send to kitchen/ })).toBeVisible();
      await checkLayout(page, info, "pos-cart", width < 1024
        ? page.getByRole("button", { name: "Back to menu" }).locator("..")
        : undefined);
    });

    for (const [path, heading] of screens) {
      test(path, async ({ page }, info) => {
        await addLayoutFixtures(page);
        await page.goto(`/${path}`);
        await expect(page.getByRole("heading", { name: new RegExp(heading, "i") }).first()).toBeVisible();
        if (path === "customers" || path === "settings/staff") {
          await expect(page.getByText(longName, { exact: true }).first()).toBeVisible();
        }
        if (path === "kds") await expect(page.getByText("#TA-DEMO-0001", { exact: true }).first()).toBeVisible();
        if (path === "settings") await expect(page.getByRole("radio", { name: "USB (on this server)" })).toBeVisible();
        if (path === "tables") await expect(page.getByText(new RegExp(longTable)).first()).toBeVisible();
        if (path === "menu") await expect(page.getByText("Virgin Mango Mint Cooler with Fresh Lime", { exact: true }).filter({ visible: true }).first()).toBeVisible();
        await checkLayout(page, info, path.replaceAll("/", "-"));
        if (width < 1024) await checkOpenNavigation(page, info, path.replaceAll("/", "-"));
      });
    }
  });
}
