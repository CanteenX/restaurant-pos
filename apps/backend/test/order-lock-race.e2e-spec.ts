/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- private service entry points are driven directly */
// Writer races against the shared order lock (#391), on a REAL, migrated +
// seeded Postgres. Every case parks the competing writers behind a holder
// transaction, waits until PostgreSQL reports them queued, then releases and
// asserts one serial outcome. No sleeps. Opt-in:
//   ORDER_FLOW_E2E=1 CHECKOUT_RACE_E2E=1 DATABASE_URL=... JWT_SECRET=<16+ chars> \
//     npx jest --config ./test/jest-e2e.json --runInBand order-lock-race
import { ConflictException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { AppModule } from './../src/app.module';
import { PaymentGatewayService } from './../src/integration-hub/payments/payment-gateway.service';
import { IntegrationsService } from './../src/integrations/integrations.service';
import { DeliveryService } from './../src/modules/delivery/delivery.service';
import { GoodsReceiptsService } from './../src/modules/inventory/goods-receipts.service';
import { StockService } from './../src/modules/inventory/stock.service';
import { TransfersService } from './../src/modules/inventory/transfers.service';
import { WasteService } from './../src/modules/inventory/waste.service';
import { OrdersService } from './../src/modules/orders/orders.service';
import { ReferralsService } from './../src/modules/referrals/referrals.service';
import { ScheduledOrdersService } from './../src/modules/orders/scheduled-orders.service';
import { StandaloneService } from './../src/standalone/standalone.service';
import { WaitlistService } from './../src/modules/waitlist/waitlist.service';
import { PrismaService } from './../src/prisma/prisma.service';
import {
  HeldLocks,
  holdLocks,
  isDeadlock,
  lockRows,
  waitQueued,
} from './lock-barrier';

// The race suite drives two private writers directly so it can hold them at a
// lock barrier; these typed accessors keep that intent explicit for tsc.
type PrivateSettle = { settle(attempt: unknown): Promise<unknown> };
const settleAttempt = (gateway: PaymentGatewayService, attempt: unknown) =>
  (gateway as unknown as PrivateSettle).settle(attempt);
type PrivateApplyRewards = {
  applyRewards(...args: unknown[]): Promise<unknown>;
};
const applyRewardsOf = (integrations: IntegrationsService) => {
  const target = integrations as unknown as PrivateApplyRewards;
  return (...args: unknown[]) => target.applyRewards(...args);
};

const run =
  process.env.ORDER_FLOW_E2E && process.env.CHECKOUT_RACE_E2E === '1'
    ? describe
    : describe.skip;
const BRANCH = 'demo-branch';
const tag = randomUUID().slice(0, 6);
const TEST_MS = 25_000;

run('Order lock writer races (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orders: OrdersService;
  let ownerId: string;
  let restaurantId: string;
  let plainItemId: string; // 100.00, no tax, untracked
  let trackedItemId: string; // 100.00, deducts 1 unit of `ingredientId`
  let ingredientId: string;
  let floorId: string;

  const takeaway = (menuItemId = plainItemId, quantity = 2, extra = {}) =>
    orders.createOrder(BRANCH, ownerId, {
      type: 'TAKEAWAY',
      items: [{ menuItemId, quantity, modifierIds: [] }],
      ...extra,
    } as any);
  const customer = (loyaltyPoints = 0) =>
    prisma.customer.create({
      data: { branchId: BRANCH, name: `Race ${tag}`, loyaltyPoints },
    });

  /**
   * Holds `take`, starts each writer only after the previous one is queued
   * (so PostgreSQL's FIFO lock queue fixes their order), releases, and
   * returns every outcome.
   */
  async function raceBehind(
    take: Parameters<typeof holdLocks>[1],
    writers: (() => Promise<unknown>)[],
  ) {
    const held = await holdLocks(prisma, take);
    const started: Promise<unknown>[] = [];
    let queued = 0;
    try {
      for (const writer of writers) {
        started.push(writer());
        queued = await waitQueued(prisma, held.pid, started.length);
        expect(queued).toBeGreaterThanOrEqual(started.length);
      }
    } finally {
      await held.release();
    }
    return Promise.allSettled(started);
  }
  const statuses = (settled: PromiseSettledResult<unknown>[]) =>
    settled.map((s) => s.status);
  const reasons = (settled: PromiseSettledResult<unknown>[]) =>
    settled.flatMap((s) => (s.status === 'rejected' ? [s.reason] : []));

  beforeAll(async () => {
    // The per-minute release cron would race the scheduled-release cases;
    // the tests drive releaseDueScheduledOrders themselves.
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ScheduledOrdersService)
      .useValue({ tick: () => Promise.resolve() })
      .compile();
    app = mod.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    orders = app.get(OrdersService);
    ownerId = (
      await prisma.user.findFirstOrThrow({
        where: { email: 'owner@demo.local' },
      })
    ).id;
    const branch = await prisma.branch.findUniqueOrThrow({
      where: { id: BRANCH },
    });
    restaurantId = branch.restaurantId;
    const category = await prisma.menuCategory.findFirstOrThrow({
      where: { branchId: BRANCH },
    });
    floorId = (
      await prisma.floor.findFirstOrThrow({ where: { branchId: BRANCH } })
    ).id;
    ingredientId = (
      await prisma.ingredient.create({
        data: { branchId: BRANCH, name: `Race paneer ${tag}`, unit: 'PIECE' },
      })
    ).id;
    plainItemId = (
      await prisma.menuItem.create({
        data: {
          branchId: BRANCH,
          categoryId: category.id,
          name: `Race plain ${tag}`,
          price: 100,
        },
      })
    ).id;
    trackedItemId = (
      await prisma.menuItem.create({
        data: {
          branchId: BRANCH,
          categoryId: category.id,
          name: `Race tracked ${tag}`,
          price: 100,
          inventoryTracking: 'DIRECT',
          stockIngredientId: ingredientId,
          stockQuantityPerSale: 1,
        },
      })
    ).id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  it(
    'store-credit refund with returned stock and a checkout for the same customer never deadlock',
    async () => {
      const guest = await customer();
      const paid = await takeaway(trackedItemId, 2, { customerId: guest.id });
      await orders.checkout(BRANCH, paid.id, ownerId, {
        payments: [{ method: 'CASH', amount: 200 }],
      } as any);
      const open = await takeaway(trackedItemId, 2, { customerId: guest.id });
      const line = await prisma.orderItem.findFirstOrThrow({
        where: { orderId: paid.id },
      });

      // Checkout queues on the ingredient first; the refund (which books
      // store credit on the shared customer) queues behind it. Before the
      // global rank, checkout then waited for the customer the refund held
      // while the refund waited for the ingredient: 40P01.
      const settled = await raceBehind(
        lockRows('ingredients', [ingredientId]),
        [
          () =>
            orders.checkout(BRANCH, open.id, ownerId, {
              payments: [{ method: 'CASH', amount: 200 }],
            } as any),
          () =>
            orders.refund(BRANCH, paid.id, ownerId, {
              amount: 100,
              reason: 'Returned one',
              method: 'STORE_CREDIT',
              returnedItems: [{ orderItemId: line.id, quantity: 1 }],
            } as any),
        ],
      );
      expect(reasons(settled).filter(isDeadlock)).toEqual([]);
      expect(statuses(settled)).toEqual(['fulfilled', 'fulfilled']);
      const after = await prisma.customer.findUniqueOrThrow({
        where: { id: guest.id },
      });
      expect(Number(after.walletBalance)).toBe(100);
      expect(after.loyaltyPoints).toBe(4); // 2 per paid 200
    },
    TEST_MS,
  );

  describe('scheduled kitchen release', () => {
    const scheduled = async () => {
      const order = await takeaway(plainItemId, 1, {
        scheduledFor: new Date(Date.now() + 3 * 3600_000).toISOString(),
      });
      expect(await prisma.kot.count({ where: { orderId: order.id } })).toBe(0);
      await prisma.order.update({
        where: { id: order.id },
        data: { scheduledFor: new Date(Date.now() + 60_000) },
      });
      return order;
    };

    it(
      'a double cron tick sends one set of tickets',
      async () => {
        const order = await scheduled();
        await raceBehind(lockRows('orders', [order.id]), [
          () => orders.releaseDueScheduledOrders(),
          () => orders.releaseDueScheduledOrders(),
        ]);
        expect(await prisma.kot.count({ where: { orderId: order.id } })).toBe(
          1,
        );
      },
      TEST_MS,
    );

    it(
      'a release queued behind a cancellation sends nothing to the kitchen',
      async () => {
        const order = await scheduled();
        const settled = await raceBehind(lockRows('orders', [order.id]), [
          () => orders.cancelOrder(BRANCH, order.id, ownerId, 'Guest called'),
          () => orders.releaseDueScheduledOrders(),
        ]);
        expect(statuses(settled)).toEqual(['fulfilled', 'fulfilled']);
        const after = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
        });
        expect(after.status).toBe('CANCELLED');
        expect(await prisma.kot.count({ where: { orderId: order.id } })).toBe(
          0,
        );
      },
      TEST_MS,
    );
  });

  it(
    'an integration points-redemption request cannot land after the first payment',
    async () => {
      const guest = await customer(500);
      const order = await takeaway(plainItemId, 2, { customerId: guest.id });
      const integrations = app.get(IntegrationsService);
      // The holder stands in for a committing first payment.
      const settled = await raceBehind(
        async (tx) => {
          await lockRows('orders', [order.id])(tx);
          await tx.payment.create({
            data: {
              orderId: order.id,
              method: 'CASH',
              amount: 50,
              createdById: ownerId,
            },
          });
        },
        [
          () =>
            applyRewardsOf(integrations)(
              { id: 'race', restaurantId, branchId: BRANCH, scopes: [] },
              BRANCH,
              order.id,
              guest.id,
              { redeemPoints: 10, items: [] },
            ),
        ],
      );
      expect(statuses(settled)).toEqual(['fulfilled']);
      const after = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(after.requestedRedeemPoints).toBe(0);
      expect((settled[0] as PromiseFulfilledResult<any>).value.redeem).toBe(
        undefined,
      );
    },
    TEST_MS,
  );

  it(
    'an integration points-redemption request cannot change a bill held by a gateway QR',
    async () => {
      const guest = await customer(500);
      const order = await takeaway(plainItemId, 2, { customerId: guest.id });
      const integrations = app.get(IntegrationsService);
      const restaurant = await prisma.restaurant.findUniqueOrThrow({
        where: { id: restaurantId },
      });
      expect(Number(restaurant.loyaltyPointValue)).toBeGreaterThan(0);
      // The holder stands in for a QR being issued for the full balance.
      const settled = await raceBehind(
        async (tx) => {
          await lockRows('orders', [order.id])(tx);
          await tx.gatewayPayment.create({
            data: {
              restaurantId,
              branchId: BRANCH,
              orderId: order.id,
              provider: 'mock-gateway',
              method: 'UPI',
              amount: 200,
              status: 'PENDING',
              idempotencyKey: `hold-${randomUUID()}`,
              externalId: `mock_hold_${randomUUID()}`,
              createdById: ownerId,
            },
          });
        },
        [
          () =>
            applyRewardsOf(integrations)(
              { id: 'race', restaurantId, branchId: BRANCH, scopes: [] },
              BRANCH,
              order.id,
              guest.id,
              { redeemPoints: 10, items: [] },
            ),
        ],
      );
      expect(statuses(settled)).toEqual(['fulfilled']);
      const after = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(after.requestedRedeemPoints).toBe(0);
      expect((settled[0] as PromiseFulfilledResult<any>).value.redeem).toBe(
        undefined,
      );
    },
    TEST_MS,
  );

  describe('standalone offline writers behind a gateway hold', () => {
    type OfflinePrivate = {
      applyOfflinePrices(
        branchId: string,
        orderId: string,
        lines: { menuItemId: string; quantity: number; unitPrice: number }[],
      ): Promise<void>;
      cancelUnsettledSale(
        branchId: string,
        orderId: string,
        reason: string,
      ): Promise<void>;
    };
    const held = async () => {
      const order = await takeaway(plainItemId, 1);
      await prisma.gatewayPayment.create({
        data: {
          restaurantId,
          branchId: BRANCH,
          orderId: order.id,
          provider: 'mock-gateway',
          method: 'UPI',
          amount: 100,
          status: 'PENDING',
          idempotencyKey: `hold-${randomUUID()}`,
          externalId: `mock_hold_${randomUUID()}`,
          createdById: ownerId,
        },
      });
      return order;
    };
    const offline = (): OfflinePrivate => {
      const service: unknown = app.get(StandaloneService);
      return service as OfflinePrivate;
    };

    it('refuses to reprice an order held by a gateway QR', async () => {
      const order = await held();
      await expect(
        offline().applyOfflinePrices(BRANCH, order.id, [
          { menuItemId: plainItemId, quantity: 1, unitPrice: 50 },
        ]),
      ).rejects.toBeInstanceOf(ConflictException);
      const item = await prisma.orderItem.findFirstOrThrow({
        where: { orderId: order.id },
      });
      expect(Number(item.unitPriceSnapshot)).toBe(100);
    });

    it('does not withdraw an order held by a gateway QR', async () => {
      const order = await held();
      await offline().cancelUnsettledSale(BRANCH, order.id, 'card declined');
      const after = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(after.status).toBe('OPEN');
    });
  });

  it(
    'one waitlist entry is seated once when two hosts seat it together',
    async () => {
      const waitlist = app.get(WaitlistService);
      const table = await prisma.table.create({
        data: { floorId, number: `W-${tag}`, capacity: 4 },
      });
      const entry = await prisma.waitlistEntry.create({
        data: { branchId: BRANCH, customerName: 'Party', partySize: 2 },
      });
      const settled = await raceBehind(lockRows('tables', [table.id]), [
        () => waitlist.seat(BRANCH, entry.id, table.id),
        () => waitlist.seat(BRANCH, entry.id, table.id),
      ]);
      expect(statuses(settled).sort()).toEqual(['fulfilled', 'rejected']);
      const after = await prisma.waitlistEntry.findUniqueOrThrow({
        where: { id: entry.id },
      });
      expect(after.status).toBe('SEATED');
    },
    TEST_MS,
  );

  it(
    'two delivery transitions from the same state cannot both apply',
    async () => {
      const delivery = app.get(DeliveryService);
      const order = await takeaway();
      await prisma.order.update({
        where: { id: order.id },
        data: {
          type: 'DELIVERY',
          deliveryStatus: 'ASSIGNED',
          driverId: ownerId,
        },
      });
      const settled = await raceBehind(lockRows('orders', [order.id]), [
        () => delivery.setStatus(BRANCH, order.id, 'PICKED_UP'),
        () => delivery.setStatus(BRANCH, order.id, 'UNASSIGNED'),
      ]);
      expect(statuses(settled)).toEqual(['fulfilled', 'rejected']);
      const after = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      expect(after.deliveryStatus).toBe('PICKED_UP');
    },
    TEST_MS,
  );

  describe('gateway settlement bookkeeping', () => {
    const succeededAttempt = async (orderId: string, amount: number) =>
      prisma.gatewayPayment.create({
        data: {
          restaurantId,
          branchId: BRANCH,
          orderId,
          provider: 'razorpay',
          method: 'UPI',
          amount,
          status: 'SUCCEEDED',
          idempotencyKey: `race-${randomUUID()}`,
          externalId: `pay_${randomUUID()}`,
          createdById: ownerId,
        },
      });

    /**
     * Lets the gateway's own checkout call run (or fail), then grabs the
     * order lock before the gateway writes its bookkeeping, so that write
     * must queue on the shared lock.
     */
    function interceptSettlement(fail: boolean) {
      let held!: (h: HeldLocks) => void;
      const holder = new Promise<HeldLocks>((resolve) => {
        held = resolve;
      });
      const original = orders.checkout.bind(orders);
      const spy = jest
        .spyOn(orders, 'checkout')
        .mockImplementation(async (...args) => {
          spy.mockRestore();
          const result = fail
            ? null
            : await original(...(args as Parameters<typeof original>));
          held(await holdLocks(prisma, lockRows('orders', [args[1]])));
          if (fail) throw new ConflictException('Order closed meanwhile');
          return result;
        });
      return holder;
    }

    it(
      'links a settled payment under the order lock before a staff checkout continues',
      async () => {
        const order = await takeaway();
        const attempt = await succeededAttempt(order.id, 80);
        const gateway = app.get(PaymentGatewayService);
        const holder = interceptSettlement(false);
        const settling: Promise<any> = settleAttempt(gateway, attempt);
        const held = await holder;
        let staff: Promise<unknown> | undefined;
        try {
          expect(await waitQueued(prisma, held.pid, 1)).toBe(1);
          staff = orders.checkout(BRANCH, order.id, ownerId, {
            requestId: randomUUID(),
            payments: [{ method: 'CASH', amount: 120 }],
          } as any);
          expect(await waitQueued(prisma, held.pid, 2)).toBe(2);
        } finally {
          await held.release();
        }
        const [linked, paid] = await Promise.allSettled([settling, staff]);
        expect([linked.status, paid.status]).toEqual([
          'fulfilled',
          'fulfilled',
        ]);
        const after = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
          include: { payments: true },
        });
        expect(after.status).toBe('PAID');
        expect(
          after.payments.map((p) => Number(p.amount)).sort((a, b) => a - b),
        ).toEqual([80, 120]);
        const row = await prisma.gatewayPayment.findUniqueOrThrow({
          where: { id: attempt.id },
        });
        expect(row.paymentId).not.toBeNull();
        expect(row.settlementError).toBeNull();
      },
      TEST_MS,
    );

    it(
      'flags an unsettled capture under the order lock, so a queued staff checkout sees it',
      async () => {
        const order = await takeaway();
        const attempt = await succeededAttempt(order.id, 80);
        const gateway = app.get(PaymentGatewayService);
        const holder = interceptSettlement(true);
        const settling: Promise<any> = settleAttempt(gateway, attempt);
        const held = await holder;
        let staff: Promise<unknown> | undefined;
        try {
          expect(await waitQueued(prisma, held.pid, 1)).toBe(1);
          staff = orders.checkout(BRANCH, order.id, ownerId, {
            requestId: randomUUID(),
            payments: [{ method: 'CASH', amount: 200 }],
          } as any);
          expect(await waitQueued(prisma, held.pid, 2)).toBe(2);
        } finally {
          await held.release();
        }
        const [flagged, paid] = await Promise.allSettled([settling, staff]);
        expect([flagged.status, paid.status]).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const row = await prisma.gatewayPayment.findUniqueOrThrow({
          where: { id: attempt.id },
        });
        expect(row.settlementError).toBe('Order closed meanwhile');
        expect(
          await prisma.payment.count({ where: { orderId: order.id } }),
        ).toBe(0);
      },
      TEST_MS,
    );
  });

  describe('releasing a stuck gateway attempt', () => {
    const stuck = async (orderId: string) =>
      prisma.gatewayPayment.create({
        data: {
          restaurantId,
          branchId: BRANCH,
          orderId,
          provider: 'razorpay',
          method: 'UPI',
          amount: 200,
          status: 'CREATED',
          idempotencyKey: `race-${randomUUID()}`,
          createdById: ownerId,
          createdAt: new Date(Date.now() - 5 * 60_000),
        },
      });
    const releaseInput = {
      reason: 'Create timed out; provider dashboard shows nothing',
      providerChecked: true as const,
    };

    it(
      'a checkout queued behind a release goes through',
      async () => {
        const gateway = app.get(PaymentGatewayService);
        const order = await takeaway();
        const attempt = await stuck(order.id);
        const settled = await raceBehind(lockRows('orders', [order.id]), [
          () =>
            gateway.releaseAttempt(
              { id: ownerId, restaurantId },
              BRANCH,
              attempt.id,
              releaseInput,
            ),
          () =>
            orders.checkout(BRANCH, order.id, ownerId, {
              requestId: randomUUID(),
              payments: [{ method: 'CASH', amount: 200 }],
            } as any),
        ]);
        expect(statuses(settled)).toEqual(['fulfilled', 'fulfilled']);
        const after = await prisma.order.findUniqueOrThrow({
          where: { id: order.id },
        });
        expect(after.status).toBe('PAID');
      },
      TEST_MS,
    );

    it(
      'a checkout ahead of the release is still refused, then the release applies',
      async () => {
        const gateway = app.get(PaymentGatewayService);
        const order = await takeaway();
        const attempt = await stuck(order.id);
        const settled = await raceBehind(lockRows('orders', [order.id]), [
          () =>
            orders.checkout(BRANCH, order.id, ownerId, {
              requestId: randomUUID(),
              payments: [{ method: 'CASH', amount: 200 }],
            } as any),
          () =>
            gateway.releaseAttempt(
              { id: ownerId, restaurantId },
              BRANCH,
              attempt.id,
              releaseInput,
            ),
        ]);
        expect(statuses(settled)).toEqual(['rejected', 'fulfilled']);
        expect(
          await prisma.payment.count({ where: { orderId: order.id } }),
        ).toBe(0);
        const row = await prisma.gatewayPayment.findUniqueOrThrow({
          where: { id: attempt.id },
        });
        expect(row.releasedAt).not.toBeNull();
      },
      TEST_MS,
    );
  });

  describe('bill edits against a partial payment', () => {
    it(
      'adding items queued behind the first payment is refused',
      async () => {
        const order = await takeaway();
        const settled = await raceBehind(lockRows('orders', [order.id]), [
          () =>
            orders.checkout(BRANCH, order.id, ownerId, {
              allowPartial: true,
              requestId: randomUUID(),
              payments: [{ method: 'CARD', amount: 50 }],
            } as any),
          () =>
            orders.addItems(BRANCH, order.id, [
              { menuItemId: plainItemId, quantity: 1, modifierIds: [] },
            ]),
        ]);
        expect(statuses(settled)).toEqual(['fulfilled', 'rejected']);
        const items = await prisma.orderItem.findMany({
          where: { orderId: order.id },
        });
        expect(items.map((i) => i.quantity)).toEqual([2]);
      },
      TEST_MS,
    );

    it(
      'changing an item queued behind the first payment is refused',
      async () => {
        const order = await takeaway();
        const line = await prisma.orderItem.findFirstOrThrow({
          where: { orderId: order.id },
        });
        const settled = await raceBehind(lockRows('orders', [order.id]), [
          () =>
            orders.checkout(BRANCH, order.id, ownerId, {
              allowPartial: true,
              requestId: randomUUID(),
              payments: [{ method: 'CARD', amount: 50 }],
            } as any),
          () =>
            orders.updateOrderItem(BRANCH, order.id, line.id, ownerId, {
              quantity: 5,
            }),
        ]);
        expect(statuses(settled)).toEqual(['fulfilled', 'rejected']);
        const after = await prisma.orderItem.findUniqueOrThrow({
          where: { id: line.id },
        });
        expect(after.quantity).toBe(2);
      },
      TEST_MS,
    );

    it(
      'a partial payment queued behind an item change charges against the new bill',
      async () => {
        const order = await takeaway();
        const line = await prisma.orderItem.findFirstOrThrow({
          where: { orderId: order.id },
        });
        const settled = await raceBehind(lockRows('orders', [order.id]), [
          () =>
            orders.updateOrderItem(BRANCH, order.id, line.id, ownerId, {
              quantity: 1,
            }),
          () =>
            orders.checkout(BRANCH, order.id, ownerId, {
              allowPartial: true,
              requestId: randomUUID(),
              payments: [{ method: 'CARD', amount: 150 }],
            } as any),
        ]);
        // The bill dropped to 100 first, so a 150 card payment is refused.
        expect(statuses(settled)).toEqual(['fulfilled', 'rejected']);
        expect(
          await prisma.payment.count({ where: { orderId: order.id } }),
        ).toBe(0);
      },
      TEST_MS,
    );
  });

  it(
    'opposite-direction merges serialise: one wins, neither deadlocks',
    async () => {
      const a = await takeaway();
      const b = await takeaway();
      const settled = await raceBehind(lockRows('orders', [a.id, b.id]), [
        () => orders.mergeOrders(BRANCH, a.id, b.id),
        () => orders.mergeOrders(BRANCH, b.id, a.id),
      ]);
      expect(reasons(settled).filter(isDeadlock)).toEqual([]);
      expect(statuses(settled)).toEqual(['fulfilled', 'rejected']);
      const items = await prisma.orderItem.count({ where: { orderId: a.id } });
      expect(items).toBe(2);
    },
    TEST_MS,
  );
  it(
    'opposite-direction stock transfers between two branches never deadlock',
    async () => {
      const transfers = app.get(TransfersService);
      const other = await prisma.branch.create({
        data: { restaurantId, name: `Race branch ${tag}` },
      });
      const name = `Race flour ${tag}`;
      const [here, there] = await Promise.all(
        [BRANCH, other.id].map((branchId) =>
          prisma.ingredient.create({
            data: { branchId, name, unit: 'KG', currentStock: 10 },
          }),
        ),
      );
      // Both transfers queue on their source rows; released together, each
      // then needed the other's source as its destination.
      const settled = await raceBehind(
        lockRows('ingredients', [here.id, there.id]),
        [
          () =>
            transfers.transfer(restaurantId, ownerId, BRANCH, {
              toBranchId: other.id,
              ingredientId: here.id,
              quantity: 1,
            }),
          () =>
            transfers.transfer(restaurantId, ownerId, other.id, {
              toBranchId: BRANCH,
              ingredientId: there.id,
              quantity: 1,
            }),
        ],
      );
      expect(reasons(settled).filter(isDeadlock)).toEqual([]);
      expect(statuses(settled)).toEqual(['fulfilled', 'fulfilled']);
    },
    TEST_MS,
  );
  it(
    'a referral attached while checkout holds the buyer waits, then sees the paid order',
    async () => {
      const referrals = app.get(ReferralsService);
      const restaurant = await prisma.restaurant.findUniqueOrThrow({
        where: { id: restaurantId },
      });
      await prisma.restaurant.update({
        where: { id: restaurantId },
        data: { referralEnabled: true, referralMinPurchase: 0 },
      });
      try {
        const code = `RC${tag.toUpperCase().replace(/[^A-Z0-9]/g, '0')}`;
        const referrer = await prisma.customer.create({
          data: {
            branchId: BRANCH,
            name: `Referrer ${tag}`,
            referralCode: code,
          },
        });
        const buyer = await customer();
        const order = await takeaway(plainItemId, 1, { customerId: buyer.id });
        // Checkout reads "no referral" and queues on the buyer; the attach
        // must queue behind it rather than slip a referrer in that checkout
        // never locked.
        const settled = await raceBehind(lockRows('customers', [buyer.id]), [
          () =>
            orders.checkout(BRANCH, order.id, ownerId, {
              payments: [{ method: 'CASH', amount: 100 }],
            } as any),
          () => referrals.attach(restaurantId, buyer.id, code),
        ]);
        expect(statuses(settled)).toEqual(['fulfilled', 'fulfilled']);
        const attached = (settled[1] as PromiseFulfilledResult<unknown>).value;
        expect(attached).toEqual({
          applied: false,
          reason: 'Referral rewards are for new customers',
        });
        expect(
          await prisma.referral.count({ where: { referredId: buyer.id } }),
        ).toBe(0);
        const after = await prisma.customer.findUniqueOrThrow({
          where: { id: referrer.id },
        });
        expect(after.loyaltyPoints).toBe(0);
      } finally {
        await prisma.restaurant.update({
          where: { id: restaurantId },
          data: {
            referralEnabled: restaurant.referralEnabled,
            referralMinPurchase: restaurant.referralMinPurchase,
          },
        });
      }
    },
    TEST_MS,
  );

  describe('same-ingredient stock writers', () => {
    const stocked = (currentStock: number) =>
      prisma.ingredient.create({
        data: {
          branchId: BRANCH,
          name: `Race rice ${tag} ${randomUUID().slice(0, 4)}`,
          unit: 'KG',
          currentStock,
        },
      });
    const stockOf = async (id: string) =>
      Number(
        (await prisma.ingredient.findUniqueOrThrow({ where: { id } }))
          .currentStock,
      );

    it(
      'two waste logs on one ingredient both land: neither reads a stale balance',
      async () => {
        const waste = app.get(WasteService);
        const rice = await stocked(10);
        const log = () =>
          waste.logWaste(BRANCH, ownerId, {
            ingredientId: rice.id,
            quantity: 3,
            reason: 'SPOILED',
          } as any);
        const settled = await raceBehind(lockRows('ingredients', [rice.id]), [
          log,
          log,
        ]);
        expect(statuses(settled)).toEqual(['fulfilled', 'fulfilled']);
        expect(await stockOf(rice.id)).toBe(4);
      },
      TEST_MS,
    );

    it(
      'two stock adjustments on one ingredient both land',
      async () => {
        const stock = app.get(StockService);
        const rice = await stocked(10);
        const adjust = (quantity: number) => () =>
          stock.adjustStock(BRANCH, ownerId, rice.id, {
            quantity,
            note: 'race count',
          });
        const settled = await raceBehind(lockRows('ingredients', [rice.id]), [
          adjust(2),
          adjust(-3),
        ]);
        expect(statuses(settled)).toEqual(['fulfilled', 'fulfilled']);
        expect(await stockOf(rice.id)).toBe(9);
      },
      TEST_MS,
    );

    it(
      'a goods receipt during a sale keeps the sale: stock is old - sold + received',
      async () => {
        const receipts = app.get(GoodsReceiptsService);
        const rice = await stocked(10);
        const supplier = await prisma.supplier.create({
          data: { branchId: BRANCH, name: `Race supplier ${tag}` },
        });
        // The holder is a sale in flight: it has locked the row and booked 2.
        const settled = await raceBehind(
          async (tx) => {
            await lockRows('ingredients', [rice.id])(tx);
            await tx.ingredient.update({
              where: { id: rice.id },
              data: { currentStock: 8 },
            });
          },
          [
            () =>
              receipts.createGoodsReceipt(BRANCH, ownerId, {
                supplierId: supplier.id,
                items: [{ ingredientId: rice.id, quantity: 5, unitCost: 10 }],
              }),
          ],
        );
        expect(statuses(settled)).toEqual(['fulfilled']);
        expect(await stockOf(rice.id)).toBe(13);
      },
      TEST_MS,
    );
  });
});
