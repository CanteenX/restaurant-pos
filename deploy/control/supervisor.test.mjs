import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath } from 'node:url';

import { renderPlan, supervise } from './supervisor.mjs';

const SUPERVISOR = fileURLToPath(new URL('./supervisor.mjs', import.meta.url));
const node = process.execPath;
const test = (name, fn) => nodeTest(name, { timeout: 15_000 }, fn);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A child that records the signal it received in `dir/<name>` and exits. */
function trapChild(name, dir, { ignoreTerm = false } = {}) {
  const file = join(dir, name);
  const code = `
    const fs = require('node:fs');
    for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { fs.writeFileSync(${JSON.stringify(file)}, s); ${ignoreTerm ? '' : 'process.exit(0);'} });
    fs.writeFileSync(${JSON.stringify(file)}, 'started');
    setInterval(() => {}, 1000);`;
  return { name, command: node, args: ['-e', code], cwd: dir, env: {} };
}
const readyWhenStarted = (child, dir) => ({ ...child, ready: async () => existsSync(join(dir, child.name)) });
const exitingChild = (name, code, afterMs = 100) =>
  ({ name, command: node, args: ['-e', `setTimeout(() => process.exit(${code}), ${afterMs})`], cwd: tmpdir(), env: {} });

function run(plan, options = {}) {
  const logs = [];
  return new Promise((resolve) => {
    supervise({ children: plan, readyTimeoutMs: 3000, stopTimeoutMs: 1500, readyPollMs: 50, ...options,
      log: (line) => logs.push(line), exit: (code) => resolve({ code, logs }) });
  });
}

test('a child that exits (even with code 0) stops the others and exits non-zero', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sup-'));
  for (const code of [3, 0]) {
    const result = await run([readyWhenStarted(trapChild('api', dir), dir), exitingChild('web', code)]);
    assert.notEqual(result.code, 0);
    assert.equal(readFileSync(join(dir, 'api'), 'utf8'), 'SIGTERM');
    assert.ok(result.logs.some((line) => /web exited/.test(line)));
  }
});

test('a child that ignores SIGTERM is killed after the stop timeout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sup-'));
  const started = Date.now();
  const result = await run([readyWhenStarted(trapChild('api', dir, { ignoreTerm: true }), dir), exitingChild('web', 1)],
    { stopTimeoutMs: 300 });
  assert.equal(result.code, 1);
  assert.ok(Date.now() - started < 5000);
});

test('the next child starts only after the previous one is ready', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sup-'));
  let apiReady = false;
  setTimeout(() => { apiReady = true; }, 600);
  const api = { ...trapChild('api', dir), ready: async () => apiReady };
  const web = { ...exitingChild('web', 5, 50) };
  const started = Date.now();
  const result = await run([api, web]);
  assert.notEqual(result.code, 0);
  assert.ok(Date.now() - started >= 600, 'web started before the api was ready');
});

test('a child that never becomes ready fails the start and stops what is running', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sup-'));
  const result = await run([{ ...trapChild('api', dir), ready: async () => false }, exitingChild('web', 0)],
    { readyTimeoutMs: 400 });
  assert.equal(result.code, 1);
  assert.equal(readFileSync(join(dir, 'api'), 'utf8'), 'SIGTERM');
  assert.ok(result.logs.some((line) => /api not ready/.test(line)));
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`${signal} to the supervisor is forwarded to every child and exits cleanly`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sup-'));
    const plan = [trapChild('api', dir), trapChild('web', dir)];
    const runner = `import(${JSON.stringify(SUPERVISOR)}).then((m) => m.supervise({ children: ${JSON.stringify(plan)},
      readyTimeoutMs: 3000, stopTimeoutMs: 3000, readyPollMs: 50, log: () => {}, exit: (c) => process.exit(c) }));`;
    const sup = spawn(node, ['--input-type=module', '-e', runner], { stdio: 'ignore' });
    const exited = new Promise((resolve) => sup.on('exit', (code) => resolve(code)));
    for (let i = 0; i < 100 && !(existsSync(join(dir, 'api')) && existsSync(join(dir, 'web'))); i += 1) await sleep(50);
    assert.ok(existsSync(join(dir, 'web')), 'children did not start');
    sup.kill(signal);
    assert.equal(await exited, 0);
    assert.equal(readFileSync(join(dir, 'api'), 'utf8'), signal);
    assert.equal(readFileSync(join(dir, 'web'), 'utf8'), signal);
  });
}

