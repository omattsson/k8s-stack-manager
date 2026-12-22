import { useEffect, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Button,
  CircularProgress,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Paper,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import { adminService, clusterService } from '../../../api/client';
import { useAuth } from '../../../context/AuthContext';
import { useNotification } from '../../../context/NotificationContext';
import type { OrphanedNamespace } from '../../../types';
import LoadingState from '../../../components/LoadingState';
import PageHeader from '../../../components/PageHeader';
import TableScrollBox from '../../../components/TableScrollBox';
import RowAction from '../../../components/RowAction';
import EmptyState from '../../../components/EmptyState';
import { toneChipProps } from '../../../components/StatusChip';
import { FONT_FAMILY_MONO } from '../../../theme/typography';
import { visuallyHidden } from '../../../utils/visuallyHidden';
import { timeAgo } from '../../../utils/timeAgo';
import { getApiErrorInfo } from '../../../utils/apiError';

/** Helm releases of a namespace; null from the API means none. */
const releasesOf = (ns: OrphanedNamespace): string[] => ns.helm_releases ?? [];

const SECTIONS = {
  managed: {
    title: 'Managed by Stack Manager, no stack',
    why: 'Carries the managed-by label. Safe to delete once you have checked nobody uses it.',
  },
  unmanaged: {
    title: 'Unmanaged',
    why: 'Has the stack- prefix but not our label: another team or tool may own it.',
  },
};

const OrphanedNamespaces = () => {
  const { user } = useAuth();

  const [namespaces, setNamespaces] = useState<OrphanedNamespace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clusterName, setClusterName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<OrphanedNamespace | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const { showSuccess, showError } = useNotification();

  const fetchNamespaces = useCallback(async () => {
    setLoading(true);
    setError(null);
    clusterService.list()
      .then((clusters) => setClusterName(clusters.find((c) => c.is_default)?.name ?? ''))
      .catch(() => setClusterName(''));
    try {
      const data = await adminService.listOrphanedNamespaces();
      setNamespaces(data || []);
    } catch {
      setError('Failed to load orphaned namespaces');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user?.role === 'admin') {
      fetchNamespaces();
    }
  }, [fetchNamespaces, user]);

  const openDelete = (ns: OrphanedNamespace) => {
    setConfirmName('');
    setDeleteTarget(ns);
  };

  const closeDelete = () => {
    setDeleteTarget(null);
    setConfirmName('');
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteLoading(true);
    try {
      // An unmanaged namespace needs the typed full name as confirmation.
      await adminService.deleteOrphanedNamespace(target.name, target.managed ? undefined : confirmName);
      showSuccess(`Namespace "${target.name}" deleted successfully`);
      // The namespace stays in phase Terminating for some time. Remove the row
      // now, so that the list shows the result of the delete.
      setNamespaces((prev) => prev.filter((ns) => ns.name !== target.name));
    } catch (err) {
      // 409 (not orphaned, or unmanaged without confirmation) and 404 (already
      // gone) carry a message that tells the admin what to do.
      const { status, message } = getApiErrorInfo(err);
      if ((status === 409 || status === 404) && message) {
        showError(`Failed to delete namespace "${target.name}": ${message}`);
      } else {
        showError(`Failed to delete namespace "${target.name}"`);
      }
      if (status === 404) {
        setNamespaces((prev) => prev.filter((ns) => ns.name !== target.name));
      }
    } finally {
      setDeleteLoading(false);
      closeDelete();
    }
  };

  const managedNamespaces = namespaces.filter((ns) => ns.managed);
  const unmanagedNamespaces = namespaces.filter((ns) => !ns.managed);
  const confirmRequired = Boolean(deleteTarget && !deleteTarget.managed);
  const confirmMatches = !confirmRequired || confirmName === deleteTarget?.name;

  const renderSection = (rows: OrphanedNamespace[], { title, why }: { title: string; why: string }) => (
    <Paper component="section" sx={{ p: 3, mb: 3 }}>
      <Typography variant="h6" component="h2">{title}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{why}</Typography>
      <TableScrollBox label={title}>
        <Table>
          <TableHead>
            <TableRow>
              <TableCell>Namespace</TableCell>
              <TableCell>Age</TableCell>
              <TableCell>Phase</TableCell>
              <TableCell align="right">Pods</TableCell>
              <TableCell align="right">Deployments</TableCell>
              <TableCell align="right">Services</TableCell>
              <TableCell>Helm releases</TableCell>
              <TableCell align="right">
                <Box component="span" sx={visuallyHidden}>Actions</Box>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((ns) => (
              <TableRow key={ns.name} hover>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 500, fontFamily: FONT_FAMILY_MONO }}>
                    {ns.name}
                  </Typography>
                </TableCell>
                <TableCell>
                  <time dateTime={ns.created_at} title={new Date(ns.created_at).toLocaleString()}>
                    {timeAgo(ns.created_at)}
                  </time>
                </TableCell>
                <TableCell>
                  <Chip label={ns.phase} size="small" {...toneChipProps(ns.phase === 'Active' ? 'ok' : 'neutral')} />
                </TableCell>
                <TableCell align="right">{ns.resource_counts?.pods ?? '-'}</TableCell>
                <TableCell align="right">{ns.resource_counts?.deployments ?? '-'}</TableCell>
                <TableCell align="right">{ns.resource_counts?.services ?? '-'}</TableCell>
                <TableCell>
                  {releasesOf(ns).length > 0 ? releasesOf(ns).join(', ') : (
                    <Typography variant="body2" color="text.secondary">None</Typography>
                  )}
                </TableCell>
                <TableCell align="right">
                  {ns.phase === 'Terminating' ? (
                    <Typography variant="body2" color="text.secondary">Deleting</Typography>
                  ) : (
                    <RowAction label="Delete" rowName={ns.name} destructive onClick={() => openDelete(ns)} />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScrollBox>
    </Paper>
  );

  // Access guard
  if (user?.role !== 'admin') {
    return (
      <Box sx={{ mt: 4 }}>
        <Alert severity="error">You do not have permission to access this page. Admin role required.</Alert>
      </Box>
    );
  }

  return (
    <Box>
      <PageHeader
        title="Orphaned namespaces"
        description="Namespaces named stack-… that no stack owns. Usually left behind by a failed delete."
        actions={
          <>
            {clusterName && (
              <Typography color="text.secondary" sx={{ alignSelf: 'center' }}>Cluster: {clusterName}</Typography>
            )}
            <Button variant="outlined" startIcon={<RefreshIcon />} onClick={fetchNamespaces} disabled={loading}>
              Refresh
            </Button>
          </>
        }
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading && <LoadingState label="Loading namespaces..." />}

      {!loading && !error && namespaces.length === 0 && (
        <EmptyState title="No orphaned namespaces found" description="All stack namespaces have matching instances." />
      )}

      {!loading && managedNamespaces.length > 0 && renderSection(managedNamespaces, SECTIONS.managed)}
      {!loading && unmanagedNamespaces.length > 0 && renderSection(unmanagedNamespaces, SECTIONS.unmanaged)}

      {/* Delete confirmation dialog */}
      <Dialog open={Boolean(deleteTarget)} onClose={() => !deleteLoading && closeDelete()}>
        <DialogTitle>Delete Orphaned Namespace</DialogTitle>
        <DialogContent>
          <Typography>
            Are you sure you want to delete namespace <strong>{deleteTarget?.name}</strong>?
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            This will uninstall all Helm releases and delete the Kubernetes namespace.
            This action cannot be undone.
          </Typography>
          {deleteTarget && releasesOf(deleteTarget).length > 0 && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              {releasesOf(deleteTarget).length} Helm release(s) will be uninstalled:
              {' '}{releasesOf(deleteTarget).join(', ')}
            </Alert>
          )}
          {confirmRequired && (
            <>
              <Alert severity="error" sx={{ mt: 2 }}>
                k8s-stack-manager did not create this namespace (no managed-by label).
              </Alert>
              <TextField
                label="Type the namespace name to confirm"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                fullWidth
                size="small"
                autoComplete="off"
                sx={{ mt: 2 }}
              />
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDelete} disabled={deleteLoading}>Cancel</Button>
          <Button
            variant="contained"
            color="error"
            onClick={handleDelete}
            disabled={deleteLoading || !confirmMatches}
          >
            {deleteLoading ? <CircularProgress size={20} /> : 'Delete Namespace'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default OrphanedNamespaces;
