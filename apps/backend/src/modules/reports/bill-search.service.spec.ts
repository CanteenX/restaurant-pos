import {
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { SessionUser } from '@nventra/types';
import type { BranchTimeService } from '../../common/services/branch-time.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { BillSearchService } from './bill-search.service';

describe('bill search execution limits', () => {
  const user: SessionUser = {
    id: 'u',
    restaurantId: 'r',
    name: 'Viewer',
    roleId: 'role',
    roleName: 'Reader',
    permissions: [],
  };
  const query = { branchId: 'branch', from: '2020-01-01', to: '2024-12-31' };
  const signal = new AbortController().signal;
  const create = () => {
    const tx = {
      $queryRaw: jest.fn(),
      userBranch: { findFirst: jest.fn().mockResolvedValue({ userId: 'u' }) },
      order: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const transaction = jest.fn((read: (db: typeof tx) => Promise<unknown>) =>
      read(tx),
    );
    const service = new BillSearchService(
      { $transaction: transaction } as unknown as PrismaService,
      {
        tzForBranch: () => Promise.resolve('UTC'),
      } as unknown as BranchTimeService,
      {} as ConfigService,
    );
    return { service, transaction, tx };
  };

  it('sets a five-second database budget and refuses oversized results', async () => {
    const { service, tx, transaction } = create();
    tx.order.findMany.mockResolvedValue([
      { orderNumber: 'x'.repeat(1024 * 1024) },
    ]);
    await expect(service.search(user, query, signal)).rejects.toBeInstanceOf(
      PayloadTooLargeException,
    );
    expect(tx.$queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([
        "SELECT set_config('statement_timeout', '5000', true)",
      ]),
    );
    expect(transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ timeout: 5000 }),
    );
    expect(tx.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 26 }),
    );
  });

  it('reports timeout without returning a partial page', async () => {
    const { service, tx } = create();
    tx.order.findMany.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('deadline', {
        code: 'P2028',
        clientVersion: 'test',
      }),
    );
    await expect(service.search(user, query, signal)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(tx.order.count).not.toHaveBeenCalled();
  });

  it('does not start or continue work after cancellation', async () => {
    const { service, tx, transaction } = create();
    const abort = new AbortController();
    abort.abort();
    await expect(
      service.search(user, query, abort.signal),
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(transaction).not.toHaveBeenCalled();
    const inFlight = new AbortController();
    tx.order.findMany.mockImplementation(() => {
      inFlight.abort();
      return Promise.resolve([]);
    });
    await expect(
      service.search(user, query, inFlight.signal),
    ).rejects.toHaveProperty('name', 'AbortError');
    expect(tx.order.count).not.toHaveBeenCalled();
  });
});
