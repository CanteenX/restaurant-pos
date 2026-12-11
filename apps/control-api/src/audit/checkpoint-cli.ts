import { captureAuditCheckpoint, verifyAuditCheckpoint } from './audit.js';

type Reader = Parameters<typeof captureAuditCheckpoint>[0];

export interface CliResult { readonly code: number; readonly out: string }

/**
 * `export` prints the current tip as JSON. `verify` reads a checkpoint JSON and
 * RECOMPUTES the whole hash chain up to it (verifyAuditCheckpoint); it does not
 * trust the stored event_hash columns. Exit 0 ok, 1 chain mismatch, 2 bad usage.
 */
export async function runCheckpointCli(mode: string | undefined, stdin: string, db: Reader): Promise<CliResult> {
  if (mode === 'export') return { code: 0, out: JSON.stringify(await captureAuditCheckpoint(db)) + '\n' };
  if (mode !== 'verify') return { code: 2, out: 'usage: export | verify (checkpoint JSON on stdin)\n' };
  let checkpoint: unknown;
  try { checkpoint = JSON.parse(stdin); } catch { return { code: 2, out: 'bad checkpoint JSON\n' }; }
  const ok = await verifyAuditCheckpoint(db, checkpoint);
  return ok
    ? { code: 0, out: 'OK: audit chain recomputed and matches the checkpoint\n' }
    : { code: 1, out: 'MISMATCH: audit chain does not match the checkpoint (tampered, truncated or wrong database)\n' };
}
