import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { LIMITER_MESSAGE, checkEdgePair, checkXff, runChecks } from './xff-check.mjs';

const SCRIPT = fileURLToPath(new URL('./xff-check.mjs', import.meta.url));
const STAFF = '/api/control/v1/staff/session/challenge';
const PORTAL = '/api/control/v1/portal/session';
const PER_ADDRESS = 24;
const PER_IDENTITY = 8;
const AUTH_LIMIT_SOURCE = new URL('../../apps/control-api/src/auth-limit.ts', import.meta.url);

/**
 * A mock Control API with the real limiter order: per address (24), then per
 * identity (8), then 401. `keyOn` decides what "address" means:
 *   'peer'  - the socket (Render appends/overwrites XFF: safe)
 *   'xff'   - the right-most X-Forwarded-For hop as the client sent it (spoofable)
 *   'tcip'  - True-Client-IP as the client sent it (spoofable: an edge that
 *             stopped overwriting it, which the gate must catch)
 *   'pair'  - True-Client-IP when CF-Connecting-IP agrees, as the web does
 *             (spoofable if the edge lets a forged pair through)
 * `cfRefuse` answers any request carrying CF-Connecting-IP like Cloudflare does
 * (403, body "error code: 1000"); `refuseBody` overrides that body.
 */
async function mockApi(t, { keyOn, status, limitedBody = 'Too many attempts', limitedType = 'text/plain; charset=utf-8', location,
  cfRefuse = false, refuseBody = 'error code: 1000' }) {
  const seen = { bodies: [], origins: [], counts: new Map() };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.bodies.push(body);
      seen.origins.push(req.headers.origin);
      seen.pairs = [...(seen.pairs ?? []), [req.headers['true-client-ip'], req.headers['cf-connecting-ip']]];
      if (cfRefuse && req.headers['cf-connecting-ip']) {
        res.statusCode = 403; res.setHeader('content-type', 'text/plain; charset=UTF-8'); res.end(refuseBody); return;
      }
      if (status) { res.statusCode = status; if (location) res.setHeader('location', location); res.end(); return; }
      if (req.method !== 'POST' || ![STAFF, PORTAL].includes(req.url)) { res.statusCode = 404; res.end(); return; }
      const { email } = JSON.parse(body);
      const keys = {
        peer: () => req.socket.remoteAddress,
        xff: () => req.headers['x-forwarded-for'].split(',').at(-1).trim(),
        tcip: () => req.headers['true-client-ip'],
        pair: () => (req.headers['true-client-ip'] === req.headers['cf-connecting-ip'] ? req.headers['true-client-ip'] : undefined)
          ?? req.socket.remoteAddress,
      };
      const address = keys[keyOn]();
      const bump = (key) => { const n = (seen.counts.get(key) ?? 0) + 1; seen.counts.set(key, n); return n; };
      const limited = () => { res.statusCode = 429; if (limitedType) res.setHeader('content-type', limitedType); res.end(limitedBody); };
      if (bump(req.url + ':peer:' + address) > PER_ADDRESS) { limited(); return; }
      if (bump(req.url + ':id:' + email) > PER_IDENTITY) { limited(); return; }
      res.statusCode = 401;
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, seen };
}

for (const kind of ['staff', 'portal']) {
  test(`${kind}: detects a safe edge (the shared address bucket trips at attempt 25)`, async (t) => {
    const { base } = await mockApi(t, { keyOn: 'peer' });
    const lines = [];
    const result = await checkXff({ baseUrl: base, kind, log: (l) => lines.push(l) });
    assert.equal(result.verdict, 'safe');
    assert.deepEqual(result.statuses, [...Array(24).fill(401), 429]);
  });

  test(`${kind}: detects a spoofable edge (forged hops dodge the address limit)`, async (t) => {
    const { base } = await mockApi(t, { keyOn: 'xff' });
    const result = await checkXff({ baseUrl: base, kind, log: () => {} });
    assert.equal(result.verdict, 'spoofable');
    assert.deepEqual(result.statuses, Array(25).fill(401));
  });
}

test('a forged True-Client-IP that the edge passes through is caught as spoofable', async (t) => {
  const { base, seen } = await mockApi(t, { keyOn: 'tcip' });
  const result = await checkXff({ baseUrl: base, kind: 'staff', log: () => {} });
  assert.equal(result.verdict, 'spoofable');
  assert.equal(new Set([...seen.counts.keys()].filter((k) => k.includes(':peer:'))).size, 25);
});

