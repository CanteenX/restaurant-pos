import { createHash, randomUUID } from 'node:crypto';

/**
 * Single-writer guard (#391, owner decision 11 Dec 2026).
 *
 * The HTTP backend holds a SESSION-level PostgreSQL advisory lock on a
 * dedicated connection for its whole lifetime. A second backend against the
 * same database cannot take it, so it never becomes ready and never writes.
 * If the dedicated connection drops, the lock is gone with it: the guard
 * flips unhealthy and reports the loss so the process can exit and be
 * restarted (it never reconnects and carries on without the lock).
 *
 * See docs/design/checkout-concurrency.md, "Single-writer guard".
 */

export const WRITER_LOCK_NAME = 'nventra.writer';

/**
 * First 8 bytes of SHA-256(name), top bit cleared: a positive bigint far
 * outside the int4 range of the app's `hashtext()` advisory keys, and in the
 * single-key space (objsubid = 1), so it cannot collide with the two-key
 * locks either.
 */
export function deriveLockKey(name: string): bigint {
  const digest = createHash('sha256').update(name).digest();
  return digest.readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn;
}

/** 5336643887624466808 for 'nventra.writer' (pinned in the spec). */
export const WRITER_LOCK_KEY = deriveLockKey(WRITER_LOCK_NAME);

/** The subset of a node-postgres `Client` the guard relies on. */
export interface LockConnection {
  connect(): Promise<unknown>;
  query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
  end(): Promise<unknown>;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
}