test('the Render plan pins the API to loopback, the web to $PORT, and starts the API first', () => {
  const env = { PORT: '10000', CONTROL_PROXY_SECRET: 's'.repeat(44), CONTROL_API_HOST: '0.0.0.0', CONTROL_API_PORT: '9999' };
  const [api, web] = renderPlan(env, '/repo');
  assert.equal(api.name, 'api');
  assert.equal(api.cwd, '/repo/apps/control-api');
  assert.deepEqual(api.args, ['dist/main.js']);
  assert.equal(api.env.CONTROL_API_HOST, '127.0.0.1');
  assert.equal(api.env.CONTROL_API_PORT, '4002');
  assert.equal(typeof api.ready, 'function');
  assert.equal(web.name, 'web');
  assert.equal(web.cwd, '/repo/apps/control');
  assert.deepEqual(web.args, ['node_modules/next/dist/bin/next', 'start', '-H', '0.0.0.0', '-p', '10000']);
  assert.equal(web.env.CONTROL_API_UPSTREAM, 'http://127.0.0.1:4002');
  assert.equal(web.env.CONTROL_PROXY_SECRET, env.CONTROL_PROXY_SECRET, "both processes read the same secret");
  assert.equal(api.env.CONTROL_PROXY_SECRET, env.CONTROL_PROXY_SECRET);
});

test('the Render plan refuses a missing or malformed PORT without echoing it', () => {
  for (const PORT of [undefined, '', '0', '65536', '10000 ', 'do-not-echo-port']) {
    assert.throws(() => renderPlan({ PORT }, '/repo'), (error) => error.message === 'Invalid PORT' );
  }
});

test('supervisor logs never contain environment values', async () => {
  const secret = 'never-log-this-secret-value-0123456789';
  const child = { ...exitingChild('web', 2), env: { CONTROL_PROXY_SECRET: secret } };
  const result = await run([child]);
  assert.ok(result.logs.length > 0);
  assert.ok(result.logs.every((line) => !line.includes(secret)));
});

test('the web child gets an allowlisted env only: no database URLs or auth keys', () => {
  const env = { PORT: '10000', PATH: '/usr/bin', HOME: '/home/node', NODE_ENV: 'production', HOSTNAME: 'abc', TZ: 'UTC',
    NEXT_TELEMETRY_DISABLED: '1', RENDER: 'true', CONTROL_EDGE: 'render', CONTROL_PROXY_SECRET: 's'.repeat(44),
    CONTROL_DATABASE_URL: 'postgresql://control_api:pw@db/control', CONTROL_PORTAL_DATABASE_URL: 'postgresql://p:pw@db/c',
    CONTROL_AUTH_KEY: 'a'.repeat(64), CONTROL_PORTAL_AUTH_KEY: 'b'.repeat(64), CONTROL_PROXY_SECRET_PREVIOUS: 'p'.repeat(44),
    CONTROL_ORIGIN: 'https://x.onrender.com', CONTROL_REQUIRE_PROXY_SECRET: 'true', SOMETHING_ELSE: 'x' };
  const [api, web] = renderPlan(env, '/repo');
  assert.deepEqual(Object.keys(web.env).sort(), ['CONTROL_API_UPSTREAM', 'CONTROL_EDGE', 'CONTROL_PROXY_SECRET', 'HOME',
    'HOSTNAME', 'NEXT_TELEMETRY_DISABLED', 'NODE_ENV', 'PATH', 'PORT', 'RENDER', 'TZ']);
  for (const key of ['CONTROL_DATABASE_URL', 'CONTROL_PORTAL_DATABASE_URL', 'CONTROL_AUTH_KEY', 'CONTROL_PORTAL_AUTH_KEY']) {
    assert.equal(web.env[key], undefined, key);
    assert.equal(api.env[key], env[key], `the API still needs ${key}`);
  }
  assert.equal(web.env.CONTROL_API_UPSTREAM, 'http://127.0.0.1:4002');
  assert.equal(api.env.CONTROL_PROXY_SECRET_PREVIOUS, env.CONTROL_PROXY_SECRET_PREVIOUS);
  assert.equal(api.env.CONTROL_REQUIRE_PROXY_SECRET, 'true');
});

test('the web env omits allowlisted keys that are not set', () => {
  const [, web] = renderPlan({ PORT: '10000' }, '/repo');
  assert.deepEqual(Object.keys(web.env).sort(), ['CONTROL_API_UPSTREAM', 'PORT']);
});

test('a child that cannot be spawned stops the supervisor with exit 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sup-'));
  const missing = { name: 'web', command: join(dir, 'no-such-binary'), args: [], cwd: dir, env: {} };
  const started = Date.now();
  const api = readyWhenStarted(trapChild('api', dir), dir);
  const result = await run([api, missing]);
  assert.equal(result.code, 1);
  assert.ok(Date.now() - started < 5000);
  assert.ok(result.logs.some((line) => /web failed to start/.test(line)));
  assert.equal(readFileSync(join(dir, 'api'), 'utf8'), 'SIGTERM');
});
