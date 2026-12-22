import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Box,
  Typography,
  Button,
  CircularProgress,
  Alert,
  Paper,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  IconButton,
  Tooltip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Switch,
  RadioGroup,
  Radio,
  FormControlLabel,
  FormControl,
  FormLabel,
  MenuItem,
} from '@mui/material';
import KeyIcon from '@mui/icons-material/Key';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';
import { apiKeyService, notificationService } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { useNotification } from '../../context/NotificationContext';
import type { APIKey, CreateAPIKeyRequest, CreateAPIKeyResponse, NotificationPreference } from '../../types';
import LoadingState from '../../components/LoadingState';
import { EVENT_GROUPS, eventTypeLabel, mergePreferences } from '../../utils/notificationEventTypes';
import BottomBar from '../../components/BottomBar';
import EditedTag from '../../components/EditedTag';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import PageHeader from '../../components/PageHeader';
import EmptyState from '../../components/EmptyState';
import TableScrollBox from '../../components/TableScrollBox';
import RowAction from '../../components/RowAction';
import { toneChipProps } from '../../components/StatusChip';
import { useTeams } from '../../hooks/useTeams';
import { ROLE_LABEL } from '../../utils/roles';
import { visuallyHidden } from '../../utils/visuallyHidden';
import { FONT_FAMILY_MONO } from '../../theme/typography';

type ExpiryMode = 'preset' | 'custom';

const PRESET_DURATIONS = [
  { value: 30, label: '30 days' },
  { value: 60, label: '60 days' },
  { value: 90, label: '90 days' },
  { value: 180, label: '180 days' },
  { value: 365, label: '365 days' },
];

const getExpiryStatus = (expiresAt: string | undefined): 'expired' | 'expiring-soon' | 'ok' | 'never' => {
  if (!expiresAt) return 'never';
  const now = new Date();
  const expiry = new Date(expiresAt);
  if (expiry <= now) return 'expired';
  const daysUntilExpiry = (expiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
  if (daysUntilExpiry <= 30) return 'expiring-soon';
  return 'ok';
};

const computeExpiryDate = (days: number): Date => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
};

const inDays = (iso: string) => {
  const n = Math.max(1, Math.floor((new Date(iso).getTime() - Date.now()) / 86_400_000));
  return `in ${n} day${n === 1 ? '' : 's'}`;
};

const expiresCell = (iso?: string) => {
  const status = getExpiryStatus(iso);
  if (!iso || status === 'never') return 'Never';
  if (status === 'expired') {
    return <Chip size="small" label={`Expired ${new Date(iso).toLocaleDateString()}`} {...toneChipProps('error')} />;
  }
  if (status === 'expiring-soon') {
    return <Chip size="small" label={`Expires soon (${inDays(iso)})`} {...toneChipProps('warning')} />;
  }
  return inDays(iso);
};

const dtSx = { color: 'text.secondary' };
const ddSx = { m: 0, minWidth: 0, overflowWrap: 'anywhere' };

