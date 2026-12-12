/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test that loads .tsx through a require hook */
// Server-render the Team, Roles and Audit log tables and check the accessible
// contract the e2e suites rely on (region/table names, exact cell and button text).
const assert = require('node:assert/strict');
const test = require('node:test');
const { h, render } = require('../test-render.cjs');

const roles = [
  { id: 'r1', key: 'admin', name: 'Admin', description: 'Everything', grants: [], isSystem: true, _count: { members: 2 } },
  { id: 'r2', key: 'sales', name: 'Sales', description: 'Sell', grants: [], isSystem: false, _count: { members: 0 } },
  { id: 'r3', key: 'ops', name: 'Ops', description: 'Run', grants: [], isSystem: false, _count: { members: 3 } },
];
const noop = () => {};

test('RolesTable keeps the region name, the exact locked cell text and per-role action names', () => {
  const { RolesTable } = require('./team-tables.tsx');
  const html = render(h(RolesTable, { roles, manage: true, busy: false, roleAllowed: () => true, onEdit: noop, onDelete: noop }));
  assert.match(html, /role="region"[^>]*tabindex="0"[^>]*aria-label="Roles table"|aria-label="Roles table"[^>]*role="region"/);
  const cells = [...html.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
  assert.ok(cells.includes('Admin · Locked'), cells.join('|'));
  for (const label of ['Edit Sales', 'Delete Sales', 'Edit Ops', 'Delete Ops']) assert.match(html, new RegExp(`>${label}</button>`));
  assert.doesNotMatch(html, />Edit Admin</);
  for (const heading of ['Role', 'Description', 'Members', 'Actions']) assert.match(html, new RegExp(`<th[^>]*>${heading}</th>`));
});

test('RolesTable disables delete for a role that still has members', () => {
  const { RolesTable } = require('./team-tables.tsx');
  const html = render(h(RolesTable, { roles, manage: true, busy: false, roleAllowed: () => true, onEdit: noop, onDelete: noop }));
  assert.match(html, /<button[^>]*disabled=""[^>]*>Delete Ops<\/button>/);
  assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*>Delete Sales<\/button>/);
});

test('RolesTable hides actions without manage permission and disables them while busy', () => {
  const { RolesTable } = require('./team-tables.tsx');
  assert.doesNotMatch(render(h(RolesTable, { roles, manage: false, busy: false, roleAllowed: () => true, onEdit: noop, onDelete: noop })), />Edit Sales</);
  assert.match(render(h(RolesTable, { roles, manage: true, busy: true, roleAllowed: () => true, onEdit: noop, onDelete: noop })),
    /<button[^>]*disabled=""[^>]*>Edit Sales<\/button>/);
  assert.match(render(h(RolesTable, { roles, manage: true, busy: false, roleAllowed: () => false, onEdit: noop, onDelete: noop })),
    /<button[^>]*disabled=""[^>]*>Edit Sales<\/button>/);
});

const staff = [
  { id: 's1', name: 'Morgan Lee', email: 'morgan@example.test', enabled: true, twoFactorEnabled: true, lastSignInAt: null, roleId: 'r2', grants: [] },
  { id: 's2', name: null, email: 'off@example.test', enabled: false, twoFactorEnabled: false, lastSignInAt: null, roleId: null, grants: [] },
];

test('StaffTable shows people with exact status text and the per-person actions', () => {
  const { StaffTable } = require('./team-tables.tsx');
  const html = render(h(StaffTable, { staff, roles, manage: true, busy: false, personAllowed: () => true, onEdit: noop, onAction: noop }));
  assert.match(html, /aria-label="Team table"/);
  for (const text of ['Morgan Lee', 'morgan@example.test', 'Sales', 'Enrolled', 'Active', 'Not recorded', 'Not provided',
    'Unassigned', 'Not enrolled', 'Deactivated']) assert.match(html, new RegExp(`>${text}<`), text);
  for (const label of ['Edit access', 'Reset 2FA', 'Sign out everywhere', 'Deactivate', 'Reactivate']) {
    assert.match(html, new RegExp(`>${label}</button>`), label);
  }
  for (const heading of ['Name', 'Email', 'Role', '2FA', 'Last sign-in', 'Status', 'Actions']) assert.match(html, new RegExp(`<th[^>]*>${heading}</th>`));
});

test('StaffTable disables the whole action group for a person the viewer may not manage', () => {
  const { StaffTable } = require('./team-tables.tsx');
  const html = render(h(StaffTable, { staff, roles, manage: true, busy: false, personAllowed: (p) => p.id !== 's1', onEdit: noop, onAction: noop }));
  assert.equal((html.match(/<fieldset[^>]*disabled=""/g) ?? []).length, 1);
});

test('AuditTable keeps the table name, column headers and exact cell text', () => {
  const { AuditTable } = require('./audit-log.tsx');
  const events = [{ sequence: '2', occurredAtMs: '1700000000000', action: 'fixture.audit.2', outcome: 'succeeded',
    actorType: 'staff', actorId: 'abc', subjectType: 'role', subjectId: 'xyz' },
  { sequence: '1', occurredAtMs: '1700000001000', action: 'fixture.audit.1', outcome: 'denied',
    actorType: 'system', actorId: 'def', subjectType: 'session', subjectId: null }];
  const html = render(h(AuditTable, { items: events }));
  assert.match(html, /aria-label="Audit events table"/);
  assert.match(html, /<table[^>]*aria-label="Audit events"/);
  for (const heading of ['Time', 'Action', 'Result', 'Actor', 'Subject']) assert.match(html, new RegExp(`<th[^>]*scope="col"[^>]*>${heading}</th>`));
  assert.match(html, /<td[^>]*>fixture\.audit\.2<\/td>/);
  assert.match(html, /<code[^>]*>abc<\/code>/);
  assert.match(html, />succeeded</);
  assert.match(html, />denied</);
});

test('Team and Roles column headers declare scope="col"', () => {
  const { RolesTable, StaffTable } = require('./team-tables.tsx');
  const roleHtml = render(h(RolesTable, { roles, manage: true, busy: false, roleAllowed: () => true, onEdit: noop, onDelete: noop }));
  const staffHtml = render(h(StaffTable, { staff, roles, manage: true, busy: false, personAllowed: () => true, onEdit: noop, onAction: noop }));
  assert.equal((roleHtml.match(/<th[^>]*scope="col"/g) ?? []).length, 4);
  assert.equal((staffHtml.match(/<th[^>]*scope="col"/g) ?? []).length, 7);
});
