import { describe, it, expect } from 'vitest';
import { localDateString, localDayBoundary, localDaysAgo } from '../localDates';

const RFC3339_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

describe('localDateString', () => {
  it('gives the local calendar day', () => {
    expect(localDateString(new Date(2026, 11, 4, 0, 30))).toBe('2026-12-04');
    expect(localDateString(new Date(2026, 0, 9, 23, 59))).toBe('2026-01-09');
  });
});

describe('localDayBoundary', () => {
  it('gives the local midnight of the start day with its offset', () => {
    const v = localDayBoundary('2026-12-04', false);
    expect(v).toMatch(RFC3339_OFFSET);
    expect(new Date(v).getTime()).toBe(new Date(2026, 11, 4, 0, 0, 0, 0).getTime());
  });

  it('gives the last moment of the local end day with its offset', () => {
    const v = localDayBoundary('2026-12-11', true);
    expect(v).toMatch(RFC3339_OFFSET);
    expect(new Date(v).getTime()).toBe(new Date(2026, 11, 11, 23, 59, 59, 999).getTime());
    expect(v).toContain('T23:59:59.999999');
  });

  it('uses the offset of the day itself on a DST change day', () => {
    // 2026-03-29 and 2026-10-25 are DST changes in many zones; the value must stay local midnight.
    for (const d of ['2026-03-29', '2026-10-25']) {
      const [y, m, day] = d.split('-').map(Number);
      expect(new Date(localDayBoundary(d, false)).getTime()).toBe(new Date(y, m - 1, day).getTime());
    }
  });

  it('takes the later offset when the last hour of the end day repeats', () => {
    // America/Santiago turns the clock back at midnight on 2026-04-04: 23:00-23:59 runs twice.
    const tz = process.env.TZ;
    process.env.TZ = 'America/Santiago';
    try {
      expect(localDayBoundary('2026-04-04', true)).toBe('2026-04-04T23:59:59.999999-04:00');
      expect(localDayBoundary('2026-04-05', false)).toBe('2026-04-05T00:00:00-04:00');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });

  it('ends the day before a skipped last hour', () => {
    // America/Nuuk jumps from 23:00 -02:00 to 00:00 -01:00 on 2026-03-28: 23:00-23:59 does not exist.
    const tz = process.env.TZ;
    process.env.TZ = 'America/Nuuk';
    try {
      expect(localDayBoundary('2026-03-28', true)).toBe('2026-03-28T22:59:59.999999-02:00');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});

describe('localDaysAgo', () => {
  it('steps back calendar days, also across a DST change', () => {
    // Pinned zone (DST change on 2026-03-29), so a UTC runner still checks it: 7 x 24h lands on the 22nd.
    const tz = process.env.TZ;
    process.env.TZ = 'Europe/Stockholm';
    try {
      expect(localDateString(localDaysAgo(7, new Date(2026, 2, 30, 0, 30)))).toBe('2026-03-23');
      expect(localDateString(localDaysAgo(1, new Date(2026, 0, 1, 12)))).toBe('2025-12-31');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
});
