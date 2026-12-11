import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { SessionUser } from '@nventra/types';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { BranchTimeService } from '../../common/services/branch-time.service';
import { PrismaService } from '../../prisma/prisma.service';
import { billPresets, billRange } from './bill-search-range';

export const billBranchQuery = z.strictObject({
  branchId: z.string().min(1).max(128),
});
export const billSearchQuery = billBranchQuery.extend({
  from: z.string().length(10),
  to: z.string().length(10),
  number: z.string().trim().min(1).max(64).optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9][0-9]?|100)$/)
    .transform(Number)
    .optional(),
  cursor: z.string().max(768).optional(),
});

const cursorSchema = z.tuple([z.iso.datetime(), z.string().min(1).max(128)]);
const summary = {
  id: true,
  orderNumber: true,
  billedAt: true,
  status: true,
  subtotal: true,
  discountAmount: true,
  taxAmount: true,
  totalAmount: true,
} satisfies Prisma.OrderSelect;
const lineLimit = 1000;
const byteLimit = 1024 * 1024;

@Injectable()
export class BillSearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchTime: BranchTimeService,
    private readonly config: ConfigService,
  ) {}

  private async withBranch<T>(
    user: SessionUser,
    branchId: string,
    signal: AbortSignal,
    read: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('statement_timeout', '5000', true)`;
          const assignment = await tx.userBranch.findFirst({
            where: {
              userId: user.id,
              branchId,
              branch: { restaurantId: user.restaurantId },
            },
            select: { userId: true },
          });
          if (!assignment)
            throw new NotFoundException('Bill or branch not found');
          signal.throwIfAborted();
          const result = await read(tx);
          signal.throwIfAborted();
          if (Buffer.byteLength(JSON.stringify(result)) > byteLimit) {
            throw new PayloadTooLargeException('Bill result exceeds 1 MiB');
          }
          return result;
        },
        {
          timeout: 5000,
          maxWait: 1000,
          isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (['P2024', 'P2028'].includes(error.code) ||
          error.meta?.code === '57014')
      ) {
        throw new ServiceUnavailableException('Bill query timed out');
      }
      throw error;
    }
  }

  async presets(user: SessionUser, branchId: string, signal: AbortSignal) {
    return this.withBranch(user, branchId, signal, async (tx) => {
      const timezone = await this.branchTime.tzForBranch(branchId, tx);
      return { timezone, dates: billPresets(new Date(), timezone) };
    });
  }

  async search(
    user: SessionUser,
    query: z.output<typeof billSearchQuery>,
    signal: AbortSignal,
  ) {
    return this.withBranch(user, query.branchId, signal, async (tx) => {
      const { branchId, from, to, number, cursor } = query;
      const timezone = await this.branchTime.tzForBranch(branchId, tx);
      signal.throwIfAborted();
      const range = billRange(from, to, timezone);
      const scope = JSON.stringify([
        user.id,
        user.restaurantId,
        branchId,
        from,
        to,
        number ?? null,
        timezone,
      ]);
      const anchor = cursor ? this.decode(cursor, scope) : undefined;
      const limit = query.limit ?? 25;
      const rows = await tx.order.findMany({
        where: {
          branchId,
          status: 'PAID',
          billedAt: range,
          ...(number === undefined ? {} : { orderNumber: number }),
          ...(anchor
            ? {
                OR: [
                  { billedAt: { lt: new Date(anchor[0]) } },
                  { billedAt: new Date(anchor[0]), id: { lt: anchor[1] } },
                ],
              }
            : {}),
        },
        orderBy: [{ billedAt: 'desc' }, { id: 'desc' }],
        select: summary,
        take: limit + 1,
      });
      signal.throwIfAborted();
      const missingBilledAt = cursor
        ? undefined
        : await tx.order.count({
            where: { branchId, status: 'PAID', billedAt: null },
          });
      const bills = rows.slice(0, limit);
      const last = bills.at(-1);
      const nextCursor =
        rows.length > limit && last?.billedAt
          ? this.encode([last.billedAt.toISOString(), last.id], scope)
          : null;
      return { bills, nextCursor, missingBilledAt };
    });
  }

  async detail(
    user: SessionUser,
    branchId: string,
    id: string,
    signal: AbortSignal,
  ) {
    return this.withBranch(user, branchId, signal, async (tx) => {
      const bill = await tx.order.findFirst({
        where: { id, branchId, status: 'PAID', billedAt: { not: null } },
        select: {
          ...summary,
          items: {
            select: {
              nameSnapshot: true,
              quantity: true,
              unitPriceSnapshot: true,
              taxRateSnapshot: true,
              lineTotal: true,
            },
            orderBy: { id: 'asc' },
            take: lineLimit + 1,
          },
        },
      });
      if (!bill) throw new NotFoundException('Bill or branch not found');
      if (bill.items.length > lineLimit) {
        throw new PayloadTooLargeException(
          'Bill has more than 1000 item lines',
        );
      }
      return bill;
    });
  }

  private signature(payload: string, scope: string) {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_SECRET'))
      .update(JSON.stringify(['report-bills-v1', scope, payload]))
      .digest();
  }

  private encode(anchor: z.output<typeof cursorSchema>, scope: string) {
    const payload = Buffer.from(JSON.stringify(anchor)).toString('base64url');
    return payload + '.' + this.signature(payload, scope).toString('base64url');
  }

  private decode(cursor: string, scope: string) {
    try {
      const [payload, mac, extra] = cursor.split('.');
      if (
        !payload ||
        !mac ||
        extra !== undefined ||
        !/^[\w-]+$/.test(payload) ||
        !/^[\w-]{43}$/.test(mac)
      )
        throw new Error();
      const actual = Buffer.from(mac, 'base64url');
      const expected = this.signature(payload, scope);
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      )
        throw new Error();
      return cursorSchema.parse(
        JSON.parse(Buffer.from(payload, 'base64url').toString()),
      );
    } catch {
      throw new BadRequestException('Invalid bill search cursor');
    }
  }
}
