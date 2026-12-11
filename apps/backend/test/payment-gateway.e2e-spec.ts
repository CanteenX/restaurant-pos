/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- supertest bodies are untyped by design */
// Online payment through the mock gateway: attempt -> signed confirmation ->
// order settled exactly once. Self-contained (registers its own restaurants),
// so it runs on a freshly migrated DB with no seed and no opt-in flag.
//   DATABASE_URL=... JWT_SECRET=x pnpm test:e2e -- --runInBand payment-gateway
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import {
  MOCK_DECLINE_PAISE,
  MOCK_NETWORK_ERROR_PAISE,
  MockPaymentGateway,
  signMockWebhook,
} from './../src/integration-hub/payments/mock-gateway';
import { unsettledGatewayReservation } from './../src/integration-hub/payments/payment-gateway';
import { PaymentGatewayService } from './../src/integration-hub/payments/payment-gateway.service';
import { getProvider } from './../src/integration-hub/providers/registry';
import { PermissionsSyncService } from './../src/permissions/permissions-sync.service';
import { PrismaService } from './../src/prisma/prisma.service';
import { holdLocks, lockRows, waitQueued } from './lock-barrier';
import { listenOnLoopback } from './loopback-server';

const tag = randomUUID().slice(0, 6);
const PASSWORD = 'Password123!';
const SECRET = `mock_${tag}_0123456789abcdef`;
const P = '/api/v1/payment-gateway';
type Agent = ReturnType<typeof request.agent>;

