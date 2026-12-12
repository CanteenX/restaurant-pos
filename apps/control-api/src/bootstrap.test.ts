import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { createControlApi } from './bootstrap.js';

void test('requires its own listen port before creating a server', async () => {
  await assert.rejects(
    createControlApi({ PORT: '4001' }),
    /^Error: Invalid Control API configuration: CONTROL_API_PORT$/,
  );
});

void test('rejects malformed ports without echoing their values', async () => {
  for (const value of ['do-not-echo-this-config-value', '', '0', '65536', '1e3', ' 4002 ']) {
    await assert.rejects(
      createControlApi({ CONTROL_API_PORT: value }),
      /^Error: Invalid Control API configuration: CONTROL_API_PORT$/,
    );
  }
});

void test('boots independently and reports health under the Control API prefix', async (t) => {
  const { app, port } = await createControlApi({ CONTROL_API_PORT: '4002' });
  t.after(() => app.close());

  assert.equal(port, 4002);
  await app.listen(0, '127.0.0.1');

  const address = await app.getUrl();
  const health = await fetch(new URL('/api/control/v1/health', address));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const posHealth = await fetch(new URL('/api/health', address));
  assert.equal(posHealth.status, 404);
});

void test('the production entry point exits with a redacted diagnostic', () => {
  const value = 'do-not-echo-this-config-value';
  const result = spawnSync(process.execPath, [require.resolve('./main.js')], {
    env: { CONTROL_API_PORT: value },
    encoding: 'utf8',
    timeout: 20_000,
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CONTROL_API_PORT/);
  assert.ok(!result.stderr.includes(value));
  assert.equal(result.stdout, '');
});

void test('partial staff configuration fails closed without echoing secret material', async () => {
  await assert.rejects(
    createControlApi({ CONTROL_API_PORT: '4002', CONTROL_AUTH_KEY: 'invalid-fixture-input' }),
    /^Error: Invalid Control staff authentication configuration$/,
  );
});

void test('refuses a weak CONTROL_PROXY_SECRET at startup without echoing it', async () => {
  for (const value of ['do-not-echo-short-proxy-secret', 'has space '.repeat(4)]) {
    await assert.rejects(createControlApi({ CONTROL_API_PORT: '4002', CONTROL_PROXY_SECRET: value }), (error: Error) =>
      /^Invalid CONTROL_PROXY_SECRET/.test(error.message) && !error.message.includes(value));
  }
});

void test('redacts malformed JSON on a mistyped API route before routing', async (t) => {
  const origin = 'https://control.example.test';
  const { app } = await createControlApi({ CONTROL_API_PORT: '4002',
    CONTROL_DATABASE_URL: 'postgresql://localhost:1/unused', CONTROL_AUTH_KEY: 'a5'.repeat(32), CONTROL_ORIGIN: origin });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const marker = 'synthetic-marker';
  const res = await fetch(new URL('/api/control/v1/staf/session/challenge', await app.getUrl()), {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: marker,
  });
  assert.equal(res.status, 400);
  assert.equal((await res.text()).includes(marker), false);
});

const GATE_SECRET = 'e5'.repeat(32);
const gatedEnv = { CONTROL_API_PORT: '4002', CONTROL_REQUIRE_PROXY_SECRET: 'true', CONTROL_PROXY_SECRET: GATE_SECRET,
  CONTROL_DATABASE_URL: 'postgresql://localhost:1/unused', CONTROL_AUTH_KEY: 'a5'.repeat(32),
  CONTROL_ORIGIN: 'https://control.example.test' };

void test('with the lockdown on, requests without the proxy secret are refused before routing', async (t) => {
  const { app } = await createControlApi(gatedEnv);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  for (const [method, path] of [['GET', '/api/control/v1/staff/session'], ['POST', '/api/control/v1/staff/session/challenge'],
    ['GET', '/api/control/v1/portal/session'], ['GET', '/api/health'], ['GET', '/api/control/v1/health/'],
    ['GET', '/api/control/v1/HEALTH'], ['GET', '/api/control/v1/health?x=1'], ['GET', '/api/control/v1%2Fhealth']]) {
    for (const secret of [undefined, 'f6'.repeat(32)]) {
      const res = await fetch(new URL(path, base), { method, headers: secret ? { 'x-control-proxy-secret': secret } : {},
        ...(method === 'POST' ? { body: '{"email":"synthetic"}' } : {}) });
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.equal(await res.text(), '{"statusCode":404,"message":"Not Found"}');
    }
  }
  const health = await fetch(new URL('/api/control/v1/health', base));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
});

void test('with the lockdown on, the right proxy secret reaches the staff routes', async (t) => {
  const { app } = await createControlApi(gatedEnv);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const res = await fetch(new URL('/api/control/v1/staff/session', await app.getUrl()),
    { headers: { 'x-control-proxy-secret': GATE_SECRET } });
  assert.notEqual(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

void test('with the lockdown off (default), requests without a secret are routed as before', async (t) => {
  const { app } = await createControlApi({ ...gatedEnv, CONTROL_REQUIRE_PROXY_SECRET: undefined });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const res = await fetch(new URL('/api/control/v1/staff/session', await app.getUrl()));
  assert.notEqual(res.status, 404);
});

void test('the lockdown refuses to start with a bad flag or without a valid secret', async () => {
  for (const env of [{ CONTROL_REQUIRE_PROXY_SECRET: 'yes' }, { CONTROL_REQUIRE_PROXY_SECRET: 'true' },
    { CONTROL_REQUIRE_PROXY_SECRET: 'true', CONTROL_PROXY_SECRET: 'do-not-echo-short' }]) {
    await assert.rejects(createControlApi({ CONTROL_API_PORT: '4002', ...env }), (error: Error) =>
      /CONTROL_(REQUIRE_)?PROXY_SECRET/.test(error.message) && !error.message.includes('do-not-echo-short'));
  }
});
