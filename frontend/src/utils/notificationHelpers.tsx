import CheckCircleOutlined from '@mui/icons-material/CheckCircleOutlined';
import ErrorOutlined from '@mui/icons-material/ErrorOutlined';
import StopCircleOutlined from '@mui/icons-material/StopCircleOutlined';
import DeleteOutlined from '@mui/icons-material/DeleteOutlined';
import AddCircleOutlined from '@mui/icons-material/AddCircleOutlined';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import TimerOffOutlined from '@mui/icons-material/TimerOffOutlined';
import WarningAmberOutlined from '@mui/icons-material/WarningAmberOutlined';
import CleaningServicesOutlined from '@mui/icons-material/CleaningServicesOutlined';
import VpnKeyOutlined from '@mui/icons-material/VpnKeyOutlined';
import type { Notification } from '../types';
import { hasAtLeastRole } from './roles';

/**
 * Returns a human-readable relative time string for a given ISO date.
 */
export function timeAgo(dateStr: string): string {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  if (!Number.isFinite(then)) return dateStr || 'unknown';
  const diffSeconds = Math.floor((now - then) / 1000);

  if (diffSeconds < 60) return 'just now';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

/** Splits rows into "Today" (the local day of `now`) and "Earlier", in the given order; drops empty groups. */
export function groupByDay<T extends { created_at: string }>(rows: T[], now = new Date()): { label: 'Today' | 'Earlier'; rows: T[] }[] {
  const today = now.toDateString();
  const groups = [
    { label: 'Today' as const, rows: rows.filter((r) => new Date(r.created_at).toDateString() === today) },
    { label: 'Earlier' as const, rows: rows.filter((r) => new Date(r.created_at).toDateString() !== today) },
  ];
  return groups.filter((g) => g.rows.length > 0);
}

/**
 * Returns an MUI icon element appropriate for the notification type.
 */
export function notificationIcon(type: string) {
  if (type === 'deploy.timeout') return <TimerOffOutlined color="error" fontSize="small" />;
  if (type === 'stack.expiring') return <TimerOffOutlined color="warning" fontSize="small" />;
  if (type === 'quota.warning') return <WarningAmberOutlined color="warning" fontSize="small" />;
  if (type === 'secret.expiring') return <VpnKeyOutlined color="warning" fontSize="small" />;
  if (type.includes('cleanup') || type === 'stack.expired') return <CleaningServicesOutlined color="action" fontSize="small" />;
  if (type.includes('error')) return <ErrorOutlined color="error" fontSize="small" />;
  if (type.includes('success') || type.includes('completed')) return <CheckCircleOutlined color="success" fontSize="small" />;
  if (type.includes('stopped')) return <StopCircleOutlined color="warning" fontSize="small" />;
  if (type.includes('deleted')) return <DeleteOutlined color="action" fontSize="small" />;
  if (type.includes('created')) return <AddCircleOutlined color="success" fontSize="small" />;
  return <InfoOutlined color="info" fontSize="small" />;
}

/**
 * Returns the "who did it" text of a notification, for example "by alice",
 * "by you", "by expiry" or "by Cleanup policy nightly".
 *
 * @param trigger - The trigger of the notification (omitted for older notifications).
 * @param currentUserId - The ID of the signed-in user, who receives the notification.
 * @returns The text, or null when the trigger is missing or unknown.
 */
export function formatTrigger(
  trigger: Notification['trigger'],
  currentUserId?: string,
): string | null {
  if (!trigger) return null;
  switch (trigger.type) {
    case 'user':
      if (currentUserId && trigger.id === currentUserId) return 'by you';
      return trigger.name ? `by ${trigger.name}` : 'by a user';
    case 'ttl':
      // Also a fixed stop time (expires_at), so the text does not say "TTL" (#652).
      return 'by expiry';
    case 'cleanup-policy':
      return trigger.name ? `by Cleanup policy ${trigger.name}` : 'by a cleanup policy';
    default:
      return null;
  }
}

/**
 * Maps a notification entity to the frontend route that shows it, or '' when there is none
 * or the role cannot open it. Cluster and cleanup policy pages have no per-entity route.
 */
export function entityPath(entityType?: string, entityId?: string, role?: string): string {
  if (!entityId) return '';
  const id = encodeURIComponent(entityId);
  switch (entityType) {
    case 'stack_instance':
      return `/stack-instances/${id}`;
    case 'stack_definition':
      return `/stack-definitions/${id}/edit`;
    case 'stack_template':
      return `/templates/${id}`;
    case 'cluster':
      return hasAtLeastRole(role, 'devops') ? '/admin/cluster-health' : '';
    case 'cleanup_policy':
      return hasAtLeastRole(role, 'admin') ? '/admin/cleanup-policies' : '';
    default:
      return '';
  }
}
