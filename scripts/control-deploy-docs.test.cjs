const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');

const docs = ['docs/CONTROL-DEPLOY.md', 'docs/UPGRADING.md'];

test('runbooks never pass --no-build to docker compose run, which has no such flag', () => {
  for (const file of docs) {
    const lines = readFileSync(file, 'utf8').split('\n');
    const bad = lines.filter((line) => /docker compose\b.*\brun\b.*--no-build/.test(line));
    assert.deepEqual(bad, [], file + ' uses an option docker compose run rejects');
  }
});

test('the Control restore checks the old images exist before it drops anything', () => {
  const doc = readFileSync('docs/CONTROL-DEPLOY.md', 'utf8');
  const check = doc.indexOf('docker compose config --images');
  const drop = doc.indexOf('DROP SCHEMA control CASCADE');
  assert.ok(check > 0 && drop > 0 && check < drop, 'image check must come before DROP SCHEMA');
});

test('runbook commands never put a database password on a command line (argv)', () => {
  const doc = readFileSync('docs/CONTROL-DEPLOY.md', 'utf8');
  const commands = /\b(pg_dump|pg_restore|psql|docker run|docker compose)\b|^\s*-e\s/;
  const inlinePassword = /:\/\/[^\s/@:'"]+:[^\s@'"]+@/;
  const bad = doc.split('\n').filter((line) => commands.test(line) && inlinePassword.test(line));
  assert.deepEqual(bad, [], 'use an --env-file or ~/.pgpass instead of a password in argv');
});

test('the go-live checklist keeps the xff-check timing, the self-host RENDER/VERCEL warning and the role-grant checks', () => {
  const doc = readFileSync('docs/CONTROL-DEPLOY.md', 'utf8').replace(/\s+/g, ' ');
  const gate = doc.indexOf('node deploy/control/xff-check.mjs');
  const otherNetwork = doc.indexOf('**within 10 minutes of the check above**');
  assert.ok(gate > 0 && otherNetwork > gate, 'the from-another-network sign-in must follow the xff check and say within 10 minutes');
  const required = {
    'limiter body': /Only the app's own limiter answer counts: a 429 whose body is exactly `Too many attempts`/,
    'self-host warning': /\*\*Never set `RENDER` or `VERCEL` yourself on a self-hosted install\*\*/,
    '\\drg after first bootstrap': /After the first bootstrap, list the role grants as the Neon admin.{0,200}-c '\\drg'`/,
    'no superuser': /-c '\\du'`: \*\*no\*\* role may show `Superuser`/,
  };
  for (const [name, pattern] of Object.entries(required)) assert.ok(pattern.test(doc), 'runbook is missing: ' + name);
});
