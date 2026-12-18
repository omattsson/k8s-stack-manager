import { describe, expect, it } from 'vitest';
import { countChangedLines } from '../countChangedLines';

describe('countChangedLines', () => {
  it('counts a replaced line as one removed and one added line', () => {
    expect(countChangedLines('a\nb\n', 'a\nc\n')).toBe(2);
  });

  it('returns 0 for identical text', () => {
    expect(countChangedLines('a\nb\n', 'a\nb\n')).toBe(0);
  });

  it('counts one inserted line as 1', () => {
    expect(countChangedLines('a\nc\n', 'a\nb\nc\n')).toBe(1);
  });

  it('counts every line when one side is empty', () => {
    expect(countChangedLines('', 'a\nb\nc\n')).toBe(3);
  });
});
