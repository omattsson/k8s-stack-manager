import { useEffect, useRef, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Button,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import type { SelectChangeEvent } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { clusterService, sharedValuesService } from '../../api/client';
import type { Cluster, SharedValues } from '../../types';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import TableScrollBox from '../../components/TableScrollBox';
import RowAction from '../../components/RowAction';
import EmptyState from '../../components/EmptyState';
import Note from '../../components/Note';
import ConfirmDialog from '../../components/ConfirmDialog';
import { revealOnFocus, scrollBoxFocusSx, visuallyHidden } from '../../utils/visuallyHidden';
import { FONT_FAMILY_MONO } from '../../theme/typography';
import { useNotification } from '../../context/NotificationContext';

interface FormState {
  name: string;
  description: string;
  priority: string;
  values: string;
}

const emptyForm: FormState = {
  name: '',
  description: '',
  priority: '0',
  values: '',
};

const PREVIEW_LINES = 5;

const ValuesCell = ({ sv }: { sv: SharedValues }) => {
  const [open, setOpen] = useState(false);
  const lines = sv.values.trimEnd().split('\n');
  if (!sv.values.trim()) return <Typography variant="body2" color="text.secondary">None</Typography>;
  const long = lines.length > PREVIEW_LINES;
  const id = `values-${sv.id}`;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 }}>
      <Box
        component="pre"
        id={id}
        tabIndex={0}
        role="region"
        aria-label={`Values of ${sv.name}`}
        sx={{
          m: 0, p: 1, maxWidth: 480, overflowX: 'auto', borderRadius: 1, border: 1, borderColor: 'divider',
          bgcolor: (t) => t.palette.tokens.codeBg, fontFamily: FONT_FAMILY_MONO, fontSize: 12, ...scrollBoxFocusSx,
        }}
      >
        {long && !open ? lines.slice(0, PREVIEW_LINES).join('\n') : sv.values.trimEnd()}
      </Box>
      {long && (
        <Button
          size="small"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? 'Show less' : 'Show all'} ${sv.name}`}
          onFocus={revealOnFocus}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Show less' : 'Show all'}
        </Button>
      )}
    </Box>
  );
};

const SharedValuesPage = () => {
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [selectedCluster, setSelectedCluster] = useState<string>('');
  const [sharedValues, setSharedValues] = useState<SharedValues[]>([]);
  const [loading, setLoading] = useState(true);
  const [valuesLoading, setValuesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<SharedValues | null>(null);
  const { showSuccess, showError } = useNotification();

  // Rows stay mounted on a refresh, so focus can move to a row after an action.
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});
  const [focusEditId, setFocusEditId] = useState<string | null>(null);
  // After a delete the row is gone, so focus goes to Add shared values.
  const [focusAdd, setFocusAdd] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'));

  // Fetch clusters on mount
  useEffect(() => {
    const fetchClusters = async () => {
      try {
        const data = await clusterService.list();
        setClusters(data);
        if (data.length > 0) {
          const defaultCluster = data.find((c) => c.is_default);
          setSelectedCluster(defaultCluster ? defaultCluster.id : data[0].id);
        } else {
          setLoading(false);
        }
      } catch {
        setError('Failed to load clusters');
        setLoading(false);
      }
    };
    fetchClusters();
  }, []);

  // Fetch shared values when cluster changes
  const fetchSharedValues = useCallback(async (quiet = false) => {
    if (!selectedCluster) return;
    if (!quiet) setValuesLoading(true);
    setError(null);
    try {
      const data = await sharedValuesService.list(selectedCluster);
      setSharedValues(data.sort((a, b) => a.priority - b.priority));
    } catch {
      setError('Failed to load shared values');
    } finally {
      setValuesLoading(false);
      setLoading(false);
    }
  }, [selectedCluster]);

  useEffect(() => {
    fetchSharedValues();
  }, [fetchSharedValues]);

  useEffect(() => {
    if (!focusEditId) return;
    rowRefs.current[focusEditId]?.querySelector<HTMLElement>('button[aria-label^="Edit "]')?.focus();
    setFocusEditId(null);
  }, [sharedValues, focusEditId]);

  useEffect(() => {
    if (!focusAdd) return;
    addButtonRef.current?.focus();
    setFocusAdd(false);
  }, [sharedValues, focusAdd]);

  const handleClusterChange = (event: SelectChangeEvent<string>) => {
    setSelectedCluster(event.target.value);
  };

  const openCreateDialog = () => {
    setEditingId(null);
    setForm(emptyForm);
    setFormError(null);
    setDialogOpen(true);
  };

  const openEditDialog = (sv: SharedValues) => {
    setEditingId(sv.id);
    setForm({
      name: sv.name,
      description: sv.description,
      priority: String(sv.priority),
      values: sv.values,
    });
    setFormError(null);
    setDialogOpen(true);
  };

  const handleDialogClose = () => {
    setDialogOpen(false);
    setEditingId(null);
    setFormError(null);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      setFormError('Name is required');
      return;
    }

    const priority = Number.parseInt(form.priority, 10);
    if (Number.isNaN(priority)) {
      setFormError('Priority must be a number');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        priority,
        values: form.values,
      };

      if (editingId) {
        await sharedValuesService.update(selectedCluster, editingId, payload);
        showSuccess('Shared values updated');
      } else {
        await sharedValuesService.create(selectedCluster, payload);
        showSuccess('Shared values created');
      }
      setDialogOpen(false);
      setEditingId(null);
      await fetchSharedValues(true);
      if (editingId) setFocusEditId(editingId);
    } catch {
      setFormError('Failed to save shared values');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteClick = (sv: SharedValues) => {
    setDeleteTarget(sv);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await sharedValuesService.delete(selectedCluster, target.id);
      showSuccess('Shared values deleted');
      await fetchSharedValues(true);
      setFocusAdd(true);
    } catch {
      showError('Failed to delete shared values');
    }
  };

  const clusterName = clusters.find((c) => c.id === selectedCluster)?.name ?? '';
  const noClusters = clusters.length === 0 && !loading && !error;

  return (
    <Box>
      <PageHeader
        title="Shared values"
        description="Values merged into every stack on a cluster, before the stack's own values. Lower priority applies first."
        actions={noClusters ? undefined : (
          <>
            {clusters.length > 0 && (
              <FormControl size="small" sx={{ minWidth: { xs: 160, sm: 200 } }}>
                <InputLabel id="cluster-select-label">Cluster</InputLabel>
                <Select
                  labelId="cluster-select-label"
                  value={selectedCluster}
                  label="Cluster"
                  onChange={handleClusterChange}
                >
                  {clusters.map((c) => (
                    <MenuItem key={c.id} value={c.id}>
                      {c.name}{c.is_default ? ' (default)' : ''}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}
            <Button
              ref={addButtonRef}
              variant="contained"
              startIcon={<AddIcon />}
              onClick={openCreateDialog}
              disabled={!selectedCluster}
            >
              Add shared values
            </Button>
          </>
        )}
      />

      {noClusters ? (
        <Alert severity="info">No clusters registered. Add a cluster first.</Alert>
      ) : (
      <>
      <Box sx={{ mb: 2 }}>
        <Note tone="warning">
          Every user can read shared values in exported and compared stack values. Keep secrets in Kubernetes Secrets.
        </Note>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {(loading || valuesLoading) && <LoadingState label="Loading shared values..." />}

      {!loading && !valuesLoading && !error && sharedValues.length === 0 && selectedCluster && (
        <EmptyState
          title={`No shared values on ${clusterName}`}
          description="Shared values suit settings every stack needs, such as the ingress class."
          action={<Button variant="outlined" onClick={openCreateDialog}>Add shared values</Button>}
        />
      )}

      {!loading && !valuesLoading && sharedValues.length > 0 && (
        <TableScrollBox label="Shared values">
          <Table>
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 90 }}>Priority</TableCell>
                <TableCell>Name</TableCell>
                <TableCell>Values</TableCell>
                <TableCell>Updated</TableCell>
                <TableCell align="right">
                  <Box component="span" sx={visuallyHidden}>Actions</Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {sharedValues.map((sv) => (
                <TableRow key={sv.id} hover ref={(el) => { rowRefs.current[sv.id] = el; }}>
                  <TableCell sx={{ verticalAlign: 'top' }}>{sv.priority}</TableCell>
                  <TableCell sx={{ verticalAlign: 'top' }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{sv.name}</Typography>
                    {sv.description && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{sv.description}</Typography>
                    )}
                  </TableCell>
                  <TableCell sx={{ verticalAlign: 'top' }}>
                    <ValuesCell sv={sv} />
                  </TableCell>
                  <TableCell sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>{new Date(sv.updated_at).toLocaleDateString()}</TableCell>
                  <TableCell align="right" sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                    <RowAction label="Edit" rowName={sv.name} onClick={() => openEditDialog(sv)} />
                    <RowAction label="Delete" rowName={sv.name} destructive onClick={() => handleDeleteClick(sv)} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScrollBox>
      )}
      </>
      )}

      {/* Create / Edit Dialog */}
      <Dialog
        open={dialogOpen}
        onClose={handleDialogClose}
        maxWidth="md"
        fullWidth
        fullScreen={phone}
        aria-labelledby="shared-values-dialog-title"
      >
        <DialogTitle id="shared-values-dialog-title">
          {editingId ? `Edit ${sharedValues.find((v) => v.id === editingId)?.name ?? ''}` : 'Add shared values'}
        </DialogTitle>
        <DialogContent>
          {formError && <Alert severity="error" sx={{ mb: 2 }}>{formError}</Alert>}
          <TextField
            label="Name"
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            fullWidth
            margin="normal"
            required
            helperText={`${form.name.length}/100`}
            error={form.name.length > 100}
            slotProps={{ htmlInput: { maxLength: 100 } }}
          />
          <TextField
            label="Description"
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            fullWidth
            margin="normal"
            helperText={`${form.description.length}/200`}
            error={form.description.length > 200}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
          <TextField
            label="Priority"
            type="number"
            value={form.priority}
            onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}
            fullWidth
            margin="normal"
            helperText="Lower priority applies first. A higher priority overrides it."
          />
          <TextField
            label="Values (YAML)"
            value={form.values}
            onChange={(e) => setForm((f) => ({ ...f, values: e.target.value }))}
            fullWidth
            margin="normal"
            multiline
            minRows={8}
            slotProps={{ input: { sx: { fontFamily: 'monospace' } } }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={handleDialogClose}>Cancel</Button>
          <Button onClick={handleSave} variant="contained" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete shared values"
        message={<>Delete <strong>{deleteTarget?.name}</strong>? Stacks on {clusterName} no longer get these values at their next deploy.</>}
        confirmText="Delete"
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteTarget(null)}
      />

    </Box>
  );
};

export default SharedValuesPage;
