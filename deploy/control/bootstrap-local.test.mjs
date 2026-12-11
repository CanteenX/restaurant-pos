// Tests for deploy/control/bootstrap-local.sh, the no-Docker Control bootstrap.
// Every value here is an obviously fake test value; no database is contacted
// except 127.0.0.1:1 (closed), which must fail before anything is changed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./bootstrap-local.sh', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const PRISMA_BIN = join(REPO, 'apps/control-api/node_modules/.bin/prisma');

const SECRETS = {
  CONTROL_ADMIN_PASSWORD: 'FakeAdminPw-not-real-7Q2',
  CONTROL_OWNER_PASSWORD: 'fa4e0001fa4e0001fa4e0001fa4e0001fa4e0001fa4e0001',
  CONTROL_RUNTIME_PASSWORD: 'fa4e0002fa4e0002fa4e0002fa4e0002fa4e0002fa4e0002',
  CONTROL_PORTAL_PASSWORD: 'fa4e0003fa4e0003fa4e0003fa4e0003fa4e0003fa4e0003',
  CONTROL_OPERATOR_PASSWORD: 'fa4e0004fa4e0004fa4e0004fa4e0004fa4e0004fa4e0004',
  CONTROL_MAIL_PASSWORD: 'fa4e0005fa4e0005fa4e0005fa4e0005fa4e0005fa4e0005',
};
const BASE = {
  PGHOST: 'ep-fake-direct.ap-southeast-1.aws.neon.tech',
  PGDATABASE: 'control',
  PGSSLMODE: 'require',
  CONTROL_ADMIN_USER: 'neondb_owner',
  ...SECRETS,
};

const work = mkdtempSync(join(tmpdir(), 'nventra-bootstrap-local-'));
let fileCount = 0;

/** Writes an env file (mode 600 unless told otherwise) and returns its path. */
function envFile(vars, { mode = 0o600, raw } = {}) {
  const file = join(work, `ctl-${fileCount++}.env`);
  const body = raw ?? Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  writeFileSync(file, body, { mode });
  chmodSync(file, mode);
  return file;
}

