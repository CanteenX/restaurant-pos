import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { source as axeSource, type AxeResults } from "axe-core";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { LOGGED_OUT } from "./helpers";

async function checkScreen(page: Page, testInfo: TestInfo, screen: string) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async () => {
    const axe = (window as typeof window & { axe: { run: () => Promise<AxeResults> } }).axe;
    const results = await axe.run();
    return results.violations
      .filter(({ impact }) => impact === "serious" || impact === "critical")
      .map(({ id, impact, nodes }) => ({
        id,
        impact,
        nodes: nodes.map(({ target, html, failureSummary }) => ({ target, html, failureSummary })),
      }));
  });
  const name = `${page.viewportSize()!.width}-${screen}`;
  await testInfo.attach(name + "-axe", {
    body: JSON.stringify(violations, null, 2),
    contentType: "application/json",
  });
  const directory = process.env.POS_A11Y_SCREENSHOTS;
  if (directory) {
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, name + ".png"), fullPage: true, animations: "disabled" });
  }
  expect.soft(violations, name).toEqual([]);
}

for (const width of [375, 768, 1280]) {
  test.describe(`POS accessibility at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test.describe("signed out", () => {
      test.use({ storageState: LOGGED_OUT });

      test("sign-in", async ({ page }, testInfo) => {
        await page.goto("/login");
        const signIn = page.getByRole("button", { name: "Sign in", exact: true });
        await expect(signIn).toBeVisible();
        await expect(page.locator("main > div").filter({ has: signIn })).toHaveCSS("opacity", "1");
        await checkScreen(page, testInfo, "login");
      });
    });

    test("order cart, orders list, kitchen, settings, reports and account menu", async ({ page }, testInfo) => {
      test.setTimeout(90_000);

      await page.goto("/pos");
      await page.getByRole("button", { name: /Table 2\b/ }).click();
      await page.getByRole("button", { name: /Paneer\s*Tikka/ }).first().click();
      if (width < 1024) await page.getByRole("button", { name: /View cart/ }).click();
      await expect(page.getByRole("button", { name: /Send to kitchen/ })).toBeVisible();
      await checkScreen(page, testInfo, "order");

      await page.goto("/orders");
      await expect(page.getByRole("heading", { name: "Orders", exact: true })).toBeVisible();
      await checkScreen(page, testInfo, "orders");

      await page.goto("/kds");
      await expect(page.getByText("#TA-DEMO-0001", { exact: true }).first()).toBeVisible();
      await checkScreen(page, testInfo, "kitchen");

      await page.goto("/settings");
      await expect(page.getByRole("heading", { name: "Mobile app" })).toBeVisible();
      await expect(page.locator('svg[height="148"]')).toBeVisible();
      await checkScreen(page, testInfo, "settings");

      await page.goto("/reports");
      await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
      await checkScreen(page, testInfo, "reports");

      await page.goto("/dashboard");
      await page.getByRole("button", { name: "Account menu for Demo Owner" }).click();
      await expect(page.getByRole("menuitem", { name: "Delete my account" })).toBeVisible();
      await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
      await checkScreen(page, testInfo, "account-dropdown");
    });
  });
}
