const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');
const declarations = (rule) =>
  Array.from(rule.matchAll(/(?:^|[;\n])\s*--([\w-]+)\s*:/g), ([, name]) => name);
const rules = (css, selectors) =>
  Array.from(css.matchAll(new RegExp(`^(?:${selectors})\\s*\\{([^}]*)\\}`, 'gm')), ([, body]) => body);

for (const app of ['web', 'control']) {
  test(`${app} imports the shared theme without overriding shared global tokens`, () => {
    const globals = read(`apps/${app}/app/globals.css`);
    assert.match(globals, /^@import ["']@nventra\/ui\/theme\.css["'];/m);

    const shared = read('packages/ui/theme.css');
    const globalSelectors = ':root|\\.dark|@theme inline';
    const paletteRules = rules(shared, ':root|\\.dark');
    assert.equal(paletteRules.length, 2);
    assert.ok(paletteRules.every((body) => declarations(body).length > 20));
    const sharedNames = new Set(rules(shared, globalSelectors).flatMap(declarations));
    // Scoped modes such as POS kiosk intentionally keep their own palette.
    const appGlobalTokens = rules(globals, globalSelectors).flatMap(declarations);
    assert.deepEqual(appGlobalTokens.filter((name) => sharedNames.has(name)), []);
    assert.match(shared, /^@layer base\s*\{/m);
  });
}
