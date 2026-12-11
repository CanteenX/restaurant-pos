import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import test from 'node:test';

import { createProxyGate, readRequireProxySecret } from './proxy-gate.js';

const SECRET = 'c3'.repeat(32);
const ON = { CONTROL_REQUIRE_PROXY_SECRET: 'true', CONTROL_PROXY_SECRET: SECRET };

type Outcome = { passed: boolean; status?: number; body?: string; headers: Record<string, string> };
function run(env: NodeJS.ProcessEnv, method: string, url: string, headers: Record<string, string> = {}): Outcome {
  const gate = createProxyGate(env);
  const outcome: Outcome = { passed: false, headers: {} };
  if (!gate) return { ...outcome, passed: true };
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string) { outcome.headers[name.toLowerCase()] = value; },
    end(body?: string) { outcome.status = res.statusCode; outcome.body = body ?? ''; },
  };
  gate({ method, url, headers } as unknown as IncomingMessage, res as unknown as ServerResponse, () => { outcome.passed = true; });
  return outcome;
}

void test('the lockdown flag is off by default and parsed strictly', () => {
  assert.equal(readRequireProxySecret({}), false);
  assert.equal(readRequireProxySecret({ CONTROL_REQUIRE_PROXY_SECRET: '' }), false);
  assert.equal(readRequireProxySecret({ CONTROL_REQUIRE_PROXY_SECRET: 'false' }), false);
  assert.equal(readRequireProxySecret({ CONTROL_REQUIRE_PROXY_SECRET: '0' }), false);
  assert.equal(readRequireProxySecret({ CONTROL_REQUIRE_PROXY_SECRET: 'true' }), true);
  assert.equal(readRequireProxySecret({ CONTROL_REQUIRE_PROXY_SECRET: '1' }), true);
  for (const bad of ['TRUE', 'yes', 'on', ' true', 'true ', '2', 'constructor', '__proto__', 'do-not-echo-flag-value']) {
    assert.throws(() => readRequireProxySecret({ CONTROL_REQUIRE_PROXY_SECRET: bad }), (error: Error) =>
      /^Invalid CONTROL_REQUIRE_PROXY_SECRET/.test(error.message) && !error.message.includes(bad));
  }
});

void test('with the flag off nothing is gated, secret or not', () => {
  assert.equal(createProxyGate({}), undefined);
  assert.equal(createProxyGate({ CONTROL_PROXY_SECRET: SECRET }), undefined);
  assert.equal(createProxyGate({ CONTROL_PROXY_SECRET: SECRET, CONTROL_REQUIRE_PROXY_SECRET: '0' }), undefined);
});

void test('turning the flag on without a valid secret refuses to start without echoing it', () => {
  assert.throws(() => createProxyGate({ CONTROL_REQUIRE_PROXY_SECRET: 'true' }), /CONTROL_PROXY_SECRET/);
  const short = 'do-not-echo-short';
  assert.throws(() => createProxyGate({ CONTROL_REQUIRE_PROXY_SECRET: '1', CONTROL_PROXY_SECRET: short }),
    (error: Error) => /CONTROL_PROXY_SECRET/.test(error.message) && !error.message.includes(short));
});

void test('with the flag on a missing or wrong secret is rejected with a generic 404', () => {
  for (const headers of [<Record<string, string>>{}, { 'x-control-proxy-secret': '' }, { 'x-control-proxy-secret': 'd4'.repeat(32) },
    { 'x-control-proxy-secret': SECRET.slice(0, 63) }, { 'x-control-proxy-secret': SECRET + 'x' }]) {
    const out = run(ON, 'GET', '/api/control/v1/staff/session', { ...headers, 'x-probe': 'echo-me' });
    assert.equal(out.passed, false);
    assert.equal(out.status, 404);
    assert.equal(out.body, '{"statusCode":404,"message":"Not Found"}');
    assert.ok(!/secret|proxy|echo-me|staff/i.test(out.body ?? ''));
    assert.equal(out.headers['cache-control'], 'no-store');
  }
});

void test('with the flag on the right secret passes for staff, portal and non-prefixed paths', () => {
  for (const url of ['/api/control/v1/staff/session', '/api/control/v1/portal/session', '/', '/other']) {
    assert.equal(run(ON, 'POST', url, { 'x-control-proxy-secret': SECRET }).passed, true);
    assert.equal(run(ON, 'POST', url).passed, false);
  }
});

void test('only GET on the exact liveness path is exempt', () => {
  assert.equal(run(ON, 'GET', '/api/control/v1/health').passed, true);
  const notExempt: [string, string][] = [
    ['GET', '/api/control/v1/health/'], ['GET', '/api/control/v1/HEALTH'], ['GET', '/API/control/v1/health'],
    ['GET', '/api/control/v1/health?x=1'], ['GET', '/api/control/v1/health?'], ['GET', '/api/control/v1/health#x'],
    ['GET', '/api/control/v1%2Fhealth'], ['GET', '/api%2Fcontrol%2Fv1%2Fhealth'], ['GET', '/api/control/v1/%68ealth'],
    ['GET', '/api/control/v1/health/../staff/session'], ['GET', '/api/control/v1/staff/../health'],
    ['GET', '//api/control/v1/health'], ['GET', '/api/control/v1/healthz'], ['GET', '/api/control/v1/health;x'],
    ['GET', 'http://evil.example/api/control/v1/health'], ['HEAD', '/api/control/v1/health'],
    ['POST', '/api/control/v1/health'], ['OPTIONS', '/api/control/v1/health'],
  ];
  for (const [method, url] of notExempt) {
    assert.equal(run(ON, method, url).passed, false, `${method} ${url} must not be exempt`);
  }
});

void test('with the flag on, the previous secret is accepted during a rotation window', () => {
  const rotating = { ...ON, CONTROL_PROXY_SECRET: 'f6'.repeat(32), CONTROL_PROXY_SECRET_PREVIOUS: SECRET };
  assert.equal(run(rotating, 'GET', '/api/control/v1/staff/session', { 'x-control-proxy-secret': SECRET }).passed, true);
  assert.equal(run(rotating, 'GET', '/api/control/v1/staff/session', { 'x-control-proxy-secret': 'f6'.repeat(32) }).passed, true);
  assert.equal(run(rotating, 'GET', '/api/control/v1/staff/session', { 'x-control-proxy-secret': 'a7'.repeat(32) }).passed, false);
});
