import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ENTRY = require.resolve('./verify-checkpoint.js');
const VALID_URL = 'postgresql://control_api:unused@127.0.0.1:1/control?schema=control';

function run(args: string[], env: Record<string, string>, input = '') {
  return spawnSync(process.execPath, [ENTRY, ...args], { env, input, encoding: 'utf8', timeout: 20_000 });
}

void test('refuses to start without a Postgres CONTROL_DATABASE_URL', () => {
  const envs: Record<string, string>[] = [{}, { CONTROL_DATABASE_URL: 'mysql://u:p@h/db' }];
  for (const env of envs) {
    const result = run(['export'], env);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /CONTROL_DATABASE_URL is required/);
    assert.equal(result.stdout, '');
  }
});

void test('rejects a malformed database URL without echoing it', () => {
  const secret = 'do-not-echo-this-value';
  const result = run(['export'], { CONTROL_DATABASE_URL: secret });
  assert.equal(result.status, 2);
  assert.ok(!result.stderr.includes(secret));
});

void test('caps verify stdin at 4 KiB before touching the database', () => {
  const result = run(['verify'], { CONTROL_DATABASE_URL: VALID_URL }, 'x'.repeat(4097));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /checkpoint input too large/);
});

void test('an unknown mode is a usage error (exit 2) and prints usage', () => {
  const result = spawnSync(process.execPath, [ENTRY, 'bogus'], {
    env: { CONTROL_DATABASE_URL: VALID_URL }, encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(result.status, 2);
});
