/**
 * Environment switches for the single-writer guard. On by default in every
 * environment where main.ts runs; tests and CLIs never go through main.ts.
 *
 *   NVENTRA_WRITER_LOCK=off              opt out (a warning is logged)
 *   NVENTRA_WRITER_LOCK_TIMEOUT_MS=60000 retry period before giving up
 */
export const DEFAULT_WRITER_LOCK_TIMEOUT_MS = 60_000;
export const MAX_WRITER_LOCK_TIMEOUT_MS = 600_000;

export interface WriterLockConfig {
  enabled: boolean;
  timeoutMs: number;
}

const ENABLED = new Set(['on', 'true', '1']);
const DISABLED = new Set(['off', 'false', '0']);

function readEnabled(raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === '') return true;
  const value = raw.trim().toLowerCase();
  if (ENABLED.has(value)) return true;
  if (DISABLED.has(value)) return false;
  throw new Error(`NVENTRA_WRITER_LOCK must be "on" or "off", got "${raw}"`);
}

function readTimeout(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_WRITER_LOCK_TIMEOUT_MS;
  const value = Number(raw.trim());
  if (
    raw.trim() === '' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_WRITER_LOCK_TIMEOUT_MS
  ) {
    throw new Error(
      `NVENTRA_WRITER_LOCK_TIMEOUT_MS must be a whole number of milliseconds from 0 to ${MAX_WRITER_LOCK_TIMEOUT_MS}, got "${raw}"`,
    );
  }
  return value;
}

export function readWriterLockConfig(env: NodeJS.ProcessEnv): WriterLockConfig {
  return {
    enabled: readEnabled(env.NVENTRA_WRITER_LOCK),
    timeoutMs: readTimeout(env.NVENTRA_WRITER_LOCK_TIMEOUT_MS),
  };
}
