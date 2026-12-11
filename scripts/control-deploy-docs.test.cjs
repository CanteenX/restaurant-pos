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