const Profile = () => {
  const { user: currentUser, oidcConfig, authProvider, authEmail } = useAuth();
  const { myTeams, showTeam } = useTeams();
  // The backend sends auth_provider "local" for local users; only other values are SSO.
  const sso = !!authProvider && authProvider !== 'local';

  const [apiKeys, setApiKeys] = useState<APIKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Generate key dialog
  const [generateKeyOpen, setGenerateKeyOpen] = useState(false);
  const [generateKeyForm, setGenerateKeyForm] = useState<CreateAPIKeyRequest>({ name: '' });
  const [generateKeyError, setGenerateKeyError] = useState<string | null>(null);
  const [generateKeyLoading, setGenerateKeyLoading] = useState(false);
  const [expiryMode, setExpiryMode] = useState<ExpiryMode>('preset');
  const [presetDays, setPresetDays] = useState<number>(90);

  // Raw key modal
  const [rawKeyData, setRawKeyData] = useState<CreateAPIKeyResponse | null>(null);
  const [keyCopied, setKeyCopied] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Revoke key confirm
  const [revokeKeyTarget, setRevokeKeyTarget] = useState<APIKey | null>(null);

  // Notification preferences
  const { showSuccess: showPrefSuccess, showError: showPrefError } = useNotification();
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreference[]>([]);
  const [notifPrefsLoading, setNotifPrefsLoading] = useState(true);
  const [notifPrefsSaving, setNotifPrefsSaving] = useState(false);
  const [savedPrefs, setSavedPrefs] = useState<NotificationPreference[]>([]);
  const [notifPrefsError, setNotifPrefsError] = useState(false);
  // A failed PUT can be partly written: the page reloads from the server when the bar closes.
  const saveFailed = useRef(false);
  const notifHeadingRef = useRef<HTMLHeadingElement>(null);

  const fetchApiKeys = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    setError(null);
    try {
      const keys = await apiKeyService.list(currentUser.id);
      setApiKeys(keys || []);
    } catch {
      setError('Failed to load API keys');
    } finally {
      setLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    fetchApiKeys();
  }, [fetchApiKeys]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    };
  }, []);

  const fetchNotifPrefs = useCallback(async () => {
    setNotifPrefsLoading(true);
    setNotifPrefsError(false);
    try {
      const prefs = mergePreferences((await notificationService.getPreferences()) ?? [], currentUser?.role);
      setNotifPrefs(prefs);
      setSavedPrefs(prefs);
    } catch {
      // Defaults would look saved, and Save sends only changed rows: show no switches.
      setNotifPrefs([]);
      setSavedPrefs([]);
      setNotifPrefsError(true);
    } finally {
      setNotifPrefsLoading(false);
    }
  }, [currentUser?.role]);

  useEffect(() => {
    fetchNotifPrefs();
  }, [fetchNotifPrefs]);

  const handleTogglePref = (eventType: string) => {
    setNotifPrefs((prev) =>
      prev.map((p) => (p.event_type === eventType ? { ...p, enabled: !p.enabled } : p)),
    );
  };

  const savedByType = new Map(savedPrefs.map((p) => [p.event_type, p.enabled]));
  const changes = notifPrefs.filter((p) => savedByType.get(p.event_type) !== p.enabled);
  const isDirty = changes.length > 0;
  useUnsavedChanges(isDirty && !notifPrefsSaving);
  const changeSummary = changes.length === 1
    ? `Unsaved change: ${eventTypeLabel(changes[0].event_type)} turned ${changes[0].enabled ? 'on' : 'off'}`
    : `Unsaved changes: ${changes.length} notifications`;

  const handleSavePrefs = async () => {
    const sent = changes.map(({ event_type, enabled }) => ({ event_type, enabled }));
    setNotifPrefsSaving(true);
    try {
      await notificationService.updatePreferences(sent);
      const sentByType = new Map(sent.map((p) => [p.event_type, p.enabled]));
      setSavedPrefs((prev) => prev.map((p) => (sentByType.has(p.event_type) ? { ...p, enabled: sentByType.get(p.event_type)! } : p)));
      saveFailed.current = false;
      showPrefSuccess('Notification preferences saved');
      // Only from the bar or from nothing: a toggle made while the request ran keeps its focus.
      const active = document.activeElement;
      if (!active || active === document.body || active.closest('[role="region"][aria-label="Page actions"]')) notifHeadingRef.current?.focus();
    } catch {
      saveFailed.current = true;
      showPrefError('Failed to save notification preferences');
    } finally {
      setNotifPrefsSaving(false);
    }
  };

  // The bar closed (Discard, or changes undone by hand) after a failed save: the server may hold part of it.
  useEffect(() => {
    if (!isDirty && saveFailed.current) {
      saveFailed.current = false;
      fetchNotifPrefs();
    }
  }, [isDirty, fetchNotifPrefs]);

  const handleDiscardPrefs = () => {
    setNotifPrefs(savedPrefs);
    notifHeadingRef.current?.focus();
  };

  const handleGenerateKey = async () => {
    if (!currentUser || !generateKeyForm.name.trim()) {
      setGenerateKeyError('Key name is required');
      return;
    }
    setGenerateKeyLoading(true);
    setGenerateKeyError(null);
    try {
      const request: CreateAPIKeyRequest = { name: generateKeyForm.name.trim() };
      if (expiryMode === 'custom' && generateKeyForm.expires_at) {
        request.expires_at = generateKeyForm.expires_at;
      } else {
        request.expires_in_days = presetDays;
      }
      const result = await apiKeyService.create(currentUser.id, request);
      setGenerateKeyOpen(false);
      setGenerateKeyForm({ name: '' });
      setExpiryMode('preset');
      setPresetDays(90);
      setRawKeyData(result);
      await fetchApiKeys();
    } catch {
      setGenerateKeyError('Failed to generate API key');
    } finally {
      setGenerateKeyLoading(false);
    }
  };

  const handleRevokeKey = async () => {
    if (!currentUser || !revokeKeyTarget) return;
    try {
      await apiKeyService.delete(currentUser.id, revokeKeyTarget.id);
      setRevokeKeyTarget(null);
      await fetchApiKeys();
    } catch {
      setError('Failed to revoke API key');
      setRevokeKeyTarget(null);
    }
  };

  const handleCopyKey = async () => {
    if (!rawKeyData) return;
    try {
      await navigator.clipboard.writeText(rawKeyData.raw_key);
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      setKeyCopied(true);
      copyTimeoutRef.current = setTimeout(() => setKeyCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in this environment
    }
  };

  return (
    <Box>
      <PageHeader
        title="Profile"
        description="Your account, your API keys for stackctl and scripts, and which events notify you."
      />

      {currentUser && (
        <Paper component="section" aria-labelledby="profile-account" sx={{ p: 3, mb: 3 }}>
          <Typography id="profile-account" variant="h6" component="h2" sx={{ mb: 1.5 }}>
            Account
          </Typography>
          <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 3, rowGap: 0.75, m: 0, typography: 'body2' }}>
            <Box component="dt" sx={dtSx}>Username</Box>
            <Box component="dd" sx={ddSx}>{currentUser.username}</Box>
            <Box component="dt" sx={dtSx}>Name</Box>
            <Box component="dd" sx={ddSx}>{currentUser.display_name || '—'}</Box>
            {authEmail && (
              <>
                <Box component="dt" sx={dtSx}>Email</Box>
                <Box component="dd" sx={ddSx}>{authEmail}</Box>
              </>
            )}
            <Box component="dt" sx={dtSx}>Role</Box>
            <Box component="dd" sx={ddSx}>
              {ROLE_LABEL[currentUser.role] ?? currentUser.role}
              {sso && ', from SSO'}
            </Box>
            <Box component="dt" sx={dtSx}>Sign-in</Box>
            <Box component="dd" sx={ddSx}>
              {sso ? `SSO via ${oidcConfig?.provider_name || authProvider}` : 'Local account'}
            </Box>
            {showTeam && (
              <>
                <Box component="dt" sx={dtSx}>Teams</Box>
                <Box component="dd" sx={ddSx}>
                  {myTeams?.length ? myTeams.map((t) => t.name).join(', ') : 'None'}
                </Box>
              </>
            )}
          </Box>
        </Paper>
      )}

      <Paper component="section" sx={{ p: 3, mb: 3 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2, mb: 1.5 }}>
          <Typography variant="h6" component="h2">API keys</Typography>
          <Button
            size="small"
            variant="outlined"
            startIcon={<KeyIcon />}
            onClick={() => {
              setGenerateKeyOpen(true);
              setGenerateKeyForm({ name: '' });
              setExpiryMode('preset');
              setPresetDays(90);
              setGenerateKeyError(null);
            }}
          >
            Generate API key
          </Button>
        </Box>

        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

        {loading ? (
          <LoadingState label="Loading API keys..." />
        ) : apiKeys.length === 0 ? (
          <EmptyState title="No API keys yet" description="Generate one to use with stackctl or scripts." />
        ) : (
          <TableScrollBox label="API keys">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Name</TableCell>
                  <TableCell>Prefix</TableCell>
                  <TableCell>Created</TableCell>
                  <TableCell>Last used</TableCell>
                  <TableCell>Expires</TableCell>
                  <TableCell align="right">
                    <Box component="span" sx={visuallyHidden}>Actions</Box>
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {apiKeys.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell>{key.name}</TableCell>
                    <TableCell sx={{ fontFamily: FONT_FAMILY_MONO }}>{key.prefix}...</TableCell>
                    <TableCell>{new Date(key.created_at).toLocaleDateString()}</TableCell>
                    <TableCell>
                      {key.last_used_at ? new Date(key.last_used_at).toLocaleDateString() : '—'}
                    </TableCell>
                    <TableCell>{expiresCell(key.expires_at)}</TableCell>
                    <TableCell align="right">
                      <RowAction label="Revoke" rowName={key.name} destructive onClick={() => setRevokeKeyTarget(key)} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScrollBox>
        )}
      </Paper>

      <Paper component="section" sx={{ p: 3, mb: 3 }}>
        <Typography
          variant="h6"
          component="h2"
          ref={notifHeadingRef}
          tabIndex={-1}
          sx={{ '&:focus': { outline: 'none' } }}
        >
          Notifications
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          For your stacks and the stacks you follow.
        </Typography>

        {notifPrefsLoading ? (
          <LoadingState label="Loading preferences..." />
        ) : notifPrefsError ? (
          <Alert severity="error">Failed to load notification preferences</Alert>
        ) : (
          <TableScrollBox label="Notifications">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Event</TableCell>
                  <TableCell align="center">In the app</TableCell>
                </TableRow>
              </TableHead>
              {EVENT_GROUPS.map(([group, types]) => {
                const rows = types.flatMap((t) => notifPrefs.filter((p) => p.event_type === t));
                if (rows.length === 0) return null;
                return (
                  <TableBody key={group}>
                    <TableRow>
                      <TableCell component="th" scope="rowgroup" colSpan={2} sx={{ fontWeight: 600, bgcolor: 'action.hover' }}>
                        {group}
                      </TableCell>
                    </TableRow>
                    {rows.map((pref) => {
                      const label = eventTypeLabel(pref.event_type);
                      return (
                        <TableRow key={pref.event_type}>
                          <TableCell component="th" scope="row">{label}</TableCell>
                          {/* The switch input is 3 times as wide as its thumb: the padding keeps it inside the phone scroll box. */}
                          <TableCell align="center" sx={{ whiteSpace: 'nowrap', pr: { xs: 7, md: 2 } }}>
                            <Switch
                              checked={pref.enabled}
                              onChange={() => handleTogglePref(pref.event_type)}
                              slotProps={{ input: { 'aria-label': `Notify me: ${label}` } }}
                            />
                            {savedByType.get(pref.event_type) !== pref.enabled && <EditedTag />}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                );
              })}
            </Table>
          </TableScrollBox>
        )}
      </Paper>

      {/* ── Generate API Key Dialog ──────────────────────────────── */}
      <Dialog open={generateKeyOpen} onClose={() => setGenerateKeyOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Generate API key</DialogTitle>
        <DialogContent>
          {generateKeyError && (
            <Alert severity="error" sx={{ mb: 2, mt: 1 }}>{generateKeyError}</Alert>
          )}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
            <TextField
              label="Key Name"
              value={generateKeyForm.name}
              onChange={(e) => setGenerateKeyForm((prev) => ({ ...prev, name: e.target.value }))}
              required
              fullWidth
              size="small"
              autoFocus
              helperText={`${generateKeyForm.name.length}/50`}
              error={generateKeyForm.name.length > 50}
              slotProps={{ htmlInput: { maxLength: 50 } }}
            />
            <FormControl>
              <FormLabel id="expiry-mode-label">Expiration</FormLabel>
              <RadioGroup
                aria-labelledby="expiry-mode-label"
                value={expiryMode}
                onChange={(e) => setExpiryMode(e.target.value as ExpiryMode)}
              >
                <FormControlLabel value="preset" control={<Radio />} label="Preset duration" />
                <FormControlLabel value="custom" control={<Radio />} label="Custom date" />
              </RadioGroup>
            </FormControl>
            {expiryMode === 'preset' && (
              <Box>
                <TextField
                  select
                  label="Duration"
                  value={presetDays}
                  onChange={(e) => setPresetDays(Number(e.target.value))}
                  fullWidth
                  size="small"
                >
                  {PRESET_DURATIONS.map((d) => (
                    <MenuItem key={d.value} value={d.value}>
                      {d.label}
                    </MenuItem>
                  ))}
                </TextField>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  Expires: {computeExpiryDate(presetDays).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
                </Typography>
              </Box>
            )}
            {expiryMode === 'custom' && (
              <TextField
                label="Expires At"
                type="date"
                value={generateKeyForm.expires_at ?? ''}
                onChange={(e) => {
                  if (e.target.value) {
                    setGenerateKeyForm((prev) => ({ ...prev, expires_at: e.target.value }));
                  } else {
                    setGenerateKeyForm((prev) => ({ ...prev, expires_at: undefined }));
                    setExpiryMode('preset');
                    setPresetDays(90);
                  }
                }}
                fullWidth
                size="small"
                slotProps={{ inputLabel: { shrink: true } }}
              />
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setGenerateKeyOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleGenerateKey} disabled={generateKeyLoading}>
            {generateKeyLoading ? <CircularProgress size={20} /> : 'Generate'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Raw Key Modal ────────────────────────────────────────── */}
      <Dialog open={Boolean(rawKeyData)} maxWidth="sm" fullWidth>
        <DialogTitle>API Key Generated</DialogTitle>
        <DialogContent>
          <Alert severity="warning" sx={{ mb: 2 }}>
            This key will not be shown again. Copy it now.
          </Alert>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              p: 2,
              // A fixed grey would keep the white text of dark mode: 1.09:1.
              bgcolor: 'action.hover',
              borderRadius: 1,
            }}
          >
            <Typography
              sx={{ fontFamily: 'monospace', fontSize: 14, flexGrow: 1, wordBreak: 'break-all' }}
            >
              {rawKeyData?.raw_key}
            </Typography>
            <Tooltip title={keyCopied ? 'Copied!' : 'Copy to clipboard'}>
              <IconButton onClick={handleCopyKey} size="small" aria-label="Copy API key">
                {keyCopied ? (
                  <CheckIcon color="success" fontSize="small" />
                ) : (
                  <ContentCopyIcon fontSize="small" />
                )}
              </IconButton>
            </Tooltip>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button
            variant="contained"
            onClick={() => {
              setRawKeyData(null);
              setKeyCopied(false);
            }}
          >
            Done
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Revoke Key Confirm ───────────────────────────────────── */}
      <Dialog open={Boolean(revokeKeyTarget)} onClose={() => setRevokeKeyTarget(null)}>
        <DialogTitle>Revoke API Key</DialogTitle>
        <DialogContent>
          <Typography>
            Revoke key <strong>{revokeKeyTarget?.name}</strong>? It will stop working immediately.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRevokeKeyTarget(null)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={handleRevokeKey}>
            Revoke
          </Button>
        </DialogActions>
      </Dialog>

      {isDirty && (
        <BottomBar
          label="Page actions"
          summary={changeSummary}
          actions={[{ label: 'Discard', onClick: handleDiscardPrefs, disabled: notifPrefsSaving }]}
          mainAction={{ label: 'Save', onClick: handleSavePrefs, disabled: notifPrefsSaving }}
        />
      )}
    </Box>
  );
};

export default Profile;
