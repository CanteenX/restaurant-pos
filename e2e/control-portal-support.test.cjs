const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const ts = require('../apps/control/node_modules/typescript');
const compile = (module, path) => module._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText, path);
require.extensions['.tsx'] = compile;
require.extensions['.ts'] = compile;
const React = require('../apps/control/node_modules/react');
const { renderToStaticMarkup } = require('../apps/control/node_modules/react-dom/server');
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

test('notices are held in persistent live regions with the text swapped in', () => {
  const { NoticeRegions } = require(app + 'portal-feedback.tsx');
  const render = (notice) => renderToStaticMarkup(React.createElement(NoticeRegions, { notice }));
  const region = (html, role) => html.match(new RegExp('<div[^>]*role="' + role + '"[^>]*>(.*?)</div>'));
  const idle = render(null);
  assert.equal((idle.match(/role="/g) ?? []).length, 2, 'both regions exist before any notice');
  assert.match(idle, /role="status"[^>]*aria-live="polite"/);
  assert.match(idle, /role="alert"[^>]*aria-live="assertive"/);
  assert.equal(region(idle, 'status')[1], '');
  assert.equal(region(idle, 'alert')[1], '');
  const failed = render({ kind: 'alert', text: 'Too many requests.', nonce: 1 });
  assert.equal((failed.match(/role="/g) ?? []).length, 2, 'the same two regions, no extra node');
  assert.match(region(failed, 'alert')[1], /Too many requests\./);
  assert.equal(region(failed, 'status')[1], '', 'only one notice is visible at a time');
  const done = render({ kind: 'status', text: 'Saved.', nonce: 2 });
  assert.match(region(done, 'status')[1], /Saved\./);
  assert.equal(region(done, 'alert')[1], '');
});

test('an identical consecutive notice is a new announcement', () => {
  const { nextNotice } = require(app + 'portal-feedback.tsx');
  const first = nextNotice(null, 'alert', 'Too many requests.');
  const second = nextNotice(first, 'alert', 'Too many requests.');
  assert.deepEqual({ kind: second.kind, text: second.text }, { kind: first.kind, text: first.text });
  assert.notEqual(second.nonce, first.nonce);
  assert.notEqual(nextNotice(second, 'status', 'Saved.').nonce, second.nonce);
});
