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
  const otherNetwork = doc.indexOf('**straight after the check**');
  assert.ok(gate > 0 && otherNetwork > gate, 'the from-another-network sign-in must follow the xff check and say straight after');
  const required = {
    'limiter body': /Only the app's own limiter answer counts: a 429 whose body is exactly `Too many attempts`/,
    'self-host warning': /\*\*Never set `RENDER` or `VERCEL` yourself on a self-hosted install\*\*/,
    '\\drg after first bootstrap': /After the first bootstrap, list the role grants as the Neon admin.{0,200}-c '\\drg'`/,
    'own network first': /first confirm that signing in from your own network now says `Too many attempts`/,
    'straight after': /sign in from another network \*\*straight after the check\*\*/,
    'bucket from first attempt': /expires 10 minutes after its \*\*first\*\* attempt/,
    'roles to inspect': /Inspect all nine bootstrap roles \(`control_owner`, `control_api`, `control_portal`, `control_operator`, `control_mail`, `control_runtime`, `control_portal_runtime`, `control_staff_operator`, `control_mail_worker`\) and the Neon owner role/,
    'neon internal roles': /only roles named `neon_\*` or `cloud_admin` that neither the bootstrap nor you created/,
    'no superuser': /-c '\\du'`: \*\*no\*\* role may show `Superuser`/,
  };
  for (const [name, pattern] of Object.entries(required)) assert.ok(pattern.test(doc), 'runbook is missing: ' + name);
});

test('the cloud runbook documents a no-Docker path for bootstrap (step 3) and provisioning (step 5)', () => {
  const doc = readFileSync('docs/CONTROL-DEPLOY.md', 'utf8');
  const runbook = doc.slice(doc.indexOf('### Runbook (owner actions, in this order)'), doc.indexOf('### Go-live checklist'));
  const step3 = runbook.slice(runbook.indexOf('3. **Bootstrap from your machine**'), runbook.indexOf('4. **Render.**'));
  const step5 = runbook.slice(runbook.indexOf('5. **Provision the first owner**'), runbook.indexOf('6. **Keep-alive.**'));
  const heading = '**Without Docker (any OS with Node 22+, pnpm 11, psql 16+).**';
  assert.ok(step3.includes('docker run --rm --env-file') && step3.includes(heading), 'step 3 keeps Docker and adds the Node path');
  assert.match(step3, /sh deploy\/control\/bootstrap-local\.sh ~\/secrets\/control-neon\.env --check\n/);
  assert.match(step3, /sh deploy\/control\/bootstrap-local\.sh ~\/secrets\/control-neon\.env\n/);
  assert.ok(step5.includes('nventra-control-api dist/operator/provision.js') && step5.includes(heading), 'step 5 keeps Docker and adds the Node path');
  assert.match(step5, /pnpm --filter \.\/apps\/control-api build/);
  assert.match(step5, /\| node --env-file="\$HOME\/secrets\/control-operator\.env" apps\/control-api\/dist\/operator\/provision\.js/);
  assert.doesNotMatch(runbook, /^\s*PG\w+=\S+\s+#/m, 'env file samples must not put a comment after a value');
});
