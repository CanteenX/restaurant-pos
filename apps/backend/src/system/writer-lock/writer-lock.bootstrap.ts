import { Logger } from '@nestjs/common';
import { Client, ClientConfig } from 'pg';
import {
  LockConnection,
  WRITER_LOCK_KEY,
  WriterLock,
  WriterLockLogger,
  WriterLockOptions,
} from './writer-lock';
import { readWriterLockConfig } from './writer-lock.config';

/** Re-verify the held lock this often. */
export const WRITER_LOCK_HEARTBEAT_MS = 5_000;
/** Per-query limit on the lock connection; below the heartbeat interval. */
const LOCK_QUERY_TIMEOUT_MS = 4_000;
const LOCK_CONNECT_TIMEOUT_MS = 10_000;
/**
 * The server ends the lock session if it sees no query for this long, so a
 * frozen or partitioned holder cannot keep the lock forever. Several missed
 * heartbeats, never a healthy one.
 */
export const WRITER_LOCK_IDLE_SESSION_TIMEOUT_MS = 30_000;

// DATABASE_URL is written for Prisma. These query parameters mean nothing
// (or something else) to node-postgres and are dropped for the lock session.
const PRISMA_ONLY_PARAMS = [
  'schema',
  'connection_limit',
  'pool_timeout',
  'connect_timeout',
  'socket_timeout',
  'pgbouncer',
  'statement_cache_size',
  'sslaccept',
  'sslidentity',
  'sslpassword',
];

/**
 * Refuses a DATABASE_URL that names a transaction pooler (Prisma's
 * `pgbouncer=true` hint, a Neon `-pooler` host). A session lock cannot fence
 * writers through one: the pooler shares server sessions between clients.
 * The lock session also fences pooled sessions it cannot recognise by URL.
 */
export function assertSessionConnection(url: string): void {
  const parsed = new URL(url);
  const pgbouncer = parsed.searchParams.get('pgbouncer')?.toLowerCase();
  const pooled =
    pgbouncer === 'true' ||
    pgbouncer === '1' ||
    parsed.hostname.split('.')[0].endsWith('-pooler');
  if (pooled) {
    throw new Error(
      'DATABASE_URL points at a transaction pooler (pgbouncer=true or a "-pooler" host). ' +
        'The single-writer lock needs a direct database connection: use the direct connection string.',
    );
  }
}

/**
 * node-postgres settings for the lock session derived from Prisma's
 * DATABASE_URL. Prisma's `sslaccept=accept_invalid_certs` (TLS without
 * certificate checks) is mapped to the equivalent node-postgres option, so
 * the lock connects wherever Prisma does.
 */
export function pgLockConfig(url: string): ClientConfig {
  const parsed = new URL(url);
  const acceptInvalidCerts =
    parsed.searchParams.get('sslaccept') === 'accept_invalid_certs';
  for (const name of PRISMA_ONLY_PARAMS) parsed.searchParams.delete(name);
  if (acceptInvalidCerts) parsed.searchParams.delete('sslmode');
  return {
    connectionString: parsed.toString(),
    ...(acceptInvalidCerts ? { ssl: { rejectUnauthorized: false } } : {}),
    application_name: 'nventra-writer-lock',
    keepAlive: true,
    connectionTimeoutMillis: LOCK_CONNECT_TIMEOUT_MS,
    query_timeout: LOCK_QUERY_TIMEOUT_MS,
  };
}

/**
 * A dedicated node-postgres client: one socket owned by the guard, never
 * shared with or recycled by Prisma's pool, which would silently drop a
 * session lock.
 */
export function createPgLockConnection(url: string): LockConnection {
  return new Client(pgLockConfig(url));
}

export interface WriterLockBootstrapDeps {
  logger: WriterLockLogger;
  exit: (code: number) => void;
  createLock: (opts: WriterLockOptions) => WriterLock;
}

const defaultDeps = (): WriterLockBootstrapDeps => ({
  logger: new Logger('WriterLock'),
  exit: (code) => process.exit(code),
  createLock: (opts) => new WriterLock(opts),
});

/**
 * Takes the single-writer lock for the HTTP server process, before Nest
 * creates any module (so no scheduler, socket or request handler runs
 * without it). Returns null when disabled. Throws when the lock cannot be
 * taken in time; main.ts turns that into a non-zero exit.
 *
 * Losing the lock at runtime exits the process with code 1 at once: the
 * orchestrator (Docker restart policy, Render, the updater's health check)
 * restarts it, and the new process must take the lock again before serving.
 */
export async function acquireWriterLock(
  env: NodeJS.ProcessEnv,
  deps: WriterLockBootstrapDeps = defaultDeps(),
): Promise<WriterLock | null> {
  const config = readWriterLockConfig(env);
  if (!config.enabled) {
    deps.logger.warn(
      'NVENTRA_WRITER_LOCK=off: the single-writer database lock is disabled. ' +
        'Never run two backends against one database.',
    );
    return null;
  }
  const url = env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required for the single-writer lock');
  }
  assertSessionConnection(url);
  const lock = deps.createLock({
    key: WRITER_LOCK_KEY,
    timeoutMs: config.timeoutMs,
    heartbeatMs: WRITER_LOCK_HEARTBEAT_MS,
    idleSessionTimeoutMs: WRITER_LOCK_IDLE_SESSION_TIMEOUT_MS,
    createConnection: () => createPgLockConnection(url),
    onLost: (reason) => {
      deps.logger.error(
        `Stopping: the single-writer database lock was lost (${reason}). ` +
          'This process must not write without it; exiting so it is restarted.',
      );
      deps.exit(1);
    },
    logger: deps.logger,
  });
  await lock.acquire();
  return lock;
}