export interface WriterLockLogger {
  log(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface WriterLockOptions {
  key: bigint;
  /** Total time to keep retrying while another session holds the lock. */
  timeoutMs: number;
  /** How often the held lock is re-verified on its own session. */
  heartbeatMs: number;
  /** Server-side idle limit for the lock session (frees a frozen holder). */
  idleSessionTimeoutMs: number;
  createConnection: () => LockConnection;
  /** Called once when a held lock is lost. */
  onLost: (reason: string) => void;
  logger: WriterLockLogger;
  /** Upper bound on waiting for a connection to close (half-dead sockets). */
  closeTimeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type WriterLockState =
  'idle' | 'acquiring' | 'held' | 'lost' | 'released';

/** Another session kept the lock for the whole retry period. */
export class WriterLockUnavailableError extends Error {}

/** The lock was granted but is not visible on its own session. */
export class WriterLockMisconfiguredError extends Error {}

const INITIAL_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 5_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 2_000;
/**
 * Consecutive failed heartbeat queries tolerated before the lock is treated
 * as lost, so one slow query under load does not restart the process. With a
 * 5 s heartbeat and 4 s query timeout the loss is declared within ~14 s, well
 * before the server's 30 s idle_session_timeout could hand the lock to a
 * successor. A closed connection or a "not held" answer is immediate.
 */
export const HEARTBEAT_FAILURE_LIMIT = 2;

// Matches the single-bigint advisory key `$1` in pg_locks.
const KEY_MATCH = `locktype = 'advisory' AND granted AND objsubid = 1
  AND ((classid::bigint << 32) | objid::bigint) = $1::bigint`;
const SQL_SET_IDLE = `SELECT set_config('idle_session_timeout', $1, false)`;
/**
 * Session setting carrying the holder's per-process token. A transaction
 * pooler can hand one server session to several clients; advisory locks are
 * re-entrant per session, so a second backend there would be "granted" the
 * lock too. The token tells the sessions apart (#391).
 */
const TOKEN_SETTING = 'nventra.writer_token';
// One statement, so a pooler cannot split it across server sessions. CASE
// evaluates in order: a session already carrying another writer's token is
// refused before the lock is tried; the token is stamped only when granted.
const SQL_TRY_LOCK = `SELECT CASE
    WHEN coalesce(current_setting('${TOKEN_SETTING}', true), '') NOT IN ('', $2::text)
      THEN 'foreign'
    WHEN pg_try_advisory_lock($1::bigint)
      THEN 'acquired:' || set_config('${TOKEN_SETTING}', $2::text, false)
    ELSE 'busy'
  END AS outcome, pg_backend_pid() AS pid`;
// Held here means: granted to this session, the session still carries this
// process's token, and it is the session that took the lock.
const SQL_HELD_HERE = `SELECT EXISTS (SELECT 1 FROM pg_locks
    WHERE ${KEY_MATCH} AND pid = pg_backend_pid())
  AND coalesce(current_setting('${TOKEN_SETTING}', true), '') = $2::text
  AND pg_backend_pid() = $3::integer AS held`;
const SQL_HOLDER = `SELECT pid FROM pg_locks WHERE ${KEY_MATCH}
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
  LIMIT 1`;
const SQL_UNLOCK = `SELECT pg_advisory_unlock($1::bigint),
  set_config('${TOKEN_SETTING}', '', false)`;

type Attempt =
  | { kind: 'acquired' }
  | { kind: 'busy'; holderPid: number | null }
  | { kind: 'error'; message: string };

const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class WriterLock {
  private currentState: WriterLockState = 'idle';
  private conn: LockConnection | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private heartbeatInFlight = false;
  private heartbeatFailures = 0;
  /** Backend pid of the session that took the lock. */
  private sessionPid: number | null = null;
  private readonly token = randomUUID();
  private readonly keyParam: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: WriterLockOptions) {
    this.keyParam = opts.key.toString();
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  get state(): WriterLockState {
    return this.currentState;
  }

  isHealthy(): boolean {
    return this.currentState === 'held';
  }

  /**
   * Takes the lock, retrying with capped exponential backoff for up to
   * `timeoutMs` (the previous process may still be shutting down).
   */
  async acquire(): Promise<void> {
    if (this.currentState !== 'idle') {
      throw new Error(
        `writer lock cannot be acquired from ${this.currentState}`,
      );
    }
    this.currentState = 'acquiring';
    const deadline = this.now() + this.opts.timeoutMs;
    let delay = INITIAL_BACKOFF_MS;
    let last: Exclude<Attempt, { kind: 'acquired' }> | null = null;
    for (;;) {
      const attempt = await this.tryOnce();
      if (!this.isAcquiring()) break; // released meanwhile
      if (attempt.kind === 'acquired') return this.startHolding();
      last = attempt;
      this.opts.logger.warn(describeAttempt(attempt));
      const remaining = deadline - this.now();
      if (remaining <= 0) break;
      await this.sleep(Math.min(delay, remaining));
      if (!this.isAcquiring()) break;
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    }
    await this.closeConnection();
    const cancelled = !this.isAcquiring();
    if (!cancelled) this.currentState = 'idle';
    throw new WriterLockUnavailableError(
      cancelled
        ? 'single-writer lock acquisition was cancelled by shutdown'
        : `could not take the single-writer database lock within ${this.opts.timeoutMs} ms: ` +
            (last?.kind === 'error'
              ? `database unreachable (${last.message})`
              : 'another backend is using this database'),
    );
  }

  // A method, so TypeScript does not narrow state across awaits.
  private isAcquiring(): boolean {
    return this.currentState === 'acquiring';
  }

  /** Heartbeat step: re-verifies the lock on its own session. */
  async checkHeld(): Promise<void> {
    if (this.currentState !== 'held' || this.heartbeatInFlight) return;
    if (!this.conn) return this.markLost('no lock connection');
    this.heartbeatInFlight = true;
    try {
      const { rows } = await this.conn.query<{ held: boolean }>(
        SQL_HELD_HERE,
        this.heldParams(),
      );
      this.heartbeatFailures = 0;
      if (!rows[0]?.held) this.markLost('lock no longer held by its session');
    } catch (err) {
      this.heartbeatFailures += 1;
      const message = `heartbeat failed: ${errorMessage(err)}`;
      if (this.heartbeatFailures >= HEARTBEAT_FAILURE_LIMIT) {
        this.markLost(message);
      } else {
        this.opts.logger.warn(`${message}; will retry`);
      }
    } finally {
      this.heartbeatInFlight = false;
    }
  }

  /** Releases the lock on graceful shutdown. Idempotent. */
  async release(): Promise<void> {
    const wasHeld = this.currentState === 'held';
    if (this.currentState === 'released') return;
    // Mark first so the connection's own 'end' event is not taken as a loss.
    this.currentState = 'released';
    this.stopHeartbeat();
    if (wasHeld && this.conn) {
      try {
        await this.conn.query(SQL_UNLOCK, [this.keyParam]);
        this.opts.logger.log('released the single-writer database lock');
      } catch (err) {
        this.opts.logger.warn(
          `could not unlock the single-writer lock (closing its session releases it): ${errorMessage(err)}`,
        );
      }
    }
    await this.closeConnection();
  }

  private async tryOnce(): Promise<Attempt> {
    try {
      const conn = this.conn ?? (await this.openConnection());
      const { rows } = await conn.query<{ outcome: string; pid: number }>(
        SQL_TRY_LOCK,
        [this.keyParam, this.token],
      );
      const outcome = rows[0]?.outcome ?? 'busy';
      if (outcome === 'foreign') {
        throw new WriterLockMisconfiguredError(
          "this database session already carries another backend's single-writer lock; " +
            'DATABASE_URL goes through a transaction pooler that shares server sessions. ' +
            'Use a direct database connection.',
        );
      }
      if (outcome.startsWith('acquired')) {
        this.sessionPid = rows[0].pid;
        await this.assertHeldOnThisSession(conn);
        // The socket may have closed after the reply: then the lock is gone.
        if (this.conn !== conn) {
          return {
            kind: 'error',
            message: 'connection closed during acquisition',
          };
        }
        return { kind: 'acquired' };
      }
      const holder = await conn.query<{ pid: number }>(SQL_HOLDER, [
        this.keyParam,
      ]);
      return { kind: 'busy', holderPid: holder.rows[0]?.pid ?? null };
    } catch (err) {
      if (err instanceof WriterLockMisconfiguredError) {
        await this.closeConnection();
        if (this.currentState === 'acquiring') this.currentState = 'idle';
        throw err;
      }
      await this.closeConnection();
      return { kind: 'error', message: errorMessage(err) };
    }
  }

  private async openConnection(): Promise<LockConnection> {
    const conn = this.opts.createConnection();
    this.conn = conn;
    // Without an 'error' listener node-postgres would crash the process.
    conn.on('error', (err) => this.onConnectionGone(conn, errorMessage(err)));
    conn.on('end', () => this.onConnectionGone(conn, 'connection closed'));
    await conn.connect();
    await conn.query(SQL_SET_IDLE, [`${this.opts.idleSessionTimeoutMs}ms`]);
    return conn;
  }

  // A transaction pooler (e.g. PgBouncer transaction mode, Neon "-pooler")
  // grants the lock on one server session and runs the next query on another.
  private async assertHeldOnThisSession(conn: LockConnection): Promise<void> {
    const { rows } = await conn.query<{ held: boolean }>(
      SQL_HELD_HERE,
      this.heldParams(),
    );
    if (rows[0]?.held) return;
    throw new WriterLockMisconfiguredError(
      'the single-writer lock is not visible on its own database session; ' +
        'DATABASE_URL must be a direct (session) connection, not a transaction pooler',
    );
  }

  private heldParams(): unknown[] {
    return [this.keyParam, this.token, this.sessionPid];
  }

  private startHolding(): void {
    if (this.currentState !== 'acquiring' || !this.conn) {
      throw new Error('writer lock invariant: no live connection to hold');
    }
    this.currentState = 'held';
    this.heartbeatFailures = 0;
    this.heartbeat = setInterval(
      () => void this.checkHeld(),
      this.opts.heartbeatMs,
    );
    this.heartbeat.unref();
    this.opts.logger.log(
      `holding the single-writer database lock (${WRITER_LOCK_NAME}, key ${this.keyParam})`,
    );
  }

  private onConnectionGone(conn: LockConnection, reason: string): void {
    if (conn !== this.conn) return;
    if (this.currentState === 'held') {
      this.markLost(reason);
      return;
    }
    // During acquisition: drop it so the next attempt opens a fresh one.
    if (this.currentState === 'acquiring') {
      this.conn = null;
      void this.endQuietly(conn);
    }
  }

  private markLost(reason: string): void {
    if (this.currentState !== 'held') return;
    this.currentState = 'lost';
    this.stopHeartbeat();
    this.opts.logger.error(`lost the single-writer database lock: ${reason}`);
    void this.closeConnection();
    this.opts.onLost(reason);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private async closeConnection(): Promise<void> {
    const conn = this.conn;
    this.conn = null;
    if (conn) await this.endQuietly(conn);
  }

  // end() waits for the socket to close, which a half-dead (partitioned)
  // socket may never do; give up after closeTimeoutMs. The server ends the
  // session itself (idle_session_timeout) and process exit closes the socket.
  private async endQuietly(conn: LockConnection): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(
        resolve,
        this.opts.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS,
      );
      timer.unref();
    });
    try {
      await Promise.race([conn.end().then(() => undefined), timeout]);
    } catch {
      // Already closed or broken; the server drops the session either way.
    } finally {
      clearTimeout(timer);
    }
  }
}

function describeAttempt(attempt: Exclude<Attempt, { kind: 'acquired' }>) {
  if (attempt.kind === 'error') {
    return `single-writer lock attempt failed (${attempt.message}); retrying`;
  }
  const holder =
    attempt.holderPid === null ? 'another session' : `pid ${attempt.holderPid}`;
  return `single-writer database lock is held by ${holder} (another backend, or the previous one still stopping); retrying`;
}
