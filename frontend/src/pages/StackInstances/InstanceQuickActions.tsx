import { Box, Button } from '@mui/material';
import ExtendTtlMenu from '../../components/ExtendTtlMenu';
import { hasFixedStopTime } from '../../utils/stopTime';
import type { StackInstance } from '../../types';

interface InstanceQuickActionsProps {
  instance: StackInstance;
  /** A deploy or stop request for this stack runs. */
  busy?: boolean;
  onDeploy: (instance: StackInstance) => void;
  onStop: (instance: StackInstance) => void;
  onExtended: (id: string, expiresAt: string) => void;
}

/** Deploy, Stop and Extend for one stack, with the same status rules as the stack page. The caller checks the permission. */
const InstanceQuickActions = ({ instance, busy = false, onDeploy, onStop, onExtended }: InstanceQuickActionsProps) => {
  const { status, name } = instance;
  const canDeploy = status === 'draft' || status === 'stopped';
  const canStop = status === 'running' || status === 'partial' || status === 'deploying' || status === 'stabilizing';
  const canExtend = !!instance.expires_at && new Date(instance.expires_at).getTime() > Date.now() && (
    status === 'running' || status === 'partial' || (hasFixedStopTime(instance) && status !== 'stopped')
  );
  if (!canDeploy && !canStop && !canExtend) return null;

  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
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
