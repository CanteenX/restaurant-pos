const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const ts = require('../apps/control/node_modules/typescript');
const compile = (module, path) => module._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText, path);
require.extensions['.tsx'] = compile;
require.extensions['.ts'] = compile;
const app = '../apps/control/app/';

test('money rendering formats whole paise exactly', () => {
  const { formatInr } = require(app + 'money.ts');
  assert.equal(formatInr(123456), '₹1,234.56');
  assert.equal(formatInr(5), '₹0.05');
  assert.equal(formatInr(0), '₹0.00');
  assert.equal(formatInr(-150), '-₹1.50');
});

test('money rendering never throws or invents a figure for invalid amounts', () => {
  const { formatInr, moneyUnavailable } = require(app + 'money.ts');
  for (const bad of [null, undefined, Number.NaN, Infinity, 1.5, 2 ** 60, '100', {}]) {
    assert.equal(formatInr(bad), moneyUnavailable, String(bad));
  }
});

test('portal failures get explicit, distinct messages for rate limit, unavailable access and key conflicts', () => {
  const { ApiError } = require(app + 'api.ts');
  const { portalFailureMessage } = require(app + 'portal-messages.ts');
  const text = (status) => portalFailureMessage(new ApiError(status));
  assert.match(text(429), /too many requests/i);
  assert.match(text(403), /hosted access is unavailable/i);
  assert.match(text(409), /conflicts with an earlier/i);
  assert.match(text(404), /could not be found/i);
  assert.match(text(500), /could not be completed/i);
  assert.match(portalFailureMessage(new TypeError('x')), /could not be completed/i);
  assert.equal(new Set([429, 403, 409, 404, 500].map(text)).size, 5);
});

test('only abort errors count as cancellation', () => {
  const { isAbortError } = require(app + 'api.ts');
  assert.equal(isAbortError(new DOMException('stop', 'AbortError')), true);
  assert.equal(isAbortError(new TypeError('Failed to fetch')), false);
  assert.equal(isAbortError(new DOMException('nope', 'NotFoundError')), false);
  assert.equal(isAbortError(undefined), false);
});

test('the customer portal renders exactly one live region slot and no inline duplicate alerts', () => {
  const source = readFileSync(__dirname + '/' + app + 'portal/page.tsx', 'utf8') +
    readFileSync(__dirname + '/' + app + 'portal/sections.tsx', 'utf8');
  assert.equal((source.match(/role="alert"/g) ?? []).length, 0, 'alerts come from the shared notice only');
  const notice = readFileSync(__dirname + '/' + app + 'portal-feedback.tsx', 'utf8');
  assert.equal((notice.match(/role=\{/g) ?? []).length, 1);
});

test('staff reply cancellation ignores abort errors only', () => {
  const source = readFileSync(__dirname + '/' + app + 'ticket-details.tsx', 'utf8');
  assert.match(source, /isAbortError\(failure\)/);
  assert.doesNotMatch(source, /catch \(failure\) \{\s*if \(scope\.aborted\) return;/);
});
