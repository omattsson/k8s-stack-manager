import { Box, Button, type SxProps, type Theme } from '@mui/material';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import ExtendTtlMenu from '../../components/ExtendTtlMenu';
import { hasFixedStopTime } from '../../utils/stopTime';
import type { StackInstance } from '../../types';

interface InstanceQuickActionsProps {
  instance: StackInstance;
  /** Deploy, Stop and Extend show only when true. */
  canModify: boolean;
  /** The stack URL: adds Open, for every user. */
  url?: string;
  sx?: SxProps<Theme>;
  /** A deploy or stop request for this stack runs. */
  busy?: boolean;
  onDeploy: (instance: StackInstance) => void;
  onStop: (instance: StackInstance) => void;
  onExtended: (id: string, expiresAt: string) => void;
}

/** Open, Deploy, Stop and Extend for one stack, with the same status rules as the stack page. */
const InstanceQuickActions = ({ instance, canModify, url, sx, busy = false, onDeploy, onStop, onExtended }: InstanceQuickActionsProps) => {
  const { status, name } = instance;
  const canDeploy = canModify && (status === 'draft' || status === 'stopped');
  const canStop = canModify && (status === 'running' || status === 'partial' || status === 'deploying' || status === 'stabilizing');
  const canExtend = canModify && !!instance.expires_at && new Date(instance.expires_at).getTime() > Date.now() && (
    status === 'running' || status === 'partial' || (hasFixedStopTime(instance) && status !== 'stopped')
  );
  if (!url && !canDeploy && !canStop && !canExtend) return null;

  return (
    <Box sx={[{ display: 'flex', flexWrap: 'wrap', gap: 1 }, ...(Array.isArray(sx) ? sx : [sx])]}>
      {url && (
        <Button
          size="small"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${name} (new tab)`}
          endIcon={<OpenInNewIcon fontSize="small" />}
        >
          Open
        </Button>
      )}
      {canDeploy && (
        <Button size="small" variant="outlined" aria-label={`Deploy ${name}`} disabled={busy} onClick={() => onDeploy(instance)}>
          Deploy
        </Button>
      )}
      {canStop && (
        <Button size="small" variant="outlined" aria-label={`Stop ${name}`} disabled={busy} onClick={() => onStop(instance)}>
          Stop
        </Button>
      )}
      {canExtend && (
        <ExtendTtlMenu
          instanceId={instance.id}
          instanceName={name}
          ariaLabel={`Extend ${name}`}
          expiresAt={instance.expires_at}
          onExtended={(updated) => { if (updated.expires_at) onExtended(instance.id, updated.expires_at); }}
        />
      )}
    </Box>
  );
};

export default InstanceQuickActions;
