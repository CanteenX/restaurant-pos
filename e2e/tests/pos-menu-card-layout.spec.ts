import { expect, test } from "@playwright/test";

const dishes = [
  { id: "layout-en", name: "Virgin Mango Mint Cooler with Fresh Lime", price: "123456.78", halfPrice: "61728.39" },
  { id: "layout-hi", name: "तंदूरी मसाला पनीर टिक्का हरी चटनी के साथ", price: "420.00", halfPrice: null },
];

for (const width of [320, 375, 768, 1024, 1280, 1440, 1920]) {
  test(`menu cards fit the space beside the cart at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/menu/items?*", async (route) => {
      const response = await route.fetch();
      const items = await response.json();
      await route.fulfill({ response, json: [...dishes.map((dish) => ({ ...items[0], ...dish })), ...items] });
    });
    await page.goto("/pos");
    await page.getByRole("button", { name: /Table 2\b/ }).click();

    const firstCard = page.getByRole("button", { name: new RegExp(dishes[0].name) });
    await expect(firstCard).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`pos-menu-${width}.png`), animations: "disabled" });
    for (const dish of dishes) {
      const card = page.getByRole("button", { name: new RegExp(dish.name) });
      await expect(card).toHaveAttribute("title", dish.name);
      const layout = await card.evaluate((element, name) => {
        const cardBox = element.getBoundingClientRect();
        const title = Array.from(element.querySelectorAll("span")).find((span) => span.textContent === name)!;
        const titleStyle = getComputedStyle(title);
        const price = Array.from(element.querySelectorAll("span")).find((span) => span.childElementCount === 0 && /^₹/.test(span.textContent?.trim() ?? ""))!;
        const range = document.createRange();
        range.selectNodeContents(price);
        const priceBox = range.getBoundingClientRect();
        return {
          width: cardBox.width,
          height: cardBox.height,
          titleLines: titleStyle.webkitLineClamp,
          wordWrap: titleStyle.overflowWrap,
          wholeWords: Array.from(title.children, (word) => getComputedStyle(word).display),
          priceFits: priceBox.right <= cardBox.right && priceBox.left >= cardBox.left,
          priceLines: Math.round(price.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(price).lineHeight)),
        };
      }, dish.name);
      expect.soft(layout.width, "minimum column width").toBeGreaterThanOrEqual(152);
      expect.soft(layout.height, "touch target height").toBeGreaterThanOrEqual(48);
      expect.soft(layout.titleLines).toBe("2");
      expect.soft(layout.wordWrap).toBe("normal");
      expect.soft(layout.wholeWords).toEqual(dish.name.split(/\s+/u).map(() => "inline-block"));
      expect.soft(layout.priceFits, "price text stays inside the card").toBe(true);
      expect.soft(layout.priceLines, "price stays on one line").toBe(1);
    }
  });
}
