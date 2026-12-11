import {
  DEFAULT_WRITER_LOCK_TIMEOUT_MS,
  MAX_WRITER_LOCK_TIMEOUT_MS,
  readWriterLockConfig,
} from './writer-lock.config';

describe('readWriterLockConfig', () => {
  it('is enabled with a 60 s timeout by default', () => {
    expect(readWriterLockConfig({})).toEqual({
      enabled: true,
      timeoutMs: DEFAULT_WRITER_LOCK_TIMEOUT_MS,
    });
    expect(DEFAULT_WRITER_LOCK_TIMEOUT_MS).toBe(60_000);
  });

  it.each(['on', 'true', '1', 'ON', ' on '])('treats %p as enabled', (v) => {
    expect(readWriterLockConfig({ NVENTRA_WRITER_LOCK: v }).enabled).toBe(true);
  });

  it.each(['off', 'false', '0', 'OFF'])('treats %p as disabled', (v) => {
    expect(readWriterLockConfig({ NVENTRA_WRITER_LOCK: v }).enabled).toBe(
      false,
    );
  });

  it('rejects an unrecognised switch value', () => {
    expect(() =>
      readWriterLockConfig({ NVENTRA_WRITER_LOCK: 'maybe' }),
    ).toThrow(/NVENTRA_WRITER_LOCK/);
  });

  it('reads a custom timeout', () => {
    expect(
      readWriterLockConfig({ NVENTRA_WRITER_LOCK_TIMEOUT_MS: '90000' })
        .timeoutMs,
    ).toBe(90_000);
    expect(
      readWriterLockConfig({ NVENTRA_WRITER_LOCK_TIMEOUT_MS: '0' }).timeoutMs,
    ).toBe(0);
  });

  it.each(['-1', 'abc', '1.5', '', String(MAX_WRITER_LOCK_TIMEOUT_MS + 1)])(
    'rejects timeout %p',
    (v) => {
      expect(() =>
        readWriterLockConfig({ NVENTRA_WRITER_LOCK_TIMEOUT_MS: v }),
      ).toThrow(/NVENTRA_WRITER_LOCK_TIMEOUT_MS/);
    },
  );
});
