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
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  FormHelperText,
  Tooltip,
  Link as MuiLink,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { SelectChangeEvent } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { cleanupPolicyService, clusterService } from '../../api/client';
import type { CleanupPolicy, CleanupResult, Cluster } from '../../types';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import TableScrollBox from '../../components/TableScrollBox';
import RowAction from '../../components/RowAction';
import EmptyState from '../../components/EmptyState';
import Note from '../../components/Note';
import ConfirmDialog from '../../components/ConfirmDialog';
import { FONT_FAMILY_MONO } from '../../theme/typography';
import { toneChipProps } from '../../components/StatusChip';
import { visuallyHidden } from '../../utils/visuallyHidden';
import { useNotification } from '../../context/NotificationContext';
import { ACTION_WORDS, MODE_TONE, RUN_WORDS, describeCondition, describeCron, policyMode, type PolicyMode } from './policyText';

/**
 * Condition presets. `stopped_age` is the old "status:stopped,age_days:N" form:
 * it measures the creation age, not the time since the stop. It stays editable
 * for existing policies; new policies use `stopped_days`.
 */
type ConditionPreset = 'idle_days' | 'stopped_days' | 'age_days' | 'stopped_age' | 'ttl_expired' | 'custom';

interface PolicyFormState {
  name: string;
  cluster_id: string;
  action: string;
  conditionPreset: ConditionPreset;
  idleDays: string;
  stoppedDays: string;
  ageDays: string;
  stoppedAgeDays: string;
  customCondition: string;
  schedule: string;
  enabled: boolean;
  dry_run: boolean;
}

const emptyForm: PolicyFormState = {
  name: '',
  cluster_id: 'all',
  action: 'stop',
  conditionPreset: 'idle_days',
  idleDays: '7',
  stoppedDays: '3',
  ageDays: '30',
  stoppedAgeDays: '14',
  customCondition: '',
  schedule: '0 2 * * *',
  enabled: false,
  dry_run: true,
};

const actionDescriptions: Record<string, string> = {
  stop: 'Stop running instances (uninstall Helm releases)',
  clean: 'Clean namespace resources',
  delete: 'Delete stack instances permanently',
};

function buildConditionString(form: PolicyFormState): string {
  switch (form.conditionPreset) {
    case 'idle_days':
      return `idle_days:${form.idleDays}`;
    case 'stopped_days':
      return `stopped_days:${form.stoppedDays}`;
    case 'age_days':
      return `age_days:${form.ageDays}`;
    case 'stopped_age':
      return `status:stopped,age_days:${form.stoppedAgeDays}`;
    case 'ttl_expired':
      return 'ttl_expired';
    case 'custom':
      return form.customCondition;
    default:
      return '';
  }
}

type ConditionFormFields = Pick<PolicyFormState, 'conditionPreset' | 'idleDays' | 'stoppedDays' | 'ageDays' | 'stoppedAgeDays' | 'customCondition'>;

function parseConditionToForm(condition: string): ConditionFormFields {
  const defaults: ConditionFormFields = {
    conditionPreset: 'custom',
    idleDays: emptyForm.idleDays,
    stoppedDays: emptyForm.stoppedDays,
    ageDays: emptyForm.ageDays,
    stoppedAgeDays: emptyForm.stoppedAgeDays,
    customCondition: '',
  };
  if (condition === 'ttl_expired') return { ...defaults, conditionPreset: 'ttl_expired' };
  const idleMatch = /^idle_days:(\d+)$/.exec(condition);
  if (idleMatch) return { ...defaults, conditionPreset: 'idle_days', idleDays: idleMatch[1] };
  const stoppedDaysMatch = /^stopped_days:(\d+)$/.exec(condition);
  if (stoppedDaysMatch) return { ...defaults, conditionPreset: 'stopped_days', stoppedDays: stoppedDaysMatch[1] };
  const ageMatch = /^age_days:(\d+)$/.exec(condition);
  if (ageMatch) return { ...defaults, conditionPreset: 'age_days', ageDays: ageMatch[1] };
  const stoppedAgeMatch = /^status:stopped,age_days:(\d+)$/.exec(condition);
  if (stoppedAgeMatch) return { ...defaults, conditionPreset: 'stopped_age', stoppedAgeDays: stoppedAgeMatch[1] };
  return { ...defaults, customCondition: condition };
}

