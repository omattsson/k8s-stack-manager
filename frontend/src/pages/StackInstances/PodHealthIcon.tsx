import { Tooltip } from '@mui/material';
import AutorenewIcon from '@mui/icons-material/Autorenew';
import CancelIcon from '@mui/icons-material/Cancel';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import HelpOutlineIcon from '@mui/icons-material/HelpOutlineOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import type { NamespaceStatus } from '../../types';

type K8sHealthStatus = NamespaceStatus['status'];

/**
 * A shape for each pod health, so that the state does not depend on colour:
 * warning and error are nearly the same lightness in light mode.
 */
const POD_HEALTH_ICONS: Record<K8sHealthStatus, { Icon: typeof CheckCircleIcon; color: string }> = {
  healthy: { Icon: CheckCircleIcon, color: 'success.main' },
  progressing: { Icon: AutorenewIcon, color: 'info.main' },
  degraded: { Icon: WarningAmberIcon, color: 'warning.main' },
  error: { Icon: CancelIcon, color: 'error.main' },
  not_found: { Icon: HelpOutlineIcon, color: 'text.secondary' },
};

const DEPLOYED_STATUSES = new Set(['running', 'partial', 'deploying', 'stabilizing']);

/** Pod health of a stack; nothing while the stack has no deployed releases. */
const PodHealthIcon = ({ status, instanceStatus }: { status?: K8sHealthStatus; instanceStatus: string }) => {
  if (!status || !DEPLOYED_STATUSES.has(instanceStatus)) return null;
  const { Icon, color } = POD_HEALTH_ICONS[status] ?? POD_HEALTH_ICONS.not_found;
  return (
    <Tooltip title={`Health: ${status}`} arrow>
      <Icon
        role="img"
        aria-hidden={false}
        aria-label={`Pod health: ${status}`}
        sx={{ fontSize: 16, color, ml: 1, flexShrink: 0 }}
      />
    </Tooltip>
  );
};

export default PodHealthIcon;
