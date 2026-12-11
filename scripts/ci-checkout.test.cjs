const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');

function assertCheckoutGuard(workflow) {
  const steps = workflow.split(/^\s*- (?=uses:|name:|run:)/m);
  const checkouts = steps.filter((step) => /^[ \t]*uses: actions\/checkout@/m.test(step));
  assert.ok(checkouts.length > 0, 'expected CI checkout steps');
  for (const step of checkouts) {
    assert.match(step, /^[ \t]*uses: actions\/checkout@[0-9a-f]{40}(?:\s+#.*)?$/m);
    assert.match(step, /^\s+persist-credentials: false\s*$/m);
  }
}

test('CI checkout is pinned and does not persist git credentials', () => {
  assertCheckoutGuard(readFileSync(resolve(__dirname, '../.github/workflows/ci.yml'), 'utf8'));
});

test('guard also checks checkout steps that have a name first', () => {
  const workflow = `steps:
  - uses: actions/checkout@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    with:
      persist-credentials: false
  - name: Unpinned additional checkout
    uses: actions/checkout@v5
    with:
      persist-credentials: false
`;
  assert.throws(() => assertCheckoutGuard(workflow));
});
