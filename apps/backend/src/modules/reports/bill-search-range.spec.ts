import { billPresets, billRange } from './bill-search-range';

describe('bill search calendar', () => {
  it('uses the branch calendar, with a Monday-start week', () => {
    expect(
      billPresets(new Date('2026-12-09T01:00:00Z'), 'America/New_York'),
    ).toEqual({
      today: { from: '2026-12-08', to: '2026-12-08' },
      yesterday: { from: '2026-12-07', to: '2026-12-07' },
      week: { from: '2026-12-07', to: '2026-12-08' },
      month: { from: '2026-12-01', to: '2026-12-08' },
      year: { from: '2026-01-01', to: '2026-12-08' },
    });
  });

  it('uses half-open local dates through a DST shift', () => {
    expect(billRange('2025-03-09', '2025-03-09', 'America/New_York')).toEqual({
      gte: new Date('2025-03-09T05:00:00Z'),
      lt: new Date('2025-03-10T04:00:00Z'),
    });
  });

  it('starts on the first observable instant when the timezone skips midnight', () => {
    expect(billRange('2025-09-07', '2025-09-07', 'America/Santiago')).toEqual({
      gte: new Date('2025-09-07T04:00:00Z'),
      lt: new Date('2025-09-08T03:00:00Z'),
    });
    const skipped = billRange('2011-12-30', '2011-12-30', 'Pacific/Apia');
    expect(skipped.gte).toEqual(skipped.lt);
  });

  it('enforces the inclusive five-calendar-year boundary and clamps leap anniversaries', () => {
    expect(() => billRange('2020-02-29', '2025-02-27', 'UTC')).not.toThrow();
    expect(() => billRange('2020-02-29', '2025-02-28', 'UTC')).toThrow();
    expect(() => billRange('2021-01-01', '2025-12-31', 'UTC')).not.toThrow();
    expect(() => billRange('2021-01-01', '2026-01-01', 'UTC')).toThrow();
  });

  it.each([
    ['2025-02-29', '2025-03-01'],
    ['2026-12-10', '2026-12-09'],
  ])('rejects invalid or reversed calendar dates %s to %s', (from, to) =>
    expect(() => billRange(from, to, 'UTC')).toThrow(),
  );
});