test('cf-pair: a Cloudflare 403 for a forged CF-Connecting-IP is safe, after one request', async (t) => {
  const { base, seen } = await mockApi(t, { keyOn: 'pair', cfRefuse: true });
  const lines = [];
  const result = await checkEdgePair({ baseUrl: base, log: (l) => lines.push(l) });
  assert.equal(result.verdict, 'safe');
  assert.deepEqual(result.statuses, [403]);
  assert.equal(seen.bodies.length, 1);
  assert.match(lines.at(-1), /^cf-pair verdict: safe/);
});

test('cf-pair: an edge that lets a forged pair through is spoofable', async (t) => {
  const { base } = await mockApi(t, { keyOn: 'pair' });
  const result = await checkEdgePair({ baseUrl: base, log: () => {} });
  assert.equal(result.verdict, 'spoofable');
  assert.deepEqual(result.statuses, Array(25).fill(401));
});

test('cf-pair: the app limiter 429 (forged pair ignored) is safe', async (t) => {
  const { base } = await mockApi(t, { keyOn: 'peer' });
  const result = await checkEdgePair({ baseUrl: base, log: () => {} });
  assert.equal(result.verdict, 'safe');
  assert.deepEqual(result.statuses, [...Array(24).fill(401), 429]);
});

test('cf-pair: a 403 that is not Cloudflare\'s, or any other status, is inconclusive', async (t) => {
  for (const options of [{ cfRefuse: true, refuseBody: 'Forbidden' }, { status: 403 }, { status: 404 }, { status: 500 },
    { keyOn: 'peer', limitedBody: 'Too Many Requests' }]) {
    const { base } = await mockApi(t, options);
    const result = await checkEdgePair({ baseUrl: base, log: () => {} });
    assert.equal(result.verdict, 'inconclusive', JSON.stringify(options));
  }
});

test('cf-pair forges True-Client-IP and CF-Connecting-IP identically, a new documentation address each attempt', async (t) => {
  const { base, seen } = await mockApi(t, { keyOn: 'pair' });
  await checkEdgePair({ baseUrl: base, log: () => {} });
  assert.equal(seen.pairs.length, 25);
  assert.ok(seen.pairs.every(([tcip, cf]) => tcip === cf && /^192\.0\.2\.[0-9]+$/.test(tcip)));
  assert.equal(new Set(seen.pairs.map(([tcip]) => tcip)).size, 25);
});

test('runChecks runs the cf-pair pass by default name and logs only statuses and verdicts', async (t) => {
  const { base } = await mockApi(t, { keyOn: 'pair', cfRefuse: true });
  const lines = [];
  assert.equal(await runChecks({ baseUrl: base, kinds: ['cf-pair'], log: (l) => lines.push(l) }), 0);
  for (const line of lines) assert.match(line, /^cf-pair (attempt [0-9]+: [0-9]{3}|verdict: (safe|spoofable|inconclusive)[^@]*)$/);
});

test('the CLI runs staff, portal and cf-pair by default', async (t) => {
  const { out, code } = await cli([(await mockApi(t, { keyOn: 'peer' })).base]);
  assert.equal(code, 0);
  for (const kind of ['staff', 'portal', 'cf-pair']) assert.match(out, new RegExp(`^${kind} verdict: safe`, 'm'));
});

test('every attempt uses a different .test email and a different forged X-Forwarded-For, with the site Origin', async (t) => {
  const { base, seen } = await mockApi(t, { keyOn: 'xff' });
  await checkXff({ baseUrl: base, kind: 'staff', log: () => {} });
  const emails = seen.bodies.map((b) => JSON.parse(b).email);
  assert.equal(new Set(emails).size, 25);
  assert.ok(emails.every((e) => /^[a-z0-9-]+@[a-z0-9-]+\.test$/.test(e)));
  assert.deepEqual(Object.keys(JSON.parse(seen.bodies[0])).sort(), ['email', 'password']);
  assert.equal(new Set([...seen.counts.keys()].filter((k) => k.includes(':peer:'))).size, 25);
  assert.ok(seen.origins.every((o) => o === base));
});

