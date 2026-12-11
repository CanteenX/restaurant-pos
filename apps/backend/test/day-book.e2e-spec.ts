import { listenOnLoopback } from './loopback-server';
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- supertest response bodies */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { BranchTimeService } from '../src/common/services/branch-time.service';
import { AccountingModule } from '../src/modules/accounting/accounting.module';
import { PermissionsSyncService } from '../src/permissions/permissions-sync.service';
import { PrismaService } from '../src/prisma/prisma.service';

const path = '/api/v1/accounting/day-book';
const day = '2026-12-10';
const date = new Date(day);
const previousEvening = new Date('2026-12-09T18:30:00Z');
const nextDay = new Date('2026-12-10T18:30:00Z');

describe('accounting day book (PostgreSQL)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let main: ReturnType<typeof request.agent>;
  let limited: ReturnType<typeof request.agent>;
  let restaurantId: string;
  let foreignRestaurantId: string;
  let mainId: string;
  let limitedId: string;
  let branchId: string;
  let siblingId: string;
  let foreignId: string;
  let openOrderId: string;
  let paidOrderId: string;

  const signup = process.env.ALLOW_PUBLIC_SIGNUP;
  beforeAll(async () => {
    process.env.ALLOW_PUBLIC_SIGNUP = 'true';
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api', { exclude: [] });
    await app.init();
    await listenOnLoopback(app);
    db = app.get(PrismaService);
    const password = randomBytes(24).toString('hex') + 'Aa1!';
    const email = `day-book-${randomUUID()}@example.test`;
    main = request.agent(app.getHttpServer());
    await main
      .post('/api/v1/auth/register')
      .send({
        email,
        password,
        ownerName: 'Day book owner',
        restaurantName: 'Day book test',
        branchName: 'Main',
      })
      .expect(201);
    const owner = await db.user.findFirstOrThrow({ where: { email } });
    mainId = owner.id;
    restaurantId = owner.restaurantId;
    branchId = (await db.branch.findFirstOrThrow({ where: { restaurantId } }))
      .id;
    const dayBookPermission = await db.permission.findUniqueOrThrow({
      where: { key: 'accounting.daybook.view' },
    });
    const ownerQuery = { branchId, from: day, to: day };
    await main.get(path).query(ownerQuery).expect(403);
    await app.get(PermissionsSyncService).sync();
    const defaultRoleGrants = await db.rolePermission.count({
      where: {
        permissionId: dayBookPermission.id,
        role: { restaurantId, name: { in: ['OWNER', 'ADMINISTRATOR'] } },
      },
    });
    expect(defaultRoleGrants).toBe(0);
    await main.get(path).query(ownerQuery).expect(403);
    await db.userPermissionOverride.create({
      data: { userId: mainId, permissionId: dayBookPermission.id, effect: 'GRANT' },
    });
    siblingId = (
      await db.branch.create({ data: { restaurantId, name: 'Other branch' } })
    ).id;
    foreignRestaurantId = (
      await db.restaurant.create({ data: { name: 'Foreign restaurant' } })
    ).id;
    foreignId = (
      await db.branch.create({
        data: { restaurantId: foreignRestaurantId, name: 'Foreign' },
      })
    ).id;

    const permissions = await db.permission.findMany({
      where: {
        key: {
          in: [
            'reports.access',
            'accounting.daybook.view',
            'dashboard.sales.view',
            'data.export',
            'expenses.approve',
            'audit_log.view',
          ],
        },
      },
    });
    const role = await db.role.create({
      data: {
        restaurantId,
        name: 'DAY_BOOK_LIMITED',
        label: 'Limited viewer',
        isSystem: false,
        permissions: {
          create: permissions.map(({ id }) => ({ permissionId: id })),
        },
      },
    });
    const limitedEmail = `day-book-limited-${randomUUID()}@example.test`;
    limitedId = (
      await db.user.create({
        data: {
          name: 'Limited viewer',
          email: limitedEmail,
          restaurantId,
          roleId: role.id,
          passwordHash: owner.passwordHash,
          branches: { create: { branchId } },
        },
      })
    ).id;
    limited = request.agent(app.getHttpServer());
    await limited
      .post('/api/v1/auth/login')
      .send({ email: limitedEmail, password })
      .expect(201);

    const orders = await Promise.all(
      (['OPEN', 'BILLED', 'PAID', 'CANCELLED'] as const).map((status) =>
        db.order.create({
          data: {
            branchId,
            createdById: mainId,
            orderNumber: `DAY-${status}`,
            status,
          },
        }),
      ),
    );
    [openOrderId, , paidOrderId] = orders.map(({ id }) => id);
    const foreign = await db.order.create({
      data: {
        branchId: foreignId,
        createdById: mainId,
        orderNumber: 'PRIVATE-FOREIGN',
      },
    });
    await db.payment.createMany({
      data: [
        {
          orderId: openOrderId,
          method: 'CASH',
          amount: '10.25',
          tendered: '50.00',
          createdAt: previousEvening,
          reference: 'gateway-private',
        },
        {
          orderId: openOrderId,
          method: 'CARD',
          amount: '1.20',
          createdAt: previousEvening,
        },
        {
          orderId: orders[1].id,
          method: 'UPI',
          amount: '9.75',
          createdAt: previousEvening,
        },
        {
          orderId: paidOrderId,
          method: 'GIFT_CARD',
          amount: '3.01',
          createdAt: previousEvening,
        },
        {
          orderId: paidOrderId,
          method: 'STORE_CREDIT',
          amount: '2.10',
          createdAt: previousEvening,
        },
        {
          orderId: orders[3].id,
          method: 'WALLET',
          amount: '4.00',
          createdAt: previousEvening,
        },
        {
          orderId: openOrderId,
          method: 'OTHER',
          amount: '90.00',
          createdAt: nextDay,
        },
        {
          orderId: foreign.id,
          method: 'CASH',
          amount: '900.00',
          createdAt: previousEvening,
        },
      ],
    });
    await db.refund.createMany({
      data: [
        {
          orderId: openOrderId,
          createdById: mainId,
          method: 'CASH',
          amount: '0.25',
          createdAt: previousEvening,
        },
        {
          orderId: orders[3].id,
          createdById: mainId,
          method: 'WALLET',
          amount: '0.50',
          createdAt: previousEvening,
        },
      ],
    });
    const expense = await db.expense.create({
      data: {
        branchId,
        createdById: mainId,
        spentOn: date,
        category: 'Approved float expense',
        amount: '2.50',
        status: 'APPROVED',
      },
    });
    await db.expense.createMany({
      data: [
        {
          branchId,
          createdById: mainId,
          spentOn: date,
          category: 'Till expense',
          amount: '1.50',
          paidFromCash: true,
        },
        {
          branchId,
          createdById: mainId,
          spentOn: date,
          category: 'Hidden pending',
          amount: '8',
          status: 'PENDING',
        },
        {
          branchId,
          createdById: mainId,
          spentOn: date,
          category: 'Hidden rejected',
          amount: '9',
          status: 'REJECTED',
        },
      ],
    });
    await db.pettyCashEntry.createMany({
      data: [
        {
          branchId,
          createdById: mainId,
          businessDate: date,
          kind: 'TOP_UP',
          fromTill: true,
          amount: '9.00',
          reason: 'Private reason',
          balanceAfter: '9',
        },
        {
          branchId,
          createdById: mainId,
          businessDate: date,
          kind: 'ADJUST',
          amount: '-0.10',
          reason: 'Count',
          balanceAfter: '8.90',
        },
        {
          branchId,
          createdById: mainId,
          businessDate: date,
          kind: 'PAYOUT',
          expenseId: expense.id,
          amount: '-2.50',
          reason: 'Expense',
          balanceAfter: '6.40',
        },
      ],
    });
    await db.cashClosing.create({
      data: {
        branchId,
        businessDate: date,
        openingFloat: '5',
        expectedCash: '10',
        countedCash: '11',
        cashSales: '70',
        variance: '1',
        closedById: mainId,
        note: 'Private closing note',
      },
    });
  }, 45_000);

  afterAll(async () => {
    if (signup === undefined) delete process.env.ALLOW_PUBLIC_SIGNUP;
    else process.env.ALLOW_PUBLIC_SIGNUP = signup;
    if (!db) return;
    try {
      const ids = [restaurantId, foreignRestaurantId].filter(Boolean);
      const branches = await db.branch.findMany({
        where: { restaurantId: { in: ids } },
        select: { id: true },
      });
      const branchIds = branches.map(({ id }) => id);
      await db.pettyCashEntry.deleteMany({
        where: { branchId: { in: branchIds } },
      });
      await db.expense.deleteMany({ where: { branchId: { in: branchIds } } });
      await db.order.deleteMany({ where: { branchId: { in: branchIds } } });
      await db.restaurant.deleteMany({ where: { id: { in: ids } } });
    } finally {
      await app.close();
    }
  });

  const range = () => ({ branchId, from: day, to: day });

  it('reconciles actual mixed tenders, partial refunds, approved expenses and non-additive cash details', async () => {
    const res = await main.get(path).query(range()).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.partial).toBe(false);
    expect(res.body.totals).toEqual({
      tenders: {
        CASH: 1000,
        CARD: 120,
        UPI: 975,
        WALLET: 350,
        BANK_TRANSFER: 0,
        OTHER: 0,
        GIFT_CARD: 301,
        STORE_CREDIT: 210,
      },
      expenses: { TILL: -150, PETTY_CASH: -250, OTHER: 0 },
      float: { topUpPaise: 900, fromTillPaise: 900, adjustmentPaise: -10 },
    });
    expect(res.body.entries).toHaveLength(13);
    expect(res.body.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'PAYOUT', amountPaise: null }),
        expect.objectContaining({
          source: 'PAYMENT',
          orderNumber: 'DAY-OPEN',
          orderId: openOrderId,
        }),
        expect.objectContaining({ source: 'PAYMENT', anomaly: true }),
        expect.objectContaining({ source: 'REFUND', anomaly: true }),
      ]),
    );
    expect(res.body.closings).toEqual([
      {
        id: expect.any(String),
        day,
        openingPaise: 500,
        expectedPaise: 1000,
        countedPaise: 1100,
        variancePaise: 100,
      },
    ]);
    expect(res.text).not.toMatch(
      /gateway-private|PRIVATE-FOREIGN|Private reason|Private closing note|Hidden pending|Hidden rejected/,
    );
    await main
      .get(`/api/v1/orders/${openOrderId}`)
      .query({ branchId })
      .expect(200);
  });

  it('filters detail and CSV by the same permissions and honors live denial and expiry', async () => {
    const result = await limited.get(path).query(range()).expect(200);
    expect(result.body.partial).toBe(true);
    expect(Object.keys(result.body.totals as object)).toEqual(['tenders']);
    expect(result.body.entries).toHaveLength(8);
    expect(result.body.closings).toBeUndefined();
    expect(result.text).not.toMatch(
      /orderId|Approved float expense|balanceAfter/,
    );
    await limited
      .get(`/api/v1/orders/${openOrderId}`)
      .query({ branchId })
      .expect(403);
    const csv = await limited
      .get(path + '/csv')
      .query(range())
      .expect(200);
    expect(csv.text).toContain('Historical records may be missing');
    expect(csv.text).toContain('DAY-OPEN');
    expect(csv.text).not.toMatch(
      /CLOSING|Approved float expense|gateway-private/,
    );

    const deny = await db.permission.findUniqueOrThrow({
      where: { key: 'dashboard.sales.view' },
    });
    await db.userPermissionOverride.create({
      data: { userId: limitedId, permissionId: deny.id, effect: 'DENY' },
    });
    try {
      const denied = await limited.get(path).query(range()).expect(200);
      expect(denied.body).toMatchObject({
        partial: true,
        entries: [],
        totals: {},
      });
      await db.userPermissionOverride.update({
        where: {
          userId_permissionId: { userId: limitedId, permissionId: deny.id },
        },
        data: { expiresAt: new Date(0) },
      });
      expect(
        (await limited.get(path).query(range()).expect(200)).body.entries,
      ).toHaveLength(8);
    } finally {
      await db.userPermissionOverride.delete({
        where: {
          userId_permissionId: { userId: limitedId, permissionId: deny.id },
        },
      });
    }
    for (const key of [
      'data.export',
      'reports.access',
      'accounting.daybook.view',
    ]) {
      const permission = await db.permission.findUniqueOrThrow({
        where: { key },
      });
      await db.userPermissionOverride.create({
        data: {
          userId: limitedId,
          permissionId: permission.id,
          effect: 'DENY',
        },
      });
      try {
        await limited
          .get(path + '/csv')
          .query(range())
          .expect(403);
        await limited
          .get(path)
          .query(range())
          .expect(key === 'data.export' ? 200 : 403);
      } finally {
        await db.userPermissionOverride.delete({
          where: {
            userId_permissionId: {
              userId: limitedId,
              permissionId: permission.id,
            },
          },
        });
      }
    }
  }, 20_000);

  it('omits payout references and closings when accounting is denied', async () => {
    const permission = await db.permission.findUniqueOrThrow({
      where: { key: 'accounting.manage' },
    });
    const identity = { userId: mainId, permissionId: permission.id };
    await db.userPermissionOverride.create({
      data: { ...identity, effect: 'DENY' },
    });
    try {
      const result = await main.get(path).query(range()).expect(200);
      expect(result.body.partial).toBe(true);
      expect(result.body.totals.float.topUpPaise).toBe(900);
      expect(result.body.totals.expenses).toBeUndefined();
      expect(result.body.closings).toBeUndefined();
      expect(result.text).not.toMatch(/PAYOUT|Approved float expense/);
    } finally {
      await db.userPermissionOverride.delete({
        where: { userId_permissionId: identity },
      });
    }
  });

  it('rejects unassigned and foreign branches, malformed dates and 32-day ranges', async () => {
    for (const wrong of [siblingId, foreignId]) {
      await main
        .get(path)
        .query({ ...range(), branchId: wrong })
        .expect(404);
      await main
        .get(path + '/csv')
        .query({ ...range(), branchId: wrong })
        .expect(404);
    }
    await main
      .get(path)
      .query({ ...range(), from: '2026-11-09' })
      .expect(400);
    await main
      .get(path)
      .query({ ...range(), from: '2026-02-29' })
      .expect(400);
    await main
      .get(path)
      .query({ ...range(), from: '2026-11-10' })
      .expect(200);
  });

  it('keeps backdated concurrent inserts out of the current snapshot', async () => {
    const branchTime = app
      .select(AccountingModule)
      .get(BranchTimeService, { strict: true });
    const unmockedBranchTime = new BranchTimeService(db);
    let inserted: string | undefined;
    const spy = jest
      .spyOn(branchTime, 'tzForBranch')
      .mockImplementationOnce(async (...args) => {
        inserted = (
          await db.payment.create({
            data: {
              orderId: openOrderId,
              method: 'BANK_TRANSFER',
              amount: '1.00',
              createdAt: previousEvening,
            },
          })
        ).id;
        return unmockedBranchTime.tzForBranch(...args);
      });
    try {
      const old = await main.get(path).query(range()).expect(200);
      expect(old.body.totals.tenders.BANK_TRANSFER).toBe(0);
      const fresh = await main.get(path).query(range()).expect(200);
      expect(fresh.body.totals.tenders.BANK_TRANSFER).toBe(100);
    } finally {
      spy.mockRestore();
      if (inserted) await db.payment.delete({ where: { id: inserted } });
    }
  });

  it('enforces a combined limit of 100 and omits hidden rows from the limit', async () => {
    const businessDay = '2026-12-12';
    const businessDate = new Date(businessDay);
    const query = { branchId, from: businessDay, to: businessDay };
    await db.expense.createMany({
      data: Array.from({ length: 100 }, () => ({
        branchId,
        createdById: mainId,
        spentOn: businessDate,
        category: 'Boundary fixture',
        amount: '0.01',
      })),
    });
    const accepted = await main.get(path).query(query).expect(200);
    expect(accepted.body.entries).toHaveLength(100);
    const added = await db.payment.create({
      data: {
        orderId: openOrderId,
        amount: '0.01',
        method: 'CARD',
        createdAt: businessDate,
      },
    });
    try {
      await main.get(path).query(query).expect(413);
      await main
        .get(path + '/csv')
        .query(query)
        .expect(413);
      const partial = await limited.get(path).query(query).expect(200);
      expect(partial.body.entries).toHaveLength(1);
    } finally {
      await db.payment.delete({ where: { id: added.id } });
      await db.expense.deleteMany({
        where: { branchId, spentOn: businessDate },
      });
    }
  });

  it('does not reconstruct deleted money movements from audit history', async () => {
    const before = await limited
      .get(path + '/csv')
      .query(range())
      .expect(200);
    expect(before.text).toContain('DAY-PAID');
    await db.order.delete({ where: { id: paidOrderId } });
    const after = await limited
      .get(path + '/csv')
      .query(range())
      .expect(200);
    expect(after.text).not.toContain('DAY-PAID');
    expect(after.text).toContain('Historical records may be missing');
  });
  it('does not lose a recorded payment by cancelling a partially paid order', async () => {
    await main
      .post(`/api/v1/orders/${openOrderId}/cancel`)
      .query({ branchId })
      .send({})
      .expect(400);
    const result = await main.get(path).query(range()).expect(200);
    expect(result.body.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'PAYMENT',
          orderId: openOrderId,
          amountPaise: 1025,
        }),
      ]),
    );
  });

  it('rejects a response above 1 MiB without returning its financial rows', async () => {
    const item = await db.expense.create({
      data: {
        branchId,
        createdById: mainId,
        spentOn: date,
        category: 'x'.repeat(1024 * 1024),
        amount: '0.01',
      },
    });
    try {
      const result = await main.get(path).query(range()).expect(413);
      expect(result.body.entries).toBeUndefined();
      await main
        .get(path + '/csv')
        .query(range())
        .expect(413);
    } finally {
      await db.expense.delete({ where: { id: item.id } });
    }
  });

  it('can use the existing branch and source indexes for daily payments', async () => {
    const plans = await db.$transaction(
      async (tx): Promise<{ 'QUERY PLAN': string }[]> => {
        await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
        return tx.$queryRaw<{ 'QUERY PLAN': string }[]>`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT p.id FROM payments p JOIN orders o ON o.id = p."orderId"
          JOIN branches b ON b.id = o."branchId"
        WHERE b.id = ${branchId} AND b."restaurantId" = ${restaurantId}
          AND p."createdAt" >= ${previousEvening} AND p."createdAt" < ${nextDay}
        ORDER BY p."createdAt", p.id LIMIT 101
      `;
      },
    );
    const plan = plans.map((row) => row['QUERY PLAN']).join('\n');
    expect(plan).toMatch(/Index.*orders_branchId/);
    expect(plan).toMatch(/Index.*payments_orderId/);
  });

  // An exclusive table lock is allowed only on a dedicated disposable DB.
  const isolated = process.env.DAY_BOOK_ISOLATED_DB_E2E === '1' ? it : it.skip;
  isolated(
    'bounds a blocked PostgreSQL payment read',
    async () => {
      await db.$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE payments IN ACCESS EXCLUSIVE MODE`;
          await main.get(path).query(range()).expect(503);
        },
        { timeout: 12_000 },
      );
    },
    15_000,
  );
});
