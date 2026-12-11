import { BadRequestException } from '@nestjs/common';
import {
  addDaysToDate,
  localDate,
  businessDayBoundary,
} from '../../common/time';

export function billRange(from: string, to: string, timezone: string) {
  function valid(day: string) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      day < '1900-01-01' ||
      day > '9994-12-31'
    )
      return false;
    const date = new Date(day + 'T00:00:00Z');
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day;
  }

  if (!valid(from) || !valid(to) || from > to) {
    throw new BadRequestException('Enter a valid billed date range');
  }
  const year = Number(from.slice(0, 4)) + 5;
  const month = Number(from.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const anniversary = [
    year,
    from.slice(5, 7),
    String(Math.min(lastDay, Number(from.slice(8)))).padStart(2, '0'),
  ].join('-');
  if (to >= anniversary)
    throw new BadRequestException(
      'Billed date range cannot exceed five calendar years',
    );
  return {
    gte: businessDayBoundary(from, timezone),
    lt: businessDayBoundary(addDaysToDate(to, 1), timezone),
  };
}

export function billPresets(now: Date, timezone: string) {
  const today = localDate(now, timezone);
  const yesterday = addDaysToDate(today, -1);
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
  return {
    today: { from: today, to: today },
    yesterday: { from: yesterday, to: yesterday },
    week: { from: addDaysToDate(today, -((weekday + 6) % 7)), to: today },
    month: { from: today.slice(0, 7) + '-01', to: today },
    year: { from: today.slice(0, 4) + '-01-01', to: today },
  };
}
