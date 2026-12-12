// Tests for deploy/control/bootstrap-local.sh, the no-Docker Control bootstrap.
// Every value here is an obviously fake test value; no database is contacted
// except 127.0.0.1:1 (closed), which must fail before anything is changed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./bootstrap-local.sh', import.meta.url));
const BOOTSTRAP = fileURLToPath(new URL('./bootstrap.sh', import.meta.url));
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

// The scripts run with PATH set to ONE directory holding symlinks to the few
// system tools they use plus the fakes, so a runner's real /usr/bin/psql (Ubuntu
// ships one) can never stand in for a "missing" or old psql.
const SYSTEM_TOOLS = ['sh', 'env', 'dirname', 'ls', 'cut', 'tr', 'sed', 'uname', 'cat'];
const toolPath = (name) => spawnSync('/bin/sh', ['-c', `command -v ${name}`],
  { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).stdout.trim();
const SYSTEM_TOOL_PATHS = Object.fromEntries(SYSTEM_TOOLS.map((name) => [name, toolPath(name)]));

/**
 * A hermetic PATH directory: system tools, the real node (or a fake answering
 * --version), and a fake psql that answers --version and logs every other
 * call's argv and environment (or a symlink to a real psql, or no psql).
 */
function shims({ psqlVersion = '16.4', nodeVersion, psqlMissing = false, psqlSucceeds = false, realPsql } = {}) {
  const dir = mkdtempSync(join(work, 'bin-'));
  for (const [name, target] of Object.entries(SYSTEM_TOOL_PATHS)) symlinkSync(target, join(dir, name));
  if (nodeVersion) writeFileSync(join(dir, 'node'), `#!/bin/sh\necho ${nodeVersion}\n`, { mode: 0o755 });
  else symlinkSync(process.execPath, join(dir, 'node'));
  const log = join(dir, 'calls.log');
  const envLog = join(dir, 'env.log');
  if (realPsql) symlinkSync(realPsql, join(dir, 'psql'));
  else if (!psqlMissing) {
    writeFileSync(join(dir, 'psql'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "psql (PostgreSQL) ${psqlVersion}"; exit 0; fi
printf '%s\\n' "psql $*" >> '${log}'
env >> '${envLog}'
cat > /dev/null
${psqlSucceeds ? 'exit 0' : 'echo "psql: error: fake shim refuses to connect" >&2; exit 2'}
`, { mode: 0o755 });
  }
  return { dir, log, envLog };
}

function run(args, { bin, env = {} } = {}) {
  const result = spawnSync(SYSTEM_TOOL_PATHS.sh, [SCRIPT, ...args], {
    cwd: work,
    encoding: 'utf8',
    timeout: 60_000,
    env: { HOME: work, ...env, PATH: (bin ?? shims()).dir },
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

  const noPsqlBin = shims({ psqlMissing: true });
  const visible = spawnSync(SYSTEM_TOOL_PATHS.sh, ['-c', 'command -v psql'], { env: { PATH: noPsqlBin.dir } });
  assert.notEqual(visible.status, 0, 'the test PATH must not expose a system psql');
  const noPsql = run([envFile(BASE), '--check'], { bin: noPsqlBin, env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' } });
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
  const realPath = spawnSync('/bin/sh', ['-c', 'command -v psql'], { encoding: 'utf8' }).stdout.trim();
  const real = shims({ realPsql: realPath });
  const r = run([envFile({ ...BASE, PGHOST: '127.0.0.1', PGPORT: '1', PGSSLMODE: 'disable' })], { bin: real });
  assert.notEqual(r.status, 0);
  assert.ok(!r.out.includes('bootstrap: done'));
  assertNoSecrets(r.out, 'real psql output');
});

// ---- #449 review: TLS policy and connection-field validation (M1) ----

for (const [label, extra, pattern] of [
  ['a missing PGSSLMODE', { PGSSLMODE: undefined }, /PGSSLMODE/],
  ['PGSSLMODE=disable on a remote host', { PGSSLMODE: 'disable' }, /PGSSLMODE/],
  ['PGSSLMODE=prefer', { PGSSLMODE: 'prefer' }, /PGSSLMODE/],
  ['PGSSLMODE=allow', { PGSSLMODE: 'allow' }, /PGSSLMODE/],
  ['sslmode in the prisma URL params', { CONTROL_PRISMA_URL_PARAMS: 'sslmode=disable' }, /CONTROL_PRISMA_URL_PARAMS/],
  ['sslaccept in the prisma URL params', { CONTROL_PRISMA_URL_PARAMS: 'connect_timeout=30&sslaccept=accept_invalid_certs' }, /CONTROL_PRISMA_URL_PARAMS/],
  ['sslcert in the prisma URL params', { CONTROL_PRISMA_URL_PARAMS: 'sslcert=/tmp/x.crt' }, /CONTROL_PRISMA_URL_PARAMS/],
  ['a PGHOST that smuggles URL syntax', { PGHOST: 'ep-x.neon.tech/x?sslmode=disable#' }, /PGHOST/],
  ['a PGHOST with a user part', { PGHOST: 'evil@ep-x.neon.tech' }, /PGHOST/],
  ['a non-numeric PGPORT', { PGPORT: '5432/x' }, /PGPORT/],
  ['a PGDATABASE outside the identifier charset', { PGDATABASE: 'control?sslmode=disable' }, /PGDATABASE/],
  ['a relative PGSSLROOTCERT', { PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'root.crt' }, /PGSSLROOTCERT/],
]) {
  test(`refuses ${label} before contacting the database`, () => {
    const vars = { ...BASE, ...extra };
    for (const k of Object.keys(vars)) if (vars[k] === undefined) delete vars[k];
    const bin = shims();
    const r = run([envFile(vars), '--check'], { bin });
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, pattern);
    assert.ok(!existsSync(bin.log), 'no database call');
    assertNoSecrets(r.out, label);
  });
}

for (const [label, extra] of [
  ['verify-full with the system trust store', { PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' }],
  ['verify-ca', { PGSSLMODE: 'verify-ca' }],
  ['disable on 127.0.0.1 (local rehearsal)', { PGHOST: '127.0.0.1', PGSSLMODE: 'disable' }],
  ['disable on localhost', { PGHOST: 'localhost', PGSSLMODE: 'disable' }],
  ['disable on ::1', { PGHOST: '::1', PGSSLMODE: 'disable' }],
]) {
  test(`accepts ${label}`, (t) => {
    if (!existsSync(PRISMA_BIN)) return t.skip('pnpm install has not run');
    const r = run([envFile({ ...BASE, ...extra }), '--check'], { bin: shims() });
    assert.equal(r.status, 0, r.out);
  });
}

// ---- env file hygiene (L1, L2, L3) ----

test('an invalid key line is reported by line number only, never echoed (L1)', () => {
  const url = `postgresql://neondb_owner:${SECRETS.CONTROL_ADMIN_PASSWORD}@ep-x.neon.tech/control?sslmode=require`;
  const raw = Object.entries(BASE).map(([k, v]) => `${k}=${v}`).join('\n') + `\n${url}\n`;
  const r = run([envFile(null, { raw }), '--check'], { bin: shims() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /line 11: invalid key/);
  assert.ok(!r.out.includes('neondb_owner:'), 'the line must not be echoed');
  assertNoSecrets(r.out, 'invalid-key error');
});

test('a duplicate key is refused (L2)', () => {
  const raw = Object.entries(BASE).map(([k, v]) => `${k}=${v}`).join('\n') + '\nPGHOST=other-direct.example\n';
  const r = run([envFile(null, { raw }), '--check'], { bin: shims() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /PGHOST is set more than once/);
});

test('an env file with an ACL entry is refused (L3, macOS)', (t) => {
  if (platform() !== 'darwin') return t.skip('chmod +a is macOS only');
  const file = envFile(BASE);
  const acl = spawnSync('chmod', ['+a', 'everyone allow read', file]);
  if (acl.status !== 0) return t.skip('cannot set an ACL here');
  const r = run([file, '--check'], { bin: shims() });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /ACL/);
});

// ---- the hand-off runs with an allow-listed environment only (M2) ----

const HOSTILE_ENV = {
  PGSSLROOTCERT: '/tmp/hostile-root.crt', PGCHANNELBINDING: 'disable', PGREQUIREAUTH: 'password',
  PGGSSENCMODE: 'disable', PGSYSCONFDIR: '/tmp/hostile', PGSERVICE: 'hostile', PGSERVICEFILE: '/tmp/hostile.conf',
  PGHOSTADDR: '10.9.9.9', PGSSLCERT: '/tmp/c', PGSSLKEY: '/tmp/k', PGSSLNEGOTIATION: 'direct',
  PGTARGETSESSIONATTRS: 'any', PGOPTIONS: '-c x=y', NODE_OPTIONS: '--require /tmp/hostile.js',
  DEBUG: '*', RUST_LOG: 'trace', PRISMA_SCHEMA_ENGINE_BINARY: '/tmp/hostile-engine',
  PRISMA_QUERY_ENGINE_LIBRARY: '/tmp/hostile.node', CONTROL_DATABASE_URL: 'postgresql://hostile',
  CONTROL_OPERATOR_DIR: '/tmp/hostile-ops', CONTROL_BOOTSTRAP_CHECK_ONLY: '1', SHELLOPTS: 'xtrace',
  ENV: '/tmp/hostile-env.sh', BASH_ENV: '/tmp/hostile-bashenv.sh',
};
const EXPECTED_CHILD_KEYS = new Set([
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'PWD', 'OLDPWD', 'SHLVL', '_',
  'PGHOST', 'PGPORT', 'PGDATABASE', 'PGSSLMODE', 'PGSSLROOTCERT', 'PGUSER', 'PGPASSWORD',
  'CONTROL_ADMIN_USER', 'CONTROL_ADMIN_PASSWORD', 'CONTROL_OWNER_PASSWORD', 'CONTROL_RUNTIME_PASSWORD',
  'CONTROL_PORTAL_PASSWORD', 'CONTROL_OPERATOR_PASSWORD', 'CONTROL_MAIL_PASSWORD', 'CONTROL_PRISMA_URL_PARAMS',
  'CONTROL_OPERATOR_DIR', 'CHECKPOINT_DISABLE',
]);

test('a full run hands psql only allow-listed variables, none from the calling environment', (t) => {
  if (!existsSync(PRISMA_BIN)) return t.skip('pnpm install has not run');
  const bin = shims();
  const r = run([envFile(BASE)], { bin, env: HOSTILE_ENV });
  assert.notEqual(r.status, 0);
  const childEnv = readFileSync(bin.envLog, 'utf8');
  const keys = childEnv.split('\n').filter((l) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(l)).map((l) => l.split('=')[0]);
  for (const key of keys) assert.ok(EXPECTED_CHILD_KEYS.has(key), `unexpected variable reached psql: ${key}`);
  for (const key of Object.keys(HOSTILE_ENV)) {
    if (key === 'CONTROL_OPERATOR_DIR') continue;
    assert.ok(!keys.includes(key), `${key} from the caller reached psql`);
  }
  assert.ok(!childEnv.includes('/tmp/hostile'), 'a caller value reached psql');
  assert.match(childEnv, /^PGSSLMODE=require$/m);
});

// ---- bootstrap.sh itself (shared with the migrate image) ----

/** Runs bootstrap.sh directly in a fake API dir whose prisma shim records the URL it was given. */
function runBootstrap(vars, args = []) {
  const dir = mkdtempSync(join(work, 'api-'));
  const ops = join(dir, 'operator');
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  mkdirSync(ops);
  for (const f of ['install.sql', 'mail-worker-grants.sql', 'portal-runtime-grants.sql']) writeFileSync(join(ops, f), '');
  const urlLog = join(dir, 'prisma-url.log');
  writeFileSync(join(dir, 'node_modules/.bin/prisma'),
    `#!/bin/sh\nprintf '%s\\n' "$CONTROL_DATABASE_URL" > '${urlLog}'\n`, { mode: 0o755 });
  const bin = shims({ psqlSucceeds: true });
  const r = spawnSync(SYSTEM_TOOL_PATHS.sh, [BOOTSTRAP, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 30_000,
    env: { PATH: bin.dir, CONTROL_OPERATOR_DIR: ops, ...vars },
  });
  return { ...r, out: `${r.stdout}${r.stderr}`, bin, url: existsSync(urlLog) ? readFileSync(urlLog, 'utf8').trim() : null };
}

test('bootstrap.sh ignores CONTROL_BOOTSTRAP_CHECK_ONLY from the environment; only --check stops it (L4)', () => {
  const viaEnv = runBootstrap({ ...BASE, CONTROL_BOOTSTRAP_CHECK_ONLY: '1' });
  assert.equal(viaEnv.status, 0, viaEnv.out);
  assert.match(viaEnv.out, /bootstrap: done/);
  assert.ok(existsSync(viaEnv.bin.log), 'the env switch must not skip the work');

  const viaArg = runBootstrap(BASE, ['--check']);
  assert.equal(viaArg.status, 0, viaArg.out);
  assert.match(viaArg.out, /bootstrap: check passed/);
  assert.ok(!existsSync(viaArg.bin.log));
});

test('bootstrap.sh maps libpq sslmode onto prisma TLS settings that really verify', () => {
  const pg = (extra) => new URL(runBootstrap({ ...BASE, ...extra }).url);
  const req = pg({});
  assert.equal(req.searchParams.get('sslmode'), 'require');
  assert.equal(req.searchParams.get('sslaccept'), null);
  assert.equal(req.searchParams.get('schema'), 'control');

  const full = pg({ PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' });
  assert.equal(full.searchParams.get('sslmode'), 'require');
  assert.equal(full.searchParams.get('sslaccept'), 'strict');
  assert.equal(full.searchParams.get('sslcert'), null);

  const ca = pg({ PGSSLMODE: 'verify-ca', PGSSLROOTCERT: '/etc/ssl/neon root.crt' });
  assert.equal(ca.searchParams.get('sslaccept'), 'strict');
  assert.equal(ca.searchParams.get('sslcert'), '/etc/ssl/neon root.crt');

  const local = pg({ PGHOST: '::1', PGPORT: '55432', PGSSLMODE: 'disable', CONTROL_PRISMA_URL_PARAMS: 'connect_timeout=30' });
  assert.equal(local.hostname, '[::1]');
  assert.equal(local.port, '55432');
  assert.equal(local.searchParams.get('sslmode'), 'disable');
  assert.equal(local.searchParams.get('connect_timeout'), '30');
  assert.equal(local.username, 'control_owner');
  assert.equal(decodeURIComponent(local.password), SECRETS.CONTROL_OWNER_PASSWORD);
});

test('bootstrap.sh refuses URL syntax in PGHOST, PGPORT or PGDATABASE and duplicate prisma params', () => {
  for (const extra of [
    { PGHOST: 'ep-x.neon.tech/x?sslmode=disable#' }, { PGPORT: '5432x' }, { PGDATABASE: 'control#' },
    { CONTROL_PRISMA_URL_PARAMS: 'schema=public' }, { CONTROL_PRISMA_URL_PARAMS: 'sslmode=disable' },
  ]) {
    const r = runBootstrap({ ...BASE, ...extra });
    assert.notEqual(r.status, 0, JSON.stringify(extra));
    assert.ok(!existsSync(r.bin.log), `no database call for ${JSON.stringify(extra)}`);
    assertNoSecrets(r.out, JSON.stringify(extra));
  }
});
