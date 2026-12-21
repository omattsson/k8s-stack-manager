import type { Tone } from '../../components/StatusChip';

export type PolicyMode = 'Live' | 'Dry run' | 'Disabled';

export const policyMode = (p: { enabled: boolean; dry_run: boolean }): PolicyMode => {
  if (!p.enabled) return 'Disabled';
  return p.dry_run ? 'Dry run' : 'Live';
};

export const MODE_TONE: Record<PolicyMode, Tone> = { Live: 'ok', 'Dry run': 'warning', Disabled: 'neutral' };

export const ACTION_WORDS: Record<string, string> = { stop: 'Stops', clean: 'Cleans namespace', delete: 'Deletes' };
export const RUN_WORDS: Record<string, string> = { stop: 'Stop', clean: 'Clean namespace', delete: 'Delete' };

const count = (n: string, unit: string) => `${n} ${unit}${n === '1' ? '' : 's'}`;

const SENTENCES: Partial<Record<string, (n: string) => string>> = {
  idle_days: (n) => `Idle for ${count(n, 'day')}`,
  stopped_days: (n) => `Stopped for ${count(n, 'day')}`,
  age_days: (n) => `Created more than ${count(n, 'day')} ago`,
  cleaned_days: (n) => `Cleaned for ${count(n, 'day')}`,
  expires_within_hours: (n) => `Expires within ${count(n, 'hour')}`,
};

// Trims and accepts as conditions.go ParseCondition does.
const sentence = (part: string): string | null => {
  const [rawKey, rawValue] = part.split(/:(.*)/s);
  const key = rawKey.trim();
  const value = rawValue?.trim() ?? '';
  if (key === 'ttl_expired') return 'Expired';
  if (key === 'status') return value ? `Status is ${value}` : null;
  const make = Object.prototype.hasOwnProperty.call(SENTENCES, key) ? SENTENCES[key] : undefined;
  return make && /^\d+$/.test(value) ? make(String(Number(value))) : null;
};

/** The condition as a sentence, or as written when a part does not parse. */
export const describeCondition = (condition: string): string => {
  const sentences = condition.split(',').map((p) => sentence(p.trim()));
  if (!condition || sentences.some((s) => s === null)) return condition;
  return sentences
    .map((s, i) => (i === 0 ? s! : s!.charAt(0).toLowerCase() + s!.slice(1)))
    .join(' and ');
};

const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

/** The cron schedule in words, or as written when it has no simple form. */
export const describeCron = (cron: string): string => {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = parts;
  if (dom !== '*' || mon !== '*') return cron;
  if (min === '0' && hour === '*' && dow === '*') return 'Hourly';
  if (!/^\d{1,2}$/.test(min) || !/^\d{1,2}$/.test(hour) || Number(min) > 59 || Number(hour) > 23) return cron;
  const time = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
  if (dow === '*') return `Daily ${time}`;
  return /^[0-7]$/.test(dow) ? `${DAYS[Number(dow)]} ${time}` : cron;
};
