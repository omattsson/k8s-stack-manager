import { describe, it, expect, vi, afterEach } from 'vitest';
import { timeAgo, notificationIcon, entityPath, formatTrigger, groupByDay } from '../notificationHelpers';

describe('notificationHelpers', () => {
  describe('timeAgo', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('returns "just now" for less than 60 seconds ago', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-15T12:00:30Z'));
      expect(timeAgo('2026-01-15T12:00:00Z')).toBe('just now');
    });

    it('returns minutes ago', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-15T12:05:00Z'));
      expect(timeAgo('2026-01-15T12:00:00Z')).toBe('5m ago');
    });

    it('returns hours ago', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-15T15:00:00Z'));
      expect(timeAgo('2026-01-15T12:00:00Z')).toBe('3h ago');
    });

    it('returns days ago', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-25T12:00:00Z'));
      expect(timeAgo('2026-01-15T12:00:00Z')).toBe('10d ago');
    });

    it('returns formatted date for > 30 days', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
      const result = timeAgo('2026-01-15T12:00:00Z');
      expect(result).not.toBe('');
      expect(result).not.toContain('ago');
    });

    it('returns dateStr for invalid date', () => {
      expect(timeAgo('not-a-date')).toBe('not-a-date');
    });

    it('returns "unknown" for empty string', () => {
      expect(timeAgo('')).toBe('unknown');
    });
  });

  describe('notificationIcon', () => {
    it('returns success icon for success type', () => {
      const icon = notificationIcon('deployment.success');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('success');
    });

    it('returns error icon for error type', () => {
      const icon = notificationIcon('deployment.error');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('error');
    });

    it('returns warning icon for stopped type', () => {
      const icon = notificationIcon('deployment.stopped');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('warning');
    });

    it('returns action icon for deleted type', () => {
      const icon = notificationIcon('instance.deleted');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('action');
    });

    it('returns success icon for completed type', () => {
      const icon = notificationIcon('clean.completed');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('success');
    });

    it('returns success icon for rollback.completed', () => {
      const icon = notificationIcon('rollback.completed');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('success');
    });

    it('returns error icon for clean.error', () => {
      const icon = notificationIcon('clean.error');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('error');
    });

    it('returns error icon for rollback.error', () => {
      const icon = notificationIcon('rollback.error');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('error');
    });

    it('returns success icon for instance.created', () => {
      const icon = notificationIcon('instance.created');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('success');
    });

    it('returns info icon for unknown type', () => {
      const icon = notificationIcon('something.else');
      expect(icon).toBeTruthy();
      expect(icon.props.color).toBe('info');
    });
  });

  describe('entityPath', () => {
    it.each([
      ['stack_instance', 'i-1', 'user', '/stack-instances/i-1'],
      ['stack_definition', 'd-1', 'user', '/stack-definitions/d-1/edit'],
      ['stack_template', 't-1', 'user', '/templates/t-1'],
      ['cluster', 'c-1', 'devops', '/admin/cluster-health'],
      ['cluster', 'c-1', 'user', ''],
      ['cleanup_policy', 'p-1', 'admin', '/admin/cleanup-policies'],
      ['cleanup_policy', 'p-1', 'devops', ''],
      ['unknown', 'x-1', 'admin', ''],
      [undefined, 'x-1', 'admin', ''],
      ['stack_instance', undefined, 'admin', ''],
    ])('maps %s/%s for %s to "%s"', (type, id, role, want) => {
      expect(entityPath(type, id, role)).toBe(want);
    });
  });

  describe('formatTrigger', () => {
    it('names the user who did the action', () => {
      expect(formatTrigger({ type: 'user', id: 'u2', name: 'alice' }, 'u1')).toBe('by alice');
    });

    it('returns "by you" when the receiver did the action', () => {
      expect(formatTrigger({ type: 'user', id: 'u1', name: 'bob' }, 'u1')).toBe('by you');
    });

    it('names the user when the current user is unknown', () => {
      expect(formatTrigger({ type: 'user', id: 'u1', name: 'bob' })).toBe('by bob');
    });

    it('returns "by a user" for a user trigger without a name', () => {
      expect(formatTrigger({ type: 'user', id: 'u2' }, 'u1')).toBe('by a user');
    });

    it('returns "by expiry" for a TTL or a fixed stop time', () => {
      expect(formatTrigger({ type: 'ttl' }, 'u1')).toBe('by expiry');
    });

    it('names the cleanup policy', () => {
      expect(formatTrigger({ type: 'cleanup-policy', id: 'p1', name: 'nightly' }, 'u1')).toBe(
        'by Cleanup policy nightly',
      );
    });

    it('returns "by a cleanup policy" for a policy without a name', () => {
      expect(formatTrigger({ type: 'cleanup-policy', id: 'p1' }, 'u1')).toBe('by a cleanup policy');
    });

    it('returns null without a trigger', () => {
      expect(formatTrigger(undefined, 'u1')).toBeNull();
    });

    it('returns null for an unknown trigger type', () => {
      const trigger = { type: 'robot' } as unknown as Parameters<typeof formatTrigger>[0];
      expect(formatTrigger(trigger, 'u1')).toBeNull();
    });
  });

  describe('groupByDay', () => {
    // Local times, so the test holds in any time zone.
    const now = new Date(2026, 0, 15, 0, 5);
    const row = (id: string, created_at: string) => ({ id, created_at });

    it('puts rows of the local day under Today and the rest under Earlier, in API order', () => {
      const rows = [
        row('a', new Date(2026, 0, 15, 0, 1).toISOString()),
        row('b', new Date(2026, 0, 14, 23, 59).toISOString()),
        row('c', new Date(2026, 0, 3).toISOString()),
      ];
      expect(groupByDay(rows, now)).toEqual([
        { label: 'Today', rows: [rows[0]] },
        { label: 'Earlier', rows: [rows[1], rows[2]] },
      ]);
    });

    it('drops an empty group', () => {
      const rows = [row('b', new Date(2026, 0, 14).toISOString())];
      expect(groupByDay(rows, now)).toEqual([{ label: 'Earlier', rows }]);
      expect(groupByDay([], now)).toEqual([]);
    });

    it('puts a row with a bad date under Earlier', () => {
      const rows = [row('x', 'not a date')];
      expect(groupByDay(rows, now)).toEqual([{ label: 'Earlier', rows }]);
    });
  });
});
