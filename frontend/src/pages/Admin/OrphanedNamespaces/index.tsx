import { useEffect, useRef, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Button,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Paper,
  Chip,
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
import ConfirmDialog from '../../../components/ConfirmDialog';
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
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [focusRefresh, setFocusRefresh] = useState(false);
  const refreshRef = useRef<HTMLButtonElement>(null);
  const { showSuccess, showError } = useNotification();

  const fetchNamespaces = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await adminService.listOrphanedNamespaces();
      setNamespaces(data || []);
    } catch {
      setNamespaces([]);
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

  useEffect(() => {
    if (user?.role !== 'admin') return;
    clusterService.list()
      .then((clusters) => setClusterName(clusters.find((c) => c.is_default)?.name ?? ''))
      .catch(() => setClusterName(''));
  }, [user?.role]);

  // The row is gone after a delete, so focus moves to Refresh once the list renders.
  useEffect(() => {
    if (!focusRefresh) return;
    refreshRef.current?.focus();
    setFocusRefresh(false);
  }, [namespaces, focusRefresh]);

  const openDelete = (ns: OrphanedNamespace) => {
    setDeleteTarget(ns);
    setDeleteOpen(true);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleting(true);
    try {
      // The API wants confirm only for an unmanaged namespace (#839).
      await adminService.deleteOrphanedNamespace(target.name, target.managed ? undefined : target.name);
      showSuccess(`Namespace "${target.name}" deleted successfully`);
      // The namespace stays in phase Terminating for some time. Remove the row
      // now, so that the list shows the result of the delete.
      setNamespaces((prev) => prev.filter((ns) => ns.name !== target.name));
      setFocusRefresh(true);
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
        setFocusRefresh(true);
      }
    } finally {
      setDeleting(false);
      setDeleteOpen(false);
    }
  };

  const managedNamespaces = namespaces.filter((ns) => ns.managed);
  const unmanagedNamespaces = namespaces.filter((ns) => !ns.managed);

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
            <Button ref={refreshRef} variant="outlined" startIcon={<RefreshIcon />} onClick={fetchNamespaces} disabled={loading}>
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

      <ConfirmDialog
        open={deleteOpen}
        title="Delete namespace"
        message={deleteTarget && (
          <>
            Delete <strong>{deleteTarget.name}</strong>?
            {!deleteTarget.managed && ' Stack Manager did not create this namespace.'}
            {releasesOf(deleteTarget).length === 1 && ` Its Helm release ${releasesOf(deleteTarget)[0]} is uninstalled first.`}
            {releasesOf(deleteTarget).length > 1 && ` Its Helm releases ${releasesOf(deleteTarget).join(', ')} are uninstalled first.`}
            {' You cannot undo this.'}
          </>
        )}
        confirmText="Delete"
        requireText={deleteTarget?.name ?? ''}
        busy={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeleteOpen(false)}
      />
    </Box>
  );
};

export default OrphanedNamespaces;
