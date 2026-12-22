import { diffLines } from 'diff';

/** Number of added plus removed lines; the same diff the diff viewer draws. */
export const countChangedLines = (left: string, right: string): number =>
  diffLines(left, right).reduce((n, part) => (part.added || part.removed ? n + part.count : n), 0);
