import { runCheckpointCli } from './checkpoint-cli.js';

const MAX_STDIN_BYTES = 4096;

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += (chunk as Buffer).length;
    if (bytes > MAX_STDIN_BYTES) throw new Error('checkpoint input too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const url = process.env.CONTROL_DATABASE_URL;
  if (!url || !['postgresql:', 'postgres:'].includes(new URL(url).protocol)) throw new Error('CONTROL_DATABASE_URL is required');
  const mode = process.argv[2];
  const stdin = mode === 'verify' ? await readStdin() : '';
  const { PrismaClient } = await import('../../node_modules/.prisma/control-client/index.js');
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const { code, out } = await runCheckpointCli(mode, stdin, db);
    (code === 0 ? process.stdout : process.stderr).write(out);
    process.exitCode = code;
  } finally { await db.$disconnect(); }
}

void main().catch((error: unknown) => {
  process.stderr.write(`audit checkpoint failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 2;
});
