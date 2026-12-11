const pad = (n: number) => String(n).padStart(2, '0');

/** The local calendar day of a date as YYYY-MM-DD. */
export function localDateString(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * A local calendar day (YYYY-MM-DD, as a date input gives it) as RFC 3339
 * with the local offset of that moment: midnight, or the last microsecond of
 * the day when `end` is true (#865).
 */
export function localDayBoundary(date: string, end: boolean): string {
  const [y, m, d] = date.split('-').map(Number);
  const at = end ? new Date(y, m - 1, d, 23, 59, 59) : new Date(y, m - 1, d);
  const minutes = -at.getTimezoneOffset();
  const sign = minutes >= 0 ? '+' : '-';
  const offset = `${sign}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
  const time = end ? '23:59:59.999999' : `${pad(at.getHours())}:00:00`;
  return `${date}T${time}${offset}`;
}
