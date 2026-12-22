import { Chip, type Theme } from '@mui/material';
import type { DesignTokens } from '../../theme/palette';

export type Tone = 'ok' | 'error' | 'warning' | 'info' | 'neutral';

const TONE_COLORS: Record<Tone, [keyof DesignTokens, keyof DesignTokens]> = {
  ok: ['okInk', 'okBg'],
  error: ['errInk', 'errBg'],
  warning: ['warnInk', 'warnBg'],
  info: ['infoInk', 'infoBg'],
  neutral: ['ink2', 'neutralBg'],
};

const STACK: Record<string, [string, Tone]> = {
  draft: ['Draft', 'neutral'],
  deploying: ['Deploying', 'info'],
  stabilizing: ['Stabilizing', 'info'],
  running: ['Running', 'ok'],
  partial: ['Partly running', 'warning'],
  error: ['Failed', 'error'],
  stopping: ['Stopping', 'info'],
  stopped: ['Stopped', 'neutral'],
  cleaning: ['Cleaning', 'info'],
};

// A deploy log "running" is still in progress, so it is info, not ok.
const DEPLOY: Record<string, [string, Tone]> = {
  running: ['Running', 'info'],
  success: ['Success', 'ok'],
  partial: ['Partial', 'warning'],
  error: ['Failed', 'error'],
};

interface StatusChipProps {
  status: string;
  kind?: 'stack' | 'deploy';
  /** The clean is the first step of a delete (`delete_after_clean`, #755). */
  deleting?: boolean;
}

/** The ink and background of a tone, as Chip props. */
export const toneChipProps = (tone: Tone) => {
  const [ink, bg] = TONE_COLORS[tone];
  return {
    'data-tone': tone,
    sx: { color: (t: Theme) => t.palette.tokens[ink], bgcolor: (t: Theme) => t.palette.tokens[bg], fontWeight: 500 },
  };
};

const lookup = (status: string, kind: StatusChipProps['kind']): [string, Tone] => {
  const map = kind === 'deploy' ? DEPLOY : STACK;
  return Object.prototype.hasOwnProperty.call(map, status) ? map[status] : [status, 'neutral'];
};

/** The visible word of a status, for accessible names that repeat the chip text (WCAG 2.5.3). */
export const statusWord = (status: string, kind: StatusChipProps['kind'] = 'stack') => lookup(status, kind)[0];

const StatusChip = ({ status, kind = 'stack', deleting = false }: StatusChipProps) => {
  const [word, tone] = deleting && kind === 'stack' && status === 'cleaning' ? ['Deleting…', 'info' as const] : lookup(status, kind);
  return <Chip label={word} size="small" {...toneChipProps(tone)} />;
};

export default StatusChip;
