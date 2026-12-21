import type { AuditLog } from '../../types';

export interface DetailRow {
  label: string;
  value: string;
}

interface AuditChange {
  field: string;
  old?: unknown;
  new?: unknown;
  redacted?: boolean;
}

const CONTEXT_FIELDS: Array<[keyof AuditLog, string]> = [
  ['auth_method', 'Auth method'],
  ['client_ip', 'Client IP'],
  ['request_id', 'Request ID'],
  ['trace_id', 'Trace ID'],
  ['api_key_id', 'API key ID'],
];

const ENTITY_TYPE_LABELS: Record<string, string> = {
  stack_instance: 'Stack',
  stack_definition: 'Definition',
  stack_template: 'Template',
  api_key: 'API key',
};

/** Returns the display name of an audit entity type, for example "Stack". */
export function entityTypeLabel(type: string): string {
  const known = ENTITY_TYPE_LABELS[type];
  if (known) return known;
  const words = type.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const show = (v: unknown): string => (v === undefined || v === null ? '(none)' : String(v));

function changeValue(c: AuditChange): string {
  if (c.redacted) return 'changed (hidden)';
  if (c.old === undefined && c.new === undefined) return 'changed';
  return `${show(c.old)} to ${show(c.new)}`;
}

/**
 * Returns the label and value rows of an audit entry: the request context
 * that is set, the entity ID when asked, then the details. A change set gives
 * one row per field. Details that are not a JSON object give one "Details" row.
 */
export function detailRows(log: AuditLog, withEntityId = false): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const [key, label] of CONTEXT_FIELDS) {
    const v = log[key];
    if (v) rows.push({ label, value: String(v) });
  }
  if (withEntityId && log.entity_id) rows.push({ label: 'Entity ID', value: log.entity_id });
  if (!log.details) return rows;
  let parsed: unknown;
  try {
    parsed = JSON.parse(log.details);
  } catch {
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    rows.push({ label: 'Details', value: log.details });
    return rows;
  }
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (key === 'changes' && Array.isArray(value)) {
      for (const c of value as AuditChange[]) rows.push({ label: c.field, value: changeValue(c) });
      continue;
    }
    rows.push({ label: key, value: typeof value === 'object' ? JSON.stringify(value) : String(value) });
  }
  return rows;
}
