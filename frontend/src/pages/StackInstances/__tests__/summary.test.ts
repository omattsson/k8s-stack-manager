import { describe, it, expect } from 'vitest';
import { summaryLists } from '../summary';
import type { StackInstance } from '../../../types';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const inMin = (m: number) => new Date(NOW + m * 60_000).toISOString();
const stack = (o: Partial<StackInstance>) => ({
  id: o.name, name: 'x', namespace: 'ns', status: 'running', owner_id: '1', updated_at: '', ...o,
}) as StackInstance;

describe('summaryLists (#754)', () => {
  it('lists the error stacks as failing, newest first', () => {
    const { failing } = summaryLists([
      stack({ name: 'old', status: 'error', updated_at: '2026-12-17T10:00:00Z' }),
      stack({ name: 'stopped', status: 'stopped' }),
      stack({ name: 'new', status: 'error', updated_at: '2026-12-17T11:00:00Z' }),
      stack({ name: 'draft', status: 'draft' }),
    ], NOW);
    expect(failing.map((s) => s.name)).toEqual(['new', 'old']);
  });

  it('sorts failing stacks by time, also within one second', () => {
    const { failing } = summaryLists([
      stack({ name: 'whole', status: 'error', updated_at: '2026-12-17T11:00:05Z' }),
      stack({ name: 'later', status: 'error', updated_at: '2026-12-17T11:00:05.5Z' }),
    ], NOW);
    expect(failing.map((s) => s.name)).toEqual(['later', 'whole']);
  });

  it('lists running and partial stacks that expire within 1 h, soonest first', () => {
    const { expiring } = summaryLists([
      stack({ name: 'late', expires_at: inMin(59) }),
      stack({ name: 'outside', expires_at: inMin(61) }),
      stack({ name: 'expired', expires_at: inMin(-1) }),
      stack({ name: 'soon', status: 'partial', expires_at: inMin(5) }),
      stack({ name: 'draft', status: 'draft', expires_at: inMin(10) }),
      stack({ name: 'no-ttl' }),
    ], NOW);
    expect(expiring.map((s) => s.name)).toEqual(['soon', 'late']);
  });
});
