import { useEffect, useState, useCallback, useRef, useId, type ReactNode } from 'react';
import { Typography, Box, CircularProgress, Chip, Paper } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import { dashboardService } from '../../../api/client';
import { useWebSocket } from '../../../hooks/useWebSocket';
import { useAuth } from '../../../context/AuthContext';
import { hasAtLeastRole } from '../../../utils/roles';
import type { DashboardResponse, StackInstance } from '../../../types';
import ClusterHealthWidget from './ClusterHealthWidget';
import RecentDeploymentsWidget from './RecentDeploymentsWidget';
import ExpiringSoonWidget from './ExpiringSoonWidget';
import FailingInstancesWidget from './FailingInstancesWidget';

type PanelKey = 'failing' | 'expiring' | 'clusters' | 'deployments';

interface Props {
  /** The failing and expiring stacks of the current scope (summaryLists). */
  failing: StackInstance[];
  expiring: (StackInstance & { expires_at: string })[];
  onExtended: (id: string, newExpiresAt: string) => void;
  /** Shown at the right end of the pill row. */
  trailing?: ReactNode;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const DashboardWidgets = ({ failing, expiring, onExtended, trailing }: Props) => {
  const { user } = useAuth();
  // The API sends cluster health only to admin and devops (same rule as
  // GET /clusters). Role user does not see the pill instead of "unknown".
  const showClusterHealth = hasAtLeastRole(user?.role, 'devops');
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<PanelKey | null>(null);
  const panelId = useId();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchData = useCallback(async () => {
    try {
      setData(await dashboardService.getOverview());
    } catch {
      // Keep the last good data; the caption shows only when there is none.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [fetchData]);

  const debouncedRefetch = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      fetchData();
    }, 2000);
  }, [fetchData]);

  useWebSocket(
    useCallback(
      (msg) => {
        if (
          msg.type === 'deployment.status' ||
          msg.type === 'instance.status' ||
          msg.type === 'cluster.health_changed'
        ) {
          debouncedRefetch();
        }
      },
      [debouncedRefetch],
    ),
  );

  const pills: { key: PanelKey; label: string; region: string; color: 'error' | 'warning' | 'default'; content: ReactNode }[] = [];
  if (failing.length > 0) {
    pills.push({
      key: 'failing', label: `${failing.length} failing`, region: 'Failing Instances', color: 'error',
      content: <FailingInstancesWidget instances={failing} />,
    });
  }
  if (expiring.length > 0) {
    pills.push({
      key: 'expiring', label: `${expiring.length} expiring within 1 h`, region: 'Expiring Soon', color: 'warning',
      content: <ExpiringSoonWidget instances={expiring} onExtended={onExtended} />,
    });
  }
  if (data && showClusterHealth) {
    const down = data.clusters.filter((c) => c.health_status === 'unreachable').length;
    pills.push({
      key: 'clusters', label: plural(down, 'cluster down', 'clusters down'), region: 'Cluster Health', color: 'default',
      content: <ClusterHealthWidget clusters={data.clusters} />,
    });
  }
  if (data) {
    pills.push({
      key: 'deployments', label: plural(data.recent_deployments.length, 'recent deploy', 'recent deploys'),
      region: 'Recent Deployments', color: 'default',
      content: <RecentDeploymentsWidget deployments={data.recent_deployments} />,
    });
  }
  const openPill = pills.find((p) => p.key === open);
  // The pill went away (count 0): close its panel, so it does not reopen when the pill comes back.
  if (open && !openPill) setOpen(null);

  return (
    <Box sx={{ mb: 2 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        {pills.map((p) => {
          const expanded = openPill?.key === p.key;
          return (
            <Chip
              key={p.key}
              label={p.label}
              variant="outlined"
              color={p.color}
              size="small"
              icon={expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
              onClick={() => setOpen(expanded ? null : p.key)}
              aria-expanded={expanded}
              aria-controls={expanded ? panelId : undefined}
            />
          );
        })}
        {loading && <CircularProgress size={16} aria-label="Loading cluster health and recent deploys" />}
        {!loading && !data && (
          <Typography variant="caption" color="text.secondary">
            {showClusterHealth ? 'Cluster health and recent deploys did not load.' : 'Recent deploys did not load.'}
          </Typography>
        )}
        {trailing && <Box sx={{ ml: 'auto' }}>{trailing}</Box>}
      </Box>
      {openPill && (
        <Paper id={panelId} role="region" aria-label={openPill.region} variant="outlined" sx={{ mt: 1, p: 2 }}>
          {openPill.content}
        </Paper>
      )}
    </Box>
  );
};

export default DashboardWidgets;
