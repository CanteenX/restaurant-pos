const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const doc = readFileSync(path.join(__dirname, '../docs/design/qr-guest-isolation.md'), 'utf8');

test('approved printed-visit recovery and approval windows are documented', () => {
  for (const text of ['from submission', 'restaurant-wide IP start budget', 'POS one-time start code']) {
    assert.ok(doc.includes(text), text);
  }
});

test('display lifecycle and origin migration safeguards are documented', () => {
  for (const text of ['30 days', 'last-used time', 'single-use pairing code', 'database CHECK', 'HR staff sales']) {
    assert.ok(doc.includes(text), text);
  }
});

test('re-review findings remain in one Markdown table', () => {
  const rows = doc.split('## Review findings')[1].trim().split('\n');
  for (const id of ['N-M1', 'N-M2', 'N-L1', 'N-L2', 'N-L3', 'N-L4']) {
    assert.ok(rows.some((line) => line.startsWith('| ' + id + ' |')), id);
  }
  assert.ok(rows.every((line) => line.startsWith('|')));
});
