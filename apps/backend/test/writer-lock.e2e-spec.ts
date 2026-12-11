import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import {
  LockConnection,
  WriterLock,
  WriterLockMisconfiguredError,
  WriterLockUnavailableError,
} from '../src/system/writer-lock/writer-lock';
import { createPgLockConnection } from '../src/system/writer-lock/writer-lock.bootstrap';

/**
 * Real PostgreSQL proof of the single-writer guard (#391). Uses a random key
 * so it never contends with a real backend (or another suite) on the same
 * database; the production key is only taken by main.ts.
 */
const url = process.env.DATABASE_URL ?? '';
const key = BigInt(`0x${randomBytes(7).toString('hex')}`) + 2n ** 40n;
const quiet = { log: () => {}, warn: () => {}, error: () => {} };

function guard(onLost: (reason: string) => void = () => {}, timeoutMs = 0) {
  return new WriterLock({
    key,
    timeoutMs,
    heartbeatMs: 60_000,
    idleSessionTimeoutMs: 30_000,
    createConnection: () => createPgLockConnection(url),
    onLost,
    logger: quiet,
  });
}

async function holderPid(): Promise<number | null> {
  const admin = new Client({ connectionString: url });
  await admin.connect();
  try {
    const { rows } = await admin.query<{ pid: number }>(
      `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted
         AND objsubid = 1 AND ((classid::bigint << 32) | objid::bigint) = $1::bigint`,
      [key.toString()],
    );
    return rows[0]?.pid ?? null;
  } finally {
    await admin.end();
  }
}

async function terminate(pid: number): Promise<void> {
  const admin = new Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query('SELECT pg_terminate_backend($1)', [pid]);
  } finally {
    await admin.end();
  }
}

async function waitFor(check: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('WriterLock against PostgreSQL', () => {
  const opened: WriterLock[] = [];
  const track = (lock: WriterLock) => (opened.push(lock), lock);

  afterEach(async () => {
    await Promise.all(opened.splice(0).map((l) => l.release()));
  });

  it('a second guard cannot acquire while the first holds the lock', async () => {
    const first = track(guard());
    await first.acquire();
    expect(first.isHealthy()).toBe(true);

    const second = track(guard(() => {}, 600));
    await expect(second.acquire()).rejects.toBeInstanceOf(
      WriterLockUnavailableError,
    );
    expect(second.isHealthy()).toBe(false);
    expect(first.isHealthy()).toBe(true);
  });

  it('the second guard acquires after the first releases', async () => {
    const first = track(guard());
    await first.acquire();
    const second = track(guard(() => {}, 10_000));

    const waiting = second.acquire();
    await new Promise((r) => setTimeout(r, 300));
    expect(second.state).toBe('acquiring');
    await first.release();
    await waiting;

    expect(second.isHealthy()).toBe(true);
    expect(await holderPid()).not.toBeNull();
  });

  it('losing the connection flips health and reports the loss', async () => {
    const onLost = jest.fn();
    const lock = track(guard(onLost));
    await lock.acquire();
    const pid = await holderPid();
    expect(pid).not.toBeNull();

    await terminate(pid as number);
    await waitFor(() => onLost.mock.calls.length > 0);

    expect(lock.isHealthy()).toBe(false);
    expect(lock.state).toBe('lost');
    expect(await holderPid()).toBeNull();

    const successor = track(guard());
    await successor.acquire();
    expect(successor.isHealthy()).toBe(true);
  });

  it('the heartbeat confirms the lock on its own session', async () => {
    const onLost = jest.fn();
    const lock = track(guard(onLost));
    await lock.acquire();

    await lock.checkHeld();

    expect(lock.isHealthy()).toBe(true);
    expect(onLost).not.toHaveBeenCalled();
  });
  it('a second guard on the same server session (a transaction pooler) is refused', async () => {
    // One real server session, handed to two guards as a pooler would.
    let shared!: LockConnection;
    const first = track(
      new WriterLock({
        key,
        timeoutMs: 0,
        heartbeatMs: 60_000,
        idleSessionTimeoutMs: 30_000,
        createConnection: () => (shared = createPgLockConnection(url)),
        onLost: () => {},
        logger: quiet,
      }),
    );
    await first.acquire();
    const pooled: LockConnection = {
      connect: () => Promise.resolve(),
      query: (text, values) => shared.query(text, values),
      end: () => Promise.resolve(),
      on: () => pooled,
    };
    const second = new WriterLock({
      key,
      timeoutMs: 0,
      heartbeatMs: 60_000,
      idleSessionTimeoutMs: 30_000,
      createConnection: () => pooled,
      onLost: () => {},
      logger: quiet,
    });

    await expect(second.acquire()).rejects.toBeInstanceOf(
      WriterLockMisconfiguredError,
    );
    expect(second.isHealthy()).toBe(false);
    await first.checkHeld();
    expect(first.isHealthy()).toBe(true);
  });
});
