import { describe, it, expect } from 'vitest';
import { defaultTeamId } from '../teamDefault';
import type { Team } from '../../types';

const team = (id: string): Team => ({ id, name: `Team ${id}`, description: '', created_at: '', updated_at: '' });
const t1 = team('t1');
const t2 = team('t2');

describe('defaultTeamId', () => {
  it('uses the definition team when the team exists', () => {
    expect(defaultTeamId('t1', [t1, t2], [t2])).toBe('t1');
  });

  it('ignores a deleted definition team', () => {
    expect(defaultTeamId('gone', [t1], [t1])).toBe('t1');
  });

  it('uses the only team of the creator', () => {
    expect(defaultTeamId(undefined, [t1, t2], [t2])).toBe('t2');
  });

  it('is empty when the creator is in two teams', () => {
    expect(defaultTeamId(undefined, [t1, t2], [t1, t2])).toBe('');
  });

  it('is empty when the creator is in no team', () => {
    expect(defaultTeamId(undefined, [t1, t2], [])).toBe('');
  });

  it('is empty for a deleted definition team and a creator in two teams', () => {
    expect(defaultTeamId('gone', [t1, t2], [t1, t2])).toBe('');
  });

  it('matches the team of the definition without case and returns the stored ID', () => {
    expect(defaultTeamId('T-ALPHA', [team('t-alpha')], [])).toBe('t-alpha');
  });
});