test('anything but 401/429 is inconclusive, and it stops at the first unexpected status', async (t) => {
  for (const status of [404, 403, 500]) {
    const { base, seen } = await mockApi(t, { status });
    const result = await checkXff({ baseUrl: base, kind: 'portal', log: () => {} });
    assert.equal(result.verdict, 'inconclusive');
    assert.equal(seen.bodies.length, 1);
  }
});

test('output carries only status codes and verdicts, never emails or passwords', async (t) => {
  const { base, seen } = await mockApi(t, { keyOn: 'peer' });
  const lines = [];
  await runChecks({ baseUrl: base, kinds: ['staff', 'portal'], log: (l) => lines.push(l) });
  const secrets = seen.bodies.flatMap((b) => Object.values(JSON.parse(b)));
  assert.ok(lines.length > 0);
  for (const line of lines) {
    assert.ok(secrets.every((v) => !line.includes(v)), line);
    assert.match(line, /^(staff|portal) (attempt [0-9]+: [0-9]{3}|verdict: (safe|spoofable|inconclusive)[^@]*)$/);
  }
});

test('the limiter message matches the one control-api sends with its sign-in 429', () => {
  assert.equal(LIMITER_MESSAGE, 'Too many attempts');
  assert.match(readFileSync(AUTH_LIMIT_SOURCE, 'utf8'), new RegExp(`AUTH_LIMIT_MESSAGE = '${LIMITER_MESSAGE}'`));
});

test('a 429 without the app limiter message (an edge or proxy 429) is inconclusive, never safe', async (t) => {
  for (const limitedBody of ['', 'Too Many Requests', '<html><body>Too many attempts</body></html>', '{"message":"rate limited"}']) {
    const { base } = await mockApi(t, { keyOn: 'peer', limitedBody });
    const lines = [];
    const result = await checkXff({ baseUrl: base, kind: 'staff', log: (l) => lines.push(l) });
    assert.equal(result.verdict, 'inconclusive', JSON.stringify(limitedBody));
    assert.deepEqual(result.statuses, [...Array(24).fill(401), 429]);
    assert.match(lines.at(-1), /^staff verdict: inconclusive \(429 without the app limiter message/);
  }
});

test('the CLI exits 2 when the only 429 seen is not from the app limiter', async (t) => {
  assert.equal((await cli([(await mockApi(t, { keyOn: 'peer', limitedBody: 'Too Many Requests' })).base])).code, 2);
});

test('a 429 with the right body but a non-text/plain content type is inconclusive', async (t) => {
  for (const limitedType of ['application/json', 'text/html; charset=utf-8', '']) {
    const { base } = await mockApi(t, { keyOn: 'peer', limitedType });
    const result = await checkXff({ baseUrl: base, kind: 'staff', log: () => {} });
    assert.equal(result.verdict, 'inconclusive', JSON.stringify(limitedType));
  }
});

test('redirects are never followed: any 3xx is inconclusive after one request', async (t) => {
  for (const status of [301, 302, 307, 308]) {
    const { base, seen } = await mockApi(t, { status, location: '/elsewhere' });
    const result = await checkXff({ baseUrl: base, kind: 'staff', log: () => {} });
    assert.equal(result.verdict, 'inconclusive', String(status));
    assert.deepEqual(result.statuses, [status]);
    assert.equal(seen.bodies.length, 1);
  }
});

test('requests are sent with redirect: manual', async () => {
  const inits = [];
  const fetchImpl = async (_url, init) => { inits.push(init); return new Response('', { status: 404 }); };
  await checkXff({ baseUrl: 'https://x.example', kind: 'staff', log: () => {}, fetchImpl });
  assert.equal(inits[0].redirect, 'manual');
});

function cli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => resolve({ code, out }));
  });
}

test('the CLI exits 0 when both sign-ins are safe, 1 when spoofable, 2 when inconclusive', async (t) => {
  assert.equal((await cli([(await mockApi(t, { keyOn: 'peer' })).base])).code, 0);
  assert.equal((await cli([(await mockApi(t, { keyOn: 'xff' })).base])).code, 1);
  assert.equal((await cli([(await mockApi(t, { status: 404 })).base])).code, 2);
});

test('the CLI refuses a missing or unsafe base URL without sending anything', async () => {
  for (const args of [[], ['ftp://x.example'], ['http://control.example.com'], ['https://x.example/path'], ['not a url']]) {
    const { code, out } = await cli(args);
    assert.equal(code, 2, args.join(' '));
    assert.match(out, /usage|base URL/i);
  }
});
