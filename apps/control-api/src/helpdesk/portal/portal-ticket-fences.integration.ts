import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '../../../node_modules/.prisma/control-client/index.js';
import { PortalAuth } from '../../portal/portal-auth.js';
import { openPortalDatabase } from '../../portal/portal-database.js';
import { portalDigest } from '../../portal/portal-identity-policy.js';

type Actor = { accountId: string; businessId: string; outletId: string; cookie: string };
type Urls = { fixture: string; portal: string };
type Tx = Prisma.TransactionClient;

const HOURLY_CAP = 10;
const REJECTION_CAP = 30;
const startupRejection = /^Error: Invalid Control portal database identity$/;
const code = (error: unknown) => (error as { meta?: { code?: string } }).meta?.code;

export async function portalTicketFenceCases(t: TestContext, db: PrismaClient, urls: Urls,
  root: string, origin: string, key: string) {
  const poolUrl = new URL(urls.fixture);
  poolUrl.searchParams.set('connection_limit', '40');
  const pool = new PrismaClient({ datasourceUrl: poolUrl.toString() });
  t.after(() => pool.$disconnect());

  const business = () => db.business.create({ data: { id: randomUUID(), legalName: 'Fence fixture', displayName: 'Fence fixture' } });
  const [home, foreign] = await Promise.all([business(), business()]);
  const foreignOutlet = await db.outlet.create({ data: { id: randomUUID(), businessId: foreign.id, displayName: 'Foreign', timeZone: 'UTC' } });
  async function actor(businessId: string): Promise<Actor> {
    const accountId = randomUUID(), token = randomBytes(32).toString('base64url');
    const outlet = await db.outlet.create({ data: { id: randomUUID(), businessId, displayName: 'Fence', timeZone: 'UTC' } });
    await db.$executeRaw`INSERT INTO control.portal_account(id,business_id,email,status,password_hash)
      VALUES (${accountId}::uuid,${businessId}::uuid,${accountId + '@example.test'},'active','fixture')`;
    await db.$executeRaw`INSERT INTO control.portal_session(digest,account_id,expires_at)
      VALUES (${portalDigest(key, 'session', token)},${accountId}::uuid,clock_timestamp()+interval '30 minutes')`;
    return { accountId, businessId, outletId: outlet.id, cookie: '__Host-control_portal=' + token };
  }
  const asPortal = <T>(who: Actor, work: (tx: Tx) => Promise<T>,
    isolationLevel: Prisma.TransactionIsolationLevel = Prisma.TransactionIsolationLevel.ReadCommitted) =>
    pool.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE control_portal_runtime`;
      await tx.$queryRaw`SELECT set_config('control.portal_business_id', ${who.businessId}, true),
        set_config('control.portal_account_id', ${who.accountId}, true)`;
      return work(tx);
    }, { isolationLevel, timeout: 30_000, maxWait: 30_000 });
  const openSql = (tx: Tx, requestKey: string, text = 'Fence body', outlet: string | null = null) =>
    tx.$queryRaw<{ id: string }[]>`SELECT control.portal_open_ticket(${requestKey}::uuid, ${outlet}::uuid, 'Fence subject', ${text}) AS id`;
  const ticketCount = async (who: Actor) => Number((await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM control.portal_ticket WHERE account_id=${who.accountId}::uuid`)[0].n);
  const post = (who: Actor, body: object) => fetch(new URL('portal/tickets', root), { method: 'POST',
    headers: { cookie: who.cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const draft = () => ({ subject: 'Fence subject', text: 'Fence body private text', requestKey: randomUUID() });
  const events = (who: Actor) => db.auditEvent.findMany({ where: { actorId: who.accountId }, orderBy: { sequence: 'asc' } });
  const rejections = async (who: Actor) => (await events(who)).filter((e) => e.action !== 'portal.ticket.open');

  /** Holds a transaction-scoped advisory lock in its own connection, so attempts can be queued behind it. */
  async function holdLock(lockName: string) {
    let release = () => undefined as void, pidReady: (pid: number) => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const pid = new Promise<number>((resolve) => { pidReady = resolve; });
    const held = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockName},0))`;
      pidReady((await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0].pid);
      await gate;
    }, { timeout: 60_000, maxWait: 30_000 });
    return { pid: await pid, release: () => { release(); return held; } };
  }
  const waiting = async (holder: number) => Number((await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM pg_stat_activity
    WHERE ${holder}::int = ANY(pg_blocking_pids(pid)) AND wait_event_type = 'Lock' AND wait_event = 'advisory'`)[0].n);
  /** Starts every attempt, proves all of them are queued behind the held lock, then releases the lock. */
  async function raceBehindLock<T>(lockName: string, attempts: (() => Promise<T>)[], beforeRelease?: () => Promise<void>) {
    const lock = await holdLock(lockName);
    const running = Promise.allSettled(attempts.map((attempt) => attempt()));
    const deadline = Date.now() + 20_000;
    let queued = 0;
    try {
      while ((queued = await waiting(lock.pid)) < attempts.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      assert.equal(queued, attempts.length, 'every attempt should be waiting on the held lock');
      await beforeRelease?.();
    } finally {
      await lock.release();
    }
    return running;
  }
  const accountLock = (kind: string, who: Actor) => 'control.portal.' + kind + ':' + who.accountId;

  await t.test('lets exactly ten of many concurrent distinct creates through while all are queued on the rate lock', async () => {
    const who = await actor(home.id), total = 24;
    const attempts = await raceBehindLock(accountLock('ticket-rate', who),
      Array.from({ length: total }, () => () => asPortal(who, (tx) => openSql(tx, randomUUID()))),
      async () => assert.equal(await ticketCount(who), 0, 'nothing is created while the attempts wait'));
    const failures = attempts.filter((a) => a.status === 'rejected');
    assert.equal(attempts.length - failures.length, HOURLY_CAP);
    assert.deepEqual(failures.map((f) => code(f.reason)), Array(total - HOURLY_CAP).fill('NV429'));
    assert.equal(await ticketCount(who), HOURLY_CAP);
    assert.equal((await events(who)).filter((e) => e.outcome === 'succeeded').length, HOURLY_CAP);
  });

  await t.test('admits only the remaining slot when queued creates race an almost-full account', async () => {
    const who = await actor(home.id);
    for (let i = 0; i < HOURLY_CAP - 1; i++) await asPortal(who, (tx) => openSql(tx, randomUUID()));
    const attempts = await raceBehindLock(accountLock('ticket-rate', who),
      Array.from({ length: 12 }, () => () => asPortal(who, (tx) => openSql(tx, randomUUID()))));
    assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
    assert.equal(await ticketCount(who), HOURLY_CAP);
  });

  await t.test('collapses queued concurrent retries of one request key into one ticket', async () => {
    const who = await actor(home.id), requestKey = randomUUID();
    const attempts = await raceBehindLock('control.portal.ticket:' + who.accountId + ':' + requestKey,
      Array.from({ length: 10 }, () => () => asPortal(who, (tx) => openSql(tx, requestKey))));
    const rows = attempts.map((a) => a.status === 'fulfilled' ? a.value[0].id : String(a.reason));
    assert.equal(new Set(rows).size, 1);
    assert.equal(await ticketCount(who), 1);
  });

  await t.test('enforces the cap across concurrent HTTP requests queued on the rate lock', async () => {
    const who = await actor(home.id), total = 14;
    const responses = await raceBehindLock(accountLock('ticket-rate', who),
      Array.from({ length: total }, () => () => post(who, draft())));
    const statuses = responses.map((r) => r.status === 'fulfilled' ? r.value.status : 0).sort();
    assert.deepEqual(statuses, [...Array<number>(HOURLY_CAP).fill(201), ...Array<number>(total - HOURLY_CAP).fill(429)]);
    assert.equal(await ticketCount(who), HOURLY_CAP);
  });

  await t.test('bounds concurrent rejection recording to thirty per account while all callers are queued', async () => {
    const who = await actor(home.id), total = 40;
    const attempts = await raceBehindLock(accountLock('ticket-rejection', who),
      Array.from({ length: total }, () => () => asPortal(who, (tx) =>
        tx.$queryRaw<{ sequence: bigint | null }[]>`SELECT control.portal_record_ticket_rejection(${randomUUID()}::uuid, 'denied') AS sequence`)),
      async () => assert.equal((await rejections(who)).length, 0));
    assert.equal(attempts.filter((a) => a.status === 'rejected').length, 0);
    assert.equal((await rejections(who)).length, REJECTION_CAP);
    assert.equal(attempts.filter((a) => a.status === 'fulfilled' && a.value[0].sequence === null).length, total - REJECTION_CAP);
  });

  await t.test('records one event when queued callers repeat the same rejected request key', async () => {
    const who = await actor(home.id), requestKey = randomUUID();
    await raceBehindLock(accountLock('ticket-rejection', who),
      Array.from({ length: 12 }, () => () => asPortal(who, (tx) =>
        tx.$queryRaw`SELECT control.portal_record_ticket_rejection(${requestKey}::uuid, 'conflict')`)));
    assert.equal((await rejections(who)).length, 1);
  });

  await t.test('refuses to record a rejection outside read committed', async () => {
    const who = await actor(home.id);
    for (const level of [Prisma.TransactionIsolationLevel.RepeatableRead, Prisma.TransactionIsolationLevel.Serializable]) {
      await assert.rejects(asPortal(who, (tx) =>
        tx.$queryRaw`SELECT control.portal_record_ticket_rejection(${randomUUID()}::uuid, 'denied')`, level),
      (error) => code(error) === 'NV500', level);
    }
    assert.equal((await rejections(who)).length, 0);
  });

  await t.test('grants the rejection recorder to an existing portal group when the migration runs', async () => {
    const url = new URL(urls.fixture);
    url.pathname = '/control_fence_premigrate';
    await db.$executeRawUnsafe('DROP DATABASE IF EXISTS control_fence_premigrate WITH (FORCE)');
    await db.$executeRawUnsafe('CREATE DATABASE control_fence_premigrate');
    const fresh = new PrismaClient({ datasourceUrl: url.toString() });
    try {
      execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
        env: { ...process.env, CONTROL_DATABASE_URL: url.toString() }, stdio: 'ignore', timeout: 120_000,
      });
      const [{ granted }] = await fresh.$queryRaw<{ granted: boolean }[]>`SELECT has_function_privilege('control_portal_runtime',
        'control.portal_record_ticket_rejection(uuid,text)', 'EXECUTE') AS granted`;
      assert.equal(granted, true);
    } finally {
      await fresh.$disconnect();
      await db.$executeRawUnsafe('DROP DATABASE IF EXISTS control_fence_premigrate WITH (FORCE)');
    }
  });

  await t.test('refuses to open tickets outside read committed, even single-threaded', async () => {
    const who = await actor(home.id);
    for (const level of [Prisma.TransactionIsolationLevel.RepeatableRead, Prisma.TransactionIsolationLevel.Serializable]) {
      await assert.rejects(asPortal(who, (tx) => openSql(tx, randomUUID()), level), (error) => code(error) === 'NV500');
    }
    assert.equal(await ticketCount(who), 0);
    assert.equal((await asPortal(who, (tx) => openSql(tx, randomUUID()))).length, 1);
  });

  await t.test('cannot exceed the cap through snapshot-pinned repeatable-read or serializable transactions', async () => {
    for (const level of [Prisma.TransactionIsolationLevel.RepeatableRead, Prisma.TransactionIsolationLevel.Serializable]) {
      const who = await actor(home.id), attempts = 14;
      let arrived = 0, release = () => undefined as void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const results = await Promise.allSettled(Array.from({ length: attempts }, () => asPortal(who, async (tx) => {
        await tx.$queryRaw`SELECT count(*) FROM control.portal_ticket_header`;
        if (++arrived === attempts) release();
        await gate;
        return openSql(tx, randomUUID());
      }, level)));
      assert.ok(await ticketCount(who) <= HOURLY_CAP, level + ' exceeded the hourly cap');
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 0, level);
    }
  });

  await t.test('pins portal sessions to read committed even when the login defaults to another level', async () => {
    const url = new URL(urls.portal);
    url.searchParams.set('options', '-c default_transaction_isolation=serializable');
    const auth = await PortalAuth.create({ url: url.toString(), key, origin });
    t.after(() => auth.onModuleDestroy());
    const who = await actor(home.id);
    const token = who.cookie.split('=')[1];
    const level = await auth.withSession(token, async (tx) =>
      (await tx.$queryRaw<{ transaction_isolation: string }[]>`SHOW transaction_isolation`)[0].transaction_isolation);
    assert.equal(level, 'read committed');
    const opened = await auth.withSession(token, async (tx) => (await openSql(tx, randomUUID()))[0].id);
    assert.match(opened, /^[0-9a-f-]{36}$/);
  });

  await t.test('rejects a portal login that can execute any function outside the pinned allowlist', async () => {
    const portalRoutines = ['portal_activate', 'portal_login_verifier', 'portal_open_session', 'portal_lock_session',
      'portal_logout', 'portal_business_snapshot', 'portal_owns_ticket', 'portal_open_ticket', 'portal_record_ticket_rejection'];
    const dangerous = await db.$queryRaw<{ signature: string }[]>`
      SELECT p.oid::regprocedure::text AS signature FROM pg_proc p
      WHERE p.pronamespace = 'control'::regnamespace AND p.prorettype <> 'trigger'::regtype
        AND p.proname <> ALL (${portalRoutines}::text[])`;
    assert.ok(dangerous.length >= 8, 'fixture should expose the sensitive routines');
    await openPortalDatabase(urls.portal).then((client) => client.$disconnect());
    for (const { signature } of dangerous) {
      await db.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION ${signature} TO cc325_portal_fixture`);
      try {
        await assert.rejects(openPortalDatabase(urls.portal), startupRejection, signature);
      } finally {
        await db.$executeRawUnsafe(`REVOKE EXECUTE ON FUNCTION ${signature} FROM cc325_portal_fixture`);
      }
    }
    await db.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION control.publish_portal_ticket_reply(uuid,uuid,uuid,text) TO PUBLIC');
    try {
      await assert.rejects(openPortalDatabase(urls.portal), startupRejection);
    } finally {
      await db.$executeRawUnsafe('REVOKE EXECUTE ON FUNCTION control.publish_portal_ticket_reply(uuid,uuid,uuid,text) FROM PUBLIC');
    }
    await openPortalDatabase(urls.portal).then((client) => client.$disconnect());
  });

  await t.test('rejects a portal login that cannot execute the rejection recorder', async () => {
    const recorder = 'control.portal_record_ticket_rejection(uuid,text)';
    await db.$executeRawUnsafe(`REVOKE EXECUTE ON FUNCTION ${recorder} FROM control_portal_runtime`);
    try {
      await assert.rejects(openPortalDatabase(urls.portal), /^Error: Control portal login cannot execute the ticket rejection recorder/);
    } finally {
      await db.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION ${recorder} TO control_portal_runtime`);
    }
    await openPortalDatabase(urls.portal).then((client) => client.$disconnect());
  });

  await t.test('rejects a portal login that can execute an overload of an allowed routine name', async () => {
    await db.$executeRawUnsafe('CREATE FUNCTION control.portal_open_ticket(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT $1 $$');
    await db.$executeRawUnsafe('REVOKE EXECUTE ON FUNCTION control.portal_open_ticket(uuid) FROM PUBLIC');
    await db.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION control.portal_open_ticket(uuid) TO control_portal_runtime');
    try {
      await assert.rejects(openPortalDatabase(urls.portal), startupRejection);
    } finally {
      await db.$executeRawUnsafe('DROP FUNCTION control.portal_open_ticket(uuid)');
    }
    await openPortalDatabase(urls.portal).then((client) => client.$disconnect());
  });

  await t.test('enforces an immutable portal ticket outlet in the database', async () => {
    const who = await actor(home.id);
    const sibling = await db.outlet.create({ data: { id: randomUUID(), businessId: home.id, displayName: 'Sibling', timeZone: 'UTC' } });
    const [{ id: scoped }] = await asPortal(who, (tx) => openSql(tx, randomUUID(), 'Scoped', who.outletId));
    const [{ id: unscoped }] = await asPortal(who, (tx) => openSql(tx, randomUUID()));
    const manual = await db.ticket.create({ data: { id: randomUUID(), subject: 'Staff ticket', businessId: home.id } });
    const asStaffRuntime = (work: (tx: Tx) => Promise<unknown>) => db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE control_runtime`;
      return work(tx);
    });
    const outletOf = async (ticketId: string) => (await db.ticket.findUniqueOrThrow({ where: { id: ticketId } })).outletId;
    const changes: [string, string | null][] = [[scoped, sibling.id], [scoped, null], [unscoped, sibling.id]];
    for (const [ticketId, outletId] of changes) {
      await assert.rejects(db.ticket.update({ where: { id: ticketId }, data: { outletId } }));
      await assert.rejects(asStaffRuntime((tx) => tx.$executeRaw`UPDATE control.ticket SET outlet_id=${outletId}::uuid WHERE id=${ticketId}::uuid`));
    }
    await assert.rejects(db.ticket.update({ where: { id: scoped }, data: { outletId: foreignOutlet.id } }));
    await assert.rejects(db.$executeRaw`UPDATE control.portal_ticket SET request_outlet_id=${sibling.id}::uuid WHERE ticket_id=${scoped}::uuid`);
    assert.equal(await outletOf(scoped), who.outletId);
    assert.equal(await outletOf(unscoped), null);
    await db.ticket.update({ where: { id: scoped }, data: { outletId: who.outletId, status: 'pending' } });
    await db.ticket.update({ where: { id: manual.id }, data: { outletId: sibling.id } });
    assert.equal(await outletOf(manual.id), sibling.id);
  });

  async function setAccess(businessId: string, status: 'active' | 'suspended', revision: number) {
    const staffId = randomUUID();
    await db.staff.create({ data: { id: staffId, email: staffId + '@example.test', grants: [], passwordHash: 'fixture' } });
    await db.$executeRaw`INSERT INTO control.hosted_access_event(business_id,request_key,actor_id,status,reason,revision)
      VALUES (${businessId}::uuid,${randomUUID()}::uuid,${staffId}::uuid,${status},'Fence transition',${revision})`;
  }
  function assertRedacted(rows: object[], who: Actor, forbidden: string[]) {
    const text = JSON.stringify(rows, (_k, v: unknown): unknown => typeof v === 'bigint' ? v.toString() : v);
    for (const secret of ['Fence subject', 'Fence body', 'private text', foreign.id, foreignOutlet.id, ...forbidden]) {
      assert.equal(text.includes(secret), false, 'audit leaked ' + secret);
    }
    for (const row of rows as { actorType: string; actorId: string; businessId: string | null; subjectId: string | null; changedFields: string[] }[]) {
      assert.equal(row.actorType, 'customer');
      assert.equal(row.actorId, who.accountId);
      assert.equal(row.businessId, who.businessId);
      assert.equal(row.subjectId, null);
      assert.deepEqual(row.changedFields, []);
    }
  }

  await t.test('persists a bounded redacted audit event when a conflicting retry rolls back', async () => {
    const who = await actor(home.id), first = draft();
    assert.equal((await post(who, first)).status, 201);
    const conflict = await post(who, { ...first, text: 'Changed private text' });
    assert.equal(conflict.status, 409);
    assert.equal(await conflict.text(), '');
    const [event, ...extra] = await rejections(who);
    assert.equal(extra.length, 0);
    assert.equal(event.action, 'portal.ticket.open.conflict');
    assert.equal(event.outcome, 'denied');
    assert.equal(event.requestId, first.requestKey);
    assertRedacted([event], who, ['Changed']);
    assert.equal((await post(who, { ...first, text: 'Changed private text' })).status, 409);
    assert.equal((await rejections(who)).length, 1, 'a repeated rejected request is recorded once');
    assert.equal(await ticketCount(who), 1);
  });

  await t.test('persists a bounded redacted audit event for a denied request without exposing tenancy', async () => {
    const tenant = await business(), who = await actor(tenant.id), body = draft();
    await setAccess(tenant.id, 'suspended', 1);
    try {
      const denied = await post(who, { ...body, outletId: who.outletId });
      assert.equal(denied.status, 403);
      assert.equal(await denied.text(), '');
    } finally {
      await setAccess(tenant.id, 'active', 2);
    }
    const [event, ...extra] = await rejections(who);
    assert.equal(extra.length, 0);
    assert.equal(event.action, 'portal.ticket.open.denied');
    assert.equal(event.outcome, 'denied');
    assert.equal(event.requestId, body.requestKey);
    assertRedacted([event], who, [who.outletId]);
    assert.equal(await ticketCount(who), 0);
  });

  await t.test('persists rate-limited rejections up to a per-account hourly bound', async () => {
    const who = await actor(home.id);
    for (let i = 0; i < HOURLY_CAP; i++) assert.equal((await post(who, draft())).status, 201);
    const limited = await post(who, draft());
    assert.equal(limited.status, 429);
    assert.equal(await limited.text(), '');
    const [event] = await rejections(who);
    assert.equal(event.action, 'portal.ticket.open.rate_limited');
    assertRedacted([event], who, []);
    for (let i = 0; i < REJECTION_CAP + 5; i++) assert.equal((await post(who, draft())).status, 429);
    assert.equal((await rejections(who)).length, REJECTION_CAP);
    assert.equal(await ticketCount(who), HOURLY_CAP);
  });

  await t.test('records nothing for unauthenticated, invalid or successful requests', async () => {
    const who = await actor(home.id);
    assert.equal((await post({ ...who, cookie: '' }, draft())).status, 401);
    assert.equal((await post(who, { ...draft(), text: '   ' })).status, 400);
    assert.equal((await post(who, { ...draft(), businessId: foreign.id })).status, 400);
    assert.equal((await post(who, draft())).status, 201);
    assert.deepEqual(await rejections(who), []);
  });

  await t.test('fails closed and logs a redacted cause when the rejection cannot be recorded', async () => {
    const who = await actor(home.id), first = draft();
    assert.equal((await post(who, first)).status, 201);
    const logged = t.mock.method(Logger.prototype, 'error', () => undefined);
    await db.$executeRaw`REVOKE EXECUTE ON FUNCTION control.portal_record_ticket_rejection(uuid,text) FROM control_portal_runtime`;
    try {
      assert.equal((await post(who, { ...first, text: 'Changed private text' })).status, 503);
    } finally {
      await db.$executeRaw`GRANT EXECUTE ON FUNCTION control.portal_record_ticket_rejection(uuid,text) TO control_portal_runtime`;
    }
    assert.deepEqual(await rejections(who), []);
    assert.equal(logged.mock.callCount(), 1);
    const line = logged.mock.calls[0].arguments.map(String).join(' ');
    assert.match(line, /portal ticket rejection/i);
    assert.match(line, /42501|permission denied/i);
    for (const secret of ['Changed', 'private text', first.requestKey, who.accountId, who.businessId]) {
      assert.equal(line.includes(secret), false, 'log leaked ' + secret);
    }
    logged.mock.restore();
  });

  await t.test('restricts the rejection recorder to the authenticated portal account and fixed outcomes', async () => {
    const who = await actor(home.id), other = await actor(foreign.id);
    const record = (as: Actor, outcome: string, requestKey = randomUUID()) =>
      asPortal(as, (tx) => tx.$queryRaw`SELECT control.portal_record_ticket_rejection(${requestKey}::uuid, ${outcome}) AS sequence`);
    await assert.rejects(record(who, 'succeeded'), (error) => code(error) === 'NV400');
    await assert.rejects(record(who, "conflict'; --"), (error) => code(error) === 'NV400');
    await assert.rejects(pool.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE control_portal_runtime`;
      await tx.$queryRaw`SELECT set_config('control.portal_business_id', ${foreign.id}, true),
        set_config('control.portal_account_id', ${who.accountId}, true)`;
      return tx.$queryRaw`SELECT control.portal_record_ticket_rejection(${randomUUID()}::uuid, 'denied')`;
    }), (error) => code(error) === 'NV403');
    await record(who, 'denied');
    assert.equal((await rejections(who)).length, 1);
    assert.equal((await rejections(other)).length, 0);
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE control_runtime`;
      await tx.$queryRaw`SELECT control.portal_record_ticket_rejection(${randomUUID()}::uuid, 'denied')`;
    }), (error) => code(error) === '42501');
  });
}
