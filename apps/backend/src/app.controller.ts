import {
  Controller,
  Get,
  Inject,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppService } from './app.service';
import { WRITER_LOCK } from './system/writer-lock/writer-lock.providers';
import type { WriterLockHealth } from './system/writer-lock/writer-lock.providers';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    // Only the HTTP server process (main.ts) holds the single-writer lock.
    @Optional()
    @Inject(WRITER_LOCK)
    private readonly writerLock?: WriterLockHealth,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Get('health')
  getHealth() {
    if (this.writerLock && !this.writerLock.isHealthy()) {
      throw new ServiceUnavailableException({
        status: 'unavailable',
        writerLock: this.writerLock.state,
      });
    }
    return { status: 'ok' };
  }
}
