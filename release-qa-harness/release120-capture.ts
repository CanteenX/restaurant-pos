import type { Page } from "@playwright/test";
import { join } from "node:path";

export async function capture(page: Page, name: string) {
  await page.screenshot({ path: join(process.env.RELEASE_QA_SCREENSHOTS!, name + ".png"), fullPage: true, animations: "disabled" });
}
