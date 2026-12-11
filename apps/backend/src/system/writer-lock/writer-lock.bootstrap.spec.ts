import { acquireWriterLock, pgLockConfig } from './writer-lock.bootstrap';
import { WriterLock, WriterLockOptions } from './writer-lock';

function quietLogger() {
  return { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe('acquireWriterLock', () => {
  it('returns null and warns when disabled via NVENTRA_WRITER_LOCK=off', async () => {
    const logger = quietLogger();
    const create = jest.fn();

    const lock = await acquireWriterLock(
      { NVENTRA_WRITER_LOCK: 'off', DATABASE_URL: 'postgresql://x/y' },
      { logger, exit: jest.fn(), createLock: create },
    );

    expect(lock).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('NVENTRA_WRITER_LOCK=off'),
    );
  });

  it('refuses to start without DATABASE_URL', async () => {
    await expect(
      acquireWriterLock(
        {},
        { logger: quietLogger(), exit: jest.fn(), createLock: jest.fn() },
      ),
    ).rejects.toThrow(/DATABASE_URL/);
  });

  it('acquires with the configured timeout and returns the held lock', async () => {
    const acquire = jest.fn().mockResolvedValue(undefined);
    const fakeLock = { acquire } as unknown as WriterLock;
    const create = jest
      .fn<WriterLock, [WriterLockOptions]>()
      .mockReturnValue(fakeLock);

    const lock = await acquireWriterLock(
      {
        DATABASE_URL: 'postgresql://x/y',
        NVENTRA_WRITER_LOCK_TIMEOUT_MS: '1234',
      },
      { logger: quietLogger(), exit: jest.fn(), createLock: create },
    );

    expect(lock).toBe(fakeLock);
    expect(acquire).toHaveBeenCalled();
    expect(create.mock.calls[0][0]).toMatchObject({ timeoutMs: 1234 });
  });

  it.each([
    'postgresql://u:p@db:6432/pos?pgbouncer=true',
    'postgresql://u:p@ep-cool-1234-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require',
  ])('refuses a transaction-pooler DATABASE_URL (%s)', async (url) => {
    const create = jest.fn();
    await expect(
      acquireWriterLock(
        { DATABASE_URL: url },
        { logger: quietLogger(), exit: jest.fn(), createLock: create },
      ),
    ).rejects.toThrow(/direct database connection/);
    expect(create).not.toHaveBeenCalled();
  });

  it('exits non-zero when the held lock is lost at runtime', async () => {
    const exit = jest.fn();
    const logger = quietLogger();
    const create = jest
      .fn()
      .mockImplementation((opts: { onLost: (r: string) => void }) => ({
        acquire: () => {
          opts.onLost('connection closed');
          return Promise.resolve();
        },
      }));

    await acquireWriterLock(
      { DATABASE_URL: 'postgresql://x/y' },
      { logger, exit, createLock: create },
    );

    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('connection closed'),
    );
  });
});

describe('pgLockConfig', () => {
  it('drops Prisma-only parameters that node-postgres does not understand', () => {
    const config = pgLockConfig(
      'postgresql://u:p@db:5432/pos?schema=public&connection_limit=5&pool_timeout=10&pgbouncer=true&sslmode=require',
    );
    const url = new URL(config.connectionString as string);
    expect([...url.searchParams.keys()]).toEqual(['sslmode']);
    expect(config.ssl).toBeUndefined();
  });

  it("maps Prisma's sslaccept=accept_invalid_certs to an unverified TLS connection", () => {
    const config = pgLockConfig(
      'postgresql://u:p@db/pos?sslmode=require&sslaccept=accept_invalid_certs',
    );
    expect(config.ssl).toEqual({ rejectUnauthorized: false });
    expect(config.connectionString).not.toContain('sslmode');
    expect(config.connectionString).not.toContain('sslaccept');
  });

  it('names the session so operators can find the lock holder', () => {
    expect(pgLockConfig('postgresql://db/pos').application_name).toBe(
      'nventra-writer-lock',
    );
  });
});
