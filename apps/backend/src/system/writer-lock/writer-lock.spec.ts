import { EventEmitter } from 'node:events';
import {
  LockConnection,
  WRITER_LOCK_KEY,
  WRITER_LOCK_NAME,
  WriterLock,
  WriterLockMisconfiguredError,
  WriterLockUnavailableError,
  deriveLockKey,
} from './writer-lock';

type Responder = (sql: string, values?: unknown[]) => unknown[];

/** In-memory stand-in for a node-postgres client. */
class FakeConnection extends EventEmitter implements LockConnection {
  readonly queries: string[] = [];
  ended = false;
  connectError: Error | null = null;

  constructor(private readonly respond: Responder) {
    super();
  }

  connect(): Promise<void> {
    return this.connectError
      ? Promise.reject(this.connectError)
      : Promise.resolve();
  }

  query<R>(sql: string, values?: unknown[]): Promise<{ rows: R[] }> {
    this.queries.push(sql);
    try {
      return Promise.resolve({ rows: this.respond(sql, values) as R[] });
    } catch (err) {
      return Promise.reject(err as Error);
    }
  }

  end(): Promise<void> {
    this.ended = true;
    return Promise.resolve();
  }
}

/** Responds like a PostgreSQL session whose try-lock results are scripted. */
function sessionResponder(tryLockResults: boolean[], heldAfter = true) {
  const state = { held: false, calls: 0 };
  const respond: Responder = (sql) => {
    if (sql.includes('pg_try_advisory_lock')) {
      const acquired = tryLockResults[state.calls++] ?? false;
      state.held = acquired;
      return [{ outcome: acquired ? 'acquired:t' : 'busy', pid: 4242 }];
    }
    if (sql.includes('pg_advisory_unlock')) {
      state.held = false;
      return [{ pg_advisory_unlock: true }];
    }
    if (sql.includes('idle_session_timeout')) return [{ set_config: '30s' }];
    if (sql.includes('AS held')) return [{ held: state.held && heldAfter }];
    if (sql.includes('FROM pg_locks')) return [{ pid: 4242 }];
    throw new Error(`unexpected SQL: ${sql}`);
  };
  return { respond, state };
}

