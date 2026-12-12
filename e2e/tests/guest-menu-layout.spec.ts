import { expect, test } from "@playwright/test";
import { checkLayout, layoutWidths } from "../layout-check";
import { LOGGED_OUT } from "./helpers";

const dishes = [
  { id: "english", name: "Virgin Mango Mint Cooler with Fresh Lime", price: "123456.78" },
  { id: "hindi", name: "तंदूरी मसाला पनीर टिक्का हरी चटनी के साथ", price: "420.00" },
].map((dish) => ({
  ...dish, description: null, imageUrl: null, taxRatePercent: "5", isVeg: true, modifierGroups: [],
}));

const categories = [{ id: "drinks", name: "Kitchen specials", items: dishes }];

for (const width of layoutWidths) {
  test.describe(`Guest layouts at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width <= 768, storageState: LOGGED_OUT });

    test("QR menu with quantity controls", async ({ page }, info) => {
      await page.route("**/api/v1/public/menu/layout-fixture", (route) =>
        route.fulfill({ json: { branchName: "Fixture Bistro", tableName: "South Garden", categories } }));
      await page.route("**/api/v1/public/menu/layout-fixture/status", (route) =>
        route.fulfill({ json: { order: null, openRequests: [] } }));
      await page.goto("/order/layout-fixture");
      await page.getByPlaceholder("e.g. Priya").fill("Asha");
      await page.keyboard.press("Enter");
      await expect(page.getByText(dishes[0].name, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Add", exact: true }).first().click();
      await checkLayout(page, info, "qr-guest-menu");
    });

    test("kiosk menu", async ({ page }, info) => {
      // Keep the explicit test viewport when the fixture starts an order.
      await page.addInitScript(() => {
        Object.defineProperty(Element.prototype, "requestFullscreen", { value: undefined });
      });
      await page.route("**/api/v1/public/kiosk/layout-fixture", (route) =>
        route.fulfill({ json: { restaurantName: "Fixture Bistro", branchName: "South Garden", logoUrl: null,
          currency: "INR", country: "IN", taxMode: "INCLUSIVE", taxLabel: "GST",
          services: { dineIn: false, takeaway: true }, categories } }));
      await page.goto("/kiosk/layout-fixture");
      const start = page.getByRole("button", { name: /toca|pantalla/i });
      await expect(start).toBeVisible();
      await checkLayout(page, info, "kiosk-welcome");
      await start.click();
      await expect(page.getByRole("heading", { name: dishes[0].name })).toBeVisible();
      await checkLayout(page, info, "kiosk-menu");
    });
  });
}
