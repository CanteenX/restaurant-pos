/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test that loads .tsx through a require hook */
// Server-render the shared Control UI patterns and check the accessible contract
// the e2e suites rely on (labels, regions, roles, exact visible text).
const assert = require('node:assert/strict');
const test = require('node:test');
const { h, render } = require('../test-render.cjs');

test('FormField labels its control by exact text and links hint and error outside the label', () => {
  const { FormField } = require('./form-field.tsx');
  const { ControlInput: Input } = require('@nventra/ui/components/input');
  const html = render(h(FormField, { label: 'Password', hint: 'At least 12 characters', error: 'Too short' },
    h(Input, { name: 'password', type: 'password' })));
  const id = html.match(/<input[^>]*\sid="([^"]+)"/)[1];
  assert.match(html, new RegExp(`<label[^>]*for="${id}"[^>]*>Password</label>`));
  const describedBy = html.match(/<input[^>]*aria-describedby="([^"]+)"/)[1].split(' ');
  assert.equal(describedBy.length, 2);
  for (const part of describedBy) assert.match(html, new RegExp(`id="${part}"`));
  assert.match(html, /<input[^>]*aria-invalid="true"/);
  assert.match(html, /name="password"/);
});

test('FormField without hint or error adds no description and no invalid state', () => {
  const { FormField } = require('./form-field.tsx');
  const html = render(h(FormField, { label: 'Email' }, h('input', { name: 'email' })));
  assert.doesNotMatch(html, /aria-describedby/);
  assert.doesNotMatch(html, /aria-invalid/);
});

test('TableRegion is a keyboard-focusable labelled scroll region with a mobile cue', () => {
  const { TableRegion } = require('./data-table.tsx');
  const html = render(h(TableRegion, { label: 'Invoices table' }, h('table', null)));
  assert.match(html, /class="table-scroll[^"]*"[^>]*role="region"[^>]*tabindex="0"[^>]*aria-label="Invoices table"/);
  assert.match(html, /Scroll horizontally to see all columns/);
});

test('TablePager renders only the buttons it is given, with exact names', () => {
  const { TablePager } = require('./data-table.tsx');
  const html = render(h(TablePager, { onNext() {} }));
  assert.match(html, /<button[^>]*type="button"[^>]*>Next<\/button>/);
  assert.doesNotMatch(html, />Previous</);
});

test('StatusBadge keeps its exact text and exposes no live role', () => {
  const { StatusBadge } = require('./status-badge.tsx');
  const html = render(h(StatusBadge, { tone: 'success' }, 'Active'));
  assert.match(html, />Active<\/span>/);
  assert.doesNotMatch(html, /role=/);
});

test('PageHeader renders a level-one heading, description and actions', () => {
  const { PageHeader } = require('./page-header.tsx');
  const html = render(h(PageHeader, { title: 'Client operations', description: 'Businesses and outlets',
    actions: h('button', { type: 'button' }, 'Refresh') }));
  assert.match(html, /<h1[^>]*>Client operations<\/h1>/);
  assert.match(html, /Businesses and outlets/);
  assert.match(html, />Refresh<\/button>/);
});

test('SectionCard is a labelled section whose heading level is configurable', () => {
  const { SectionCard } = require('./section-card.tsx');
  const html = render(h(SectionCard, { title: 'Plan history', headingLevel: 3 }, 'Body'));
  assert.match(html, /<section[^>]*aria-labelledby="([^"]+)"/);
  const id = html.match(/aria-labelledby="([^"]+)"/)[1];
  assert.match(html, new RegExp(`<h3[^>]*id="${id}"[^>]*>Plan history</h3>`));
});

test('EmptyState shows its title and optional action without a live role', () => {
  const { EmptyState } = require('./empty-state.tsx');
  const html = render(h(EmptyState, { title: 'No tickets found.', action: h('button', { type: 'button' }, 'Retry') }));
  assert.match(html, />No tickets found\.</);
  assert.match(html, />Retry</);
  assert.doesNotMatch(html, /role="(status|alert)"/);
});

test('Button keeps an explicit submit type, and defaults to a non-submitting button', () => {
  const { ControlButton: Button } = require('@nventra/ui/components/button');
  assert.match(render(h(Button, { type: 'submit' }, 'Continue')), /type="submit"/);
  assert.match(render(h(Button, null, 'Back')), /type="button"/);
});

test('PasswordInput keeps the field name and offers a labelled show/hide toggle', () => {
  const { ControlPasswordInput: PasswordInput } = require('@nventra/ui/components/password-input');
  const html = render(h(PasswordInput, { name: 'password', id: 'pw' }));
  assert.match(html, /<input[^>]*type="password"[^>]*name="password"|<input[^>]*name="password"[^>]*type="password"/);
  assert.match(html, /<button[^>]*type="button"[^>]*aria-label="Show password"[^>]*aria-pressed="false"/);
});

test('NativeSelect stays a native select so combobox roles and selectOption keep working', () => {
  const { NativeSelect } = require('@nventra/ui/components/native-select');
  const html = render(h(NativeSelect, { name: 'plan', defaultValue: '' }, h('option', { value: '' }, 'Choose a plan')));
  assert.match(html, /<select[^>]*name="plan"/);
});

test('ConfirmDialog closed renders nothing into the page', () => {
  const { ConfirmDialog } = require('./confirm-dialog.tsx');
  const html = render(h(ConfirmDialog, { open: false, onOpenChange() {}, title: 'Delete role?', confirmLabel: 'Confirm', onConfirm() {} }));
  assert.equal(html, '');
  // Open state, focus return, Escape and busy are covered in the browser by e2e/control/ui-components.spec.ts.
});

test('SimpleShell keeps its notice slot as the first child of main in both layouts', () => {
  const { SimpleShell } = require('./simple-shell.tsx');
  for (const centered of [true, false]) {
    const html = render(h(SimpleShell, { product: 'Customer portal', centered, notice: h('span', { id: 'notice' }) }, 'Body'));
    assert.match(html, /<main[^>]*><div[^>]*><span id="notice"><\/span><\/div>/, String(centered));
    assert.equal((html.match(/<main/g) ?? []).length, 1);
  }
});
