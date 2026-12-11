import {
  Controller,
  Get,
  Header,
  PayloadTooLargeException,
  Query,
} from '@nestjs/common';
import {
  dayBookQuerySchema,
  type DayBookQuery,
  type SessionUser,
} from '@nventra/types';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { toCsv, type CsvValue } from '../reports/csv';
import { DAY_BOOK_BYTE_LIMIT, DayBookService } from './day-book.service';

@Controller('v1/accounting/day-book')
export class DayBookController {
  constructor(private readonly dayBook: DayBookService) {}

  @Get()
  @Auth('reports.access', 'accounting.daybook.view')
  @Header('Cache-Control', 'no-store')
  read(
    @CurrentUser() user: SessionUser,
    @Query(new ZodValidationPipe(dayBookQuerySchema, 'query'))
    query: DayBookQuery,
  ) {
    return this.dayBook.read(user, query);
  }

  @Get('csv')
  @Auth('reports.access', 'accounting.daybook.view', 'data.export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="day-book.csv"')
  @Header('Cache-Control', 'no-store')
  async csv(
    @CurrentUser() user: SessionUser,
    @Query(new ZodValidationPipe(dayBookQuerySchema, 'query'))
    query: DayBookQuery,
  ) {
    const result = await this.dayBook.read(user, query);
    const rows: CsvValue[][] = [
      [
        'SNAPSHOT',
        ...Array<null>(12).fill(null),
        result.asOf,
        result.timezone,
        result.currency,
        result.partial ? 'Limited by permissions' : '',
        'Historical records may be missing',
      ],
      ...result.entries.map((entry) => [
        entry.source,
        entry.day,
        entry.occurredAt,
        entry.id,
        entry.amountPaise,
        'tender' in entry
          ? entry.tender
          : 'funding' in entry
            ? entry.funding
            : 'fromTill' in entry
              ? entry.fromTill
                ? 'FROM_TILL'
                : ''
              : '',
        'orderNumber' in entry
          ? entry.orderNumber
          : 'expenseId' in entry
            ? entry.expenseId
            : '',
        'anomaly' in entry ? entry.anomaly : '',
        'category' in entry ? entry.category : '',
      ]),
      ...(result.closings ?? []).map((row) => [
        'CLOSING',
        row.day,
        '',
        row.id,
        '',
        '',
        '',
        '',
        '',
        row.openingPaise,
        row.expectedPaise,
        row.countedPaise,
        row.variancePaise,
      ]),
    ];
    const columns = [
      'Source',
      'Business date',
      'Occurred at',
      'Source ID',
      'Amount (paise)',
      'Tender or funding',
      'Order or expense',
      'Cancelled order anomaly',
      'Expense category',
      'Opening (paise)',
      'Expected (paise)',
      'Counted (paise)',
      'Variance (paise)',
      'Snapshot at',
      'Timezone',
      'Currency',
      'Visibility',
      'Historical coverage',
    ];
    const csv = toCsv(
      columns,
      rows.map((row) => columns.map((_, index) => row[index])),
    );
    if (Buffer.byteLength(csv) > DAY_BOOK_BYTE_LIMIT) {
      throw new PayloadTooLargeException(
        'Day book export exceeds its limit. Narrow the date range.',
      );
    }
    return csv;
  }
}
