/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- supertest bodies are untyped by design */
// Dynamic UPI QR through the Razorpay adapter, against the local Razorpay
// mock server (never the real API). Self-contained: registers its own
// restaurant, so it runs on a freshly migrated DB with no seed.
//   DATABASE_URL=... JWT_SECRET=x pnpm test:e2e -- --runInBand razorpay-upi
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  MOCK_KEY_ID,
  MOCK_KEY_SECRET,
  startRazorpayMock,
  type RazorpayMock,
} from './razorpay-mock-server';
import { listenOnLoopback } from './loopback-server';

const tag = randomUUID().slice(0, 6);
const PASSWORD = 'Password123!';
const P = '/api/v1/payment-gateway';
const HUB = '/api/v1/integration-hub';
type Agent = ReturnType<typeof request.agent>;

describe('Razorpay UPI QR (e2e, mock server)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let mock: RazorpayMock;
  let owner: Agent;
  let q: string;
  let categoryId: string;
  const saved: Record<string, string | undefined> = {};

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
  const attempt = (orderId: string) =>
    owner.post(`${P}/orders/${orderId}/attempts${q}`).send({
      provider: 'razorpay',
      idempotencyKey: randomUUID(),
    });
  const connect = (keySecret: string) =>
    owner
      .put(`${HUB}/razorpay`)
      .send({ credentials: { keyId: MOCK_KEY_ID, keySecret } })
      .expect(200);

  beforeAll(async () => {
    mock = await startRazorpayMock();
    for (const k of ['ALLOW_PUBLIC_SIGNUP', 'RAZORPAY_API_BASE']) {
      saved[k] = process.env[k];
    }
    process.env.ALLOW_PUBLIC_SIGNUP = 'true';
    process.env.RAZORPAY_API_BASE = mock.url;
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

    const email = `rzp-${tag}@example.com`;
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        ownerName: 'Owner Rzp',
        email,
        password: PASSWORD,
        restaurantName: `RZP ${tag}`,
        branchName: 'Main',
      })
      .expect(201);
    owner = request.agent(app.getHttpServer());
    await owner
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(201);
    const branchId = (await owner.get('/api/v1/branches').expect(200)).body[0]
      .id as string;
    q = `?branchId=${branchId}`;
    categoryId = (
      await owner
        .post(`/api/v1/menu/categories${q}`)
        .send({ name: `Mains ${tag}` })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await app.close();
    await mock.close();
  });

  it('offers no gateway to the till until Razorpay is connected and tested', async () => {
    expect((await owner.get(`${P}/available`).expect(200)).body).toEqual([]);

    await connect('wrong-secret-wrong-secret');
    const bad = await owner.post(`${HUB}/razorpay/test`).expect(201);
    expect(bad.body.ok).toBe(false);
    expect(bad.body.connection.status).toBe('AUTH_EXPIRED');
    expect((await owner.get(`${P}/available`).expect(200)).body).toEqual([]);

    await connect(MOCK_KEY_SECRET);
    const ok = await owner.post(`${HUB}/razorpay/test`).expect(201);
    expect(ok.body.connection.status).toBe('CONNECTED');
    expect((await owner.get(`${P}/available`).expect(200)).body).toEqual([
      { key: 'razorpay', name: 'Razorpay' },
    ]);
  });

  it('never returns the key secret from the API', async () => {
    const list = await owner.get(HUB).expect(200);
    const dump = JSON.stringify(list.body);
    expect(dump).not.toContain(MOCK_KEY_SECRET);
    const rzp = list.body.find((p: { key: string }) => p.key === 'razorpay');
    expect(rzp.connection.credentialsSet).toMatchObject({ keySecret: true });
  });

  it('creates an amount-locked QR for the exact balance and settles once paid', async () => {
    const orderId = await newOrder(250.5);
    const a = (await attempt(orderId).expect(201)).body;
    expect(a).toMatchObject({
      provider: 'razorpay',
      status: 'PENDING',
      amount: '250.50',
      settled: false,
    });
    expect(a.externalId).toMatch(/^qr_/);
    expect(a.action.type).toBe('UPI_INTENT');
    expect(a.action.value).toMatch(/^upi:\/\/pay\?/);
    expect(a.action.value).toContain('am=250.50');
    expect(JSON.stringify(a)).not.toContain(MOCK_KEY_SECRET);

    const qr = mock.qrs.find((x) => x.id === a.externalId)!;
    expect(qr).toMatchObject({
      payment_amount: 25_050,
      fixed_amount: true,
      usage: 'single_use',
    });
    expect(qr.notes.attempt_id).toBe(a.id);

    // Not paid yet: polling changes nothing.
    const pending = await owner
      .post(`${P}/attempts/${a.id}/refresh`)
      .expect(201);
    expect(pending.body).toMatchObject({ status: 'PENDING', settled: false });

    await request(mock.url)
      .post(`/__mock/qr_codes/${a.externalId}/pay`)
      .send({})
      .expect(200);
    const refresh = () =>
      owner.post(`${P}/attempts/${a.id}/refresh`).expect(201);
    const paid = await Promise.all([refresh(), refresh()]);
    for (const response of paid) {
      expect(response.body).toMatchObject({
        status: 'SUCCEEDED',
        settled: true,
      });
    }
    await refresh();
    expect(
      await prisma.auditLog.count({
        where: { entityId: orderId, action: 'payment.gateway_settled' },
      }),
    ).toBe(1);

    const rows = await prisma.payment.findMany({ where: { orderId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      method: 'UPI',
      reference: `razorpay:${a.externalId}`,
    });
    expect(rows[0].amount.toFixed(2)).toBe('250.50');
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(order.status).toBe('PAID');
  });

  describe('one live QR per bill (server-authoritative)', () => {
    const open = (orderId: string) =>
      owner.get(`${P}/orders/${orderId}/attempts/open${q}`).expect(200);
    const cash = (orderId: string, amount: number, extra = {}) =>
      owner
        .post(`/api/v1/orders/${orderId}/checkout${q}`)
        .send({ payments: [{ method: 'CASH', amount }], ...extra });

    it('resumes the open QR instead of creating a second one', async () => {
      const orderId = await newOrder(280);
      const first = (await attempt(orderId).expect(201)).body;
      const before = mock.qrs.length;
      // A reloaded till sends a fresh key: same QR back, nothing new at Razorpay.
      const again = (await attempt(orderId).expect(201)).body;
      expect(again.id).toBe(first.id);
      expect(mock.qrs.length).toBe(before);

      expect((await open(orderId)).body.attempt).toMatchObject({
        id: first.id,
        status: 'PENDING',
        amount: '280.00',
      });
    });

    it('refuses a QR for a different amount while one is open', async () => {
      const orderId = await newOrder(300);
      await attempt(orderId).expect(201);
      const before = mock.qrs.length;
      const r = await owner
        .post(`${P}/orders/${orderId}/attempts${q}`)
        .send({
          provider: 'razorpay',
          idempotencyKey: randomUUID(),
          amount: 100,
        })
        .expect(409);
      expect(r.body.message).toMatch(/still open/i);
      expect(mock.qrs.length).toBe(before);
    });

    it('refuses a manual checkout while a QR is open, unless overridden', async () => {
      const orderId = await newOrder(150);
      const a = (await attempt(orderId).expect(201)).body;
      const refused = await cash(orderId, 150).expect(409);
      expect(refused.body.message).toMatch(/QR/);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(0);

      await cash(orderId, 150, { overrideOpenGatewayQr: true }).expect(201);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
      const audit = await prisma.auditLog.findFirst({
        where: { entityId: orderId, action: 'payment.gateway_qr_overridden' },
      });
      expect(audit?.metadata).toMatchObject({ attemptIds: [a.id] });
    });

    it('settles a QR paid after a reload once the till asks for open attempts', async () => {
      const orderId = await newOrder(220);
      const a = (await attempt(orderId).expect(201)).body;
      await request(mock.url)
        .post(`/__mock/qr_codes/${a.externalId}/pay`)
        .send({})
        .expect(200);
      // The till lost the attempt id; loading the bill's open attempts checks
      // with Razorpay and settles it.
      expect((await open(orderId)).body).toEqual({ attempt: null });
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      expect(order.status).toBe('PAID');
      expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
    });

    it('lets a new QR be created once the old one has expired', async () => {
      const orderId = await newOrder(90);
      const a = (await attempt(orderId).expect(201)).body;
      mock.qrs.find((x) => x.id === a.externalId)!.status = 'closed';
      const b = (await attempt(orderId).expect(201)).body;
      expect(b.id).not.toBe(a.id);
      expect(b.externalId).not.toBe(a.externalId);
      await cash(orderId, 90).expect(409);
    });
  });

  it('never settles a short payment', async () => {
    const orderId = await newOrder(99);
    const a = (await attempt(orderId).expect(201)).body;
    await request(mock.url)
      .post(`/__mock/qr_codes/${a.externalId}/pay`)
      .send({ amount: 100 })
      .expect(200);
    const r = await owner.post(`${P}/attempts/${a.id}/refresh`).expect(201);
    expect(r.body.settled).toBe(false);
    expect(r.body.settlementError).toBeTruthy();
    expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
  });

  it('keeps an ambiguous network attempt reserved without recording a payment', async () => {
    const orderId = await newOrder(80);
    process.env.RAZORPAY_API_BASE = 'http://127.0.0.1:9';
    try {
      const a = (await attempt(orderId).expect(201)).body;
      expect(a).toMatchObject({
        status: 'CREATED',
        externalId: null,
        failureCode: 'NETWORK',
      });
      const prior = (await attempt(orderId).expect(201)).body;
      expect(prior).toMatchObject({ id: a.id });
      expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
    } finally {
      process.env.RAZORPAY_API_BASE = mock.url;
    }
  });

  // A QR that can no longer be checked (Razorpay switched off, or its keys
  // stopped working) must not hold the bill forever: once its close time has
  // passed it cannot collect money, so checkout goes ahead.
  describe('gateway unavailable with a QR open', () => {
    const open = (orderId: string) =>
      owner.get(`${P}/orders/${orderId}/attempts/open${q}`).expect(200);
    const cash = (orderId: string, amount: number, extra = {}) =>
      owner
        .post(`/api/v1/orders/${orderId}/checkout${q}`)
        .send({ payments: [{ method: 'CASH', amount }], ...extra });
    const setEnabled = (enabled: boolean) =>
      owner.post(`${HUB}/razorpay/enabled`).send({ enabled }).expect(201);
    // Moves the attempt's creation back past the QR's close time.
    const pastClose = (id: string) =>
      prisma.gatewayPayment.update({
        where: { id },
        data: { createdAt: new Date(Date.now() - 18 * 60_000) },
      });
    const overrides = (orderId: string) =>
      prisma.auditLog.count({
        where: { entityId: orderId, action: 'payment.gateway_qr_overridden' },
      });

    afterEach(async () => {
      await connect(MOCK_KEY_SECRET);
      await setEnabled(true);
      await owner.post(`${HUB}/razorpay/test`).expect(201);
    });

    it('withholds staff checkout while a gateway reservation is starting or settling', async () => {
      const orderId = await newOrder(90);
      const a = (await attempt(orderId).expect(201)).body;

      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: { externalId: null, status: 'CREATED' },
      });
      await pastClose(a.id);
      await cash(orderId, 90, { overrideOpenGatewayQr: true }).expect(409);
      const duplicate = (await attempt(orderId).expect(201)).body;
      expect(duplicate).toMatchObject({
        id: a.id,
        externalId: null,
        status: 'CREATED',
      });
      expect(await prisma.gatewayPayment.count({ where: { orderId } })).toBe(1);

      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: { externalId: a.externalId, status: 'SUCCEEDED' },
      });
      await cash(orderId, 90, { overrideOpenGatewayQr: true }).expect(409);
      await attempt(orderId).expect(409);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
    });

    it('recovers a captured QR only when its provider reference matches the reservation', async () => {
      const orderId = await newOrder(90);
      const a = (await attempt(orderId).expect(201)).body;
      const other = (await attempt(await newOrder(90)).expect(201)).body;
      await prisma.gatewayPayment.update({
        where: { id: a.id },
        data: { externalId: null, status: 'CREATED' },
      });
      await pastClose(a.id);
      const reconcile = (externalId: string) =>
        owner
          .post(`${P}/attempts/${a.id}/reconcile-create${q}`)
          .send({ externalId });
      const { branchId, createdById } =
        await prisma.gatewayPayment.findUniqueOrThrow({
          where: { id: a.id },
        });
      const assignment = { branchId, userId: createdById };
      await prisma.userBranch.delete({
        where: { userId_branchId: assignment },
      });
      try {
        await reconcile(a.externalId).expect(404);
      } finally {
        await prisma.userBranch.create({ data: assignment });
      }
      await reconcile(other.externalId).expect(404);
      await reconcile(a.externalId).expect(409);
      await request(mock.url)
        .post(`/__mock/qr_codes/${a.externalId}/pay`)
        .send({})
        .expect(200);
      const recovered = await reconcile(a.externalId).expect(201);
      expect(recovered.body).toMatchObject({
        status: 'SUCCEEDED',
        settled: true,
      });
      await reconcile(a.externalId).expect(201);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: {
            entityId: orderId,
            action: 'payment.gateway_create_reconciled',
          },
        }),
      ).toBe(1);
    });

    it.each([false, true])(
      'keeps a provider amount mismatch reserved (captured: %s)',
      async (captured) => {
        const orderId = await newOrder(90);
        const a = (await attempt(orderId).expect(201)).body;
        const qr = mock.qrs.find((entry) => entry.id === a.externalId)!;
        qr.payment_amount = 8_000;
        if (captured) {
          await request(mock.url)
            .post(`/__mock/qr_codes/${a.externalId}/pay`)
            .send({})
            .expect(200);
        }
        await prisma.gatewayPayment.update({
          where: { id: a.id },
          data: { externalId: null, status: 'CREATED' },
        });
        await pastClose(a.id);
        const result = await owner
          .post(`${P}/attempts/${a.id}/reconcile-create${q}`)
          .send({ externalId: a.externalId })
          .expect(201);
        expect(result.body).toMatchObject({
          externalId: a.externalId,
          settled: false,
          settlementError: 'Provider amount requires manual reconciliation',
        });
        await cash(orderId, 90, { overrideOpenGatewayQr: true }).expect(409);
        expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
      },
    );

    it('still reports the open QR to the till and takes an override', async () => {
      const orderId = await newOrder(90);
      const a = (await attempt(orderId).expect(201)).body;
      await setEnabled(false);
      expect((await owner.get(`${P}/available`).expect(200)).body).toEqual([]);

      // The till learns about the QR from the server, not from `available`.
      expect((await open(orderId)).body.attempt).toMatchObject({
        id: a.id,
        provider: 'razorpay',
        status: 'PENDING',
      });
      await cash(orderId, 90).expect(409);
      await cash(orderId, 90, { overrideOpenGatewayQr: true }).expect(201);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
      expect(await overrides(orderId)).toBe(1);
    });

    it('stops holding the bill once the QR is past its close time', async () => {
      const orderId = await newOrder(95);
      const a = (await attempt(orderId).expect(201)).body;
      await setEnabled(false);
      await pastClose(a.id);

      expect((await open(orderId)).body).toEqual({ attempt: null });
      await cash(orderId, 95).expect(201);
      expect(await overrides(orderId)).toBe(0);
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      expect(order.status).toBe('PAID');
    });

    it('stops holding the bill when the keys stopped working and the QR is past close', async () => {
      const orderId = await newOrder(96);
      const a = (await attempt(orderId).expect(201)).body;
      // Rotated or revoked key: Razorpay can no longer be asked.
      await connect('rotated-secret-rotated-secret');
      expect((await open(orderId)).body.attempt).toMatchObject({ id: a.id });
      await cash(orderId, 96).expect(409);

      await pastClose(a.id);
      expect((await open(orderId)).body).toEqual({ attempt: null });
      await cash(orderId, 96).expect(201);
    });

    it('takes a late success report after the bill was closed another way, and flags it', async () => {
      const orderId = await newOrder(97);
      const a = (await attempt(orderId).expect(201)).body;
      await setEnabled(false);
      await pastClose(a.id);
      await cash(orderId, 97).expect(201);

      // The guest had paid just before the QR closed; Razorpay comes back.
      await request(mock.url)
        .post(`/__mock/qr_codes/${a.externalId}/pay`)
        .send({})
        .expect(200);
      await setEnabled(true);
      const r = await owner.post(`${P}/attempts/${a.id}/refresh`).expect(201);
      expect(r.body).toMatchObject({ status: 'SUCCEEDED', settled: false });
      expect(r.body.settlementError).toBeTruthy();
      expect(await prisma.payment.count({ where: { orderId } })).toBe(1);
    });

    it('writes no override audit row when the checkout itself fails', async () => {
      const orderId = await newOrder(98);
      await attempt(orderId).expect(201);
      // Short of the bill without allowPartial: refused after the QR check.
      await cash(orderId, 10, { overrideOpenGatewayQr: true }).expect(400);
      expect(await overrides(orderId)).toBe(0);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
    });
  });
});
