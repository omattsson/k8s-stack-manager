const pad = (n: number) => String(n).padStart(2, '0');

/** The local calendar day of a date as YYYY-MM-DD. */
export function localDateString(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A local day (YYYY-MM-DD) as RFC 3339 with its local offset: midnight, or
 * the last microsecond of the day when `end` is true (#865). */
export function localDayBoundary(date: string, end: boolean): string {
  const [y, m, d] = date.split('-').map(Number);
  // End: next midnight minus 1 ms, so a repeated last hour takes the later offset.
  const at = end ? new Date(new Date(y, m - 1, d + 1).getTime() - 1) : new Date(y, m - 1, d);
  const minutes = -at.getTimezoneOffset();
  const sign = minutes >= 0 ? '+' : '-';
  const offset = `${sign}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
  const hms = `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  const time = end ? `${hms}.999999` : hms;
  return `${date}T${time}${offset}`;
}

/** The same local time `days` calendar days before `from` (DST-safe). */
export function localDaysAgo(days: number, from: Date = new Date()): Date {
  const d = new Date(from);
  d.setDate(d.getDate() - days);
  return d;
}
