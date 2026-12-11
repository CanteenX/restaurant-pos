const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

test('rejects non-fixture input before initializing the database client', () => {
  const intercept = `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function (id, ...args) {
      if (id.includes('control-client')) throw new Error('Started loading the database client');
      return load.call(this, id, ...args);
    };
    process.argv.splice(1, 0, 'e2e/control/seed.cjs');
    require('./e2e/control/seed.cjs');
  `;
  const loopback = 'postgresql://fixture:fixture@127.0.0.1:49199/fixture';
  const cases = [
    [loopback, []],
    ['postgresql://fixture:fixture@postgres.example.test:49199/fixture', ['49199']],
    [loopback, ['49200']],
    [loopback.replace('49199', '54321'), ['54321', 'extra']],
    [loopback.replace('49199', '5432'), ['5432']],
    [loopback.replace('fixture:fixture', 'fixture:fake'), ['49199']],
    [loopback.replace('/fixture', '/owner'), ['49199']],
    [loopback + '?options=-c%20role%3Dcontrol_runtime', ['49199']],
    [loopback + '#extra', ['49199']],
  ];
  for (const [url, args] of cases) {
    const result = spawnSync(process.execPath, ['-e', intercept, '--', ...args], {
      encoding: 'utf8', timeout: 5_000, env: { ...process.env, CONTROL_DATABASE_URL: url },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Control browser fixture seed failed.\n');
  }
});
test('each browser spec signs in with its own staff fixture so TOTP codes are never replayed across specs', () => {
  const { readdirSync, readFileSync } = require('node:fs');
  const dir = __dirname + '/control/';
  const owners = new Map();
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.spec.ts'))) {
    const source = readFileSync(dir + file, 'utf8');
    if (!source.includes('Verification code')) continue;
    for (const email of new Set(source.match(/[\w.-]+-staff@example\.test/g) ?? [])) {
      owners.set(email, [...(owners.get(email) ?? []), file]);
    }
  }
  const shared = [...owners].filter(([, files]) => files.some((file) => file.startsWith('portal-support-ui')) && files.length > 1);
  assert.deepEqual(shared, []);
});

test('the portal UI spec waits only for a section its least-privilege staff user can see', () => {
  const { readFileSync } = require('node:fs');
  const grants = [];
  const db = { staff: { createMany: async ({ data }) => grants.push(...data) }, business: { create: async ({ data }) => data },
    outlet: { create: async () => ({}) }, $executeRaw: async () => 0 };
  process.env.CONTROL_AUTH_KEY ??= 'k'.repeat(32);
  return require('./control/portal-support-fixture.cjs')(db, 'hash').then(() => {
    const user = grants.find((row) => row.email === 'portal-ui-staff@example.test');
    assert.equal(user.grants.includes('cc.ticket.read'), false, 'least privilege: no ticket grants');
    const spec = readFileSync(__dirname + '/control/portal-support-ui.spec.ts', 'utf8');
    assert.doesNotMatch(spec, /name: 'Helpdesk'/, 'Helpdesk needs cc.ticket.read, which this user lacks');
    assert.match(spec, /name: 'Client operations'/);
  });
});