/** Meaning of each condition key, shown as help in the policy dialog. */
const CONDITION_HELP: ReadonlyArray<{ key: string; meaning: string }> = [
  { key: 'idle_days:N', meaning: 'Not deployed for more than N days (since the last deploy, or since creation when never deployed). A running or partial stack whose time to live (TTL) expiry is in the future never matches.' },
  { key: 'stopped_days:N', meaning: 'Stopped N or more days ago (time since the stop). Matches stopped instances only.' },
  { key: 'cleaned_days:N', meaning: 'Cleaned N or more days ago (time since the clean). Matches drafts only.' },
  { key: 'age_days:N', meaning: 'Created more than N days ago (creation age, not the time since the stop).' },
  { key: 'status:S', meaning: 'Has the status S, for example status:stopped or status:error.' },
  { key: 'ttl_expired', meaning: 'The TTL has expired.' },
  { key: 'expires_within_hours:N', meaning: 'No expiry, or the expiry is at most N hours away. A stack whose owner extended the TTL past that does not match; a stack with no expiry matches. Combine it with status:. Example for a Friday stop: status:running,expires_within_hours:12.' },
];

const MODE_HELP: Record<PolicyMode, string> = {
  Live: 'Runs on the schedule and acts on the stacks.',
  'Dry run': 'Runs on the schedule and only reports what would happen.',
  Disabled: 'Does not run on the schedule. Run can still start it by hand.',
};

