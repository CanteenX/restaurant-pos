const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const source = (file) => readFileSync('apps/control/app/' + file, 'utf8');

test('ticket queue presents rows without nested one-item lists and names missing dates', () => {
  const helpdesk = source('helpdesk.tsx');
  assert.doesNotMatch(helpdesk, /<ul role="list"/);
  assert.match(helpdesk, /aria-hidden="true">—<\/span>[\s\S]*sr-only">No waiting date/);
});

test('long billing references and staff addresses fit without widening their containers', () => {
  assert.match(source('business-billing.tsx'), /whitespace-normal wrap-anywhere[^"]*"[^>]*onClick=.{0,70}openBusiness\(invoice\.businessId\)/);
  assert.match(source('team-tables.tsx'), /className="[^"]*truncate[^"]*" title=\{person.email\}/);
});

test('the renewal notice has a landmark and the plan section has one accessible name', () => {
  const plans = source('outlet-plans.tsx');
  assert.match(plans, /<aside aria-label="Upcoming renewal"/);
  assert.doesNotMatch(plans, /aria-label=\{changeLabel\}|<legend[^>]*>\{changeLabel\}/);
});

test('portal invoices no longer set max-content as the table minimum', () => {
  const portal = source('portal/sections.tsx');
  assert.doesNotMatch(portal, /min-w-max|<Button type="submit" aria-busy=\{busy\}/);
});

test('an editor opening busy has a focusable form before its controls enable', () => {
  const editor = source('team-editor.tsx');
  assert.match(editor, /<form ref=\{formRef\} tabIndex=\{-1\}/);
  assert.match(editor, /document\.activeElement === form/);
});
