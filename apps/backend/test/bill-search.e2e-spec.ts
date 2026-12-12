import { listenOnLoopback } from './loopback-server';
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- supertest response bodies */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomBytes, randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

const endpoint = '/api/v1/report-bills';
const required = [
  'reports.access',
  'dashboard.sales.view',
  'reports.bills.read',
];
const range = { from: '2020-01-01', to: '2024-12-31' };

describe('settled bill search with PostgreSQL', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let userId: string;
  let restaurantId: string;
  let otherRestaurantId: string;
  let branchId: string;
  let siblingId: string;
  let foreignId: string;
  let billId: string;
  let siblingBillId: string;
  let foreignBillId: string;
  let owner: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let administrator: ReturnType<typeof request.agent>;
  let administratorId: string;
  let permissionIds: string[];

  const signup = process.env.ALLOW_PUBLIC_SIGNUP;

  beforeAll(async () => {
    process.env.ALLOW_PUBLIC_SIGNUP = 'true';
    const module = await Test.createTestingModule({ imports: [AppModule] })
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
      .compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api', { exclude: [] });
    await app.init();
    await listenOnLoopback(app);
    db = app.get(PrismaService);

    const password = randomBytes(24).toString('hex') + 'Aa1!';
    async function register() {
      const email = `bill-search-${randomUUID()}@example.test`;
      const agent = request.agent(app.getHttpServer());
      await agent
        .post('/api/v1/auth/register')
        .send({
          email,
          password,
          ownerName: 'Test owner',
          restaurantName: 'Bill search fixture',
          branchName: 'Main',
        })
        .expect(201);
      await agent
        .post('/api/v1/auth/login')
        .send({ email, password })
        .expect(201);
      return {
        agent,
        user: await db.user.findFirstOrThrow({ where: { email } }),
      };
    }
    const first = await register();
    const second = await register();
    owner = first.agent;
    userId = first.user.id;
    restaurantId = first.user.restaurantId;
    otherRestaurantId = second.user.restaurantId;
    branchId = (await db.branch.findFirstOrThrow({ where: { restaurantId } }))
      .id;
    foreignId = (
      await db.branch.findFirstOrThrow({
        where: { restaurantId: otherRestaurantId },
      })
    ).id;
    siblingId = (
      await db.branch.create({ data: { restaurantId, name: 'Sibling' } })
    ).id;
    permissionIds = (
      await Promise.all(
        required.map((key) =>
          db.permission.findUniqueOrThrow({ where: { key } }),
        ),
      )
    ).map((permission) => permission.id);
    const role = await db.role.create({
      data: {
        restaurantId,
        name: 'BILL_VIEWER',
        label: 'Bill viewer',
        isSystem: false,
        permissions: {
          create: permissionIds.map((permissionId) => ({ permissionId })),
        },
      },
    });
    const email = `bill-viewer-${randomUUID()}@example.test`;
    await db.user.create({
      data: {
        email,
        restaurantId,
        roleId: role.id,
        name: 'Report viewer',
        passwordHash: first.user.passwordHash,
        branches: { create: { branchId } },
      },
    });
    viewer = request.agent(app.getHttpServer());
    await viewer
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(201);

    const administratorRole = await db.role.findFirstOrThrow({
      where: { restaurantId, name: 'ADMINISTRATOR' },
    });
    const administratorEmail = `bill-admin-${randomUUID()}@example.test`;
    const administratorUser = await db.user.create({
      data: {
        email: administratorEmail,
        restaurantId,
        roleId: administratorRole.id,
        name: 'Bill search administrator',
        passwordHash: first.user.passwordHash,
      },
    });
    administratorId = administratorUser.id;
    await db.userPermissionOverride.create({
      data: {
        userId: administratorId,
        permissionId: permissionIds[2],
        effect: 'GRANT',
      },
    });
    administrator = request.agent(app.getHttpServer());
    await administrator
      .post('/api/v1/auth/login')
      .send({ email: administratorEmail, password })
      .expect(201);

    const billedAt = new Date('2024-12-01T12:00:00Z');
    const category = await db.menuCategory.create({
      data: { branchId, name: 'Fixture category' },
    });
    const item = await db.menuItem.create({
      data: {
        branchId,
        categoryId: category.id,
        name: 'Fixture item',
        price: 120,
      },
    });
    billId = (
      await db.order.create({
        data: {
          branchId,
          orderNumber: 'BILL-001',
          status: 'PAID',
          billedAt,
          createdById: userId,
          totalAmount: 120,
          taxAmount: 10,
          guestName: 'Private guest',
          notes: 'Private memo',
          items: {
            create: {
              menuItemId: item.id,
              nameSnapshot: 'Historical item',
              quantity: 2,
              unitPriceSnapshot: 60,
              taxRateSnapshot: 8,
              lineTotal: 120,
              kitchenNote: 'Private kitchen note',
            },
          },
        },
      })
    ).id;
    await db.order.createMany({
      data: [
        {
          branchId,
          orderNumber: 'BILL-002',
          status: 'PAID',
          billedAt,
          createdById: userId,
        },
        {
          branchId,
          orderNumber: 'NULL-DATE',
          status: 'PAID',
          createdById: userId,
        },
        {
          branchId,
          orderNumber: 'OPEN-BILL',
          status: 'OPEN',
          billedAt,
          createdById: userId,
        },
        {
          branchId,
          orderNumber: 'CANCELLED-BILL',
          status: 'CANCELLED',
          billedAt,
          createdById: userId,
        },
      ],
    });
    siblingBillId = (
      await db.order.create({
        data: {
          branchId: siblingId,
          orderNumber: 'SIBLING',
          status: 'PAID',
          billedAt,
          createdById: userId,
        },
      })
    ).id;
    foreignBillId = (
      await db.order.create({
        data: {
          branchId: foreignId,
          orderNumber: 'FOREIGN',
          status: 'PAID',
          billedAt,
          createdById: second.user.id,
        },
      })
    ).id;
  }, 45_000);

  afterAll(async () => {
    if (signup === undefined) delete process.env.ALLOW_PUBLIC_SIGNUP;
    else process.env.ALLOW_PUBLIC_SIGNUP = signup;
    if (!db) return;
    try {
      const restaurants = [restaurantId, otherRestaurantId].filter(Boolean);
      const branches = await db.branch.findMany({
        where: { restaurantId: { in: restaurants } },
        select: { id: true },
      });
      await db.order.deleteMany({
        where: { branchId: { in: branches.map(({ id }) => id) } },
      });
      await db.restaurant.deleteMany({ where: { id: { in: restaurants } } });
    } finally {
      await app.close();
    }
  });

  it('does not seed an automatic owner grant and applies live DENY for every required permission', async () => {
    const query = { ...range, branchId };
    await owner.get(endpoint).query(query).expect(403);
    await db.userPermissionOverride.create({
      data: { userId, permissionId: permissionIds[2], effect: 'GRANT' },
    });
    try {
      await owner.get(endpoint).query(query).expect(200);
      await db.userBranch.delete({
        where: { userId_branchId: { userId, branchId } },
      });
      try {
        await owner.get(endpoint).query(query).expect(404);
        await owner
          .get(`${endpoint}/${billId}`)
          .query({ branchId })
          .expect(404);
      } finally {
        await db.userBranch.create({ data: { userId, branchId } });
      }
    } finally {
      await db.userPermissionOverride.delete({
        where: {
          userId_permissionId: { userId, permissionId: permissionIds[2] },
        },
      });
    }
    const reader = await db.user.findFirstOrThrow({
      where: { restaurantId, name: 'Report viewer' },
    });
    for (const permissionId of permissionIds) {
      await db.userPermissionOverride.create({
        data: { userId: reader.id, permissionId, effect: 'DENY' },
      });
      try {
        await viewer.get(endpoint).query(query).expect(403);
        await viewer
          .get(`${endpoint}/${billId}`)
          .query({ branchId })
          .expect(403);
      } finally {
        await db.userPermissionOverride.delete({
          where: { userId_permissionId: { userId: reader.id, permissionId } },
        });
      }
    }
  });

  it('requires a live branch assignment even for an explicitly granted administrator', async () => {
    await administrator
      .get(`${endpoint}/presets`)
      .query({ branchId })
      .expect(404);
    await administrator
      .get(endpoint)
      .query({ ...range, branchId })
      .expect(404);
    await administrator
      .get(`${endpoint}/${billId}`)
      .query({ branchId })
      .expect(404);

    await db.userBranch.create({ data: { userId: administratorId, branchId } });
    try {
      await administrator
        .get(`${endpoint}/presets`)
        .query({ branchId })
        .expect(200);
      await administrator
        .get(endpoint)
        .query({ ...range, branchId })
        .expect(200);
      await administrator
        .get(`${endpoint}/${billId}`)
        .query({ branchId })
        .expect(200);
    } finally {
      await db.userBranch.delete({
        where: { userId_branchId: { userId: administratorId, branchId } },
      });
    }
    await administrator
      .get(endpoint)
      .query({ ...range, branchId })
      .expect(404);
  });

  it('uses PAID and billedAt, omits private fields, and pages equal timestamps without repeats', async () => {
    const query = { ...range, branchId, limit: 1 };
    const first = await viewer.get(endpoint).query(query).expect(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body.missingBilledAt).toBe(1);
    const second = await viewer
      .get(endpoint)
      .query({ ...query, cursor: first.body.nextCursor })
      .expect(200);
    expect(
      [
        first.body.bills[0].orderNumber,
        second.body.bills[0].orderNumber,
      ].sort(),
    ).toEqual(['BILL-001', 'BILL-002']);
    expect(second.body.nextCursor).toBeNull();
    await viewer
      .get(endpoint)
      .query({ ...query, number: 'BILL-001', cursor: first.body.nextCursor })
      .expect(400);
    await viewer
      .get(endpoint)
      .query({ ...query, cursor: first.body.nextCursor + 'x' })
      .expect(400);
    const exact = await viewer
      .get(endpoint)
      .query({ ...range, branchId, number: 'BILL-001' })
      .expect(200);
    expect(exact.body.bills).toHaveLength(1);
    const detail = await viewer
      .get(`${endpoint}/${billId}`)
      .query({ branchId })
      .expect(200);
    expect(Object.keys(detail.body as Record<string, unknown>).sort()).toEqual([
      'billedAt',
      'discountAmount',
      'id',
      'items',
      'orderNumber',
      'status',
      'subtotal',
      'taxAmount',
      'totalAmount',
    ]);
    expect(detail.body.items).toEqual([
      {
        nameSnapshot: 'Historical item',
        quantity: 2,
        unitPriceSnapshot: '60',
        taxRateSnapshot: '8',
        lineTotal: '120',
      },
    ]);
  });

  it('fails closed for unassigned, foreign, and missing bills and preserves order/export gates', async () => {
    await viewer
      .get(endpoint)
      .query({ ...range, branchId: siblingId })
      .expect(404);
    await viewer
      .get(endpoint)
      .query({ ...range, branchId: foreignId })
      .expect(404);
    await viewer
      .get(`${endpoint}/${siblingBillId}`)
      .query({ branchId: siblingId })
      .expect(404);
    await viewer
      .get(`${endpoint}/${foreignBillId}`)
      .query({ branchId })
      .expect(404);
    await viewer.get(`${endpoint}/unknown`).query({ branchId }).expect(404);
    await viewer
      .post('/api/v1/orders')
      .query({ branchId })
      .send({})
      .expect(403);
    await viewer
      .get('/api/v1/reports/sales-daily/export')
      .query({ ...range, branchId })
      .expect(403);
    await viewer
      .get('/api/v1/reports/sales-daily')
      .query({ ...range, branchId })
      .expect(400);
    await viewer
      .get(endpoint)
      .query({ ...range, branchId, limit: 101 })
      .expect(400);
  });
  it('bounds a five-year query against a synthetic settled-bill history', async () => {
    await db.$executeRaw`
      INSERT INTO orders (id, "branchId", "orderNumber", status, "createdById", "billedAt", "updatedAt")
      SELECT 'history-' || ${branchId} || '-' || n, ${branchId}, 'HISTORY-' || n,
             'PAID'::"OrderStatus", ${userId},
             timestamp '2020-01-01' + n * interval '2 hours', now()
      FROM generate_series(1, 21900) AS n
    `;
    try {
      const plans = await db.$queryRaw<{ 'QUERY PLAN': string }[]>`
        EXPLAIN (ANALYZE, BUFFERS)
        SELECT id, "orderNumber", "billedAt", status, subtotal, "discountAmount", "taxAmount", "totalAmount"
        FROM orders
        WHERE "branchId" = ${branchId} AND status = 'PAID'::"OrderStatus"
          AND "billedAt" >= timestamp '2019-12-31 18:30:00' AND "billedAt" < timestamp '2024-12-31 18:30:00'
        ORDER BY "billedAt" DESC, id DESC LIMIT 101
      `;
      expect(plans[0]['QUERY PLAN']).toMatch(/Limit .*rows=101/);
      expect(plans.at(-1)?.['QUERY PLAN']).toMatch(/Execution Time:/);
      const response = await viewer
        .get(endpoint)
        .query({ ...range, branchId, limit: 100 })
        .expect(200);
      expect(response.body.bills).toHaveLength(100);
      expect(response.body.nextCursor).toEqual(expect.any(String));
      expect(Buffer.byteLength(response.text)).toBeLessThan(1024 * 1024);
    } finally {
      await db.order.deleteMany({
        where: { branchId, orderNumber: { startsWith: 'HISTORY-' } },
      });
    }
  }, 30_000);

  // An exclusive table lock would block unrelated CI suites sharing Postgres.
  // Opt in only when this suite owns a disposable database and runs serially.
  const isolated =
    process.env.BILL_SEARCH_ISOLATED_DB_E2E === '1' ? it : it.skip;
  isolated(
    'returns a bounded error if a PostgreSQL lookup is blocked',
    async () => {
      await db.$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE orders IN ACCESS EXCLUSIVE MODE`;
          await viewer
            .get(endpoint)
            .query({ ...range, branchId })
            .expect(503);
        },
        { timeout: 12_000 },
      );
    },
    15_000,
  );
});
