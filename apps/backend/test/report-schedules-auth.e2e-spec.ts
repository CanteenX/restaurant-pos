import { listenOnLoopback } from './loopback-server';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import * as bcrypt from 'bcrypt';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { EmailService } from '../src/modules/email/email.service';
import { EmailTemplatesService } from '../src/modules/email/templates/email-templates.service';
import { ReportSchedulesService } from '../src/modules/reports/report-schedules.service';
import { PrismaService } from '../src/prisma/prisma.service';

describe('report schedules authorization (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let restaurantId: string;
  let branchId: string;
  let otherBranchId: string;
  let restrictedId: string;
  let otherId: string;
  let userId: string;
  const sendEach = jest.fn().mockResolvedValue({ sent: 1, failed: 0 });
  let agent: ReturnType<typeof request.agent>;
  const tag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ThrottlerStorage)
      .useValue({
        increment: () =>
          Promise.resolve({
            totalHits: 1,
            timeToExpire: 60,
            isBlocked: false,
            timeToBlockExpire: 0,
          }),
      })
      .overrideProvider(EmailService)
      .useValue({ isConfigured: () => true, sendEach })
      .overrideProvider(EmailTemplatesService)
      .useValue({
        forBranch: () => () => ({
          subject: 'Scheduled report',
          text: 'Report attached',
        }),
      })
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api');
    await app.init();
    await listenOnLoopback(app);
    prisma = app.get(PrismaService);
    const restaurant = await prisma.restaurant.create({
      data: { name: `Report auth ${tag}` },
    });
    restaurantId = restaurant.id;
    const branch = await prisma.branch.create({
      data: { restaurantId, name: 'Main', address: 'Test street' },
    });
    const otherBranch = await prisma.branch.create({
      data: { restaurantId, name: 'Other', address: 'Test street' },
    });
    branchId = branch.id;
    otherBranchId = otherBranch.id;
    const permissions = await Promise.all(
      ['reports.access', 'data.export'].map((key) =>
        prisma.permission.upsert({
          where: { key },
          update: {},
          create: { key, label: key, category: 'Reports' },
        }),
      ),
    );
    const role = await prisma.role.create({
      data: {
        restaurantId,
        name: `REPORT_${tag}`,
        label: 'Report test',
        permissions: {
          create: permissions.map((p) => ({ permissionId: p.id })),
        },
      },
    });
    const email = `report-${tag}@example.com`;
    const user = await prisma.user.create({
      data: {
        restaurantId,
        roleId: role.id,
        name: 'Report user',
        email,
        passwordHash: await bcrypt.hash('Password123!', 4),
        branches: { create: { branchId } },
      },
    });
    userId = user.id;
    const make = (id: string, reportKey: string) =>
      prisma.reportSchedule.create({
        data: {
          branchId: id,
          reportKey,
          frequency: 'DAILY',
          format: 'csv',
          recipients: ['test@example.com'],
        },
      });
    restrictedId = (await make(branchId, 'sales-daily')).id;
    otherId = (await make(otherBranchId, 'sales-daily')).id;
    await make(branchId, 'waste');
    agent = request.agent(app.getHttpServer());
    await agent
      .post('/api/v1/auth/login')
      .send({ email, password: 'Password123!' })
      .expect(201);
  });

  afterAll(async () => {
    await prisma.reportSchedule.deleteMany({
      where: { branchId: { in: [branchId, otherBranchId] } },
    });
    await prisma.user.deleteMany({ where: { restaurantId } });
    await prisma.role.deleteMany({ where: { restaurantId } });
    await prisma.restaurant.delete({ where: { id: restaurantId } });
    await app.close();
  });

  it('filters restricted schedules and denies actions without the target report permission', async () => {
    const base = `/api/v1/report-schedules`;
    const list = await agent.get(base).query({ branchId }).expect(200);
    const listBody = list.body as { schedules: { reportKey: string }[] };
    expect(listBody.schedules.map((schedule) => schedule.reportKey)).toEqual([
      'waste',
    ]);
    await agent
      .patch(`${base}/${restrictedId}`)
      .query({ branchId })
      .send({ isActive: false })
      .expect(404);
    await agent
      .post(`${base}/${restrictedId}/send`)
      .query({ branchId })
      .expect(404);
    await agent
      .delete(`${base}/${restrictedId}`)
      .query({ branchId })
      .expect(404);
    await agent.post(`${base}/${otherId}/send`).query({ branchId }).expect(404);
  });

  it('creates, delivers, toggles, and deletes an allowed schedule', async () => {
    const base = '/api/v1/report-schedules';
    const created = await agent
      .post(base)
      .query({ branchId })
      .send({
        reportKey: 'waste',
        frequency: 'DAILY',
        format: 'csv',
        recipients: ['fixture@example.com'],
      })
      .expect(201);
    const body = created.body as { id: string; creatorId: string };
    expect(body.creatorId).toBe(userId);
    await agent.post(`${base}/${body.id}/send`).query({ branchId }).expect(201);
    expect(sendEach).toHaveBeenCalledTimes(1);
    await agent
      .patch(`${base}/${body.id}`)
      .query({ branchId })
      .send({ isActive: false })
      .expect(200);
    await agent
      .patch(`${base}/${body.id}`)
      .query({ branchId })
      .send({ isActive: true })
      .expect(200);
    await agent.delete(`${base}/${body.id}`).query({ branchId }).expect(200);
  });
  it.each(['revoked', 'disabled', 'unassigned', 'legacy'] as const)(
    'denies and audits delivery when creator is %s',
    async (caseName) => {
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
      });
      const permission = await prisma.permission.findUniqueOrThrow({
        where: { key: 'reports.access' },
      });
      const schedule = await prisma.reportSchedule.create({
        data: {
          branchId: caseName === 'unassigned' ? otherBranchId : branchId,
          creatorId: caseName === 'legacy' ? null : userId,
          reportKey: 'waste',
          frequency: 'DAILY',
          format: 'csv',
          recipients: ['fixture@example.com'],
        },
      });
      if (caseName === 'revoked') {
        await prisma.userPermissionOverride.create({
          data: { userId, permissionId: permission.id, effect: 'DENY' },
        });
      }
      if (caseName === 'disabled') {
        await prisma.user.update({
          where: { id: userId },
          data: { isActive: false },
        });
      }
      try {
        sendEach.mockClear();
        await expect(
          app.get(ReportSchedulesService).deliver(schedule, '2026-12-10'),
        ).rejects.toThrow('Schedule creator no longer has access');
        expect(sendEach).not.toHaveBeenCalled();
        expect(
          await prisma.reportSchedule.findUnique({
            where: { id: schedule.id },
          }),
        ).toMatchObject({ isActive: false, lastSentAt: null });
        expect(
          await prisma.auditLog.count({
            where: {
              entityId: schedule.id,
              action: 'report_schedule.delivery_denied',
            },
          }),
        ).toBe(1);
      } finally {
        await prisma.auditLog.deleteMany({ where: { entityId: schedule.id } });
        await prisma.reportSchedule.delete({ where: { id: schedule.id } });
        await prisma.userPermissionOverride.deleteMany({
          where: { userId, permissionId: permission.id },
        });
        await prisma.user.update({
          where: { id: userId },
          data: { isActive: user.isActive },
        });
      }
    },
  );
});
