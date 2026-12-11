const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');

test('CI checkout is pinned and does not persist git credentials', () => {
  const workflow = readFileSync(resolve(__dirname, '../.github/workflows/ci.yml'), 'utf8');
  const steps = workflow.split(/^\s*- (?=uses:|name:|run:)/m);
  const checkouts = steps.filter((step) => /^uses: actions\/checkout@/m.test(step));
  assert.ok(checkouts.length > 0, 'expected CI checkout steps');
  for (const step of checkouts) {
    assert.match(step, /^uses: actions\/checkout@[0-9a-f]{40}(?:\s+#.*)?$/m);
    assert.match(step, /^\s+persist-credentials: false\s*$/m);
  }
});
