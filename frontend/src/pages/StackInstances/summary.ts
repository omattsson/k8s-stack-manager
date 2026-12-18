import type { StackInstance } from '../../types';

// The window of the server's expiring list. The server also drops a stack after its expiry warning; this list keeps it.
export const EXPIRING_WINDOW_MS = 60 * 60 * 1000;

/** The failing and expiring stacks of the loaded list, so they follow the scope (#754). */
export function summaryLists(instances: StackInstance[], now: number) {
  const failing = instances
    .filter((s) => s.status === 'error')
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const left = (s: StackInstance) => (s.expires_at ? Date.parse(s.expires_at) - now : NaN);
  const expiring = instances
    .filter((s): s is StackInstance & { expires_at: string } =>
      (s.status === 'running' || s.status === 'partial') && left(s) > 0 && left(s) <= EXPIRING_WINDOW_MS)
    .sort((a, b) => left(a) - left(b));
  return { failing, expiring };
}