/** A shim directory with fake psql/node that answer --version and log every other call's argv. */
function shims({ psqlVersion = '16.4', nodeVersion, psqlMissing = false } = {}) {
  const dir = mkdtempSync(join(work, 'bin-'));
  const log = join(dir, 'calls.log');
  if (!psqlMissing) {
    writeFileSync(join(dir, 'psql'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "psql (PostgreSQL) ${psqlVersion}"; exit 0; fi
printf '%s\\n' "psql $*" >> '${log}'
cat > /dev/null
echo "psql: error: fake shim refuses to connect" >&2
exit 2
`, { mode: 0o755 });
  }
  if (nodeVersion) writeFileSync(join(dir, 'node'), `#!/bin/sh\necho ${nodeVersion}\n`, { mode: 0o755 });
  return { dir, log };
}

function run(args, { bin, env = {} } = {}) {
  const path = [bin?.dir, dirname(process.execPath), '/usr/bin', '/bin'].filter(Boolean).join(':');
  const result = spawnSync('sh', [SCRIPT, ...args], {
    cwd: work,
    encoding: 'utf8',
    timeout: 60_000,
    env: { PATH: path, HOME: work, ...env },
  });
  return { ...result, out: `${result.stdout}${result.stderr}` };
}

function assertNoSecrets(text, label) {
  for (const [name, value] of Object.entries(SECRETS)) {
    assert.ok(!text.includes(value), `${label} leaked ${name}`);
  }
}

test('refuses to run without an env file argument', () => {
  const r = run([], { bin: shims() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /usage: .*bootstrap-local\.sh .*<env-file>/i);
});

test('refuses a missing env file', () => {
  const r = run([join(work, 'nope.env'), '--check'], { bin: shims() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /env file not found/);
});

for (const mode of [0o640, 0o604, 0o660, 0o644]) {
  test(`refuses an env file readable by group or others (mode ${mode.toString(8)})`, () => {
    const r = run([envFile(BASE, { mode }), '--check'], { bin: shims() });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /chmod 600/);
    assertNoSecrets(r.out, 'mode refusal');
  });
}

for (const [label, extra] of [
  ['a -pooler host', { PGHOST: 'ep-fake-direct-pooler.ap-southeast-1.aws.neon.tech' }],
  ['a pgbouncer host', { PGHOST: 'pgbouncer.internal.example' }],
  ['pgbouncer in the prisma URL params', { CONTROL_PRISMA_URL_PARAMS: 'pgbouncer=true' }],
]) {
  test(`refuses ${label} for bootstrap`, () => {
    const bin = shims();
    const r = run([envFile({ ...BASE, ...extra }), '--check'], { bin });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /pooler/i);
    assert.match(r.out, /direct/i);
    assert.ok(!existsSync(bin.log), 'no database call before the pooler refusal');
    assertNoSecrets(r.out, 'pooler refusal');
  });
}

test('names a missing variable and never contacts the database', () => {
  const { CONTROL_MAIL_PASSWORD: _omit, ...partial } = BASE;
  const bin = shims();
  const r = run([envFile(partial), '--check'], { bin });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /CONTROL_MAIL_PASSWORD/);
  assert.ok(!existsSync(bin.log));
  assertNoSecrets(r.out, 'missing-variable error');
});

test('reads secrets only from the env file, never from the calling environment', () => {
  const { CONTROL_ADMIN_PASSWORD: _omit, ...partial } = BASE;
  const r = run([envFile(partial), '--check'], {
    bin: shims(),
    env: { CONTROL_ADMIN_PASSWORD: SECRETS.CONTROL_ADMIN_PASSWORD },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /CONTROL_ADMIN_PASSWORD/);
});

test('ignores PGHOSTADDR and PGSERVICE from the calling environment', () => {
  const bin = shims();
  const r = run([envFile(BASE), '--check'], { bin, env: { PGHOSTADDR: '10.9.9.9', PGSERVICE: 'other' } });
  assert.equal(r.status, 0, r.out);
});

test('rejects unknown keys and values with spaces, naming only the key', () => {
  const unknown = run([envFile({ ...BASE, SOMETHING_ELSE: 'x' }), '--check'], { bin: shims() });
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.out, /SOMETHING_ELSE/);

  const spaced = envFile(null, {
    raw: Object.entries(BASE).map(([k, v]) => `${k}=${v}`).join('\n').replace(
      SECRETS.CONTROL_ADMIN_PASSWORD, `${SECRETS.CONTROL_ADMIN_PASSWORD}   # trailing comment`) + '\n',
  });
  const r = run([spaced, '--check'], { bin: shims() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /CONTROL_ADMIN_PASSWORD/);
  assertNoSecrets(r.out, 'value-format error');
});

test('rejects a non-hex login password without printing it', () => {
  const r = run([envFile({ ...BASE, CONTROL_RUNTIME_PASSWORD: 'Not-Hex-fake' }), '--check'], { bin: shims() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /CONTROL_RUNTIME_PASSWORD must be lowercase hex/);
  assert.ok(!r.out.includes('Not-Hex-fake'));
});

test('refuses psql older than 16, a missing psql and node older than 22', () => {
  const oldPsql = run([envFile(BASE), '--check'], { bin: shims({ psqlVersion: '15.8' }) });
  assert.notEqual(oldPsql.status, 0);
  assert.match(oldPsql.out, /psql 16 or newer/);

  const noPsql = run([envFile(BASE), '--check'], { bin: shims({ psqlMissing: true }) });
  assert.notEqual(noPsql.status, 0);
  assert.match(noPsql.out, /psql 16 or newer/);

  const oldNode = run([envFile(BASE), '--check'], { bin: shims({ nodeVersion: '20.11.1' }) });
  assert.notEqual(oldNode.status, 0);
  assert.match(oldNode.out, /Node\.js 22 or newer/);
});

test('ignores comments, blank lines and CRLF line endings', () => {
  const raw = '# Control bootstrap\r\n\r\n' + Object.entries(BASE).map(([k, v]) => `${k}=${v}\r\n`).join('');
  const r = run([envFile(null, { raw }), '--check'], { bin: shims() });
  assert.equal(r.status, 0, r.out);
});

test('--check validates everything without contacting the database or printing a secret', (t) => {
  if (!existsSync(PRISMA_BIN)) t.skip('pnpm install has not run');
  const bin = shims();
  const r = run([envFile(BASE), '--check'], { bin });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /bootstrap: check passed/);
  assert.ok(!r.out.includes('bootstrap: done'));
  assert.ok(!existsSync(bin.log), 'psql must not be called in --check mode');
  assertNoSecrets(r.out, '--check output');
});

test('a failed run never puts a secret on psql argv or in the output', (t) => {
  if (!existsSync(PRISMA_BIN)) t.skip('pnpm install has not run');
  const bin = shims();
  const r = run([envFile(BASE)], { bin });
  assert.notEqual(r.status, 0);
  assert.ok(!r.out.includes('bootstrap: done'));
  const calls = readFileSync(bin.log, 'utf8');
  assert.match(calls, /^psql /m);
  assertNoSecrets(calls, 'psql argv');
  assertNoSecrets(r.out, 'failed-run output');
});

test('real psql against a closed port fails cleanly without leaking a secret', (t) => {
  const probe = spawnSync('psql', ['--version'], { encoding: 'utf8' });
  const major = Number(/PostgreSQL\)\s+(\d+)/.exec(probe.stdout ?? '')?.[1]);
  if (!(major >= 16) || !existsSync(PRISMA_BIN)) return t.skip('needs psql 16+ and pnpm install');
  const real = { dir: dirname(spawnSync('sh', ['-c', 'command -v psql'], { encoding: 'utf8' }).stdout.trim()) };
  const r = run([envFile({ ...BASE, PGHOST: '127.0.0.1', PGPORT: '1', PGSSLMODE: 'disable' })], { bin: real });
  assert.notEqual(r.status, 0);
  assert.ok(!r.out.includes('bootstrap: done'));
  assertNoSecrets(r.out, 'real psql output');
});
