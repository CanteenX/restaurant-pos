/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test that loads .ts through a require hook */
// The visible status words are asserted by e2e specs, so only the tone may vary.
const assert = require('node:assert/strict');
const test = require('node:test');
require('../test-render.cjs');
const { invoiceStatus, accountTone, ticketStatusTone, ticketPriorityTone, hostedTone, termTone } = require('./business-tones.ts');

test('invoiceStatus keeps the exact words and picks a tone', () => {
  assert.deepEqual(invoiceStatus({ balancePaise: 0, overdue: false, paidPaise: 500 }), { label: 'Paid', tone: 'success' });
  assert.deepEqual(invoiceStatus({ balancePaise: 10, overdue: true, paidPaise: 0 }), { label: 'Overdue', tone: 'danger' });
  assert.deepEqual(invoiceStatus({ balancePaise: 10, overdue: false, paidPaise: 5 }), { label: 'Partially paid', tone: 'info' });
  assert.deepEqual(invoiceStatus({ balancePaise: 10, overdue: false, paidPaise: 0 }), { label: 'Open', tone: 'neutral' });
});

test('invoiceStatus lets a settled invoice win over a stale overdue flag', () => {
  assert.equal(invoiceStatus({ balancePaise: 0, overdue: true, paidPaise: 9 }).label, 'Paid');
});

test('accountTone, hostedTone and termTone', () => {
  assert.equal(accountTone('active'), 'success');
  assert.equal(accountTone('pending'), 'warning');
  assert.equal(accountTone('revoked'), 'neutral');
  assert.equal(hostedTone('active'), 'success');
  assert.equal(hostedTone('suspended'), 'danger');
  assert.equal(termTone('assign'), 'success');
  assert.equal(termTone('renew'), 'info');
  assert.equal(termTone('cancel'), 'neutral');
});

test('ticket tones fall back to neutral for unknown values', () => {
  assert.equal(ticketStatusTone('open'), 'info');
  assert.equal(ticketStatusTone('pending'), 'warning');
  assert.equal(ticketStatusTone('resolved'), 'success');
  assert.equal(ticketStatusTone('closed'), 'neutral');
  assert.equal(ticketStatusTone('mystery'), 'neutral');
  assert.equal(ticketPriorityTone('urgent'), 'danger');
  assert.equal(ticketPriorityTone('high'), 'warning');
  assert.equal(ticketPriorityTone('normal'), 'neutral');
  assert.equal(ticketPriorityTone('whatever'), 'neutral');
});

test('billing and access panels server-render a named, busy region with a skeleton while loading', () => {
  const { h, render } = require('../test-render.cjs');
  const { BusinessBilling, OverdueInvoices } = require('./business-billing.tsx');
  const { HostedAccess, PortalContacts, BusinessTicketHistory } = require('./business-access.tsx');
  const noop = () => {};
  const regions = [
    ['Invoices and payments', h(BusinessBilling, { id: 'b1', manage: true, attempts: { current: new Map() }, onError: noop, onReadError: noop, onChanged: noop })],
    ['Overdue invoices', h(OverdueInvoices, { refresh: 0, onError: noop, openBusiness: noop })],
    ['Hosted access', h(HostedAccess, { id: 'b1', name: 'Bistro', manage: true, onError: noop })],
    ['Customer contacts', h(PortalContacts, { id: 'b1', canCreate: true, manage: true, onError: noop })],
    ['Business support tickets', h(BusinessTicketHistory, { id: 'b1', onError: noop })],
  ];
  for (const [name, element] of regions) {
    const html = render(element);
    assert.match(html, new RegExp(`<section[^>]*aria-label="${name}"[^>]*aria-busy="true"`), name);
    assert.match(html, /data-slot="list-skeleton"[^>]*aria-hidden="true"|aria-hidden="true"[^>]*data-slot="list-skeleton"/, name);
    assert.doesNotMatch(html, /role="(alert|status)"/, name);
  }
});

test('the invoice list keeps its record button and table label contract', () => {
  const { h, render } = require('../test-render.cjs');
  const { BusinessBilling } = require('./business-billing.tsx');
  const html = render(h(BusinessBilling, { id: 'b1', manage: true, attempts: { current: new Map() }, onError() {}, onReadError() {}, onChanged() {} }));
  assert.match(html, /<button[^>]*type="button"[^>]*>Record invoice<\/button>/);
  const readonly = render(h(BusinessBilling, { id: 'b1', manage: false, attempts: { current: new Map() }, onError() {}, onReadError() {}, onChanged() {} }));
  assert.doesNotMatch(readonly, /Record invoice/);
});
