import { ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { WRITER_LOCK } from './system/writer-lock/writer-lock.providers';

async function controllerWith(lock?: {
  isHealthy(): boolean;
  readonly state: string;
}): Promise<AppController> {
  const app: TestingModule = await Test.createTestingModule({
    controllers: [AppController],
    providers: [
      AppService,
      ...(lock ? [{ provide: WRITER_LOCK, useValue: lock }] : []),
    ],
  }).compile();
  return app.get<AppController>(AppController);
}

describe('AppController', () => {
  describe('root', () => {
    it('should return "Hello World!"', async () => {
      const appController = await controllerWith();
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('health', () => {
    it('is ok when no writer lock is configured (tests, CLIs)', async () => {
      const appController = await controllerWith();
      expect(appController.getHealth()).toEqual({ status: 'ok' });
    });

    it('is ok while the writer lock is held', async () => {
      const appController = await controllerWith({
        isHealthy: () => true,
        state: 'held',
      });
      expect(appController.getHealth()).toEqual({ status: 'ok' });
    });

    it('reports 503 once the writer lock is lost', async () => {
      const appController = await controllerWith({
        isHealthy: () => false,
        state: 'lost',
      });
      expect(() => appController.getHealth()).toThrow(
        ServiceUnavailableException,
      );
    });
  });
});
