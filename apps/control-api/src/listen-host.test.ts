import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import test from 'node:test';

import { readControlHost } from './config.js';

void test('listens on all interfaces by default (compose) and on loopback only when asked', () => {
  assert.equal(readControlHost({}), '0.0.0.0');
  assert.equal(readControlHost({ CONTROL_API_HOST: '' }), '0.0.0.0');
  assert.equal(readControlHost({ CONTROL_API_HOST: '127.0.0.1' }), '127.0.0.1');
  assert.equal(readControlHost({ CONTROL_API_HOST: '::1' }), '::1');
  assert.equal(readControlHost({ CONTROL_API_HOST: '0.0.0.0' }), '0.0.0.0');
});

void test('refuses any other listen host without echoing it', () => {
  for (const value of ['localhost', '10.0.0.5', '::', ' 127.0.0.1', 'do-not-echo-host']) {
    assert.throws(() => readControlHost({ CONTROL_API_HOST: value }), (error: Error) =>
      error.message === 'Invalid Control API configuration: CONTROL_API_HOST');
  }
});

function externalIPv4(): string | undefined {
  return Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
}

async function reachable(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/api/control/v1/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

void test('the production entry point with CONTROL_API_HOST=127.0.0.1 is reachable on loopback only', async (t) => {
  const external = externalIPv4();
  if (!external) return t.skip('no non-loopback IPv4 interface on this machine');
  const port = 40000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [require.resolve('./main.js')], {
    env: { CONTROL_API_PORT: String(port), CONTROL_API_HOST: '127.0.0.1', PATH: process.env.PATH }, stdio: 'ignore',
  });
  t.after(() => child.kill('SIGKILL'));
  let up = false;
  for (let i = 0; i < 60 && !up; i += 1) {
    up = await reachable('127.0.0.1', port);
    if (!up) await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(up, true, 'API did not come up on loopback');
  assert.equal(await reachable(external, port), false, 'API must not answer on a non-loopback address');
});