describe('Payment gateway (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let owner: Agent;
  let other: Agent;
  let q: string;
  let restaurantId: string;
  let categoryId: string;
  let previousSignup: string | undefined;

  const login = async (email: string) => {
    const a = request.agent(app.getHttpServer());
    await a
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(201);
    return a;
  };
  const registerRestaurant = async (name: string) => {
    const email = `pg-${name}-${tag}@example.com`;
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        ownerName: `Owner ${name}`,
        email,
        password: PASSWORD,
        restaurantName: `PG ${name} ${tag}`,
        branchName: 'Main',
      })
      .expect(201);
    const agent = await login(email);
    const branchId = (await agent.get('/api/v1/branches').expect(200)).body[0]
      .id as string;
    return { agent, branchId };
  };
  const newOrder = async (price: number) => {
    const item = (
      await owner
        .post(`/api/v1/menu/items${q}`)
        .send({
          categoryId,
          name: `Dish-${price}-${randomUUID().slice(0, 4)}`,
          price,
          taxRatePercent: 0,
        })
        .expect(201)
    ).body;
    return (
      await owner
        .post(`/api/v1/orders${q}`)
        .send({
          type: 'TAKEAWAY',
          guestName: 'Walk-in',
          items: [{ menuItemId: item.id, quantity: 1, modifierIds: [] }],
        })
        .expect(201)
    ).body.id as string;
  };
  const attempt = (orderId: string, body: object = {}) =>
    owner.post(`${P}/orders/${orderId}/attempts${q}`).send({
      provider: 'mock-gateway',
      idempotencyKey: randomUUID(),
      ...body,
    });
  const webhook = (body: object, secret = SECRET) => {
    const raw = JSON.stringify(body);
    return request(app.getHttpServer())
      .post(`${P}/webhook/${restaurantId}/mock-gateway`)
      .set('Content-Type', 'application/json')
      .set('X-Mock-Signature', signMockWebhook(secret, raw))
      .send(raw);
  };
  const payments = (orderId: string) =>
    prisma.payment.findMany({ where: { orderId } });

  beforeAll(async () => {
    previousSignup = process.env.ALLOW_PUBLIC_SIGNUP;
    process.env.ALLOW_PUBLIC_SIGNUP = 'true';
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
      .compile();
    app = mod.createNestApplication({ rawBody: true });
    app.use(cookieParser());
    app.setGlobalPrefix('api', { exclude: [] });
    await app.init();
    await listenOnLoopback(app);
    prisma = app.get(PrismaService);

    const a = await registerRestaurant('a');
    owner = a.agent;
    q = `?branchId=${a.branchId}`;
    restaurantId = (
      await prisma.branch.findUniqueOrThrow({ where: { id: a.branchId } })
    ).restaurantId;
    other = (await registerRestaurant('b')).agent;
    categoryId = (
      await owner
        .post(`/api/v1/menu/categories${q}`)
        .send({ name: `Mains ${tag}` })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    if (previousSignup === undefined) delete process.env.ALLOW_PUBLIC_SIGNUP;
    else process.env.ALLOW_PUBLIC_SIGNUP = previousSignup;
    await app.close();
  });

  it('refuses a payment until the gateway is connected', async () => {
    const orderId = await newOrder(250.5);
    await attempt(orderId).expect(400);
    await attempt(orderId, { provider: 'zomato' }).expect(404);
    await owner
      .put('/api/v1/integration-hub/mock-gateway')
      .send({ credentials: { webhookSecret: SECRET } })
      .expect(200);
  });

  it('creates an attempt for the server-computed balance, idempotently', async () => {
    const orderId = await newOrder(250.5);
    const key = randomUUID();
    const first = await attempt(orderId, { idempotencyKey: key }).expect(201);
    expect(first.body).toMatchObject({
      status: 'PENDING',
      amount: '250.50',
      method: 'UPI',
      settled: false,
    });
    expect(first.body.externalId).toMatch(/^mock_pay_/);
    expect(first.body.action.value).toContain('am=250.50');
    const again = await attempt(orderId, { idempotencyKey: key }).expect(201);
    expect(again.body.id).toBe(first.body.id);
    expect(await prisma.gatewayPayment.count({ where: { orderId } })).toBe(1);
    // Not more than is owed.
    await attempt(orderId, { amount: 250.51 }).expect(400);
  });

  it('confirmation settles the order once; repeats are a no-op', async () => {
    const orderId = await newOrder(250.5);
    const a = (await attempt(orderId).expect(201)).body;

    await webhook(
      { externalId: a.externalId, status: 'SUCCEEDED' },
      'x'.repeat(24),
    ).expect(401);
    expect(await payments(orderId)).toHaveLength(0);

    const ok = await webhook({
      externalId: a.externalId,
      status: 'SUCCEEDED',
    }).expect(200);
    expect(ok.body).toMatchObject({ status: 'SUCCEEDED', settled: true });

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(order.status).toBe('PAID');
    let rows = await payments(orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      method: 'UPI',
      reference: `mock-gateway:${a.externalId}`,
    });
    expect(rows[0].amount.toFixed(2)).toBe('250.50');

    await webhook({ externalId: a.externalId, status: 'SUCCEEDED' }).expect(
      200,
    );
    await webhook({ externalId: a.externalId, status: 'FAILED' }).expect(200);
    const polled = await owner
      .post(`${P}/attempts/${a.id}/refresh`)
      .expect(201);
    expect(polled.body).toMatchObject({ status: 'SUCCEEDED', settled: true });
    rows = await payments(orderId);
    expect(rows).toHaveLength(1);

    await attempt(orderId).expect(400); // the bill is closed
  });

  it('concurrent confirmations still record one payment', async () => {
    const orderId = await newOrder(120);
    const a = (await attempt(orderId).expect(201)).body;
    const body = { externalId: a.externalId, status: 'SUCCEEDED' };
    const res = await Promise.all([
      webhook(body),
      webhook(body),
      webhook(body),
    ]);
    for (const r of res) expect(r.status).toBe(200);
    expect(await payments(orderId)).toHaveLength(1);
    const row = await prisma.gatewayPayment.findUniqueOrThrow({
      where: { id: a.id },
    });
    expect(row.paymentId).not.toBeNull();
    expect(row.settlementError).toBeNull();
  });

  it('a part payment leaves the rest of the bill open', async () => {
    const orderId = await newOrder(300);
    const a = (await attempt(orderId, { amount: 100 }).expect(201)).body;
    expect(a.amount).toBe('100.00');
    await webhook({ externalId: a.externalId, status: 'SUCCEEDED' }).expect(
      200,
    );
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(order.status).toBe('OPEN');
    expect(await payments(orderId)).toHaveLength(1);
    const rest = (await attempt(orderId).expect(201)).body;
    expect(rest.amount).toBe('200.00');
  });

  it('maps a decline to FAILED and touches nothing on the order', async () => {
    const orderId = await newOrder(MOCK_DECLINE_PAISE / 100);
    const a = (await attempt(orderId).expect(201)).body;
    expect(a).toMatchObject({ status: 'FAILED', failureCode: 'DECLINED' });
    expect(await payments(orderId)).toHaveLength(0);
  });

  it('flags a success that arrives after the bill was closed another way', async () => {
    const orderId = await newOrder(80);
    const a = (await attempt(orderId).expect(201)).body;
    await owner
      .post(`/api/v1/orders/${orderId}/checkout${q}`)
      .send({ payments: [{ method: 'CASH', amount: 80 }] })
      .expect(409);
    // The cashier confirms the guest paid cash; the QR stays tracked.
    await owner
      .post(`/api/v1/orders/${orderId}/checkout${q}`)
      .send({
        payments: [{ method: 'CASH', amount: 80 }],
        overrideOpenGatewayQr: true,
      })
      .expect(201);
    await webhook({ externalId: a.externalId, status: 'SUCCEEDED' }).expect(
      200,
    );
    const view = (await owner.get(`${P}/attempts/${a.id}`).expect(200)).body;
    expect(view.status).toBe('SUCCEEDED');
    expect(view.settled).toBe(false);
    expect(view.settlementError).toBeTruthy();
    expect(await payments(orderId)).toHaveLength(1); // the cash only
  });

  it('flags a confirmation for a different amount and never settles it', async () => {
    const orderId = await newOrder(200);
    const a = (await attempt(orderId).expect(201)).body;
    const r = await webhook({
      externalId: a.externalId,
      status: 'SUCCEEDED',
      amountMinor: 100,
    }).expect(200);
    expect(r.body.settled).toBe(false);
    // A repeat of the bad report does not flag (or audit) it a second time.
    await webhook({
      externalId: a.externalId,
      status: 'SUCCEEDED',
      amountMinor: 100,
    }).expect(200);
    // A later, correct-looking confirmation must not settle a flagged attempt.
    await webhook({
      externalId: a.externalId,
      status: 'SUCCEEDED',
      amountMinor: 20000,
    }).expect(200);
    expect(await payments(orderId)).toHaveLength(0);
    const view = (await owner.get(`${P}/attempts/${a.id}`).expect(200)).body;
    expect(view.settlementError).toBeTruthy();
    expect(view.settled).toBe(false);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(order.status).toBe('OPEN');
    expect(
      await prisma.auditLog.count({
        where: { action: 'payment.gateway_unsettled', entityId: orderId },
      }),
    ).toBe(1);
  });

  it('acknowledges a signed webhook for an unknown payment without effect', async () => {
    const r = await webhook({
      externalId: `mock_pay_unknown_${tag}`,
      status: 'SUCCEEDED',
      amountMinor: 100,
    }).expect(200);
    expect(r.body).toMatchObject({ ok: true, ignored: true });
  });

  it('keeps attempts inside their restaurant', async () => {
    const orderId = await newOrder(50);
    const a = (await attempt(orderId).expect(201)).body;
    await other.get(`${P}/attempts/${a.id}`).expect(404);
    await other
      .post(`${P}/orders/${orderId}/attempts${q}`)
      .send({
        provider: 'mock-gateway',
        idempotencyKey: randomUUID(),
      })
      .expect(403);
  });
  describe('releasing a stuck attempt', () => {
    const RELEASE = 'payments.gateway.release';
    const release = (id: string, body: object) =>
      owner.post(`${P}/attempts/${id}/release${q}`).send(body);
    const valid = {
      reason: 'Guest paid cash; provider dashboard shows no capture',
      providerChecked: true,
    };
    const cash = (orderId: string, amount: number) =>
      owner
        .post(`/api/v1/orders/${orderId}/checkout${q}`)
        .send({ payments: [{ method: 'CASH', amount }] });
    // A create that timed out: CREATED with no provider reference.
    const stuckCreate = async () => {
      const orderId = await newOrder(MOCK_NETWORK_ERROR_PAISE / 100);
      await attempt(orderId).expect(201);
      const created = await prisma.gatewayPayment.findFirstOrThrow({
        where: { orderId },
      });
      expect(created).toMatchObject({ status: 'CREATED', externalId: null });
      // Past the window in which the create call could still be in flight.
      const a = await prisma.gatewayPayment.update({
        where: { id: created.id },
        data: { createdAt: new Date(Date.now() - 5 * 60_000) },
      });
      return { orderId, a };
    };

    it('needs an explicit grant that no role gets, even after startup sync', async () => {
      const { a } = await stuckCreate();
      await release(a.id, valid).expect(403);
      await app.get(PermissionsSyncService).sync();
      const permission = await prisma.permission.findUniqueOrThrow({
        where: { key: RELEASE },
      });
      expect(
        await prisma.rolePermission.count({
          where: { permissionId: permission.id },
        }),
      ).toBe(0);
      await release(a.id, valid).expect(403);
      const ownerUser = await prisma.user.findFirstOrThrow({
        where: { email: `pg-a-${tag}@example.com` },
      });
      await prisma.userPermissionOverride.create({
        data: {
          userId: ownerUser.id,
          permissionId: permission.id,
          effect: 'GRANT',
        },
      });
    });

    it('refuses a create that may still be in flight', async () => {
      const { a } = await stuckCreate();
      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: { createdAt: new Date() },
      });
      await release(a.id, valid).expect(409);
    });

    it('requires a reason and the provider check confirmation', async () => {
      const { a } = await stuckCreate();
      await release(a.id, { providerChecked: true }).expect(400);
      await release(a.id, { reason: '  ', providerChecked: true }).expect(400);
      await release(a.id, {
        reason: 'x'.repeat(301),
        providerChecked: true,
      }).expect(400);
      await release(a.id, { reason: valid.reason }).expect(400);
      await release(a.id, { ...valid, providerChecked: false }).expect(400);
    });

    it('unblocks checkout for a timed-out create and audits who and why', async () => {
      const { orderId, a } = await stuckCreate();
      const total = MOCK_NETWORK_ERROR_PAISE / 100;
      await cash(orderId, total).expect(409);
      const res = await release(a.id, valid).expect(201);
      expect(res.body).toMatchObject({
        id: a.id,
        settled: false,
        released: true,
        releaseReason: valid.reason,
      });
      await release(a.id, valid).expect(409); // only once
      await cash(orderId, total).expect(201);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'payment.gateway_released', entityId: orderId },
      });
      expect(audit.userId).toBeTruthy();
      expect(audit.metadata).toMatchObject({
        attemptId: a.id,
        reason: valid.reason,
        providerVerified: false,
      });
      // Releasing never records money.
      expect(await payments(orderId)).toHaveLength(1);
      expect((await payments(orderId))[0].method).toBe('CASH');
    });

    it('releases a flagged attempt the provider reports as not captured', async () => {
      const orderId = await newOrder(200);
      const a = (await attempt(orderId).expect(201)).body;
      // The gateway created the QR for a different amount (flagged at create).
      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: {
          settlementError:
            'Gateway amount must be reconciled before settlement',
        },
      });
      // The provider later closed the QR unpaid.
      (getProvider('mock-gateway') as MockPaymentGateway).simulate(
        a.externalId,
        'EXPIRED',
      );
      await cash(orderId, 200).expect(409);
      const res = await release(a.id, valid).expect(201);
      expect(res.body.released).toBe(true);
      await cash(orderId, 200).expect(201);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'payment.gateway_released', entityId: orderId },
      });
      expect(audit.metadata).toMatchObject({
        providerVerified: true,
        providerStatus: 'EXPIRED',
      });
    });

    it('refuses an attempt the provider confirms captured', async () => {
      const orderId = await newOrder(300);
      const a = (await attempt(orderId).expect(201)).body;
      await webhook({
        externalId: a.externalId,
        status: 'SUCCEEDED',
        amountMinor: 100,
      }).expect(200);
      (getProvider('mock-gateway') as MockPaymentGateway).simulate(
        a.externalId,
        'SUCCEEDED',
      );
      await release(a.id, valid).expect(409);
      const row = await prisma.gatewayPayment.findUniqueOrThrow({
        where: { id: a.id },
      });
      expect(row.releasedAt).toBeNull();
      await cash(orderId, 300).expect(409);
    });

    it('refuses a captured-but-unsettled or a settled attempt', async () => {
      // Captured after the bill was closed another way: SUCCEEDED + flagged.
      const closed = await newOrder(81);
      const late = (await attempt(closed).expect(201)).body;
      await owner
        .post(`/api/v1/orders/${closed}/checkout${q}`)
        .send({
          payments: [{ method: 'CASH', amount: 81 }],
          overrideOpenGatewayQr: true,
        })
        .expect(201);
      await webhook({
        externalId: late.externalId,
        status: 'SUCCEEDED',
      }).expect(200);
      await release(late.id, valid).expect(409);

      const paid = await newOrder(82);
      const settled = (await attempt(paid).expect(201)).body;
      await webhook({
        externalId: settled.externalId,
        status: 'SUCCEEDED',
      }).expect(200);
      await release(settled.id, valid).expect(409);
      expect(
        await prisma.gatewayPayment.count({
          where: {
            id: { in: [late.id, settled.id] },
            releasedAt: { not: null },
          },
        }),
      ).toBe(0);
    });

    // A QR the gateway created for a different amount (flagged at create,
    // never captured); the provider side is then set.
    const flagged = async (
      amount: number,
      providerStatus: 'PENDING' | 'EXPIRED' | 'FAILED',
    ) => {
      const orderId = await newOrder(amount);
      const a = (await attempt(orderId).expect(201)).body;
      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: {
          settlementError:
            'Gateway amount must be reconciled before settlement',
        },
      });
      (getProvider('mock-gateway') as MockPaymentGateway).simulate(
        a.externalId,
        providerStatus,
      );
      return { orderId, a };
    };
    const lateCaptures = (orderId: string) =>
      prisma.auditLog.findMany({
        where: { action: 'payment.gateway_late_capture', entityId: orderId },
      });

    it('refuses to release a flagged QR the provider still shows open, even past its close time', async () => {
      const { a } = await flagged(201, 'PENDING');
      const res = await release(a.id, valid).expect(409);
      expect(res.body.message).toMatch(/still shows this payment as open/i);
      // Only a verified FAILED or EXPIRED releases: elapsed time is not proof.
      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: { createdAt: new Date(Date.now() - 30 * 60_000) },
      });
      await release(a.id, valid).expect(409);
    });

    it('refuses to release once the provider confirmed a capture for a different amount', async () => {
      const orderId = await newOrder(205);
      const a = (await attempt(orderId).expect(201)).body;
      await webhook({
        externalId: a.externalId,
        status: 'SUCCEEDED',
        amountMinor: 100,
      }).expect(200);
      const view = (await owner.get(`${P}/attempts/${a.id}`).expect(200)).body;
      expect(view.status).toBe('SUCCEEDED');
      expect(view.settled).toBe(false);
      const res = await release(a.id, valid).expect(409);
      expect(res.body.message).toMatch(/captured/i);
    });

    it.each([
      ['the expected amount', 20600],
      ['a different amount', 100],
    ])(
      'a capture for %s reported after a release blocks further tender',
      async (_label, amountMinor) => {
        const { orderId, a } = await flagged(206, 'EXPIRED');
        await release(a.id, valid).expect(201);
        await webhook({
          externalId: a.externalId,
          status: 'SUCCEEDED',
          amountMinor,
        }).expect(200);
        // The guest's money is at the provider: a second tender is refused
        // until staff reconcile it, and nothing is recorded automatically.
        const res = await cash(orderId, 206).expect(409);
        expect(res.body.message).toMatch(/online payment/i);
        expect(await payments(orderId)).toHaveLength(0);
        expect(
          await prisma.gatewayPayment.count({
            where: { id: a.id, ...unsettledGatewayReservation() },
          }),
        ).toBe(1);
        expect(await lateCaptures(orderId)).toHaveLength(1);
      },
    );

    it('releases a flagged QR the provider reports failed', async () => {
      const { a } = await flagged(202, 'FAILED');
      await release(a.id, valid).expect(201);
    });

    it('audits and logs a capture reported after a release instead of dropping it', async () => {
      const { orderId, a } = await flagged(203, 'EXPIRED');
      await release(a.id, valid).expect(201);
      await cash(orderId, 203).expect(201);
      // The provider later reports money on that QR after all.
      const warn = jest.spyOn(Logger.prototype, 'warn');
      for (let i = 0; i < 2; i++) {
        await webhook({
          externalId: a.externalId,
          status: 'SUCCEEDED',
          amountMinor: 20300,
        }).expect(200);
      }
      const warned = warn.mock.calls
        .map(([message]) => String(message))
        .filter((m) => m.includes(a.id));
      warn.mockRestore();
      expect(warned).toEqual([
        expect.stringMatching(/reported captured after it was released/),
      ]);
      expect(warned[0]).not.toContain(valid.reason);
      const rows = await lateCaptures(orderId);
      expect(rows).toHaveLength(1); // a repeat report is not a second row
      expect(rows[0].metadata).toMatchObject({
        attemptId: a.id,
        externalId: a.externalId,
        reportedAmount: '203.00',
        released: true,
        flagged: true,
      });
      expect((rows[0].metadata as { releasedAt?: string }).releasedAt).toEqual(
        expect.any(String),
      );
      // Never recorded as money on the bill: only the cash.
      const paid = await payments(orderId);
      expect(paid.map((p) => p.method)).toEqual(['CASH']);
    });

    it('settles a capture that arrives after a released create, noting the release', async () => {
      const orderId = await newOrder(204);
      const externalId = `mock_pay_late_${randomUUID()}`;
      // A create that was released, then came back with a live QR.
      const a = await prisma.gatewayPayment.create({
        data: {
          restaurantId,
          branchId: q.slice('?branchId='.length),
          orderId,
          provider: 'mock-gateway',
          method: 'UPI',
          amount: 204,
          status: 'PENDING',
          idempotencyKey: `late-${randomUUID()}`,
          externalId,
          createdById: (
            await prisma.user.findFirstOrThrow({
              where: { email: `pg-a-${tag}@example.com` },
            })
          ).id,
          releasedAt: new Date(),
          releaseReason: 'Create timed out',
        },
      });
      await webhook({
        externalId,
        status: 'SUCCEEDED',
        amountMinor: 20400,
      }).expect(200);
      const paid = await payments(orderId);
      expect(paid.map((p) => p.method)).toEqual(['UPI']);
      const late = await lateCaptures(orderId);
      expect(late).toHaveLength(1);
      expect(late[0].metadata).toMatchObject({
        released: true,
        flagged: false,
      });
      const settled = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'payment.gateway_settled', entityId: orderId },
      });
      expect(settled.metadata).toMatchObject({ attemptId: a.id });
      expect((settled.metadata as { releasedAt?: string }).releasedAt).toEqual(
        expect.any(String),
      );
    });

    it('keeps release inside the restaurant and branch', async () => {
      const { a } = await stuckCreate();
      await other
        .post(`${P}/attempts/${a.id}/release${q}`)
        .send(valid)
        .expect(403);
    });
  });
  describe('bill writers against a gateway hold', () => {
    const O = '/api/v1/orders';
    const itemOf = async (orderId: string) =>
      (await prisma.orderItem.findFirstOrThrow({ where: { orderId } })).id;
    const writers = async (orderId: string) => {
      const itemId = await itemOf(orderId);
      const other = await newOrder(499);
      return {
        editHeader: owner
          .patch(`${O}/${orderId}${q}`)
          .send({ guestName: 'Renamed guest' }),
        removeItem: owner
          .post(`${O}/${orderId}/items/${itemId}/remove${q}`)
          .send({ reason: 'Guest changed mind' }),
        mergeInto: owner
          .post(`${O}/${other}/merge${q}`)
          .send({ sourceOrderId: orderId }),
        mergeFrom: owner
          .post(`${O}/${orderId}/merge${q}`)
          .send({ sourceOrderId: other }),
        cancel: owner
          .post(`${O}/${orderId}/cancel${q}`)
          .send({ reason: 'Guest left' }),
      };
    };
    const expectHeld = async (orderId: string) => {
      const before = await prisma.orderItem.findMany({ where: { orderId } });
      const w = await writers(orderId);
      for (const [name, req] of Object.entries(w)) {
        const res = await req;
        expect({ name, status: res.status }).toEqual({ name, status: 409 });
        expect(res.body.message).toMatch(/online payment/i);
      }
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      expect(order.status).toBe('OPEN');
      expect(await prisma.orderItem.findMany({ where: { orderId } })).toEqual(
        before,
      );
    };

    it('an open QR blocks item edits, cancel and merge', async () => {
      const orderId = await newOrder(410);
      await attempt(orderId).expect(201);
      await expectHeld(orderId);
    });

    it('a captured but unsettled attempt blocks them too', async () => {
      const orderId = await newOrder(411);
      const a = (await attempt(orderId).expect(201)).body;
      await webhook({
        externalId: a.externalId,
        status: 'SUCCEEDED',
        amountMinor: 100,
      }).expect(200);
      await expectHeld(orderId);
    });

    it('a declined QR does not hold the bill', async () => {
      const orderId = await newOrder(MOCK_DECLINE_PAISE / 100);
      await attempt(orderId);
      const w = await writers(orderId);
      await w.editHeader.expect(200);
      await w.cancel.expect(201);
    });

    it('refuses to delete a sale with gateway records and keeps them', async () => {
      const orderId = await newOrder(412);
      const a = (await attempt(orderId).expect(201)).body;
      await webhook({ externalId: a.externalId, status: 'SUCCEEDED' }).expect(
        200,
      );
      expect(
        (await prisma.order.findUniqueOrThrow({ where: { id: orderId } }))
          .status,
      ).toBe('PAID');
      const res = await owner
        .post(`${O}/delete-bulk${q}`)
        .send({ orderIds: [orderId], password: PASSWORD })
        .expect(400);
      expect(res.body.message).toMatch(/online payment/i);
      expect(await prisma.gatewayPayment.count({ where: { orderId } })).toBe(1);
      expect(await prisma.order.count({ where: { id: orderId } })).toBe(1);
    });
  });
  describe('resolving a captured but unsettled attempt', () => {
    const O = '/api/v1/orders';
    const reason = 'Checked the provider dashboard: captured, bill reconciled';
    const record = (id: string, body: object = { reason }, query = q) =>
      owner.post(`${P}/attempts/${id}/record${query}`).send(body);
    const refunded = (
      id: string,
      body: object = {
        reason,
        providerRefundChecked: true,
        refundReference: 'rfnd_default',
      },
      query = q,
    ) => owner.post(`${P}/attempts/${id}/refunded${query}`).send(body);
    const cash = (orderId: string, amount: number) =>
      owner
        .post(`${O}/${orderId}/checkout${q}`)
        .send({ payments: [{ method: 'CASH', amount }] });
    const mock = () => getProvider('mock-gateway') as MockPaymentGateway;
    const orderOf = (id: string) =>
      prisma.order.findUniqueOrThrow({ where: { id } });
    const audits = (action: string, orderId: string) =>
      prisma.auditLog.findMany({ where: { action, entityId: orderId } });

    // A QR for `price` the provider confirms captured for `capturedMinor`,
    // that settlement flagged instead of putting on the bill.
    const unsettled = async (price: number, capturedMinor: number) => {
      const orderId = await newOrder(price);
      const a = (await attempt(orderId).expect(201)).body;
      mock().simulate(a.externalId, 'SUCCEEDED', capturedMinor);
      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: {
          status: 'SUCCEEDED',
          settlementError: 'The gateway confirmed a different amount',
        },
      });
      return { orderId, a };
    };

    it('needs the explicit grant', async () => {
      const { a } = await unsettled(310, 31000);
      const ownerUser = await prisma.user.findFirstOrThrow({
        where: { email: `pg-a-${tag}@example.com` },
      });
      const permission = await prisma.permission.findUniqueOrThrow({
        where: { key: 'payments.gateway.release' },
      });
      const key = {
        userId_permissionId: {
          userId: ownerUser.id,
          permissionId: permission.id,
        },
      };
      const grant = await prisma.userPermissionOverride.findUniqueOrThrow({
        where: key,
      });
      await prisma.userPermissionOverride.delete({ where: key });
      try {
        await record(a.id).expect(403);
        await refunded(a.id).expect(403);
      } finally {
        await prisma.userPermissionOverride.create({ data: grant });
      }
    });

    it('validates the reason and the refund confirmation', async () => {
      const { a } = await unsettled(311, 31100);
      await record(a.id, {}).expect(400);
      await record(a.id, { reason: 'abc' }).expect(400);
      await record(a.id, { reason: 'x'.repeat(301) }).expect(400);
      await record(a.id, { reason, amount: 1 }).expect(400);
      await refunded(a.id, { reason }).expect(400);
      await refunded(a.id, {
        reason,
        providerRefundChecked: false,
        refundReference: 'rfnd_1',
      }).expect(400);
      // The provider's refund reference is required (3-100 characters).
      await refunded(a.id, { reason, providerRefundChecked: true }).expect(400);
      await refunded(a.id, {
        reason,
        providerRefundChecked: true,
        refundReference: '  ab ',
      }).expect(400);
      await refunded(a.id, {
        reason,
        providerRefundChecked: true,
        refundReference: 'r'.repeat(101),
      }).expect(400);
    });

    it('refuses a user not assigned to the branch', async () => {
      const { a } = await unsettled(312, 31200);
      const ownerUser = await prisma.user.findFirstOrThrow({
        where: { email: `pg-a-${tag}@example.com` },
      });
      const branchId = q.slice('?branchId='.length);
      const key = { userId_branchId: { userId: ownerUser.id, branchId } };
      const assignment = await prisma.userBranch.findUniqueOrThrow({
        where: key,
      });
      await prisma.userBranch.delete({ where: key });
      try {
        await record(a.id).expect(404);
        await refunded(a.id).expect(404);
      } finally {
        await prisma.userBranch.create({ data: assignment });
      }
      const row = await prisma.gatewayPayment.findUniqueOrThrow({
        where: { id: a.id },
      });
      expect(row.resolution).toBeNull();
    });

    it('records an under-payment and leaves the rest collectable', async () => {
      const { orderId, a } = await unsettled(300, 10000);
      await cash(orderId, 300).expect(409);
      const res = await record(a.id).expect(201);
      expect(res.body).toMatchObject({
        settled: true,
        resolution: 'RECORDED',
        capturedAmount: '100.00',
        overpaidAmount: null,
      });
      const paid = await payments(orderId);
      expect(paid.map((p) => [p.method, Number(p.amount)])).toEqual([
        ['UPI', 100],
      ]);
      expect(paid[0].clientRequestId).toBe(`gw_${a.id}`);
      expect((await orderOf(orderId)).status).toBe('OPEN');
      await cash(orderId, 200).expect(201);
      expect((await orderOf(orderId)).status).toBe('PAID');
    });

    it('records an exact capture and closes the bill', async () => {
      const { orderId, a } = await unsettled(301, 30100);
      await record(a.id).expect(201);
      expect((await payments(orderId)).map((p) => Number(p.amount))).toEqual([
        301,
      ]);
      expect((await orderOf(orderId)).status).toBe('PAID');
    });

    it('records an over-payment up to the balance and keeps the excess owed', async () => {
      const { orderId, a } = await unsettled(302, 35000);
      const res = await record(a.id).expect(201);
      expect(res.body).toMatchObject({
        resolution: 'RECORDED',
        capturedAmount: '350.00',
        overpaidAmount: '48.00',
      });
      expect((await payments(orderId)).map((p) => Number(p.amount))).toEqual([
        302,
      ]);
      expect((await orderOf(orderId)).status).toBe('PAID');
      const [row] = await audits('payment.gateway_recorded', orderId);
      expect(row.metadata).toMatchObject({
        attemptId: a.id,
        capturedAmount: '350.00',
        appliedAmount: '302.00',
        overpaidAmount: '48.00',
        reason,
      });
    });

    it('records through the real flow: a different-amount webhook capture', async () => {
      const orderId = await newOrder(305);
      const a = (await attempt(orderId).expect(201)).body;
      await webhook({
        externalId: a.externalId,
        status: 'SUCCEEDED',
        amountMinor: 20000,
      }).expect(200);
      mock().simulate(a.externalId, 'SUCCEEDED', 20000);
      await record(a.id).expect(201);
      expect((await payments(orderId)).map((p) => Number(p.amount))).toEqual([
        200,
      ]);
    });

    it('a repeat record is a no-op', async () => {
      const { orderId, a } = await unsettled(303, 30300);
      await record(a.id).expect(201);
      const again = await record(a.id).expect(201);
      expect(again.body.resolution).toBe('RECORDED');
      expect(await payments(orderId)).toHaveLength(1);
      expect(await audits('payment.gateway_recorded', orderId)).toHaveLength(1);
      await refunded(a.id).expect(409);
    });

    it('refuses to record when the provider does not confirm the capture', async () => {
      const { orderId, a } = await unsettled(304, 30400);
      mock().simulate(a.externalId, 'FAILED');
      const res = await record(a.id).expect(409);
      expect(res.body.message).toMatch(/provider/i);
      expect(await payments(orderId)).toHaveLength(0);
    });

    it('marks refunded, frees the bill and records nothing', async () => {
      const { orderId, a } = await unsettled(306, 30600);
      const res = await refunded(a.id, {
        reason,
        providerRefundChecked: true,
        refundReference: 'rfnd_123',
      }).expect(201);
      expect(res.body).toMatchObject({
        resolution: 'REFUNDED',
        settled: false,
        refundReference: 'rfnd_123',
      });
      expect(await payments(orderId)).toHaveLength(0);
      expect(
        await prisma.gatewayPayment.count({
          where: { id: a.id, ...unsettledGatewayReservation() },
        }),
      ).toBe(0);
      await refunded(a.id).expect(201); // repeat is a no-op
      await record(a.id).expect(409);
      const [row] = await audits('payment.gateway_refunded', orderId);
      expect(row.metadata).toMatchObject({
        attemptId: a.id,
        refundReference: 'rfnd_123',
        providerRefundChecked: true,
        providerVerified: false,
        providerQueryOk: true,
        providerStatus: 'SUCCEEDED',
        providerCapturedAmount: '306.00',
        reason,
      });
      expect(
        (
          await prisma.gatewayPayment.findUniqueOrThrow({ where: { id: a.id } })
        ).capturedAmount?.toFixed(2),
      ).toBe('306.00');
      expect(await audits('payment.gateway_refunded', orderId)).toHaveLength(1);
      await cash(orderId, 306).expect(201);
    });

    it('audits what the provider captured, even a different amount', async () => {
      const { orderId, a } = await unsettled(313, 45000);
      await refunded(a.id).expect(201);
      const [row] = await audits('payment.gateway_refunded', orderId);
      expect(row.metadata).toMatchObject({
        amount: '313.00',
        providerQueryOk: true,
        providerStatus: 'SUCCEEDED',
        providerCapturedAmount: '450.00',
      });
    });

    it('still marks refunded when the provider reports nothing captured, and records that', async () => {
      const { orderId, a } = await unsettled(314, 31400);
      mock().simulate(a.externalId, 'FAILED');
      await refunded(a.id).expect(201);
      const [row] = await audits('payment.gateway_refunded', orderId);
      expect(row.metadata).toMatchObject({
        providerQueryOk: true,
        providerStatus: 'FAILED',
        providerCapturedAmount: null,
      });
    });

    it('still marks refunded when the provider cannot be asked, and records that', async () => {
      const { orderId, a } = await unsettled(315, 31500);
      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: { externalId: `gone_${a.id}` },
      });
      await refunded(a.id).expect(201);
      const [row] = await audits('payment.gateway_refunded', orderId);
      expect(row.metadata).toMatchObject({
        providerQueryOk: false,
        providerStatus: null,
        providerCapturedAmount: null,
      });
    });

    it('is not allowed on an attempt that is not captured and unsettled', async () => {
      const orderId = await newOrder(307);
      const a = (await attempt(orderId).expect(201)).body;
      await record(a.id).expect(409);
      await refunded(a.id).expect(409);
      const settledOrder = await newOrder(308);
      const s = (await attempt(settledOrder).expect(201)).body;
      await webhook({ externalId: s.externalId, status: 'SUCCEEDED' }).expect(
        200,
      );
      await refunded(s.id).expect(409);
      expect(await payments(settledOrder)).toHaveLength(1);
    });

    it('the checkout refusal names the record and refund actions', async () => {
      const { orderId } = await unsettled(309, 30900);
      const res = await cash(orderId, 309).expect(409);
      expect(res.body.message).toMatch(/record/i);
      expect(res.body.message).toMatch(/refund/i);
    });

    // Behind a held order lock, PostgreSQL queues the writers in order.
    const race = async (
      orderId: string,
      writers: (() => Promise<unknown>)[],
    ) => {
      const held = await holdLocks(prisma, lockRows('orders', [orderId]));
      const started: Promise<unknown>[] = [];
      try {
        for (const writer of writers) {
          started.push(writer());
          expect(
            await waitQueued(prisma, held.pid, started.length),
          ).toBeGreaterThanOrEqual(started.length);
        }
      } finally {
        await held.release();
      }
      return Promise.allSettled(started);
    };

    it('a late settle and a record race to exactly one payment', async () => {
      const { orderId, a } = await unsettled(320, 32000);
      const row = await prisma.gatewayPayment.findUniqueOrThrow({
        where: { id: a.id },
      });
      const service: unknown = app.get(PaymentGatewayService);
      const gateway = service as {
        settle(attempt: unknown): Promise<unknown>;
      };
      const settled = await race(orderId, [
        () => gateway.settle(row),
        () => record(a.id).then((r) => r.status),
      ]);
      expect(settled.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled']);
      expect((settled[1] as PromiseFulfilledResult<number>).value).toBe(201);
      const paid = await payments(orderId);
      expect(paid).toHaveLength(1);
      expect(paid[0].clientRequestId).toBe(`gw_${a.id}`);
      const after = await prisma.gatewayPayment.findUniqueOrThrow({
        where: { id: a.id },
      });
      expect(after.paymentId).toBe(paid[0].id);
      expect((await orderOf(orderId)).status).toBe('PAID');
    });

    it('record and refunded racing end in exactly one outcome', async () => {
      const { orderId, a } = await unsettled(321, 32100);
      const settled = await race(orderId, [
        () => refunded(a.id).then((r) => r.status),
        () => record(a.id).then((r) => r.status),
      ]);
      const codes = settled.map(
        (s) => (s as PromiseFulfilledResult<number>).value,
      );
      const after = await prisma.gatewayPayment.findUniqueOrThrow({
        where: { id: a.id },
      });
      const paid = await payments(orderId);
      expect(codes).toEqual([201, 409]);
      expect(after.resolution).toBe('REFUNDED');
      expect(paid).toHaveLength(0);
    });
  });
});
