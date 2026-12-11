const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const read = (file) => readFileSync(`apps/control/${file}`, 'utf8');
const team = read('app/team-tables.tsx');
const editor = read('app/team-editor.tsx');
const dataTable = read('components/data-table.tsx');

test('team and role tables expose a focusable labelled scroll region and a visible cue', () => {
  assert.match(team, /import \{[^}]*\bTableRegion\b[^}]*\} from '@\/components\/data-table'/);
  assert.match(team, /<TableRegion label="Roles table"/);
  assert.match(team, /<TableRegion label="Team table"/);
  assert.match(dataTable, /className=\{cn\("table-scroll[^"]*"[^)]*\)\}\s+role="region" tabIndex=\{0\}\s+aria-label=\{label\}/);
  assert.match(dataTable, /Scroll horizontally to see all columns/);
  assert.match(dataTable, /focus-visible:outline-2[^"]*focus-visible:outline-ring/);
  assert.match(dataTable, /max-\[600px\]:block/);
});

test('role key HTML pattern supports hyphens under the Unicode sets flag', () => {
  const pattern = editor.match(/pattern="([^"]+)"/)[1];
  const regex = new RegExp(`^(?:${pattern})$`, 'v');
  assert.equal(regex.test('sales-team'), true);
  assert.equal(regex.test('Sales!'), false);
});

test('other scrollable tables expose keyboard-focusable labelled regions', () => {
  for (const file of ['audit-log.tsx', 'business-billing.tsx', 'outlet-plans.tsx', 'portal/sections.tsx']) {
    const source = read(`app/${file}`);
    if (source.includes('<TableRegion')) assert.match(source, /import \{[^}]*\bTableRegion\b[^}]*\} from '@\/components\/data-table'/, file + ' imports TableRegion');
    assert.match(source, /<TableRegion label="[^"]+"|className="table-scroll"[^>]*role="region"[^>]*tabIndex=\{0\}[^>]*aria-label="[^"]+"/, file);
  }
});
