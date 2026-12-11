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

/** The text between two markers; fails loudly when either is missing. */
function between(text, from, to) {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a + 1);
  assert.ok(a >= 0, 'runbook is missing: ' + from);
  assert.ok(b > a, 'runbook is missing: ' + to);
  return text.slice(a, b);
}

test('the cloud runbook documents a no-Docker path for bootstrap (step 3) and provisioning (step 5)', () => {
  const doc = readFileSync('docs/CONTROL-DEPLOY.md', 'utf8');
  const runbook = between(doc, '### Runbook (owner actions, in this order)', '### Go-live checklist');
  const step3 = between(runbook, '3. **Bootstrap from your machine**', '4. **Render.**');
  const step5 = between(runbook, '5. **Provision the first owner**', '6. **Keep-alive.**');
  const heading = '**Without Docker (any OS with Node 22+, pnpm 11, psql 16+).**';
  assert.ok(step3.includes('docker run --rm --env-file') && step3.includes(heading), 'step 3 keeps Docker and adds the Node path');
  assert.match(step3, /sh deploy\/control\/bootstrap-local\.sh ~\/secrets\/control-neon\.env --check\n/);
  assert.match(step3, /sh deploy\/control\/bootstrap-local\.sh ~\/secrets\/control-neon\.env\n/);
  assert.match(step3, /^\s*PGSSLMODE=verify-full\n\s*PGSSLROOTCERT=system\n/m, 'step 3 recommends verify-full with the system trust store');
  assert.match(step3, /empty\s+environment/, 'step 3 says psql and prisma start from an empty environment');
  assert.ok(step5.includes('nventra-control-api dist/operator/provision.js') && step5.includes(heading), 'step 5 keeps Docker and adds the Node path');
  assert.ok(step5.indexOf('**With Docker:**') < step5.indexOf(heading), 'step 5: the Docker block comes first, then the Node block');
  assert.match(step5, /pnpm --filter \.\/apps\/control-api build/);
  assert.match(step5, /\| env -u CONTROL_OPERATOR_DATABASE_URL node --env-file="\$HOME\/secrets\/control-operator\.env" apps\/control-api\/dist\/operator\/provision\.js/);
  assert.match(step5, /read -rs PW/, 'step 5 reads the password without echo or history');
  assert.match(step5, /"password":"%s","proof":"%s"}' "\$PW" "\$PROOF"/, 'the password is a printf argument, not part of the format');
  assert.doesNotMatch(step5, /"password":"<12\+ chars>"/, 'no password typed into the command line');
  assert.equal(step5.split('Exit code 0 and no output means success').length - 1, 1, 'one success line for both paths');
  assert.doesNotMatch(runbook, /^\s*PG\w+=\S+\s+#/m, 'env file samples must not put a comment after a value');
});
