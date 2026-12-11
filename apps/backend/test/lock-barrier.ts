// Deterministic two-connection barriers for PostgreSQL lock races (#391).
// A holder transaction takes row locks and stays open; the test then starts
// the competing writers and waits until PostgreSQL itself reports them queued
// behind the holder (pg_blocking_pids), so no test depends on sleeps.
import { Prisma, PrismaClient } from '@prisma/client';

const POLL_MS = 15;
const WAIT_MS = 5_000;
const HOLD_MS = 20_000;

export interface HeldLocks {
  pid: number;
  release: () => Promise<void>;
}

/** Opens a transaction, runs `take` inside it and keeps it open until released. */
export async function holdLocks(
  prisma: PrismaClient,
  take: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<HeldLocks> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: { resolve: (pid: number) => void; reject: (e: unknown) => void };
  const pid = new Promise<number>((resolve, reject) => {
    ready = { resolve, reject };
  });
  const done = prisma
    .$transaction(
      async (tx) => {
        await take(tx);
        const [row] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid`;
        ready.resolve(row.pid);
        await held;
      },
      { timeout: HOLD_MS, maxWait: WAIT_MS },
    )
    .catch((e: unknown) => {
      ready.reject(e);
      throw e;
    });
  const holder = await pid;
  return {
    pid: holder,
    release: async () => {
      release();
      await done;
    },
  };
}

/**
 * Number of backends waiting (directly or transitively) on `pid`. Polls until
 * at least `expected` are queued or the deadline passes, then returns the
 * last count so the caller can assert on it.
 */
export async function waitQueued(
  prisma: PrismaClient,
  pid: number,
  expected: number,
): Promise<number> {
  const deadline = Date.now() + WAIT_MS;
  let queued = 0;
  while (Date.now() < deadline) {
    const [row] = await prisma.$queryRaw<{ queued: number }[]>`
      WITH RECURSIVE waiting(pid) AS (
        SELECT ${pid}::integer
        UNION
        SELECT activity.pid
        FROM pg_stat_activity activity JOIN waiting w
          ON w.pid = ANY(pg_blocking_pids(activity.pid))
      )
      SELECT (count(*) - 1)::integer AS queued FROM waiting`;
    queued = row.queued;
    if (queued >= expected) return queued;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return queued;
}

/** Locks the given rows of `table` (ascending id) inside the holder transaction. */
export function lockRows(table: string, ids: string[]) {
  return (tx: Prisma.TransactionClient) =>
    tx.$queryRawUnsafe(
      `SELECT id FROM "${table}" WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE`,
      ids,
    );
}

/** True for PostgreSQL deadlock / serialization failures however Prisma wraps them. */
export function isDeadlock(reason: unknown): boolean {
  const text = reason instanceof Error ? reason.message : String(reason);
  return /40P01|deadlock|P2034|write conflict/i.test(text);
}
