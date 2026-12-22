import React, { useEffect, useState, useCallback } from 'react';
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
  Switch,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  FormControlLabel,
  FormHelperText,
  FormGroup,
  Checkbox,
  Tooltip,
  Snackbar,
  CircularProgress,
  MenuItem,
} from '@mui/material';
import AddOutlined from '@mui/icons-material/AddOutlined';
import {
  clusterService,
  definitionService,
  instanceService,
  notificationChannelService,
  teamService,
  userService,
} from '../../../api/client';
import { timeAgo } from '../../../utils/timeAgo';
import { eventTypeLabel } from '../../../utils/notificationEventTypes';
import { describeApiError } from '../../../utils/apiError';
import type {
  NotificationChannel,
  NotificationChannelFilters,
  NotificationChannelFormat,
  NotificationChannelWithCount,
  NotificationDeliveryLog,
} from '../../../types';
import LoadingState from '../../../components/LoadingState';
import PageHeader from '../../../components/PageHeader';
import TableScrollBox from '../../../components/TableScrollBox';
import RowAction from '../../../components/RowAction';
import { toneChipProps } from '../../../components/StatusChip';
import { useNotification } from '../../../context/NotificationContext';
import { useAuth } from '../../../context/AuthContext';
import { revealOnFocus, visuallyHidden } from '../../../utils/visuallyHidden';
import ChannelFiltersEditor from './ChannelFiltersEditor';
import { filtersEmpty, filtersSummary, type FilterOption, type FilterOptions } from './channelFilters';

/** Longest webhook URL that the backend accepts. */
const MAX_WEBHOOK_URL_LENGTH = 2048;

/** Help text of the Secret field: what the signature is and when it helps. */
const SECRET_HELP =
  'With a secret, each request has the header X-StackManager-Signature (sha256= and the HMAC-SHA256 of the body). '
  + 'Use it when your receiver checks the signature. Teams and Slack incoming webhooks ignore it.';

/** Labels of the body formats, in the order of the Format select. */
const FORMAT_LABELS: Record<NotificationChannelFormat, string> = {
  generic: 'Generic JSON',
  teams: 'Microsoft Teams (Adaptive Card)',
};

/** Help text of the Format select for each format. */
const FORMAT_HELP: Record<NotificationChannelFormat, string> = {
  generic: 'Sends the stack manager event JSON.',
  teams: 'Sends an Adaptive Card. Use a Teams workflow made from the template "Post to a channel when a webhook request is received".',
};

const EVENT_TYPE_CATEGORIES: Record<string, string[]> = {
  Deployment: [
    'deployment.success',
    'deployment.error',
    'deployment.partial',
    'deployment.warning',
    'deployment.stopped',
    'deploy.timeout',
  ],
  Instance: ['instance.created', 'instance.deleted'],
  Cleanup: ['clean.completed', 'clean.error', 'cleanup.policy.stop', 'cleanup.policy.clean', 'cleanup.policy.executed'],
  Rollback: ['rollback.completed', 'rollback.error'],
  Stop: ['stop.error'],
  System: ['stack.expiring', 'stack.expired', 'quota.warning', 'secret.expiring'],
};

/** Short format names for the table. */
const FORMAT_SHORT: Record<NotificationChannelFormat, string> = {
  generic: 'Generic JSON',
  teams: 'Microsoft Teams',
};

/** The webhook host, with "/…" when the URL has more; the full URL can hold a token. */
function webhookHost(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.length > 1 || u.search ? `${u.host}/…` : u.host;
  } catch {
    return 'Invalid URL';
  }
}

function eventCount(n: number): string {
  if (n === 0) return 'No events';
  return n === 1 ? '1 event' : `${n} events`;
}

const deliveryOk = (status?: string | null) => status === 'success' || status === 'ok';

/** The status code of a delivery, or a word when no response came back. */
function deliveryCode(code: number | null | undefined, status?: string | null): string {
  if (code) return String(code);
  return deliveryOk(status) ? 'OK' : 'Failed';
}