function quietLogger() {
  return { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

/** A fake clock: sleep() advances time instantly. */
function fakeClock() {
  let time = 0;
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleep: (ms: number) => {
      sleeps.push(ms);
      time += ms;
      return Promise.resolve();
    },
    sleeps,
  };
}

function build(
  connections: FakeConnection[],
  overrides: Partial<ConstructorParameters<typeof WriterLock>[0]> = {},
) {
  const clock = fakeClock();
  const logger = quietLogger();
  const onLost = jest.fn<void, [string]>();
  let next = 0;
  const lock = new WriterLock({
    key: 123n,
    timeoutMs: 60_000,
    heartbeatMs: 5_000,
    idleSessionTimeoutMs: 30_000,
    closeTimeoutMs: 20,
    createConnection: () => {
      const conn = connections[Math.min(next++, connections.length - 1)];
      return conn;
    },
    onLost,
    logger,
    now: clock.now,
    sleep: clock.sleep,
    ...overrides,
  });
  return { lock, clock, logger, onLost };
}

describe('deriveLockKey', () => {
  it('derives the documented fixed key for nventra.writer', () => {
    expect(WRITER_LOCK_NAME).toBe('nventra.writer');
    expect(WRITER_LOCK_KEY).toBe(deriveLockKey('nventra.writer'));
    // Documented in docs/design/checkout-concurrency.md; changing it would let
    // an old and a new backend run side by side during an upgrade.
    expect(WRITER_LOCK_KEY).toBe(5336643887624466808n);
  });

  it('is a positive bigint outside the int4 range used by hashtext() locks', () => {
    expect(WRITER_LOCK_KEY > 2n ** 31n).toBe(true);
    expect(WRITER_LOCK_KEY < 2n ** 63n).toBe(true);
  });

  it('is deterministic and name-specific', () => {
    expect(deriveLockKey('a')).toBe(deriveLockKey('a'));
    expect(deriveLockKey('a')).not.toBe(deriveLockKey('b'));
  });
});

describe('WriterLock.acquire', () => {
  afterEach(() => jest.useRealTimers());

  it('holds the lock and reports healthy when the first try succeeds', async () => {
    const { respond } = sessionResponder([true]);
    const conn = new FakeConnection(respond);
    const { lock } = build([conn]);

    await lock.acquire();

    expect(lock.state).toBe('held');
    expect(lock.isHealthy()).toBe(true);
    expect(conn.queries.some((q) => q.includes('set_config'))).toBe(true);
    await lock.release();
  });

  it('retries with capped exponential backoff while another session holds it', async () => {
    const { respond } = sessionResponder([false, false, false, true]);
    const conn = new FakeConnection(respond);
    const { lock, clock, logger } = build([conn]);

    await lock.acquire();

    expect(lock.state).toBe('held');
    expect(clock.sleeps).toEqual([250, 500, 1000]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('pid 4242'),
    );
    await lock.release();
  });

  it('caps the backoff delay', async () => {
    const results = Array.from({ length: 8 }, () => false).concat(true);
    const conn = new FakeConnection(sessionResponder(results).respond);
    const { lock, clock } = build([conn]);

    await lock.acquire();

    expect(Math.max(...clock.sleeps)).toBe(5_000);
    await lock.release();
  });

  it('gives up after the timeout with WriterLockUnavailableError and stays unhealthy', async () => {
    const conn = new FakeConnection(sessionResponder([]).respond);
    const { lock, clock } = build([conn], { timeoutMs: 3_000 });

    await expect(lock.acquire()).rejects.toBeInstanceOf(
      WriterLockUnavailableError,
    );

    expect(lock.isHealthy()).toBe(false);
    expect(clock.now()).toBe(3_000);
    expect(conn.ended).toBe(true);
  });

  it('names another backend when the lock stayed busy until the timeout', async () => {
    const conn = new FakeConnection(sessionResponder([]).respond);
    const { lock } = build([conn], { timeoutMs: 3_000 });

    await expect(lock.acquire()).rejects.toThrow(/another backend/);
  });

  it('says the database is unreachable when every attempt failed to connect', async () => {
    const down = new FakeConnection(sessionResponder([]).respond);
    down.connectError = new Error('ECONNREFUSED');
    const { lock } = build([down], { timeoutMs: 3_000 });

    const failure = lock.acquire();
    await expect(failure).rejects.toBeInstanceOf(WriterLockUnavailableError);
    await expect(failure).rejects.toThrow(/database unreachable.*ECONNREFUSED/);
    await expect(failure).rejects.not.toThrow(/another backend/);
  });

  it('tries exactly once when the timeout is zero', async () => {
    const { respond, state } = sessionResponder([]);
    const conn = new FakeConnection(respond);
    const { lock, clock } = build([conn], { timeoutMs: 0 });

    await expect(lock.acquire()).rejects.toBeInstanceOf(
      WriterLockUnavailableError,
    );
    expect(state.calls).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('opens a fresh connection after a connection failure during acquisition', async () => {
    const broken = new FakeConnection(sessionResponder([]).respond);
    broken.connectError = new Error('ECONNREFUSED');
    const good = new FakeConnection(sessionResponder([true]).respond);
    const { lock } = build([broken, good]);

    await lock.acquire();

    expect(broken.ended).toBe(true);
    expect(lock.state).toBe('held');
    await lock.release();
  });

  it('refuses to run when the lock is not visible on its own session (transaction pooler)', async () => {
    const conn = new FakeConnection(sessionResponder([true], false).respond);
    const { lock } = build([conn]);

    await expect(lock.acquire()).rejects.toBeInstanceOf(
      WriterLockMisconfiguredError,
    );
    expect(lock.isHealthy()).toBe(false);
    expect(conn.ended).toBe(true);
  });
});

describe('WriterLock while held', () => {
  it('flips unhealthy and calls onLost once when the connection errors', async () => {
    const conn = new FakeConnection(sessionResponder([true]).respond);
    const { lock, onLost } = build([conn]);
    await lock.acquire();

    conn.emit('error', new Error('terminating connection'));
    conn.emit('end');

    expect(lock.state).toBe('lost');
    expect(lock.isHealthy()).toBe(false);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost.mock.calls[0][0]).toContain('terminating connection');
  });

  it('flips unhealthy when the connection ends', async () => {
    const conn = new FakeConnection(sessionResponder([true]).respond);
    const { lock, onLost } = build([conn]);
    await lock.acquire();

    conn.emit('end');

    expect(lock.state).toBe('lost');
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('flips unhealthy when a heartbeat query fails', async () => {
    let failHeartbeat = false;
    const base = sessionResponder([true]).respond;
    const conn = new FakeConnection((sql, values) => {
      if (failHeartbeat && sql.includes('pg_backend_pid()')) {
        throw new Error('Query read timeout');
      }
      return base(sql, values);
    });
    const { lock, onLost } = build([conn]);
    await lock.acquire();

    failHeartbeat = true;
    await lock.checkHeld();
    expect(lock.isHealthy()).toBe(true);
    await lock.checkHeld();

    expect(lock.state).toBe('lost');
    expect(onLost.mock.calls[0][0]).toContain('Query read timeout');
  });

  it('tolerates one slow heartbeat and resets after a good one', async () => {
    let failHeartbeat = false;
    const base = sessionResponder([true]).respond;
    const conn = new FakeConnection((sql, values) => {
      if (failHeartbeat && sql.includes('pg_backend_pid()')) {
        throw new Error('Query read timeout');
      }
      return base(sql, values);
    });
    const { lock, onLost } = build([conn]);
    await lock.acquire();

    failHeartbeat = true;
    await lock.checkHeld();
    failHeartbeat = false;
    await lock.checkHeld();
    failHeartbeat = true;
    await lock.checkHeld();

    expect(lock.isHealthy()).toBe(true);
    expect(onLost).not.toHaveBeenCalled();
    await lock.release();
  });

  it('flips unhealthy when the heartbeat finds the lock no longer held', async () => {
    const session = sessionResponder([true]);
    const conn = new FakeConnection(session.respond);
    const { lock, onLost } = build([conn]);
    await lock.acquire();

    session.state.held = false;
    await lock.checkHeld();

    expect(lock.state).toBe('lost');
    expect(onLost).toHaveBeenCalledTimes(1);
  });

  it('stays healthy when the heartbeat confirms the lock', async () => {
    const conn = new FakeConnection(sessionResponder([true]).respond);
    const { lock, onLost } = build([conn]);
    await lock.acquire();

    await lock.checkHeld();

    expect(lock.isHealthy()).toBe(true);
    expect(onLost).not.toHaveBeenCalled();
    await lock.release();
  });

  it('runs the heartbeat on its interval', async () => {
    jest.useFakeTimers();
    const conn = new FakeConnection(sessionResponder([true]).respond);
    const { lock } = build([conn]);
    await lock.acquire();
    const before = conn.queries.length;

    await jest.advanceTimersByTimeAsync(5_000);

    expect(conn.queries.length).toBe(before + 1);
    await lock.release();
    jest.useRealTimers();
  });
});

describe('WriterLock edge cases from review', () => {
  it('never reports held on a connection that died during acquisition', async () => {
    const base = sessionResponder([true]).respond;
    let dying: FakeConnection | null = null;
    dying = new FakeConnection((sql, values) => {
      const rows = base(sql, values);
      // The socket closes right after the try-lock reply arrives.
      if (sql.includes('pg_try_advisory_lock')) dying?.emit('end');
      return rows;
    });
    const good = new FakeConnection(sessionResponder([true]).respond);
    const { lock, onLost } = build([dying, good]);

    await lock.acquire();
    await lock.checkHeld();

    expect(lock.state).toBe('held');
    expect(dying.ended).toBe(true);
    expect(
      good.queries.filter((q) => q.includes('pg_backend_pid()')).length,
    ).toBeGreaterThanOrEqual(2);
    expect(onLost).not.toHaveBeenCalled();
    await lock.release();
  });

  it('stops acquiring and never holds when released mid-acquisition', async () => {
    const { respond, state } = sessionResponder([false, true]);
    const conn = new FakeConnection(respond);
    let lockRef: WriterLock | null = null;
    const { lock } = build([conn], {
      sleep: async () => {
        await lockRef?.release();
      },
    });
    lockRef = lock;

    await expect(lock.acquire()).rejects.toBeInstanceOf(
      WriterLockUnavailableError,
    );
    expect(lock.state).toBe('released');
    expect(state.calls).toBe(1);
  });

  it('does not hang when closing a half-dead connection', async () => {
    const conn = new FakeConnection(sessionResponder([]).respond);
    conn.end = () => new Promise<void>(() => {});
    const { lock } = build([conn], { timeoutMs: 0 });

    await expect(lock.acquire()).rejects.toBeInstanceOf(
      WriterLockUnavailableError,
    );
  });
});

describe('WriterLock.release', () => {
  it('unlocks, closes the connection and does not report a loss', async () => {
    const session = sessionResponder([true]);
    const conn = new FakeConnection(session.respond);
    const { lock, onLost } = build([conn]);
    await lock.acquire();

    await lock.release();
    conn.emit('end');

    expect(session.state.held).toBe(false);
    expect(conn.ended).toBe(true);
    expect(lock.state).toBe('released');
    expect(lock.isHealthy()).toBe(false);
    expect(onLost).not.toHaveBeenCalled();
  });

  it('is idempotent', async () => {
    const conn = new FakeConnection(sessionResponder([true]).respond);
    const { lock } = build([conn]);
    await lock.acquire();

    await lock.release();
    await expect(lock.release()).resolves.toBeUndefined();
  });

  it('still closes the connection when unlock fails', async () => {
    const base = sessionResponder([true]).respond;
    const conn = new FakeConnection((sql, values) => {
      if (sql.includes('pg_advisory_unlock')) throw new Error('gone');
      return base(sql, values);
    });
    const { lock, logger } = build([conn]);
    await lock.acquire();

    await lock.release();

    expect(conn.ended).toBe(true);
    expect(logger.warn).toHaveBeenCalled();
  });
});

/**
 * A PostgreSQL server behind a transaction pooler: every query runs on the
 * server session `route` picks, so session state (advisory locks, settings,
 * pid) is shared between whichever clients land on it.
 */
class PooledServer {
  readonly sessions: {
    pid: number;
    locks: number;
    settings: Map<string, string>;
  }[];
  route: () => number = () => 0;

  constructor(count: number) {
    this.sessions = Array.from({ length: count }, (_, i) => ({
      pid: 1000 + i,
      locks: 0,
      settings: new Map<string, string>(),
    }));
  }

  private holder() {
    return this.sessions.find((s) => s.locks > 0) ?? null;
  }

  client(): FakeConnection {
    return new FakeConnection((sql, values = []) =>
      this.run(this.sessions[this.route()], sql, values),
    );
  }

  private run(
    s: PooledServer['sessions'][number],
    sql: string,
    values: unknown[],
  ): unknown[] {
    const setting = (name: string) => s.settings.get(name) ?? '';
    if (sql.includes('pg_try_advisory_lock')) {
      const holder = this.holder();
      const free = !holder || holder === s;
      const tokenMatch = /current_setting\('([^']+)'/.exec(sql);
      if (!tokenMatch) {
        if (free) s.locks += 1;
        return [{ acquired: free }];
      }
      const current = setting(tokenMatch[1]);
      if (current !== '' && current !== values[1]) {
        return [{ outcome: 'foreign', pid: s.pid }];
      }
      if (!free) return [{ outcome: 'busy', pid: s.pid }];
      s.locks += 1;
      s.settings.set(tokenMatch[1], String(values[1]));
      return [{ outcome: `acquired:${String(values[1])}`, pid: s.pid }];
    }
    if (sql.includes('idle_session_timeout')) return [{ set_config: '30s' }];
    if (sql.includes('pg_advisory_unlock')) {
      if (s.locks > 0) s.locks -= 1;
      const tokenMatch = /set_config\('([^']+)', ''/.exec(sql);
      if (tokenMatch) s.settings.delete(tokenMatch[1]);
      return [{ pg_advisory_unlock: true }];
    }
    if (sql.includes('pg_backend_pid()') && sql.includes('AS held')) {
      const tokenMatch = /current_setting\('([^']+)'/.exec(sql);
      const lockedHere = s.locks > 0;
      if (!tokenMatch) return [{ held: lockedHere }];
      return [
        {
          held:
            lockedHere &&
            setting(tokenMatch[1]) === values[1] &&
            s.pid === Number(values[2]),
        },
      ];
    }
    if (sql.includes('FROM pg_locks')) {
      return [{ pid: this.holder()?.pid ?? null }];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  }
}

describe('WriterLock behind a transaction pooler', () => {
  it('a second backend on the same pooled server session never also holds the lock', async () => {
    const server = new PooledServer(1);
    const first = build([server.client()]);
    await first.lock.acquire();

    const second = build([server.client()], { timeoutMs: 0 });
    await expect(second.lock.acquire()).rejects.toBeInstanceOf(
      WriterLockMisconfiguredError,
    );
    expect(second.lock.isHealthy()).toBe(false);
    expect(first.lock.isHealthy()).toBe(true);
    await first.lock.release();
  });

  it('a heartbeat the pooler runs on another server session loses the lock', async () => {
    const server = new PooledServer(2);
    const { lock, onLost } = build([server.client()]);
    await lock.acquire();
    expect(lock.isHealthy()).toBe(true);

    // The pooler hands the next transaction to another server session, which
    // has its own copy of the lock state: never a session this guard owns.
    server.sessions[1].locks = 1;
    server.route = () => 1;
    await lock.checkHeld();

    expect(lock.state).toBe('lost');
    expect(onLost).toHaveBeenCalledTimes(1);
  });
});
