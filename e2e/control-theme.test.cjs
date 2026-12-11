const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { join } = require('node:path');

const styles = (app) => readFileSync(join(__dirname, `../apps/${app}/app/globals.css`), 'utf8');
const tokens = (css, selector) => {
  const rule = css.match(new RegExp(`^${selector}\\s*\\{([^}]*)\\}`, 'm'));
  assert.ok(rule, `missing ${selector} theme`);
  return Object.fromEntries(Array.from(rule[1].matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm),
    ([, name, value]) => [name, value.trim()]));
};

for (const selector of [':root', '\\.dark']) {
  test(`Control uses the POS ${selector.replace('\\', '')} theme tokens`, () => {
    const pos = tokens(styles('web'), selector);
    const control = tokens(styles('control'), selector);
    assert.ok(Object.keys(pos).length > 20);
    const differences = Object.entries(pos)
      .filter(([name, value]) => control[name] !== value)
      .map(([name, value]) => `--${name}: expected ${value}, got ${control[name] ?? 'missing'}`);
    assert.deepEqual(differences, []);
  });
}