interface ChannelFormState {
  name: string;
  webhook_url: string;
  secret: string;
  removeSecret: boolean;
  enabled: boolean;
  format: NotificationChannelFormat;
  filters: NotificationChannelFilters;
}

const emptyForm: ChannelFormState = {
  name: '',
  webhook_url: '',
  secret: '',
  removeSecret: false,
  enabled: true,
  format: 'generic',
  filters: {},
};

const emptyFilterOptions: FilterOptions = { users: [], definitions: [], clusters: [], teams: [] };

/** Text under the owner picker for each source of the user list. */
const OWNER_HELPER_ADMIN = 'All users.';
const OWNER_HELPER_OWNERS = 'Users who own a stack now. Only admins see the full user list.';

/** Returns the error message of an API response, or the fallback. */
function apiErrorMessage(err: unknown, fallback: string): string {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error || fallback;
}

/** Sorts filter options by label. */
function byLabel(a: FilterOption, b: FilterOption): number {
  return a.label.localeCompare(b.label);
}

/**
 * Loads the choices of the filter pickers. Admins get all users (GET
 * /users is admin-only). Devops users get the owners of the current stacks
 * from the instance list. A failed source gives an empty list.
 */
async function loadFilterOptions(isAdmin: boolean): Promise<FilterOptions> {
  const [users, definitions, clusters, teams] = await Promise.all([
    (isAdmin
      ? userService.list().then((list) => list.map((u) => ({ id: u.id, label: u.display_name ? `${u.display_name} (${u.username})` : u.username })))
      : instanceService.listAll().then((list) => {
        const owners = new Map<string, FilterOption>();
        for (const inst of list) {
          if (inst.owner_id && !owners.has(inst.owner_id)) {
            owners.set(inst.owner_id, { id: inst.owner_id, label: inst.owner_username || inst.owner_id });
          }
        }
        return [...owners.values()];
      })
    ).catch(() => [] as FilterOption[]),
    definitionService.listAll()
      .then((list) => list.map((d) => ({ id: d.id, label: d.name })))
      .catch(() => [] as FilterOption[]),
    clusterService.list()
      .then((list) => list.map((c) => ({ id: c.id, label: c.name })))
      .catch(() => [] as FilterOption[]),
    teamService.list()
      .then((list) => list.map((t) => ({ id: t.id, label: t.name })))
      .catch(() => [] as FilterOption[]),
  ]);
  return {
    users: users.sort(byLabel),
    definitions: definitions.sort(byLabel),
    clusters: clusters.sort(byLabel),
    teams: teams.sort(byLabel),
  };
}

