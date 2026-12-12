import { join } from "node:path";
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";

export const layoutWidths = [320, 375, 768, 1024, 1280, 1440, 1920];

export async function checkLayout(page: Page, testInfo: TestInfo, screen: string, scope?: Locator) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await Promise.allSettled(document.getAnimations().filter((animation) =>
      (animation.effect?.getComputedTiming().endTime ?? 0) < 1000
    ).map((animation) => animation.finished));
  });
  const findings = await page.evaluate((scopeElement) => {
    const problems = new Set<string>();
    const tolerance = 2;
    const describe = (element: Element) => {
      const label = element.getAttribute("aria-label") ?? element.textContent?.trim().replace(/\s+/g, " ").slice(0, 75);
      return `${element.tagName.toLowerCase()} "${label ?? ""}"`;
    };
    const style = (element: Element) => getComputedStyle(element);
    const visible = (element: Element) => {
      const bounds = element.getBoundingClientRect();
      return bounds.width > 1 && bounds.height > 1
        && style(element).visibility === "visible"
        && !element.closest('[inert], [aria-hidden="true"]');
    };
    const controls = Array.from(document.querySelectorAll(
      'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="menuitem"]',
    )).filter(visible);
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).filter(visible);
    const activeDialog = dialogs.at(-1);
    const root = scopeElement ?? activeDialog ?? document.body;
    const activeControls = controls.filter((element) => root.contains(element));
    const fixedLayer = (element: Element) => {
      for (let layer: Element | null = element; layer; layer = layer.parentElement) {
        if (layer.matches('[role="menu"]') || ["fixed", "sticky"].includes(style(layer).position)) return layer;
      }
      return null;
    };

    for (const element of [document.documentElement, ...document.querySelectorAll("main")]) {
      if (visible(element) && element.scrollWidth > element.clientWidth + tolerance) {
        problems.add(`${element.tagName} scrolls horizontally by ${element.scrollWidth - element.clientWidth}px`);
      }
    }

    function permitsClipping(element: Element) {
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const css = style(ancestor);
        if (css.textOverflow === "ellipsis" || Number(css.webkitLineClamp) > 0) return true;
        if (["auto", "scroll"].includes(css.overflowX) && ancestor.scrollWidth > ancestor.clientWidth) {
          return ancestor !== document.documentElement && ancestor !== document.body && ancestor.tagName !== "MAIN";
        }
      }
      return false;
    }

    const visibleText: Array<{ element: Element; rect: DOMRect }> = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      const value = node.textContent ?? "";
      if (!parent || !value.trim() || !visible(parent) || parent.closest("script, style, svg, option")) continue;

      const css = style(parent);
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects());
      if (rects.length === 0) continue;
      const boundary = parent.closest("button, a, th, td, label") ?? parent;
      const box = boundary.getBoundingClientRect();
      const clipped = permitsClipping(parent);
      if ((css.display !== "inline" || boundary !== parent) && !clipped
        && (parent.scrollWidth > parent.clientWidth + tolerance
          || rects.some((rect) => rect.left < box.left - tolerance || rect.right > box.right + tolerance))) {
        problems.add(`Text overflows: ${describe(parent)}`);
      }
      if (!clipped) {
        for (const rect of rects) {
          if (rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth) {
            visibleText.push({ element: parent, rect });
          }
        }
      }
      if (rects.length > 1 && (["anywhere", "break-word"].includes(css.overflowWrap) || css.wordBreak === "break-all")) {
        for (const match of value.matchAll(/[^\s]+/gu)) {
          if (/[-\u00ad@]|:\/\/|^www\./u.test(match[0])) continue;
          range.setStart(node, match.index!);
          range.setEnd(node, match.index! + match[0].length);
          const lines = new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top)));
          if (lines.size > 1) problems.add(`Word breaks across lines: "${match[0]}" in ${describe(parent)}`);
        }
      }
    }

    for (const [index, text] of visibleText.entries()) {
      for (const peer of visibleText.slice(index + 1)) {
        if (text.element.contains(peer.element) || peer.element.contains(text.element)) continue;
        const left = Math.max(text.rect.left, peer.rect.left);
        const right = Math.min(text.rect.right, peer.rect.right);
        const top = Math.max(text.rect.top, peer.rect.top);
        const bottom = Math.min(text.rect.bottom, peer.rect.bottom);
        if (right - left <= tolerance || bottom - top <= tolerance || fixedLayer(text.element) !== fixedLayer(peer.element)) continue;
        const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
        if (stack.includes(text.element) && stack.includes(peer.element)) {
          problems.add(`Text overlaps: ${describe(text.element)} and ${describe(peer.element)}`);
        }
      }
    }

    for (const [index, element] of activeControls.entries()) {
      const box = element.getBoundingClientRect();
      const multilineLink = element.matches("a") && style(element).display === "inline";
      const label = element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type)
        ? Array.from(element.labels ?? []).find(visible)
        : undefined;
      const target = label?.getBoundingClientRect() ?? box;
      if (innerWidth <= 768 && !multilineLink && (target.width < 44 || target.height < 44)) {
        problems.add(`Touch target ${Math.round(target.width)}×${Math.round(target.height)}: ${describe(element)}`);
      }
      for (const other of activeControls.slice(index + 1)) {
        if (element.contains(other) || other.contains(element) || fixedLayer(element) !== fixedLayer(other)) continue;
        const peer = other.getBoundingClientRect();
        // Trailing buttons such as Show password are placed inside an input
        // with reserved padding. Check collisions with its text independently.
        const input = element instanceof HTMLInputElement ? element : other instanceof HTMLInputElement ? other : null;
        if (input && element.parentElement === other.parentElement) {
          const [field, action] = input === element ? [box, peer] : [peer, box];
          const inputStyle = style(input);
          if (action.left >= field.right - parseFloat(inputStyle.paddingRight) - tolerance
            && action.right <= field.right + tolerance && action.top >= field.top - tolerance
            && action.bottom <= field.bottom + tolerance) continue;
        }
        const left = Math.max(0, box.left, peer.left);
        const right = Math.min(innerWidth, box.right, peer.right);
        const top = Math.max(0, box.top, peer.top);
        const bottom = Math.min(innerHeight, box.bottom, peer.bottom);
        if (right - left <= tolerance || bottom - top <= tolerance) continue;
        const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2);
        if (stack.includes(element) && stack.includes(other)) {
          problems.add(`Controls overlap: ${describe(element)} and ${describe(other)}`);
        }
      }
    }
    return [...problems];
  }, scope ? await scope.elementHandle() : null);

  if (findings.length || process.env.LAYOUT_CAPTURE_ALL === "1") {
    const filename = `${screen}-${page.viewportSize()!.width}.png`;
    const capture = process.env.LAYOUT_SCREENSHOT_DIR
      ? join(process.env.LAYOUT_SCREENSHOT_DIR, filename)
      : testInfo.outputPath(filename);
    await page.screenshot({ path: capture, animations: "disabled" });
  }
  if (findings.length) {
    await testInfo.attach("layout findings", { body: findings.join("\n"), contentType: "text/plain" });
  }
  expect.soft(findings, `${screen} at ${page.viewportSize()!.width}px`).toEqual([]);
}
