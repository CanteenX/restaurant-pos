#!/usr/bin/env bash
set -euo pipefail
out="$1"
cleanup() {
  for f in e2e/tests/release120-{focused,split,qr,loyalty,hindi}.spec.ts e2e/tests/release120-capture.ts e2e/playwright.release120.config.ts; do
    if [ -f "$f" ]; then unlink "$f"; fi
  done
}
trap cleanup EXIT
npm --prefix e2e ci --ignore-scripts --no-audit --no-fund
cp /tmp/release120-capture.ts e2e/tests/release120-capture.ts
cp /tmp/release120-pos-extra.ts e2e/tests/release120-loyalty.spec.ts
sed -i.bak 's|"./release120-capture"|"./release120-capture"|' e2e/tests/release120-loyalty.spec.ts
unlink e2e/tests/release120-loyalty.spec.ts.bak
python3 - <<'PY'
from pathlib import Path
root=Path('e2e')
p=root/'playwright.config.ts'
s=p.read_text().replace('...devices["Desktop Chrome"],','...devices["Desktop Chrome"],\n  viewport: { width: Number(process.env.RELEASE_QA_WIDTH), height: 900 },',1)
(root/'playwright.release120.config.ts').write_text(s)
for base,target in [('order-flow','focused'),('split-bill','split'),('qr-order','qr'),('hindi-smoke','hindi')]:
 p=root/f'tests/{base}.spec.ts'
 s='import { capture } from "./release120-capture";\n'+p.read_text()
 if base in ('order-flow','split-bill'):
  idx=s.index('  await page.getByRole("button", { name: ',s.index('await page.getByRole("button", { name: "Add to cart" }).click();')+1)
  s=s[:idx]+'  if (page.viewportSize()!.width < 1024) await page.getByRole("button", { name: /View cart/ }).click();\n'+s[idx:]
 if base=='order-flow':
  s=s.replace('  await kds.goto("/kds");','  await kds.setViewportSize(page.viewportSize()!);\n  await kds.goto("/kds");').replace('  await kds.close();','  await capture(kds, "kitchen-display");\n  await kds.close();')
  s=s.replace('  await pay.click();','  await capture(page, "discount-checkout");\n  await pay.click();')
 if base=='split-bill':
  s=s.replace('await page.screenshot({ path: "test-results/split-bill-dialog.png" });','await capture(page, "split-bill");')
 if base=='qr-order':
  s=s.replace('browser.newContext()','browser.newContext({ viewport: page.viewportSize()! })').replace('  await guestContext.close();','  await capture(guest, "qr-guest-order");\n  await guestContext.close();')
 if base=='hindi-smoke':
  s=s.replace('        await expect(refund.getByLabel', '        if (hi) await capture(page, "hindi-refund");\n        await expect(refund.getByLabel',1)
 (root/f'tests/release120-{target}.spec.ts').write_text(s)
PY
result=0
for width in 375 768 1280; do
  export RELEASE_QA_WIDTH="$width" RELEASE_QA_SCREENSHOTS="$out/pos-$width"
  mkdir -p "$RELEASE_QA_SCREENSHOTS"
  bash /tmp/nventra-release120-compose.sh fresh >"$out/pos-$width.log" 2>&1 || result=1
done
exit "$result"