const NotificationChannels = () => {
  const [channels, setChannels] = useState<NotificationChannelWithCount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { showSuccess, showError, showWarning } = useNotification();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  // Choices of the filter pickers, loaded when the dialog opens first.
  const [filterOptions, setFilterOptions] = useState<FilterOptions>(emptyFilterOptions);
  const [filterOptionsLoaded, setFilterOptionsLoaded] = useState(false);

  // Create/Edit dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingChannel, setEditingChannel] = useState<NotificationChannel | null>(null);
  const [form, setForm] = useState<ChannelFormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [formTouched, setFormTouched] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<NotificationChannel | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Subscriptions dialog
  const [subsTarget, setSubsTarget] = useState<NotificationChannel | null>(null);
  const [allEventTypes, setAllEventTypes] = useState<string[]>([]);
  const [selectedEventTypes, setSelectedEventTypes] = useState<string[]>([]);
  const [subsLoading, setSubsLoading] = useState(false);
  const [subsSaving, setSubsSaving] = useState(false);

  // Test snackbar
  const [testSnackbar, setTestSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>({
    open: false,
    message: '',
    severity: 'success',
  });
  const [testingId, setTestingId] = useState<string | null>(null);

  // Delivery logs (expandable row)
  const [expandedChannelId, setExpandedChannelId] = useState<string | null>(null);
  // Deliveries and event types of the open row: undefined while loading, null when they failed.
  const [deliveryLogs, setDeliveryLogs] = useState<NotificationDeliveryLog[] | null | undefined>(undefined);
  const [detailEvents, setDetailEvents] = useState<string[] | null | undefined>(undefined);
  const activeLogRequest = React.useRef<string | null>(null);

  const fetchChannels = useCallback(async () => {
    setError(null);
    try {
      const data = await notificationChannelService.list();
      setChannels(data);
    } catch {
      setError('Failed to load notification channels');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchChannels();
  }, [fetchChannels]);

  // --- Create/Edit ---
  const ensureFilterOptions = useCallback(() => {
    if (filterOptionsLoaded) return;
    setFilterOptionsLoaded(true);
    loadFilterOptions(isAdmin).then(setFilterOptions);
  }, [filterOptionsLoaded, isAdmin]);

  const openCreateDialog = useCallback(() => {
    ensureFilterOptions();
    setEditingId(null);
    setEditingChannel(null);
    setForm(emptyForm);
    setFormError(null);
    setFormTouched({});
    setDialogOpen(true);
  }, [ensureFilterOptions]);

  const openEditDialog = useCallback((channel: NotificationChannel) => {
    ensureFilterOptions();
    setEditingId(channel.id);
    setEditingChannel(channel);
    setForm({
      name: channel.name,
      webhook_url: channel.webhook_url,
      secret: '',
      removeSecret: false,
      enabled: channel.enabled,
      format: channel.format ?? 'generic',
      filters: channel.filters ?? {},
    });
    setFormError(null);
    setFormTouched({});
    setDialogOpen(true);
  }, [ensureFilterOptions]);

  const handleDialogClose = useCallback(() => {
    setDialogOpen(false);
    setEditingId(null);
    setFormError(null);
    setFormTouched({});
  }, []);

  const urlOptional = editingId !== null && editingChannel?.webhook_url_unreadable === true;

  const handleSave = useCallback(async () => {
    if (!form.name.trim()) {
      setFormError('Name is required');
      return;
    }
    // An empty URL of an unreadable channel means "keep the stored one".
    const keepStoredUrl = editingId !== null && editingChannel?.webhook_url_unreadable === true && !form.webhook_url.trim();
    if (!keepStoredUrl && !form.webhook_url.trim()) {
      setFormError('Webhook URL is required');
      return;
    }
    if (!keepStoredUrl && !form.webhook_url.startsWith('https://')) {
      setFormError('Webhook URL must start with https://');
      return;
    }
    if ([...form.webhook_url.trim()].length > MAX_WEBHOOK_URL_LENGTH) {
      setFormError(`Webhook URL must be at most ${MAX_WEBHOOK_URL_LENGTH} characters`);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      // Always send the filters: an empty object removes them. An emptied
      // channel stays emptied (no events) until a filter value is set.
      const filters: NotificationChannelFilters = filtersEmpty(form.filters)
        ? (form.filters.emptied ? { emptied: true } : {})
        : form.filters;
      let warnings: string[] | undefined;
      if (editingId) {
        const payload: Partial<NotificationChannel> & { secret?: string } = {
          name: form.name.trim(),
          enabled: form.enabled,
          format: form.format,
          filters,
        };
        if (!keepStoredUrl) {
          payload.webhook_url = form.webhook_url.trim();
        }
        if (form.removeSecret) {
          payload.secret = '';
        } else if (form.secret) {
          payload.secret = form.secret;
        }
        ({ warnings } = await notificationChannelService.update(editingId, payload));
        showSuccess('Channel updated');
      } else {
        const payload: Parameters<typeof notificationChannelService.create>[0] = {
          name: form.name.trim(),
          webhook_url: form.webhook_url.trim(),
          enabled: form.enabled,
          format: form.format,
          filters,
        };
        if (form.secret) {
          payload.secret = form.secret;
        }
        ({ warnings } = await notificationChannelService.create(payload));
        showSuccess('Channel created');
      }
      if (warnings && warnings.length > 0) {
        showWarning(`Saved with filter warnings: ${warnings.join('; ')}`);
      }
      setDialogOpen(false);
      setEditingId(null);
      await fetchChannels();
    } catch (err) {
      setFormError(apiErrorMessage(err, 'Failed to save channel'));
    } finally {
      setSaving(false);
    }
  }, [form, editingId, editingChannel, fetchChannels, showSuccess, showWarning]);

  // --- Toggle enabled ---
  /**
   * Flip the enabled flag of a channel from the table. The switch shows the new
   * state only after the API accepts it; on error it keeps the old state.
   */
  const handleToggleEnabled = useCallback(async (channel: NotificationChannel) => {
    try {
      const updated = await notificationChannelService.update(channel.id, { enabled: !channel.enabled });
      const value = updated?.enabled ?? !channel.enabled;
      setChannels((prev) =>
        prev.map((c) => (c.id === channel.id ? { ...c, enabled: value } : c)),
      );
      showSuccess(`Channel "${channel.name}" is ${value ? 'enabled' : 'disabled'}`);
    } catch (err) {
      showError(await describeApiError(err, 'Failed to toggle channel'));
    }
  }, [showSuccess, showError]);

  // --- Delete ---
  const handleDeleteClick = useCallback((channel: NotificationChannel) => {
    setDeleteTarget(channel);
  }, []);

  const handleDeleteConfirm = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await notificationChannelService.delete(deleteTarget.id);
      showSuccess('Channel deleted');
      setDeleteTarget(null);
      await fetchChannels();
    } catch {
      showError('Failed to delete channel');
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, fetchChannels, showSuccess, showError]);

  // --- Test ---
  const loadDeliveries = useCallback(async (channelId: string) => {
    try {
      const result = await notificationChannelService.deliveryLogs(channelId, 20, 0);
      if (activeLogRequest.current === channelId) setDeliveryLogs(result.logs ?? []);
    } catch {
      if (activeLogRequest.current === channelId) setDeliveryLogs(null);
    }
  }, []);

  const handleTest = useCallback(async (channel: NotificationChannel) => {
    setTestingId(channel.id);
    try {
      const result = await notificationChannelService.test(channel.id);
      setTestSnackbar({
        open: true,
        message: result.message || 'Test completed',
        severity: result.success ? 'success' : 'error',
      });
    } catch {
      setTestSnackbar({
        open: true,
        message: 'Failed to send test notification',
        severity: 'error',
      });
    } finally {
      setTestingId(null);
      fetchChannels();
      if (activeLogRequest.current === channel.id) loadDeliveries(channel.id);
    }
  }, [fetchChannels, loadDeliveries]);

  // --- Subscriptions ---
  const openSubscriptionsDialog = useCallback(async (channel: NotificationChannel) => {
    setSubsTarget(channel);
    setSubsLoading(true);
    try {
      const [eventTypes, subs] = await Promise.all([
        notificationChannelService.eventTypes(),
        notificationChannelService.getSubscriptions(channel.id),
      ]);
      setAllEventTypes(eventTypes);
      setSelectedEventTypes(subs);
    } catch {
      showError('Failed to load subscriptions');
      setSubsTarget(null);
    } finally {
      setSubsLoading(false);
    }
  }, [showError]);

  const handleSubsSave = useCallback(async () => {
    if (!subsTarget) return;
    setSubsSaving(true);
    try {
      await notificationChannelService.updateSubscriptions(subsTarget.id, selectedEventTypes);
      showSuccess('Subscriptions updated');
      if (expandedChannelId === subsTarget.id) setDetailEvents(selectedEventTypes);
      setSubsTarget(null);
      await fetchChannels();
    } catch {
      showError('Failed to update subscriptions');
    } finally {
      setSubsSaving(false);
    }
  }, [subsTarget, selectedEventTypes, expandedChannelId, fetchChannels, showSuccess, showError]);

  const handleEventTypeToggle = useCallback((eventType: string) => {
    setSelectedEventTypes((prev) =>
      prev.includes(eventType) ? prev.filter((e) => e !== eventType) : [...prev, eventType],
    );
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedEventTypes([...allEventTypes]);
  }, [allEventTypes]);

  const handleDeselectAll = useCallback(() => {
    setSelectedEventTypes([]);
  }, []);

  // --- Delivery Logs (expandable row) ---
  const handleToggleExpand = useCallback(async (channelId: string) => {
    if (expandedChannelId === channelId) {
      setExpandedChannelId(null);
      activeLogRequest.current = null;
      return;
    }
    setExpandedChannelId(channelId);
    setDeliveryLogs(undefined);
    setDetailEvents(undefined);
    activeLogRequest.current = channelId;
    notificationChannelService.getSubscriptions(channelId)
      .then((events) => { if (activeLogRequest.current === channelId) setDetailEvents(events); })
      .catch(() => { if (activeLogRequest.current === channelId) setDetailEvents(null); });
    await loadDeliveries(channelId);
  }, [expandedChannelId, loadDeliveries]);

  // Group event types into categories, including any from the API not in our static map
  const categorizedEventTypes = useCallback((): Record<string, string[]> => {
    const known = new Set(Object.values(EVENT_TYPE_CATEGORIES).flat());
    const categories = { ...EVENT_TYPE_CATEGORIES };
    const uncategorized = allEventTypes.filter((et) => !known.has(et));
    if (uncategorized.length > 0) {
      categories['Other'] = uncategorized;
    }
    return categories;
  }, [allEventTypes]);

  return (
    <Box>
      <PageHeader
        title="Notification channels"
        description="Webhooks that receive stack events, for chat, paging or your own tools."
        actions={
          <Button variant="contained" startIcon={<AddOutlined />} onClick={openCreateDialog}>
            New channel
          </Button>
        }
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading && <LoadingState label="Loading notification channels..." />}

      {!loading && !error && channels.length === 0 && (
        <Alert severity="info">
          No notification channels configured. Create one to receive webhook notifications for deployment events.
        </Alert>
      )}

      {!loading && channels.length > 0 && (
        <TableScrollBox label="Notification channels">
          <Table>
            <TableHead>
              <TableRow>
                <TableCell>Name</TableCell>
                <TableCell>Format</TableCell>
                <TableCell>Events</TableCell>
                <TableCell>Last delivery</TableCell>
                <TableCell>Enabled</TableCell>
                <TableCell align="right">
                  <Box component="span" sx={visuallyHidden}>Actions</Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {channels.map((channel) => {
                const open = expandedChannelId === channel.id;
                const detailId = `channel-details-${channel.id}`;
                return (
                  <React.Fragment key={channel.id}>
                    <TableRow selected={open} data-testid={`channel-row-${channel.id}`}>
                      <TableCell>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {channel.name}
                          {channel.secret_unreadable === true && (
                            <Tooltip title="The stored secret cannot be decrypted. Deliveries fail until you set the secret again or remove it.">
                              <Chip label="Secret unreadable" size="small" {...toneChipProps('warning')} sx={{ ml: 1 }} />
                            </Tooltip>
                          )}
                          {channel.webhook_url_unreadable === true && (
                            <Tooltip title="The stored webhook URL cannot be decrypted. Enter the URL again to repair the channel.">
                              <Chip label="URL unreadable" size="small" {...toneChipProps('warning')} sx={{ ml: 1 }} />
                            </Tooltip>
                          )}
                          {channel.filters?.emptied === true && filtersEmpty(channel.filters) && (
                            <Tooltip title="A deleted team was the last filter value. The channel gets no events until you add a filter value.">
                              <Chip label="No filters left" size="small" {...toneChipProps('warning')} sx={{ ml: 1 }} />
                            </Tooltip>
                          )}
                        </Typography>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          {channel.webhook_url_unreadable === true ? 'Cannot be read' : webhookHost(channel.webhook_url)}
                        </Typography>
                      </TableCell>
                      <TableCell>{FORMAT_SHORT[channel.format ?? 'generic']}</TableCell>
                      <TableCell>{eventCount(channel.subscription_count ?? 0)}</TableCell>
                      <TableCell>
                        {channel.last_delivery_unknown ? (
                          <Typography variant="body2" color="text.secondary">Unknown</Typography>
                        ) : channel.last_delivery_at ? (
                          <Chip
                            size="small"
                            label={`${deliveryCode(channel.last_delivery_status_code, channel.last_delivery_status)}, ${timeAgo(channel.last_delivery_at)}`}
                            {...toneChipProps(deliveryOk(channel.last_delivery_status) ? 'ok' : 'error')}
                          />
                        ) : (
                          <Typography variant="body2" color="text.secondary">Never</Typography>
                        )}
                      </TableCell>
                      <TableCell>
                        <Switch
                          checked={channel.enabled}
                          onChange={() => handleToggleEnabled(channel)}
                          size="small"
                          slotProps={{ input: { 'aria-label': `Channel ${channel.name} enabled`, onFocus: revealOnFocus } }}
                        />
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Button
                          variant="text"
                          size="small"
                          aria-expanded={open}
                          aria-controls={open ? detailId : undefined}
                          aria-label={`${open ? 'Hide' : 'Show'} details ${channel.name}`}
                          onClick={() => handleToggleExpand(channel.id)}
                          onFocus={revealOnFocus}
                        >
                          Details
                        </Button>
                        <RowAction label={testingId === channel.id ? 'Testing…' : 'Test'} rowName={channel.name} onClick={() => handleTest(channel)} disabled={testingId === channel.id} />
                        <RowAction label="Edit" rowName={channel.name} onClick={() => openEditDialog(channel)} />
                        <RowAction label="Delete" rowName={channel.name} onClick={() => handleDeleteClick(channel)} destructive />
                      </TableCell>
                    </TableRow>

                    {open && (
                      <TableRow id={detailId}>
                        <TableCell colSpan={6} sx={{ bgcolor: (t) => t.palette.tokens.codeBg }}>
                          <Box
                            component="dl"
                            sx={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 3, rowGap: 1, alignItems: 'center', m: 0, mb: 2 }}
                          >
                            <Typography component="dt" variant="body2" color="text.secondary">Events</Typography>
                            <Box component="dd" sx={{ m: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                              <Typography variant="body2">
                                {detailEvents === undefined
                                  ? 'Loading events…'
                                  : detailEvents === null
                                    ? 'Could not load the events.'
                                    : detailEvents.length === 0 ? 'No events' : detailEvents.map(eventTypeLabel).join(', ')}
                              </Typography>
                              <RowAction label="Edit events" rowName={channel.name} onClick={() => openSubscriptionsDialog(channel)} />
                            </Box>
                            <Typography component="dt" variant="body2" color="text.secondary">Stacks</Typography>
                            <Typography component="dd" variant="body2" sx={{ m: 0 }} data-testid={`channel-filters-${channel.id}`}>
                              {filtersSummary(channel.filters)}
                            </Typography>
                          </Box>
                          <Typography variant="subtitle2" component="h2" sx={{ mb: 1 }}>
                            Recent deliveries
                          </Typography>
                          {deliveryLogs === undefined && <CircularProgress size={20} aria-label="Loading deliveries" />}
                          {deliveryLogs === null && (
                            <Typography variant="body2" color="text.secondary">Could not load the deliveries.</Typography>
                          )}
                          {deliveryLogs?.length === 0 && (
                            <Typography variant="body2" color="text.secondary">No deliveries yet.</Typography>
                          )}
                          {deliveryLogs && deliveryLogs.length > 0 && (
                            <TableScrollBox label="Recent deliveries">
                              <Table size="small">
                                <TableHead>
                                  <TableRow>
                                    <TableCell>Time</TableCell>
                                    <TableCell>Event</TableCell>
                                    <TableCell>Status</TableCell>
                                    <TableCell>Error</TableCell>
                                  </TableRow>
                                </TableHead>
                                <TableBody>
                                  {deliveryLogs.map((log) => (
                                    <TableRow key={log.id}>
                                      <TableCell sx={{ whiteSpace: 'nowrap' }}>{new Date(log.created_at).toLocaleString()}</TableCell>
                                      <TableCell>{log.event_type === 'test' ? 'Test send' : eventTypeLabel(log.event_type)}</TableCell>
                                      <TableCell>
                                        <Chip
                                          size="small"
                                          label={deliveryCode(log.status_code, log.status)}
                                          {...toneChipProps(deliveryOk(log.status) ? 'ok' : 'error')}
                                        />
                                      </TableCell>
                                      <TableCell>{log.error_message}</TableCell>
                                    </TableRow>
                                  ))}
                                </TableBody>
                              </Table>
                            </TableScrollBox>
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                );
              })}
            </TableBody>
          </Table>
        </TableScrollBox>
      )}

      {/* Create/Edit Dialog */}
      <Dialog open={dialogOpen} onClose={handleDialogClose} maxWidth="sm" fullWidth>
        <DialogTitle>{editingId ? 'Edit Channel' : 'Create Notification Channel'}</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
            {formError && <Alert severity="error">{formError}</Alert>}
            {editingId && editingChannel?.webhook_url_unreadable === true && (
              <Alert severity="warning">
                The stored webhook URL cannot be decrypted. Enter the URL again to repair the channel.
              </Alert>
            )}
            {editingId && editingChannel?.secret_unreadable === true && (
              <Alert severity="warning">
                The stored secret cannot be decrypted. Deliveries fail until you set the secret again or remove it.
              </Alert>
            )}
            <TextField
              label="Name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              onBlur={() => setFormTouched((prev) => ({ ...prev, name: true }))}
              fullWidth
              required
              error={formTouched.name === true && !form.name.trim()}
              helperText={formTouched.name === true && !form.name.trim() ? 'Name is required' : ''}
            />
            <TextField
              label="Webhook URL"
              value={form.webhook_url}
              onChange={(e) => setForm({ ...form, webhook_url: e.target.value })}
              onBlur={() => setFormTouched((prev) => ({ ...prev, webhook_url: true }))}
              fullWidth
              required={!urlOptional}
              error={formTouched.webhook_url === true && !(urlOptional && !form.webhook_url.trim())
                && (!form.webhook_url.trim() || !form.webhook_url.startsWith('https://'))}
              helperText={
                urlOptional && !form.webhook_url.trim()
                  ? 'Leave empty to keep the stored URL.'
                  : formTouched.webhook_url === true && !form.webhook_url.trim()
                  ? 'Webhook URL is required'
                  : formTouched.webhook_url === true && !form.webhook_url.startsWith('https://')
                    ? 'Must start with https://'
                    : ''
              }
              placeholder="https://hooks.example.com/webhook"
            />
            <TextField
              select
              label="Format"
              value={form.format}
              onChange={(e) => setForm({ ...form, format: e.target.value as NotificationChannelFormat })}
              fullWidth
              helperText={FORMAT_HELP[form.format]}
            >
              {(Object.keys(FORMAT_LABELS) as NotificationChannelFormat[]).map((f) => (
                <MenuItem key={f} value={f}>{FORMAT_LABELS[f]}</MenuItem>
              ))}
            </TextField>
            <TextField
              label="Secret"
              value={form.secret}
              onChange={(e) => setForm({ ...form, secret: e.target.value })}
              fullWidth
              type="password"
              disabled={form.removeSecret}
              helperText={editingId ? `Leave empty to keep the stored secret. ${SECRET_HELP}` : `Optional. ${SECRET_HELP}`}
            />
            {editingId && (
              <FormControlLabel
                control={
                  <Checkbox
                    checked={form.removeSecret}
                    onChange={(e) => setForm({ ...form, removeSecret: e.target.checked, secret: '' })}
                  />
                }
                label="Remove secret"
              />
            )}
            {editingId && (
              <FormHelperText sx={{ mt: -1 }}>
                Removes the stored secret, if the channel has one. Requests are then unsigned.
              </FormHelperText>
            )}
            <FormControlLabel
              control={
                <Switch
                  checked={form.enabled}
                  onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                />
              }
              label="Enabled"
            />
            <ChannelFiltersEditor
              value={form.filters}
              onChange={(filters) => setForm({ ...form, filters })}
              options={filterOptions}
              ownerHelperText={isAdmin ? OWNER_HELPER_ADMIN : OWNER_HELPER_OWNERS}
              disabled={saving}
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleDialogClose}>Cancel</Button>
          <Button variant="contained" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving...' : editingId ? 'Update' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={!!deleteTarget} onClose={() => setDeleteTarget(null)}>
        <DialogTitle>Delete Channel</DialogTitle>
        <DialogContent>
          <Typography>
            Are you sure you want to delete the channel &quot;{deleteTarget?.name}&quot;? This will remove all subscriptions and delivery logs.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={handleDeleteConfirm} disabled={deleting}>
            {deleting ? 'Deleting...' : 'Delete'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Subscriptions Dialog */}
      <Dialog open={!!subsTarget} onClose={() => setSubsTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Subscriptions: {subsTarget?.name}</DialogTitle>
        <DialogContent>
          {subsLoading && <CircularProgress sx={{ display: 'block', mx: 'auto', my: 2 }} />}
          {!subsLoading && (
            <Box sx={{ mt: 1 }}>
              <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
                <Button size="small" variant="outlined" onClick={handleSelectAll}>
                  Select All
                </Button>
                <Button size="small" variant="outlined" onClick={handleDeselectAll}>
                  Deselect All
                </Button>
              </Box>
              {Object.entries(categorizedEventTypes()).map(([category, events]) => {
                // Only show categories that have event types from the API
                const relevantEvents = events.filter((et) => allEventTypes.includes(et));
                if (relevantEvents.length === 0) return null;
                return (
                  <Box key={category} sx={{ mb: 2 }}>
                    <Typography variant="subtitle2" component="h3" color="text.secondary" sx={{ mb: 0.5 }}>
                      {category}
                    </Typography>
                    <FormGroup>
                      {relevantEvents.map((eventType) => (
                        <FormControlLabel
                          key={eventType}
                          control={
                            <Checkbox
                              checked={selectedEventTypes.includes(eventType)}
                              onChange={() => handleEventTypeToggle(eventType)}
                              size="small"
                            />
                          }
                          label={
                            <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
                              {eventType}
                            </Typography>
                          }
                        />
                      ))}
                    </FormGroup>
                  </Box>
                );
              })}
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSubsTarget(null)}>Cancel</Button>
          <Button variant="contained" onClick={handleSubsSave} disabled={subsSaving}>
            {subsSaving ? 'Saving...' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Test result snackbar */}
      <Snackbar
        open={testSnackbar.open}
        autoHideDuration={4000}
        onClose={() => setTestSnackbar((prev) => ({ ...prev, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setTestSnackbar((prev) => ({ ...prev, open: false }))}
          severity={testSnackbar.severity}
          sx={{ width: '100%' }}
        >
          {testSnackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default NotificationChannels;
