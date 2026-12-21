import { useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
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
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  FormControlLabel,
  Checkbox,
  FormHelperText,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { clusterService } from '../../../api/client';
import type { Cluster, CreateClusterRequest, UpdateClusterRequest, ClusterTestResult } from '../../../types';
import LoadingState from '../../../components/LoadingState';
import QuotaConfigDialog from '../../../components/QuotaConfigDialog';
import ConfirmDialog from '../../../components/ConfirmDialog';
import PageHeader from '../../../components/PageHeader';
import TableScrollBox from '../../../components/TableScrollBox';
import RowAction from '../../../components/RowAction';
import { toneChipProps, type Tone } from '../../../components/StatusChip';
import { visuallyHidden } from '../../../utils/visuallyHidden';
import { useNotification } from '../../../context/NotificationContext';

const emptyCreateForm: CreateClusterRequest = {
  name: '',
  description: '',
  api_server_url: '',
  kubeconfig_data: '',
  kubeconfig_path: '',
  region: '',
  max_namespaces: 0,
  max_instances_per_user: 0,
  use_in_cluster: false,
  allow_port_forward: false,
  allow_exec: false,
};

const HEALTH: Record<string, { label: string; tone: Tone }> = {
  healthy: { label: 'Healthy', tone: 'ok' },
  degraded: { label: 'Degraded', tone: 'warning' },
  unreachable: { label: 'Unreachable', tone: 'error' },
};
const UNKNOWN_HEALTH = { label: 'Unknown', tone: 'neutral' as Tone };

const accessLabel = (c: Cluster): string =>
  [c.allow_exec && 'Exec', c.allow_port_forward && (c.allow_exec ? 'port-forward' : 'Port-forward')]
    .filter(Boolean).join(', ') || 'None';

const KUBECONFIG_HELP = 'Needs KUBECONFIG_ENCRYPTION_KEY on the server. Without it, use a kubeconfig path. It is never shown again.';

const DialogSection = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <Box component="section" aria-labelledby={id} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
    <Typography id={id} variant="subtitle2" component="h3">{title}</Typography>
    {children}
  </Box>
);

const isValidClusterUrl = (url: string): boolean => {
  if (!url.trim()) return true; // empty is handled by required check
  return url.startsWith('https://');
};