const CleanupPolicies = () => {
  const [policies, setPolicies] = useState<CleanupPolicy[]>([]);
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create/Edit dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Set on open, so a rename or refresh does not change the title while the dialog fades out.
  const [editingName, setEditingName] = useState('');
  const [form, setForm] = useState<PolicyFormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [formTouched, setFormTouched] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  // The targets outlive the open flags, so the dialog text stays while it fades out.
  const [deleteTarget, setDeleteTarget] = useState<CleanupPolicy | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [runTarget, setRunTarget] = useState<CleanupPolicy | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [runResults, setRunResults] = useState<CleanupResult[] | null>(null);
  const [runReal, setRunReal] = useState(false);
  const [running, setRunning] = useState<'dry' | 'real' | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  // Each open and close starts a new request id; a run that ends later does not touch the dialog.
  const runSeq = useRef(0);

  // After a delete the row is gone, so focus goes to New policy.
  const [focusNew, setFocusNew] = useState(false);
  const newButtonRef = useRef<HTMLButtonElement>(null);
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'));
  const { showSuccess, showError } = useNotification();

  const fetchData = useCallback(async () => {
    setError(null);
    try {
      const [policiesData, clustersData] = await Promise.all([
        cleanupPolicyService.list(),
        clusterService.list(),
      ]);
      setPolicies(policiesData);
      setClusters(clustersData);
    } catch {
      setError('Failed to load cleanup policies');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (!focusNew) return;
    newButtonRef.current?.focus();
    setFocusNew(false);
  }, [policies, focusNew]);

  const clusterName = (clusterId: string): string => {
    if (clusterId === 'all') return 'All clusters';
    return clusters.find((c) => c.id === clusterId)?.name ?? clusterId;
  };

  const openCreateDialog = () => {
    setEditingId(null);
    setForm(emptyForm);
    setFormError(null);
    setFormTouched({});
    setDialogOpen(true);
  };

  const openEditDialog = (policy: CleanupPolicy) => {
    setEditingId(policy.id);
    setEditingName(policy.name);
    const condParts = parseConditionToForm(policy.condition);
    setForm({
      name: policy.name,
      cluster_id: policy.cluster_id,
      action: policy.action,
      ...condParts,
      schedule: policy.schedule,
      enabled: policy.enabled,
      dry_run: policy.dry_run,
    });
    setFormError(null);
    setFormTouched({});
    setDialogOpen(true);
  };

  const handleDialogClose = () => {
    setDialogOpen(false);
    setFormError(null);
    setFormTouched({});
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      setFormError('Name is required');
      return;
    }
    const condition = buildConditionString(form);
    if (!condition) {
      setFormError('Condition is required');
      return;
    }
    if (!form.schedule.trim()) {
      setFormError('Schedule is required');
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload: Partial<CleanupPolicy> = {
        name: form.name.trim(),
        cluster_id: form.cluster_id,
        action: form.action,
        condition,
        schedule: form.schedule.trim(),
        enabled: form.enabled,
        dry_run: form.dry_run,
      };
      if (editingId) {
        await cleanupPolicyService.update(editingId, payload);
        showSuccess('Policy updated');
      } else {
        await cleanupPolicyService.create(payload);
        showSuccess('Policy created');
      }
      setDialogOpen(false);
      await fetchData();
    } catch {
      setFormError('Failed to save policy');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteClick = (policy: CleanupPolicy) => {
    setDeleteTarget(policy);
    setDeleteOpen(true);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await cleanupPolicyService.delete(deleteTarget.id);
      setDeleteOpen(false);
      showSuccess('Policy deleted');
      await fetchData();
      setFocusNew(true);
    } catch {
      setDeleteOpen(false);
      showError('Failed to delete policy');
    } finally {
      setDeleting(false);
    }
  };

  const handleRunClick = (policy: CleanupPolicy) => {
    runSeq.current += 1;
    setRunTarget(policy);
    setRunResults(null);
    setRunReal(false);
    setRunning(null);
    setRunError(null);
    setRunOpen(true);
  };

  const handleRunClose = () => {
    runSeq.current += 1;
    setRunOpen(false);
  };

  const handleRunExecute = async (dryRun: boolean) => {
    if (!runTarget) return;
    const seq = runSeq.current;
    const name = runTarget.name;
    setRunning(dryRun ? 'dry' : 'real');
    setRunError(null);
    try {
      const results = await cleanupPolicyService.run(runTarget.id, dryRun);
      if (seq !== runSeq.current) {
        // A real run goes on after the dialog closes: report its result.
        if (!dryRun) {
          const failed = results.filter((r) => r.status !== 'success').length;
          const text = `Run of ${name} ended: ${results.length - failed} succeeded, ${failed} failed.`;
          if (failed) showError(text);
          else showSuccess(text);
        }
        return;
      }
      setRunResults(results);
      setRunReal(!dryRun);
      setRunning(null);
    } catch {
      if (seq !== runSeq.current) {
        if (!dryRun) showError(`Failed to run ${name}`);
        return;
      }
      setRunResults(null);
      setRunError('Failed to run cleanup policy');
      setRunning(null);
    }
  };

  return (
    <Box>
      <PageHeader
        title="Cleanup policies"
        description="Rules that stop or delete stacks on a schedule, so clusters do not fill up."
        actions={
          <Button ref={newButtonRef} variant="contained" startIcon={<AddIcon />} onClick={openCreateDialog}>
            New policy
          </Button>
        }
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading && <LoadingState label="Loading policies..." />}

      {!loading && !error && policies.length === 0 && (
        <EmptyState
          title="No cleanup policies"
          description="A policy stops, cleans or deletes stacks on a schedule. A new policy starts as Disabled."
          action={<Button variant="outlined" onClick={openCreateDialog}>New policy</Button>}
        />
      )}

      {!loading && policies.length > 0 && (
        <TableScrollBox label="Cleanup policies">
          <Table>
            <TableHead>
              <TableRow>
                <TableCell>Policy</TableCell>
                <TableCell>Does</TableCell>
                <TableCell>When</TableCell>
                <TableCell>Schedule</TableCell>
                <TableCell>Mode</TableCell>
                <TableCell>Last run</TableCell>
                <TableCell align="right">
                  <Box component="span" sx={visuallyHidden}>Actions</Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {policies.map((policy) => {
                const mode = policyMode(policy);
                return (
                  <TableRow key={policy.id} hover>
                    <TableCell sx={{ verticalAlign: 'top' }}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>{policy.name}</Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                        {clusterName(policy.cluster_id)}
                      </Typography>
                    </TableCell>
                    <TableCell sx={{ verticalAlign: 'top' }}>{ACTION_WORDS[policy.action] ?? policy.action}</TableCell>
                    <TableCell sx={{ verticalAlign: 'top' }}>{describeCondition(policy.condition)}</TableCell>
                    <TableCell sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                      <Tooltip title={`${policy.schedule} (UTC)`} describeChild>
                        {/* A tab stop, so keyboard users can open the tooltip with the cron text (#838). */}
                        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
                        <span tabIndex={0}>{describeCron(policy.schedule)}</span>
                      </Tooltip>
                    </TableCell>
                    <TableCell sx={{ verticalAlign: 'top' }}>
                      <Chip label={mode} size="small" {...toneChipProps(MODE_TONE[mode])} />
                    </TableCell>
                    <TableCell sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                      {policy.last_run_at ? (
                        <time dateTime={policy.last_run_at}>
                          {new Date(policy.last_run_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
                        </time>
                      ) : 'Never'}
                    </TableCell>
                    <TableCell align="right" sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                      <RowAction label="Run" rowName={policy.name} onClick={() => handleRunClick(policy)} />
                      <RowAction label="Edit" rowName={policy.name} onClick={() => openEditDialog(policy)} />
                      <RowAction label="Delete" rowName={policy.name} destructive onClick={() => handleDeleteClick(policy)} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableScrollBox>
      )}

      {/* Create/Edit Dialog */}
      <Dialog open={dialogOpen} onClose={handleDialogClose} maxWidth="sm" fullWidth fullScreen={phone} aria-labelledby="policy-dialog-title">
        <DialogTitle id="policy-dialog-title">
          {editingId ? `Edit ${editingName}` : 'New policy'}
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
            {formError && <Alert severity="error">{formError}</Alert>}
            <TextField
              label="Name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              onBlur={() => setFormTouched((prev) => ({ ...prev, name: true }))}
              fullWidth
              required
              helperText={formTouched.name === true && !form.name.trim() ? 'Name is required' : `${form.name.length}/100`}
              error={(formTouched.name === true && !form.name.trim()) || form.name.length > 100}
              slotProps={{ htmlInput: { maxLength: 100 } }}
            />
            <FormControl fullWidth>
              <InputLabel id="cluster-label">Cluster</InputLabel>
              <Select
                labelId="cluster-label"
                value={form.cluster_id}
                label="Cluster"
                onChange={(e: SelectChangeEvent) => setForm({ ...form, cluster_id: e.target.value })}
              >
                <MenuItem value="all">All clusters</MenuItem>
                {clusters.map((c) => (
                  <MenuItem key={c.id} value={c.id}>{c.name}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl fullWidth>
              <InputLabel id="action-label">Action</InputLabel>
              <Select
                labelId="action-label"
                value={form.action}
                label="Action"
                onChange={(e: SelectChangeEvent) => setForm({ ...form, action: e.target.value })}
              >
                {Object.entries(actionDescriptions).map(([key, desc]) => (
                  <MenuItem key={key} value={key}>{key.charAt(0).toUpperCase() + key.slice(1)} — {desc}</MenuItem>
                ))}
              </Select>
            </FormControl>

            {/* Condition builder */}
            <FormControl fullWidth>
              <InputLabel id="condition-preset-label">Condition</InputLabel>
              <Select
                labelId="condition-preset-label"
                value={form.conditionPreset}
                label="Condition"
                onChange={(e: SelectChangeEvent) =>
                  setForm({ ...form, conditionPreset: e.target.value as ConditionPreset })
                }
              >
                <MenuItem value="idle_days">Idle for X days</MenuItem>
                <MenuItem value="stopped_days">Stopped for X days</MenuItem>
                <MenuItem value="age_days">Created more than X days ago</MenuItem>
                {form.conditionPreset === 'stopped_age' && (
                  <MenuItem value="stopped_age">Stopped and created more than X days ago</MenuItem>
                )}
                <MenuItem value="ttl_expired">TTL expired</MenuItem>
                <MenuItem value="custom">Custom</MenuItem>
              </Select>
            </FormControl>

            {form.conditionPreset === 'idle_days' && (
              <TextField
                label="Idle Days"
                type="number"
                value={form.idleDays}
                onChange={(e) => setForm({ ...form, idleDays: e.target.value })}
                slotProps={{ htmlInput: { min: 1 } }}
                helperText={`Matches instances idle for more than ${form.idleDays} days`}
              />
            )}
            {form.conditionPreset === 'stopped_days' && (
              <TextField
                label="Days Since Stopped"
                type="number"
                value={form.stoppedDays}
                onChange={(e) => setForm({ ...form, stoppedDays: e.target.value })}
                slotProps={{ htmlInput: { min: 1 } }}
                helperText={`Matches instances stopped more than ${form.stoppedDays} days ago`}
              />
            )}
            {form.conditionPreset === 'age_days' && (
              <TextField
                label="Days Since Creation"
                type="number"
                value={form.ageDays}
                onChange={(e) => setForm({ ...form, ageDays: e.target.value })}
                slotProps={{ htmlInput: { min: 1 } }}
                helperText={`Matches instances created more than ${form.ageDays} days ago, in any status`}
              />
            )}
            {form.conditionPreset === 'stopped_age' && (
              <TextField
                label="Days Since Creation"
                type="number"
                value={form.stoppedAgeDays}
                onChange={(e) => setForm({ ...form, stoppedAgeDays: e.target.value })}
                slotProps={{ htmlInput: { min: 1 } }}
                helperText={`Matches stopped instances created more than ${form.stoppedAgeDays} days ago. To use the time since the stop, select "Stopped for X days".`}
              />
            )}
            {form.conditionPreset === 'ttl_expired' && (
              <Alert severity="info" sx={{ py: 0.5 }}>
                Matches instances whose TTL has expired.
              </Alert>
            )}
            {form.conditionPreset === 'custom' && (
              <TextField
                label="Custom Condition"
                value={form.customCondition}
                onChange={(e) => setForm({ ...form, customCondition: e.target.value })}
                fullWidth
                helperText="e.g., stopped_days:3, idle_days:7 or status:error,age_days:30"
              />
            )}

            {/* A long unbroken condition would scroll the message sideways on a phone (#760). */}
            <Alert severity="info" sx={{ py: 0.5, '& .MuiAlert-message': { overflowWrap: 'anywhere' } }}>
              <Typography variant="body2" sx={{ mb: 0.5 }}>
                Conditions (combine with commas; all must match):
              </Typography>
              <Box component="ul" sx={{ m: 0, pl: 2 }}>
                {CONDITION_HELP.map((item) => (
                  <Typography component="li" variant="body2" key={item.key}>
                    <Box component="code" sx={{ fontFamily: 'monospace' }}>{item.key}</Box>: {item.meaning}
                  </Typography>
                ))}
              </Box>
              <Typography variant="body2" sx={{ mt: 0.5 }}>
                Examples: <Box component="code" sx={{ fontFamily: 'monospace' }}>stopped_days:3</Box>,{' '}
                <Box component="code" sx={{ fontFamily: 'monospace' }}>status:stopped,idle_days:7</Box>,{' '}
                <Box component="code" sx={{ fontFamily: 'monospace' }}>age_days:30</Box>
              </Typography>
            </Alert>

            <Typography variant="body2" color="text.secondary">
              Preview: <strong>{describeCondition(buildConditionString(form))}</strong>
            </Typography>

            <TextField
              label="Schedule (Cron)"
              value={form.schedule}
              onChange={(e) => setForm({ ...form, schedule: e.target.value })}
              onBlur={() => setFormTouched((prev) => ({ ...prev, schedule: true }))}
              fullWidth
              required
              error={formTouched.schedule === true && !form.schedule.trim()}
              helperText={formTouched.schedule === true && !form.schedule.trim() ? 'Schedule is required' : `${describeCron(form.schedule)} — Format: minute hour day month weekday`}
            />

            <FormControl fullWidth>
              <InputLabel id="mode-label">Mode</InputLabel>
              <Select
                labelId="mode-label"
                value={policyMode(form)}
                label="Mode"
                SelectDisplayProps={{ 'aria-describedby': 'mode-help' }}
                onChange={(e: SelectChangeEvent) => {
                  const mode = e.target.value as PolicyMode;
                  // Disabled keeps dry_run, so the mode before it comes back on a later enable.
                  setForm(mode === 'Disabled' ? { ...form, enabled: false } : { ...form, enabled: true, dry_run: mode === 'Dry run' });
                }}
              >
                <MenuItem value="Live">Live</MenuItem>
                <MenuItem value="Dry run">Dry run</MenuItem>
                <MenuItem value="Disabled">Disabled</MenuItem>
              </Select>
              <FormHelperText id="mode-help">{MODE_HELP[policyMode(form)]}</FormHelperText>
            </FormControl>
            {!editingId && (
              <Typography variant="body2" color="text.secondary" data-testid="policy-enabled-hint">
                A new policy starts as Disabled. Use Run to see which stacks match. Then set the mode.
              </Typography>
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleDialogClose}>Cancel</Button>
          <Button variant="contained" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : editingId ? 'Update' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={deleteOpen}
        title="Delete policy"
        message={<>Delete <strong>{deleteTarget?.name}</strong>? It no longer runs. Stacks it already changed stay as they are.</>}
        confirmText="Delete"
        busy={deleting}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteOpen(false)}
      />

      <Dialog
        open={runOpen}
        onClose={handleRunClose}
        maxWidth="md"
        fullWidth
        fullScreen={phone}
        aria-labelledby="run-dialog-title"
      >
        <DialogTitle id="run-dialog-title">Run “{runTarget?.name}” now?</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {runTarget?.enabled && runTarget.dry_run && (
              <Note tone="neutral">This policy is in dry-run mode. A dry run lists what would happen and changes nothing.</Note>
            )}
            {!runResults && !running && (
              <Typography color="text.secondary">A dry run lists the stacks that match now. It changes nothing.</Typography>
            )}
            {running && <LoadingState label={running === 'dry' ? 'Running dry run...' : 'Running policy...'} />}
            {runError && <Alert severity="error">{runError}</Alert>}
            {runResults && !running && runResults.length === 0 && (
              <Typography>No stacks match this policy.</Typography>
            )}
            {runResults && !running && runResults.length > 0 && (
              <TableScrollBox label="Run results">
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Stack</TableCell>
                      <TableCell>Namespace</TableCell>
                      <TableCell>{runReal ? 'Result' : 'Would'}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {runResults.map((r) => (
                      <TableRow key={r.instance_id}>
                        <TableCell sx={{ verticalAlign: 'top' }}>
                          {runReal && r.action === 'delete' && r.status === 'success' ? r.instance_name : (
                            <MuiLink component={RouterLink} to={`/stack-instances/${r.instance_id}`}>{r.instance_name}</MuiLink>
                          )}
                        </TableCell>
                        <TableCell sx={{ verticalAlign: 'top', fontFamily: FONT_FAMILY_MONO, fontSize: 12 }}>{r.namespace}</TableCell>
                        <TableCell sx={{ verticalAlign: 'top' }}>
                          {runReal ? (
                            <>
                              <Chip
                                // Stop and clean only start the operation (cleanup_policies.go run handler).
                                label={r.status !== 'success' ? 'Failed' : r.action === 'delete' ? 'Done' : 'Started'}
                                size="small"
                                {...toneChipProps(r.status === 'success' ? 'ok' : 'error')}
                              />
                              {r.error && (
                                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{r.error}</Typography>
                              )}
                            </>
                          ) : (RUN_WORDS[r.action] ?? r.action)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableScrollBox>
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleRunClose}>{runReal ? 'Close' : 'Cancel'}</Button>
          <Button
            variant="outlined"
            color="error"
            onClick={() => handleRunExecute(false)}
            disabled={!runResults?.length || runReal || running !== null}
          >
            Run for real
          </Button>
          <Button variant="contained" onClick={() => handleRunExecute(true)} disabled={running !== null}>
            Dry run
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default CleanupPolicies;
