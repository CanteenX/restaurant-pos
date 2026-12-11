import assert from 'node:assert/strict';
import test from 'node:test';

import type { AuditEvent } from '../../node_modules/.prisma/control-client/index.js';
import { hashEvent, verifyAuditCheckpoint } from './audit.js';
import { runCheckpointCli } from './checkpoint-cli.js';

const GENESIS = '0'.repeat(64);
const UUID = '11111111-1111-4111-8111-111111111111';

function chain(length: number): AuditEvent[] {
  const events: AuditEvent[] = [];
  let previousHash = GENESIS;
  for (let i = 1; i <= length; i += 1) {
    const draft = {
      sequence: BigInt(i), occurredAtMs: BigInt(1_700_000_000_000 + i), actorType: 'staff', actorId: UUID, businessId: null,
      action: 'staff.sign_in', subjectType: 'staff', subjectId: null, requestId: UUID, outcome: 'succeeded',
      changedFields: [], previousHash, eventHash: '',
    } as unknown as AuditEvent;
    const event = { ...draft, eventHash: hashEvent(draft) };
    events.push(event);
    previousHash = event.eventHash;
  }
  return events;
}

function reader(events: AuditEvent[]) {
  return {
    auditEvent: {
      findFirst: () => Promise.resolve(events[events.length - 1] ?? null),
      findMany: (args: { where: { sequence: { gt: bigint; lte: bigint } }; take: number }) =>
        Promise.resolve(events.filter((e) => e.sequence > args.where.sequence.gt && e.sequence <= args.where.sequence.lte).slice(0, args.take)),
    },
  } as never;
}

void test('accepts an intact chain at its tip checkpoint', async () => {
  const events = chain(5);
  const tip = events[4];
  assert.equal(await verifyAuditCheckpoint(reader(events), { sequence: '5', hash: tip.eventHash }), true);
});

void test('rejects a rewritten event even when the stored hash columns are left alone', async () => {
  const events = chain(5);
  const tip = events[4];
  const tampered = events.map((e) => (e.sequence === 2n ? ({ ...e, action: 'staff.deleted' }) : e));
  assert.equal(await verifyAuditCheckpoint(reader(tampered), { sequence: '5', hash: tip.eventHash }), false);
});

void test('rejects a truncated chain and a wrong tip hash', async () => {
  const events = chain(5);
  assert.equal(await verifyAuditCheckpoint(reader(events.slice(0, 3)), { sequence: '5', hash: events[4].eventHash }), false);
  assert.equal(await verifyAuditCheckpoint(reader(events), { sequence: '5', hash: 'a'.repeat(64) }), false);
});

void test('CLI exports the tip and maps verify results to exit codes', async () => {
  const events = chain(3);
  const db = reader(events);
  const exported = await runCheckpointCli('export', '', db);
  assert.equal(exported.code, 0);
  assert.deepEqual(JSON.parse(exported.out), { sequence: '3', hash: events[2].eventHash });
  assert.equal((await runCheckpointCli('verify', exported.out, db)).code, 0);
  const tampered = reader(events.map((e) => (e.sequence === 1n ? ({ ...e, outcome: 'failed' }) : e)));
  assert.equal((await runCheckpointCli('verify', exported.out, tampered)).code, 1);
  assert.equal((await runCheckpointCli('verify', 'not json', db)).code, 2);
  assert.equal((await runCheckpointCli(undefined, '', db)).code, 2);
});