const Clusters = () => {
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create / Edit dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingCluster, setEditingCluster] = useState<Cluster | null>(null);
  const [form, setForm] = useState<CreateClusterRequest>(emptyCreateForm);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dialogLoading, setDialogLoading] = useState(false);

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState<Cluster | null>(null);
  // Quota config dialog
  const [quotaTarget, setQuotaTarget] = useState<Cluster | null>(null);
  const { showSuccess, showError } = useNotification();

  // Rows stay mounted on a refresh, so focus can move to a row after an action.
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // After a delete the row that opened the dialog is gone, so focus goes to Add cluster.
  const [deleted, setDeleted] = useState(false);
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'));
  const [focusEditId, setFocusEditId] = useState<string | null>(null);

  const fetchClusters = useCallback(async () => {
    setError(null);
    try {
      const data = await clusterService.list();
      setClusters(data || []);
    } catch {
      setError('Failed to load clusters');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchClusters();
  }, [fetchClusters]);

  useEffect(() => {
    if (!focusEditId) return;
    rowRefs.current[focusEditId]?.querySelector<HTMLElement>('button[aria-label^="Edit "]')?.focus();
    setFocusEditId(null);
  }, [clusters, focusEditId]);

  const openCreateDialog = () => {
    setEditingCluster(null);
    setForm(emptyCreateForm);
    setDialogError(null);
    setDeleted(false);
    setDialogOpen(true);
  };

  const openEditDialog = (cluster: Cluster) => {
    setEditingCluster(cluster);
    setForm({
      name: cluster.name,
      description: cluster.description,
      api_server_url: cluster.api_server_url,
      kubeconfig_data: '',
      kubeconfig_path: '',
      region: cluster.region,
      max_namespaces: cluster.max_namespaces,
      max_instances_per_user: cluster.max_instances_per_user,
      use_in_cluster: cluster.use_in_cluster ?? false,
      allow_port_forward: cluster.allow_port_forward ?? false,
      allow_exec: cluster.allow_exec ?? false,
    });
    setDialogError(null);
    setDeleted(false);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    const inCluster = form.use_in_cluster ?? false;
    if (!form.name.trim()) {
      setDialogError('Name is required');
      return;
    }
    // An in-cluster cluster uses the backend service account and has no URL.
    if (!inCluster && !form.api_server_url.trim()) {
      setDialogError('API Server URL is required unless the cluster uses in-cluster configuration');
      return;
    }
    if (!isValidClusterUrl(form.api_server_url)) {
      setDialogError('API Server URL must start with https://');
      return;
    }
    if (!inCluster && !editingCluster && !(form.kubeconfig_data ?? '').trim() && !(form.kubeconfig_path ?? '').trim()) {
      setDialogError('Either kubeconfig data or kubeconfig path is required when creating a cluster');
      return;
    }

    setDialogLoading(true);
    setDialogError(null);
    try {
      if (editingCluster) {
        const update: UpdateClusterRequest = {
          name: form.name,
          description: form.description,
          api_server_url: form.api_server_url,
          region: form.region,
          max_namespaces: form.max_namespaces,
          max_instances_per_user: form.max_instances_per_user,
          use_in_cluster: inCluster,
          allow_port_forward: form.allow_port_forward ?? false,
          allow_exec: form.allow_exec ?? false,
        };
        if (!inCluster && (form.kubeconfig_data ?? '').trim()) {
          update.kubeconfig_data = form.kubeconfig_data;
        }
        if (!inCluster && (form.kubeconfig_path ?? '').trim()) {
          update.kubeconfig_path = form.kubeconfig_path;
        }
        await clusterService.update(editingCluster.id, update);
        showSuccess('Cluster updated');
      } else {
        await clusterService.create(
          inCluster ? { ...form, kubeconfig_data: '', kubeconfig_path: '' } : form,
        );
        showSuccess('Cluster created');
      }
      setDialogOpen(false);
      await fetchClusters();
    } catch {
      setDialogError(editingCluster ? 'Failed to update cluster' : 'Failed to create cluster');
    } finally {
      setDialogLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await clusterService.delete(deleteTarget.id);
      setDeleteTarget(null);
      setDeleted(true);
      setDialogOpen(false);
      showSuccess('Cluster deleted');
      await fetchClusters();
    } catch {
      setDeleteTarget(null);
      setDialogError('Failed to delete cluster. It may still have stacks.');
    }
  };

  const handleTestConnection = async (cluster: Cluster) => {
    try {
      const result: ClusterTestResult = await clusterService.testConnection(cluster.id);
      const version = result.server_version ? ` (${result.server_version})` : '';
      const message = `${cluster.name}: ${result.message}${version}`;
      if (result.status === 'success') {
        showSuccess(message);
      } else {
        showError(message);
      }
    } catch {
      showError(`Failed to test connection for ${cluster.name}`);
    }
  };

  const handleSetDefault = async (cluster: Cluster) => {
    try {
      await clusterService.setDefault(cluster.id);
      showSuccess(`${cluster.name} set as default`);
      await fetchClusters();
      setFocusEditId(cluster.id);
    } catch {
      showError('Failed to set default cluster');
    }
  };

  return (
    <Box>
      <PageHeader
        title="Clusters"
        description="Where stacks run. Each cluster has its own limits and access rules."
        actions={(
          <Button ref={addButtonRef} variant="contained" startIcon={<AddIcon />} onClick={openCreateDialog}>
            Add cluster
          </Button>
        )}
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading ? (
        <LoadingState label="Loading clusters..." />
      ) : !error && (
      <TableScrollBox label="Clusters">
        <Table>
          <TableHead>
            <TableRow>
              <TableCell>Cluster</TableCell>
              <TableCell>Health</TableCell>
              <TableCell>API server</TableCell>
              <TableCell>Stacks per user</TableCell>
              <TableCell>Access</TableCell>
              <TableCell align="right">
                <Box component="span" sx={visuallyHidden}>Actions</Box>
              </TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {clusters.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} align="center">
                  <Typography color="text.secondary" sx={{ py: 2 }}>
                    No clusters configured. Add one to get started.
                  </Typography>
                </TableCell>
              </TableRow>
            ) : (
              clusters.map((cluster) => {
                const health = HEALTH[cluster.health_status] ?? UNKNOWN_HEALTH;
                const inCluster = cluster.use_in_cluster && !cluster.api_server_url;
                const subLine = [cluster.region, cluster.use_in_cluster && !inCluster && 'in-cluster'].filter(Boolean).join(', ');
                const access = accessLabel(cluster);
                const noAccess = !cluster.allow_exec && !cluster.allow_port_forward;
                return (
                <TableRow key={cluster.id} hover ref={(el) => { rowRefs.current[cluster.id] = el; }}>
                  <TableCell>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>{cluster.name}</Typography>
                      {cluster.is_default && <Chip label="Default" size="small" {...toneChipProps('info')} />}
                    </Box>
                    {subLine && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{subLine}</Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    <Chip label={health.label} size="small" {...toneChipProps(health.tone)} />
                  </TableCell>
                  <TableCell>
                    {inCluster ? 'in-cluster' : (
                      <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
                        {cluster.api_server_url}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>{cluster.max_instances_per_user > 0 ? cluster.max_instances_per_user : 'No limit'}</TableCell>
                  <TableCell sx={noAccess ? { color: 'text.secondary' } : undefined}>{access}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    <RowAction label="Test" rowName={cluster.name} onClick={() => handleTestConnection(cluster)} />
                    <RowAction label="Quotas" rowName={cluster.name} onClick={() => setQuotaTarget(cluster)} />
                    <RowAction label="Edit" rowName={cluster.name} onClick={() => openEditDialog(cluster)} />
                    {!cluster.is_default && (
                      <RowAction label="Make default" rowName={cluster.name} onClick={() => handleSetDefault(cluster)} />
                    )}
                  </TableCell>
                </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableScrollBox>
      )}

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        maxWidth="sm"
        fullWidth
        fullScreen={phone}
        aria-labelledby="cluster-dialog-title"
        disableRestoreFocus={deleted}
        // The full-screen confirm covers it on a phone; hidden, axe can measure the confirm text (#836).
        sx={phone && deleteTarget ? { visibility: 'hidden' } : undefined}
        slotProps={{ transition: { onExited: () => { if (deleted) addButtonRef.current?.focus(); } } }}
      >
        <DialogTitle id="cluster-dialog-title">{editingCluster ? `Edit ${editingCluster.name}` : 'Add cluster'}</DialogTitle>
        <DialogContent>
          {dialogError && <Alert severity="error" sx={{ mb: 2 }}>{dialogError}</Alert>}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, mt: 1 }}>
            <DialogSection id="cluster-details" title="Details">
              <TextField
                label="Name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
                fullWidth
              />
              <TextField
                label="Description"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                fullWidth
              />
              <TextField
                label="Region"
                value={form.region}
                onChange={(e) => setForm({ ...form, region: e.target.value })}
                fullWidth
              />
            </DialogSection>
            <DialogSection id="cluster-connection" title="Connection">
              <FormControlLabel
                control={
                  <Checkbox
                    checked={form.use_in_cluster ?? false}
                    onChange={(e) => setForm({
                      ...form,
                      use_in_cluster: e.target.checked,
                      ...(e.target.checked ? { kubeconfig_data: '', kubeconfig_path: '' } : {}),
                    })}
                  />
                }
                label="Use in-cluster configuration (the backend service account)"
              />
              <TextField
                label="API server URL"
                value={form.api_server_url}
                onChange={(e) => setForm({ ...form, api_server_url: e.target.value })}
                required={!form.use_in_cluster}
                fullWidth
                placeholder="https://my-cluster.example.com:6443"
                error={!!form.api_server_url.trim() && !isValidClusterUrl(form.api_server_url)}
                helperText={form.api_server_url.trim() && !isValidClusterUrl(form.api_server_url)
                  ? 'URL must start with https://'
                  : form.use_in_cluster ? 'Optional with in-cluster configuration' : ''}
              />
              {!form.use_in_cluster && (
                <>
                  <TextField
                    label="Kubeconfig data"
                    value={form.kubeconfig_data}
                    onChange={(e) => setForm({ ...form, kubeconfig_data: e.target.value, kubeconfig_path: '' })}
                    fullWidth
                    multiline
                    minRows={4}
                    maxRows={10}
                    placeholder="Paste kubeconfig YAML here"
                    disabled={!!(form.kubeconfig_path ?? '').trim()}
                    slotProps={{ htmlInput: { style: { fontFamily: 'monospace' } } }}
                    sx={{ '& textarea': { fontSize: { xs: '1rem', sm: '0.85rem' } } }}
                    helperText={editingCluster ? `Leave empty to keep the stored kubeconfig. ${KUBECONFIG_HELP}` : KUBECONFIG_HELP}
                  />
                  <TextField
                    label="Kubeconfig path"
                    value={form.kubeconfig_path}
                    onChange={(e) => setForm({ ...form, kubeconfig_path: e.target.value, kubeconfig_data: '' })}
                    fullWidth
                    placeholder="/path/to/kubeconfig"
                    disabled={!!(form.kubeconfig_data ?? '').trim()}
                    helperText={editingCluster ? 'Leave empty to keep the stored path.' : 'A path on the backend server.'}
                  />
                </>
              )}
            </DialogSection>
            <DialogSection id="cluster-limits" title="Limits">
              <TextField
                label="Stacks per user"
                type="number"
                value={form.max_instances_per_user ?? 0}
                onChange={(e) => setForm({ ...form, max_instances_per_user: Number.parseInt(e.target.value, 10) || 0 })}
                fullWidth
                helperText="0 means no limit"
              />
              <TextField
                label="Namespaces"
                type="number"
                value={form.max_namespaces}
                onChange={(e) => setForm({ ...form, max_namespaces: Number.parseInt(e.target.value, 10) || 0 })}
                fullWidth
                helperText="0 means no limit"
              />
            </DialogSection>
            <DialogSection id="cluster-access" title="Access">
              <Box>
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={form.allow_exec ?? false}
                      onChange={(e) => setForm({ ...form, allow_exec: e.target.checked })}
                      slotProps={{ input: { 'aria-describedby': 'allow-exec-help' } }}
                    />
                  }
                  label="Allow exec into pods"
                />
                <FormHelperText id="allow-exec-help" sx={{ ml: 0 }}>
                  Lets owners, devops and admins run commands in containers of stacks on this cluster with stackctl. The server setting STACK_EXEC_ENABLED must also be on. Exec shows the environment of the container, including secrets. Only containers in the server list STACK_EXEC_ALLOWED_CONTAINERS can be used.
                </FormHelperText>
              </Box>
              <Box>
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={form.allow_port_forward ?? false}
                      onChange={(e) => setForm({ ...form, allow_port_forward: e.target.checked })}
                      slotProps={{ input: { 'aria-describedby': 'allow-port-forward-help' } }}
                    />
                  }
                  label="Allow port-forward"
                />
                <FormHelperText id="allow-port-forward-help" sx={{ ml: 0 }}>
                  Lets owners, devops and admins open a tunnel to services of stacks on this cluster with stackctl. The server setting STACK_PORT_FORWARD_ENABLED must also be on. Port-forward bypasses NetworkPolicies and ingress authentication.
                </FormHelperText>
              </Box>
            </DialogSection>
          </Box>
        </DialogContent>
        <DialogActions>
          {editingCluster && (
            <Button variant="outlined" color="error" sx={{ mr: 'auto' }} onClick={() => setDeleteTarget(editingCluster)}>
              Delete cluster
            </Button>
          )}
          <Button onClick={() => setDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleSave} disabled={dialogLoading}>
            {dialogLoading ? <CircularProgress size={20} /> : editingCluster ? 'Save' : 'Add cluster'}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete cluster"
        message={<>Delete <strong>{deleteTarget?.name}</strong>? This fails while stacks still use the cluster.</>}
        confirmText="Delete"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Quota Config Dialog */}
      {quotaTarget && (
        <QuotaConfigDialog
          open={!!quotaTarget}
          onClose={() => setQuotaTarget(null)}
          clusterId={quotaTarget.id}
          clusterName={quotaTarget.name}
        />
      )}

    </Box>
  );
};

export default Clusters;
