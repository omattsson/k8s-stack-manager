import { describe, it, expect } from 'vitest';
import { policyMode, describeCondition, describeCron } from '../policyText';

describe('policyMode', () => {
  it.each([
    [false, false, 'Disabled'],
    [false, true, 'Disabled'],
    [true, true, 'Dry run'],
    [true, false, 'Live'],
  ] as const)('enabled %s, dry_run %s is %s', (enabled, dry_run, mode) => {
    expect(policyMode({ enabled, dry_run })).toBe(mode);
  });
});

describe('describeCondition', () => {
  it.each([
    ['idle_days:3', 'Idle for 3 days'],
    ['stopped_days:14', 'Stopped for 14 days'],
    ['age_days:30', 'Created more than 30 days ago'],
    ['cleaned_days:7', 'Cleaned for 7 days'],
    ['status:stopped', 'Status is stopped'],
    ['ttl_expired', 'Expired'],
    ['expires_within_hours:12', 'Expires within 12 hours'],
  ])('%s is "%s"', (condition, sentence) => {
    expect(describeCondition(condition)).toBe(sentence);
  });

  it.each([
    ['idle_days:1', 'Idle for 1 day'],
    ['idle_days:01', 'Idle for 1 day'],
    ['age_days:007', 'Created more than 7 days ago'],
    ['expires_within_hours:1', 'Expires within 1 hour'],
  ])('uses the singular for 1: %s', (condition, sentence) => {
    expect(describeCondition(condition)).toBe(sentence);
  });

  it.each([
    ['status:running,expires_within_hours:12', 'Status is running and expires within 12 hours'],
    ['status:stopped, age_days:14', 'Status is stopped and created more than 14 days ago'],
  ])('joins several keys with "and": %s', (condition, sentence) => {
    expect(describeCondition(condition)).toBe(sentence);
  });

  it.each([
    ['idle_days: 3', 'Idle for 3 days'],
    [' status : stopped ', 'Status is stopped'],
    ['ttl_expired:x', 'Expired'],
    ['ttl_expired:', 'Expired'],
  ])('trims and accepts what the backend accepts: "%s"', (condition, sentence) => {
    expect(describeCondition(condition)).toBe(sentence);
  });

  it.each(['foo:1', 'idle_days:abc', 'idle_days:', 'status:', '', 'idle_days:3,bad', 'valueOf:1', 'constructor:5', 'toString:1', 'hasOwnProperty:1'])(
    'shows "%s" as written when it does not parse',
    (condition) => {
      expect(describeCondition(condition)).toBe(condition);
    },
  );
});

describe('describeCron', () => {
  it.each([
    ['0 2 * * *', 'Daily 02:00'],
    ['30 14 * * *', 'Daily 14:30'],
    ['0 3 * * 0', 'Sundays 03:00'],
    ['0 3 * * 7', 'Sundays 03:00'],
    ['5 9 * * 1', 'Mondays 09:05'],
    ['0 * * * *', 'Hourly'],
  ])('%s is "%s"', (cron, words) => {
    expect(describeCron(cron)).toBe(words);
  });

  it.each(['*/30 * * * *', '0 3 * * 1-5', '0 2 1 * *', '60 2 * * *', '0 24 * * *', 'bad'])(
    'shows "%s" as written when it has no words',
    (cron) => {
      expect(describeCron(cron)).toBe(cron);
    },
  );
});
