/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access */
import { BadRequestException } from '@nestjs/common';
import { DeliveryService } from './delivery.service';

function setup(order: Record<string, unknown> | null, zoneClash = false) {
  const prisma = {
    order: {
      findFirst: jest.fn().mockResolvedValue(order),
      update: jest
        .fn()
        .mockImplementation(({ data }) => ({ ...order, ...data })),
    },
    user: { findFirst: jest.fn().mockResolvedValue({ id: 'd1' }) },
    deliveryZone: {
      findFirst: jest
        .fn()
        .mockResolvedValue(zoneClash ? { name: 'Central' } : null),
      create: jest.fn().mockResolvedValue({ id: 'z1' }),
    },
    // lockOrders: the order's table lookup, then the locked order row.
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'o1', tableId: null }]),
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const realtime = { emitToBranch: jest.fn(), emitToUsers: jest.fn() };
  const webhooks = { emitForBranch: jest.fn() };
  const outbox = { enqueueOrderStatus: jest.fn() };
  const svc = new DeliveryService(
    prisma as never,
    realtime as never,
    webhooks as never,
    { sendToUsers: jest.fn() } as never,
    outbox as never,
  );
  return { svc, prisma, realtime, outbox };
}

describe('DeliveryService', () => {
  it('assigning a driver moves UNASSIGNED to ASSIGNED', async () => {
    const { svc, prisma, realtime } = setup({
      id: 'o1',
      deliveryStatus: 'UNASSIGNED',
    });
    await svc.assignDriver('b1', 'o1', 'd1');
    // decided and written under the shared order lock
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.order.update.mock.calls[0][0].data).toEqual({
      driverId: 'd1',
      deliveryStatus: 'ASSIGNED',
      assignedAt: expect.any(Date),
    });
    // the rider's phone is told straight away
    expect(realtime.emitToUsers).toHaveBeenCalledWith(
      ['d1'],
      'rider.assigned',
      expect.objectContaining({ orderId: 'o1' }),
    );
    expect(realtime.emitToBranch).toHaveBeenCalledWith('b1', 'order.updated', {
      id: 'o1',
    });
  });

  it('refuses to reassign once picked up', async () => {
    const { svc } = setup({ id: 'o1', deliveryStatus: 'PICKED_UP' });
    await expect(svc.assignDriver('b1', 'o1', 'd1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('cannot pick up without a driver', async () => {
    const { svc } = setup({
      id: 'o1',
      deliveryStatus: 'ASSIGNED',
      driverId: null,
    });
    await expect(svc.setStatus('b1', 'o1', 'PICKED_UP')).rejects.toThrow(
      'Assign a driver first',
    );
  });

  it('cannot skip straight from UNASSIGNED to DELIVERED', async () => {
    const { svc } = setup({ id: 'o1', deliveryStatus: 'UNASSIGNED' });
    await expect(svc.setStatus('b1', 'o1', 'DELIVERED')).rejects.toThrow(
      /Cannot move/,
    );
  });

  it('stamps deliveredAt when delivered', async () => {
    const { svc, prisma } = setup({
      id: 'o1',
      deliveryStatus: 'PICKED_UP',
      driverId: 'd1',
    });
    await svc.setStatus('b1', 'o1', 'DELIVERED');
    expect(
      prisma.order.update.mock.calls[0][0].data.deliveredAt,
    ).toBeInstanceOf(Date);
  });

  it('tells a delivery platform about own-fleet pickup and drop-off, in the same transaction', async () => {
    const { svc, prisma, outbox } = setup({
      id: 'o1',
      deliveryStatus: 'ASSIGNED',
      driverId: 'd1',
    });
    await svc.setStatus('b1', 'o1', 'PICKED_UP');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(outbox.enqueueOrderStatus).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ id: 'o1' }),
      'DISPATCHED',
    );
  });

  it('does not queue a platform status for assignment', async () => {
    const { svc, outbox } = setup({ id: 'o1', deliveryStatus: 'UNASSIGNED' });
    await svc.assignDriver('b1', 'o1', 'd1');
    expect(outbox.enqueueOrderStatus).not.toHaveBeenCalled();
  });

  it('rejects a pincode already covered by another active zone', async () => {
    const { svc } = setup(null, true);
    await expect(
      svc.createZone('b1', {
        name: 'N',
        fee: 10,
        minOrderAmount: 0,
        etaMinutes: 30,
        pincodes: ['700001'],
        isActive: true,
      }),
    ).rejects.toThrow(/already covered/);
  });
});
