import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  permissionSatisfied,
  type DayBookEntry,
  type DayBookQuery,
  type DayBookResult,
  type SessionUser,
} from '@nventra/types';
import {
  addDaysToDate,
  businessDayBoundary,
  localDate,
} from '../../common/time';
import { BranchTimeService } from '../../common/services/branch-time.service';
import { PrismaService } from '../../prisma/prisma.service';
import { dayBookTotals, paise } from './day-book.calc';

const rowLimit = 100;
const take = rowLimit + 1;
function rowsIf<T>(allowed: boolean, read: () => Promise<T[]>): Promise<T[]> {
  return allowed ? read() : Promise.resolve([]);
}
const limitMessage =
  'Day book result exceeds its limit. Narrow the date range.';
export const DAY_BOOK_BYTE_LIMIT = 1024 * 1024;

const orderSelect = {
  id: true,
  status: true,
  orderNumber: true,
} satisfies Prisma.OrderSelect;

@Injectable()
export class DayBookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchTime: BranchTimeService,
  ) {}

  async read(
    user: SessionUser,
    { branchId, from, to }: DayBookQuery,
  ): Promise<DayBookResult> {
    if (
      from < '1900-01-01' ||
      to > '9998-12-31' ||
      from > to ||
      to > addDaysToDate(from, 30)
    ) {
      throw new BadRequestException('Choose up to 31 inclusive business days');
    }

    const has = (key: string) => permissionSatisfied(user.permissions, key);
    const scope = {
      sales: has('dashboard.sales.view'),
      accounting: has('accounting.manage'),
      petty: has('petty_cash.manage'),
    };

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET TRANSACTION READ ONLY`;
          const [snapshot] = await tx.$queryRaw<{ asOf: Date }[]>`
            SELECT transaction_timestamp() AS "asOf", set_config('statement_timeout', '5000', true)
          `;
          const branch = { id: branchId, restaurantId: user.restaurantId };
          const assignment = await tx.userBranch.findFirst({
            where: { userId: user.id, branchId, branch },
            select: {
              branch: {
                select: { restaurant: { select: { currency: true } } },
              },
            },
          });
          if (!assignment) throw new NotFoundException('Branch not found');
          const asOf = snapshot.asOf.toISOString();
          const timezone = await this.branchTime.tzForBranch(branchId, tx);
          const createdAt = {
            gte: businessDayBoundary(from, timezone),
            lt: businessDayBoundary(addDaysToDate(to, 1), timezone),
          };
          const businessDate = { gte: new Date(from), lte: new Date(to) };
          const scoped = { branchId, branch };
          const instantOrder = [{ createdAt: 'asc' }, { id: 'asc' }] as const;
          const orderScope = { branchId, branch };
          const transactionSelect = {
            id: true,
            amount: true,
            method: true,
            createdAt: true,
            order: { select: orderSelect },
          };
          const [payments, refunds, expenses, petty, closings] =
            await Promise.all([
              rowsIf(scope.sales, () =>
                tx.payment.findMany({
                  where: { order: orderScope, createdAt },
                  select: transactionSelect,
                  orderBy: [...instantOrder],
                  take,
                }),
              ),
              rowsIf(scope.sales, () =>
                tx.refund.findMany({
                  where: { order: orderScope, createdAt },
                  select: transactionSelect,
                  orderBy: [...instantOrder],
                  take,
                }),
              ),
              rowsIf(scope.accounting, () =>
                tx.expense.findMany({
                  where: {
                    ...scoped,
                    status: 'APPROVED',
                    spentOn: businessDate,
                  },
                  select: {
                    id: true,
                    spentOn: true,
                    amount: true,
                    category: true,
                    paidFromCash: true,
                    pettyCashEntry: { select: { branchId: true } },
                  },
                  orderBy: [{ spentOn: 'asc' }, { id: 'asc' }],
                  take,
                }),
              ),
              rowsIf(scope.petty, () =>
                tx.pettyCashEntry.findMany({
                  where: {
                    ...scoped,
                    businessDate,
                    OR: [
                      { kind: { in: ['TOP_UP', 'ADJUST'] } },
                      ...(scope.accounting
                        ? [
                            {
                              kind: 'PAYOUT' as const,
                              expense: {
                                ...scoped,
                                status: 'APPROVED' as const,
                                spentOn: businessDate,
                              },
                            },
                          ]
                        : []),
                    ],
                  },
                  select: {
                    id: true,
                    businessDate: true,
                    kind: true,
                    amount: true,
                    fromTill: true,
                    expenseId: true,
                  },
                  orderBy: [{ businessDate: 'asc' }, { id: 'asc' }],
                  take,
                }),
              ),
              rowsIf(scope.accounting, () =>
                tx.cashClosing.findMany({
                  where: { ...scoped, businessDate },
                  select: {
                    id: true,
                    businessDate: true,
                    openingFloat: true,
                    expectedCash: true,
                    countedCash: true,
                    variance: true,
                  },
                  orderBy: [{ businessDate: 'asc' }, { id: 'asc' }],
                  take,
                }),
              ),
            ]);

          if (
            payments.length +
              refunds.length +
              expenses.length +
              petty.length +
              closings.length >
            rowLimit
          ) {
            throw new PayloadTooLargeException(limitMessage);
          }

          const canOpenOrder = has('orders.create');
          const transaction = (
            row: (typeof payments)[number],
            source: 'PAYMENT' | 'REFUND',
          ): DayBookEntry => ({
            id: row.id,
            day: localDate(row.createdAt, timezone),
            occurredAt: row.createdAt.toISOString(),
            source,
            amountPaise: (source === 'REFUND' ? -1 : 1) * paise(row.amount),
            tender: row.method,
            orderNumber: row.order.orderNumber,
            anomaly: row.order.status === 'CANCELLED',
            ...(canOpenOrder ? { orderId: row.order.id } : {}),
          });
          const day = (value: Date) => value.toISOString().slice(0, 10);
          const entries: DayBookEntry[] = [
            ...payments.map((row) => transaction(row, 'PAYMENT')),
            ...refunds.map((row) => transaction(row, 'REFUND')),
            ...expenses.map((row): DayBookEntry => ({
              source: 'EXPENSE',
              id: row.id,
              day: day(row.spentOn),
              occurredAt: null,
              amountPaise: -paise(row.amount),
              category: row.category,
              funding:
                row.pettyCashEntry?.branchId === branchId
                  ? 'PETTY_CASH'
                  : row.paidFromCash
                    ? 'TILL'
                    : 'OTHER',
            })),
            ...petty.map((row): DayBookEntry => {
              const base = {
                id: row.id,
                day: day(row.businessDate),
                occurredAt: null,
              };
              // The relation predicate guarantees an approved visible expense for each payout.
              if (row.kind === 'PAYOUT')
                return {
                  ...base,
                  source: 'PAYOUT',
                  amountPaise: null,
                  expenseId: row.expenseId!,
                };
              return {
                ...base,
                source: row.kind,
                amountPaise: paise(row.amount),
                fromTill: row.fromTill,
              };
            }),
          ];
          entries.sort(
            (a, b) =>
              a.day.localeCompare(b.day) ||
              (a.occurredAt ?? '').localeCompare(b.occurredAt ?? '') ||
              a.source.localeCompare(b.source) ||
              a.id.localeCompare(b.id),
          );
          const result: DayBookResult = {
            asOf,
            timezone,
            currency: assignment.branch.restaurant.currency,
            partial: !scope.sales || !scope.accounting || !scope.petty,
            entries,
            totals: dayBookTotals(entries, scope),
            ...(scope.accounting
              ? {
                  closings: closings.map((row) => ({
                    id: row.id,
                    day: day(row.businessDate),
                    openingPaise: paise(row.openingFloat),
                    expectedPaise: paise(row.expectedCash),
                    countedPaise: paise(row.countedCash),
                    variancePaise: paise(row.variance),
                  })),
                }
              : {}),
          };
          if (Buffer.byteLength(JSON.stringify(result)) > DAY_BOOK_BYTE_LIMIT)
            throw new PayloadTooLargeException(limitMessage);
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
        throw new ServiceUnavailableException(
          'Day book query timed out. Narrow the date range.',
        );
      }
      throw error;
    }
  }
}
