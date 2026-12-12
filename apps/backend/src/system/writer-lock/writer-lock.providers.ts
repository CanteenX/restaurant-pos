import {
  Inject,
  Injectable,
  OnApplicationShutdown,
  Provider,
} from '@nestjs/common';
import { WriterLock } from './writer-lock';

/** DI token for the process's WriterLock (absent in tests and CLIs). */
export const WRITER_LOCK = Symbol('WRITER_LOCK');

/** What the health endpoint needs to know about the lock. */
export interface WriterLockHealth {
  isHealthy(): boolean;
  readonly state: string;
}

/**
 * Releases the lock on graceful shutdown. Nest runs onApplicationShutdown
 * after the HTTP server has closed and Prisma has disconnected, so the next
 * backend can only take over once this one has stopped writing.
 */
@Injectable()
export class WriterLockShutdown implements OnApplicationShutdown {
  constructor(@Inject(WRITER_LOCK) private readonly lock: WriterLock) {}

  onApplicationShutdown(): Promise<void> {
    return this.lock.release();
  }
}

export function writerLockProviders(lock: WriterLock | null): Provider[] {
  if (!lock) return [];
  return [{ provide: WRITER_LOCK, useValue: lock }, WriterLockShutdown];
}
