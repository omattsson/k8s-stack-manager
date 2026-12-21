import { Fragment, useEffect, useMemo, useState, useCallback, useRef } from 'react';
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
  TablePagination,
  TableRow,
  IconButton,
  Chip,
  Collapse,
  Tooltip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  MenuItem,
  ButtonGroup,
  InputAdornment,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import KeyIcon from '@mui/icons-material/Key';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import CheckIcon from '@mui/icons-material/Check';
import SearchIcon from '@mui/icons-material/Search';
import LockResetIcon from '@mui/icons-material/LockReset';
import PersonOffIcon from '@mui/icons-material/PersonOff';
import HowToRegIcon from '@mui/icons-material/HowToReg';
import ManageAccountsIcon from '@mui/icons-material/ManageAccounts';
import { userService, apiKeyService } from '../../../api/client';
import { useAuth } from '../../../context/AuthContext';
import type { User, UserRole, APIKey, CreateUserRequest, CreateAPIKeyRequest, CreateAPIKeyResponse } from '../../../types';
import LoadingState from '../../../components/LoadingState';
import { visuallyHidden } from '../../../utils/visuallyHidden';
import PageHeader from '../../../components/PageHeader';
import TableScrollBox from '../../../components/TableScrollBox';
import PagerActions from '../../../components/PagerActions';
import { toneChipProps } from '../../../components/StatusChip';

const defaultKeyForm = (): CreateAPIKeyRequest => ({ name: '', expires_in_days: 90 });

const ROLE_LABEL: Record<string, string> = { admin: 'Admin', devops: 'Devops', user: 'User' };

type StatusFilter = 'all' | 'active' | 'disabled';

const PAGE_SIZE = 25;

/** Label for the sign-in method: "Local" for a password account, otherwise "SSO". */
const authProviderLabel = (provider: string | undefined): string =>
  !provider || provider === 'local' ? 'Local' : 'SSO';

/** True for a password account. The identity provider manages the role of an SSO user. */
const isLocalUser = (u: User): boolean => !u.auth_provider || u.auth_provider === 'local';

const ROLE_OPTIONS: UserRole[] = ['user', 'devops', 'admin'];

/** Server error message of a failed request, if any. */
const serverErrorMessage = (err: unknown): string | undefined =>
  (err as { response?: { data?: { error?: string } } })?.response?.data?.error;

const AdminUsers = () => {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });
  const [filtersOpen, setFiltersOpen] = useState(false);
  // The Filters button is gone on a wide screen: close its dialog, so it does not reopen later.
  if (!phone && filtersOpen) setFiltersOpen(false);
  const { user: currentUser } = useAuth();

  // Users list
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [page, setPage] = useState(0);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users
      .filter((u) => !q || u.username.toLowerCase().includes(q) || (u.display_name ?? '').toLowerCase().includes(q))
      .filter((u) => roleFilter === 'all' || u.role === roleFilter)
      .filter((u) => statusFilter === 'all' || u.disabled === (statusFilter === 'disabled'))
      .sort((a, b) => a.username.localeCompare(b.username));
  }, [users, search, roleFilter, statusFilter]);
  // A delete can empty the last page: show the new last page.
  const safePage = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  const visible = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  // Expanded rows & lazy-loaded API keys
  const [expandedUsers, setExpandedUsers] = useState<Set<string>>(new Set());
  const [apiKeysMap, setApiKeysMap] = useState<Record<string, APIKey[]>>({});
  const [apiKeysLoadingMap, setApiKeysLoadingMap] = useState<Record<string, boolean>>({});
  const [apiKeysErrorMap, setApiKeysErrorMap] = useState<Record<string, string>>({});

  // Create user dialog
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [createUserForm, setCreateUserForm] = useState<CreateUserRequest>({
    username: '',
    password: '',
    display_name: '',
    role: 'user',
  });
  const [createUserError, setCreateUserError] = useState<string | null>(null);
  const [createUserLoading, setCreateUserLoading] = useState(false);

  // Delete user confirm
  const [deleteUserTarget, setDeleteUserTarget] = useState<User | null>(null);
  // Disable user confirm; enable needs no confirmation.
  const [disableUserTarget, setDisableUserTarget] = useState<User | null>(null);
  const [statusLoadingId, setStatusLoadingId] = useState<string | null>(null);

  // Generate API key dialog
  const [generateKeyUserId, setGenerateKeyUserId] = useState<string | null>(null);
  const [generateKeyForm, setGenerateKeyForm] = useState<CreateAPIKeyRequest>(defaultKeyForm());
  const [generateKeyError, setGenerateKeyError] = useState<string | null>(null);
  const [generateKeyLoading, setGenerateKeyLoading] = useState(false);

  // Raw key modal (shown after successful key creation)
  const [rawKeyData, setRawKeyData] = useState<CreateAPIKeyResponse | null>(null);
  const [keyCopied, setKeyCopied] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Password reset dialog
  const [resetPasswordTarget, setResetPasswordTarget] = useState<User | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);
  const [resetPasswordLoading, setResetPasswordLoading] = useState(false);

  // Revoke API key confirm
  const [revokeKeyTarget, setRevokeKeyTarget] = useState<{ userId: string; key: APIKey } | null>(null);

  // Edit role dialog
  const [editRoleTarget, setEditRoleTarget] = useState<User | null>(null);
  const [editRoleValue, setEditRoleValue] = useState<UserRole>('user');
  const [editRoleError, setEditRoleError] = useState<string | null>(null);
  const [editRoleLoading, setEditRoleLoading] = useState(false);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await userService.list();
      setUsers(data || []);
    } catch {
      setError('Failed to load users');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (currentUser?.role === 'admin') {
      fetchUsers();
    }
  }, [fetchUsers, currentUser]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    };
  }, []);

  const loadApiKeys = useCallback(async (userId: string) => {
    setApiKeysLoadingMap((prev) => ({ ...prev, [userId]: true }));
    setApiKeysErrorMap((prev) => ({ ...prev, [userId]: '' }));
    try {
      const keys = await apiKeyService.list(userId);
      setApiKeysMap((prev) => ({ ...prev, [userId]: keys || [] }));
    } catch {
      setApiKeysErrorMap((prev) => ({ ...prev, [userId]: 'Failed to load API keys' }));
    } finally {
      setApiKeysLoadingMap((prev) => ({ ...prev, [userId]: false }));
    }
  }, []);

  const handleToggleExpand = (userId: string) => {
    // Lazy-load keys on first expand
    if (!expandedUsers.has(userId) && !apiKeysLoadingMap[userId] && !apiKeysMap[userId]) {
      loadApiKeys(userId);
    }
    setExpandedUsers((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) {
        next.delete(userId);
      } else {
        next.add(userId);
      }
      return next;
    });
  };

  const handleCreateUser = async () => {
    if (!createUserForm.username.trim() || !createUserForm.password.trim()) {
      setCreateUserError('Username and password are required');
      return;
    }
    setCreateUserLoading(true);
    setCreateUserError(null);
    try {
      await userService.create(createUserForm);
      setCreateUserOpen(false);
      setCreateUserForm({ username: '', password: '', display_name: '', role: 'user' });
      await fetchUsers();
    } catch {
      setCreateUserError('Failed to create user');
    } finally {
      setCreateUserLoading(false);
    }
  };

  const setUserDisabled = async (target: User, disabled: boolean) => {
    setStatusLoadingId(target.id);
    setError(null);
    try {
      if (disabled) {
        await userService.disable(target.id);
      } else {
        await userService.enable(target.id);
      }
      setUsers((prev) => prev.map((u) => (u.id === target.id ? { ...u, disabled } : u)));
    } catch (err) {
      setError(
        serverErrorMessage(err)
          || (disabled ? `Failed to disable user ${target.username}` : `Failed to enable user ${target.username}`),
      );
    } finally {
      setStatusLoadingId(null);
      setDisableUserTarget(null);
    }
  };

  const handleDeleteUser = async () => {
    if (!deleteUserTarget) return;
    const userId = deleteUserTarget.id;
    try {
      await userService.delete(userId);
      setDeleteUserTarget(null);
      setExpandedUsers((prev) => { const n = new Set(prev); n.delete(userId); return n; });
      setApiKeysMap((prev) => { const n = { ...prev }; delete n[userId]; return n; });
      await fetchUsers();
    } catch (err) {
      setError(serverErrorMessage(err) || 'Failed to delete user');
      setDeleteUserTarget(null);
    }
  };

  const handleResetPassword = async () => {
    if (!resetPasswordTarget || resetPasswordValue.length < 8) {
      setResetPasswordError('Password must be at least 8 characters');
      return;
    }
    setResetPasswordLoading(true);
    setResetPasswordError(null);
    try {
      await userService.resetPassword(resetPasswordTarget.id, resetPasswordValue);
      setResetPasswordTarget(null);
      setResetPasswordValue('');
    } catch {
      setResetPasswordError('Failed to reset password');
    } finally {
      setResetPasswordLoading(false);
    }
  };

  const openEditRole = (target: User) => {
    setEditRoleTarget(target);
    setEditRoleValue(ROLE_OPTIONS.includes(target.role as UserRole) ? (target.role as UserRole) : 'user');
    setEditRoleError(null);
  };

  const handleChangeRole = async () => {
    if (!editRoleTarget) return;
    setEditRoleLoading(true);
    setEditRoleError(null);
    try {
      const result = await userService.changeRole(editRoleTarget.id, editRoleValue);
      setUsers((prev) => prev.map((u) => (u.id === editRoleTarget.id ? { ...u, role: result.new_role } : u)));
      setEditRoleTarget(null);
    } catch (err) {
      setEditRoleError(serverErrorMessage(err) || 'Failed to change role');
    } finally {
      setEditRoleLoading(false);
    }
  };

  const handleGenerateKey = async () => {
    if (!generateKeyUserId || !generateKeyForm.name.trim()) {
      setGenerateKeyError('Key name is required');
      return;
    }
    setGenerateKeyLoading(true);
    setGenerateKeyError(null);
    const targetUserId = generateKeyUserId;
    try {
      const result = await apiKeyService.create(targetUserId, generateKeyForm);
      setGenerateKeyUserId(null);
      setGenerateKeyForm(defaultKeyForm());
      setRawKeyData(result);
      await loadApiKeys(targetUserId);
    } catch {
      setGenerateKeyError('Failed to generate API key');
    } finally {
      setGenerateKeyLoading(false);
    }
  };

  const handleRevokeKey = async () => {
    if (!revokeKeyTarget) return;
    try {
      await apiKeyService.delete(revokeKeyTarget.userId, revokeKeyTarget.key.id);
      setRevokeKeyTarget(null);
      await loadApiKeys(revokeKeyTarget.userId);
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

  // Access guard (defence-in-depth — ProtectedRoute also blocks non-admins)
  if (currentUser?.role !== 'admin') {
    return (
      <Box sx={{ mt: 4 }}>
        <Alert severity="error">You do not have permission to access this page. Admin role required.</Alert>
      </Box>
    );
  }

  const activeFilters = Number(roleFilter !== 'all') + Number(statusFilter !== 'all');

  const filterGroups = (stacked = false) => {
    const groupProps = { orientation: stacked ? 'vertical' : 'horizontal', fullWidth: stacked } as const;
    return (
      <>
        <ButtonGroup aria-label="Role" {...groupProps}>
          {(['all', 'admin', 'devops', 'user'] as const).map((r) => (
            <Button
              key={r}
              aria-pressed={roleFilter === r}
              variant={roleFilter === r ? 'contained' : 'outlined'}
              onClick={() => { setRoleFilter(r); setPage(0); }}
            >
              {r === 'all' ? 'All' : ROLE_LABEL[r]}
            </Button>
          ))}
        </ButtonGroup>
        <ButtonGroup aria-label="Status" {...groupProps}>
          {(['active', 'disabled'] as const).map((st) => (
            <Button
              key={st}
              aria-pressed={statusFilter === st}
              variant={statusFilter === st ? 'contained' : 'outlined'}
              onClick={() => { setStatusFilter(statusFilter === st ? 'all' : st); setPage(0); }}
            >
              {st === 'active' ? 'Active' : 'Disabled'}
            </Button>
          ))}
        </ButtonGroup>
      </>
    );
  };

  return (
    <Box>
      <PageHeader
        title="Users"
        description="Local and SSO accounts. SSO users are created on first sign-in; their role follows the role claim of the identity provider."
        actions={(
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateUserOpen(true)}>
            New local user
          </Button>
        )}
      />

      <Box sx={{ display: 'flex', gap: 1.5, mb: 2, flexWrap: 'wrap', alignItems: 'center' }}>
        <TextField
          size="small"
          placeholder="Search username or name"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(0); }}
          slotProps={{
            htmlInput: { 'aria-label': 'Search username or name' },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon />
                </InputAdornment>
              ),
            },
          }}
          sx={{ flex: '1 1 280px' }}
        />
        {phone ? (
          <Button variant="outlined" aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}>
            {activeFilters ? `Filters (${activeFilters})` : 'Filters'}
          </Button>
        ) : filterGroups()}
      </Box>

      <Dialog open={filtersOpen} onClose={() => setFiltersOpen(false)} fullWidth aria-labelledby="user-filters-title">
        <DialogTitle id="user-filters-title">Filters</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>{filterGroups(true)}</DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={() => setFiltersOpen(false)}>Done</Button>
        </DialogActions>
      </Dialog>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading ? (
        <LoadingState label="Loading users..." />
      ) : (
        <>
        <TableScrollBox label="Users">
          <Table>
            <TableHead>
              <TableRow>
                <TableCell width={48}>
                  <Box component="span" sx={visuallyHidden}>API keys</Box>
                </TableCell>
                <TableCell>User</TableCell>
                <TableCell>Role</TableCell>
                <TableCell>Sign-in</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Created</TableCell>
                <TableCell align="right">
                  <Box component="span" sx={visuallyHidden}>Actions</Box>
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {visible.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} align="center">
                    <Typography color="text.secondary" sx={{ py: 2 }}>
                      {users.length === 0 ? 'No users found.' : 'No users match the filters.'}
                    </Typography>
                  </TableCell>
                </TableRow>
              ) : (
                visible.map((u) => (
                  <Fragment key={u.id}>
                    <TableRow hover>
                      <TableCell>
                        <IconButton
                          size="small"
                          onClick={() => handleToggleExpand(u.id)}
                          aria-label={expandedUsers.has(u.id) ? 'Collapse API keys' : 'Expand API keys'}
                        >
                          {expandedUsers.has(u.id) ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                        </IconButton>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" data-testid="user-username" sx={{ fontWeight: 600 }}>
                          {u.username}
                        </Typography>
                        {(u.display_name || u.service_account) && (
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                            {u.service_account
                              ? (u.display_name ? `${u.display_name}, service account` : 'Service account')
                              : u.display_name}
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>
                        {ROLE_LABEL[u.role] ?? u.role}
                        {!isLocalUser(u) && (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ display: 'block', mt: 0.5 }}
                          >
                            managed by SSO
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell>{authProviderLabel(u.auth_provider)}</TableCell>
                      <TableCell>
                        <Chip label={u.disabled ? 'Disabled' : 'Active'} size="small" {...toneChipProps(u.disabled ? 'neutral' : 'ok')} />
                      </TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>{new Date(u.created_at).toLocaleDateString()}</TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        {isLocalUser(u) && (
                          <Tooltip title={u.id === currentUser.id ? 'Cannot change your own role' : 'Edit role'}>
                            <span>
                              <IconButton
                                size="small"
                                disabled={u.id === currentUser.id}
                                onClick={() => openEditRole(u)}
                                aria-label={`Edit role of ${u.username}`}
                              >
                                <ManageAccountsIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        )}
                        {isLocalUser(u) && (
                          <Tooltip title="Reset password">
                            <IconButton
                              size="small"
                              onClick={() => {
                                setResetPasswordTarget(u);
                                setResetPasswordValue('');
                                setResetPasswordError(null);
                              }}
                              aria-label={`Reset password for ${u.username}`}
                            >
                              <LockResetIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        )}
                        <Tooltip
                          title={u.id === currentUser.id
                            ? 'Cannot change your own account status'
                            : u.disabled ? 'Enable user' : 'Disable user'}
                        >
                          <span>
                            <IconButton
                              size="small"
                              disabled={u.id === currentUser.id || statusLoadingId === u.id}
                              onClick={() => (u.disabled ? setUserDisabled(u, false) : setDisableUserTarget(u))}
                              aria-label={`${u.disabled ? 'Enable' : 'Disable'} user ${u.username}`}
                            >
                              {u.disabled ? <HowToRegIcon fontSize="small" /> : <PersonOffIcon fontSize="small" />}
                            </IconButton>
                          </span>
                        </Tooltip>
                        <Tooltip title={u.id === currentUser.id ? 'Cannot delete your own account' : 'Delete user'}>
                          <span>
                            <IconButton
                              size="small"
                              color="error"
                              disabled={u.id === currentUser.id}
                              onClick={() => setDeleteUserTarget(u)}
                              aria-label={`Delete user ${u.username}`}
                            >
                              <DeleteIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        sx={{ py: 0, borderBottom: expandedUsers.has(u.id) ? undefined : 'none' }}
                      >
                        <Collapse in={expandedUsers.has(u.id)} timeout="auto" unmountOnExit>
                          <Box sx={{ px: 4, py: 2 }}>
                            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                              <Typography variant="subtitle2" component="h2">API Keys</Typography>
                              <Button
                                size="small"
                                variant="outlined"
                                startIcon={<KeyIcon />}
                                onClick={() => {
                                  setGenerateKeyUserId(u.id);
                                  setGenerateKeyForm(defaultKeyForm());
                                  setGenerateKeyError(null);
                                }}
                              >
                                Generate API Key
                              </Button>
                            </Box>

                            {apiKeysLoadingMap[u.id] && (
                              <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
                                <CircularProgress size={24} />
                              </Box>
                            )}
                            {apiKeysErrorMap[u.id] && (
                              <Alert severity="error" sx={{ mb: 1 }}>{apiKeysErrorMap[u.id]}</Alert>
                            )}
                            {!apiKeysLoadingMap[u.id] && apiKeysMap[u.id] && (
                              apiKeysMap[u.id].length === 0 ? (
                                <Typography variant="body2" color="text.secondary">
                                  No API keys.
                                </Typography>
                              ) : (
                                <Table size="small">
                                  <TableHead>
                                    <TableRow>
                                      <TableCell>Name</TableCell>
                                      <TableCell>Prefix</TableCell>
                                      <TableCell>Created</TableCell>
                                      <TableCell>Last Used</TableCell>
                                      <TableCell>Expires</TableCell>
                                      <TableCell>Actions</TableCell>
                                    </TableRow>
                                  </TableHead>
                                  <TableBody>
                                    {apiKeysMap[u.id].map((key) => (
                                      <TableRow key={key.id}>
                                        <TableCell>{key.name}</TableCell>
                                        <TableCell>
                                          <Typography sx={{ fontFamily: 'monospace', fontSize: 12 }}>
                                            {key.prefix}...
                                          </Typography>
                                        </TableCell>
                                        <TableCell>{new Date(key.created_at).toLocaleDateString()}</TableCell>
                                        <TableCell>
                                          {key.last_used_at
                                            ? new Date(key.last_used_at).toLocaleDateString()
                                            : '—'}
                                        </TableCell>
                                        <TableCell>
                                          {key.expires_at
                                            ? new Date(key.expires_at).toLocaleDateString()
                                            : 'Never'}
                                        </TableCell>
                                        <TableCell>
                                          <IconButton
                                            size="small"
                                            color="error"
                                            onClick={() => setRevokeKeyTarget({ userId: u.id, key })}
                                            aria-label={`Revoke key ${key.name}`}
                                          >
                                            <DeleteIcon fontSize="small" />
                                          </IconButton>
                                        </TableCell>
                                      </TableRow>
                                    ))}
                                  </TableBody>
                                </Table>
                              )
                            )}
                          </Box>
                        </Collapse>
                      </TableCell>
                    </TableRow>
                  </Fragment>
                ))
              )}
            </TableBody>
          </Table>
        </TableScrollBox>
        {filtered.length > 0 && (
          <TablePagination
            component="div"
            count={filtered.length}
            page={safePage}
            onPageChange={(_e, newPage) => setPage(newPage)}
            rowsPerPage={PAGE_SIZE}
            rowsPerPageOptions={[]}
            labelDisplayedRows={({ from, to, count }) => `${from} to ${to} of ${count}`}
            ActionsComponent={PagerActions}
            // The toolbar wraps, so the root needs no scroll that clips the focus ring of Next.
            sx={{ overflow: 'visible', '& .MuiTablePagination-toolbar': { flexWrap: 'wrap' } }}
          />
        )}
        </>
      )}

      {/* ── Create User Dialog ─────────────────────────────────────── */}
      <Dialog open={createUserOpen} onClose={() => setCreateUserOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>New local user</DialogTitle>
        <DialogContent>
          {createUserError && <Alert severity="error" sx={{ mb: 2, mt: 1 }}>{createUserError}</Alert>}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
            <TextField
              label="Username"
              value={createUserForm.username}
              onChange={(e) => setCreateUserForm((prev) => ({ ...prev, username: e.target.value }))}
              required
              fullWidth
              size="small"
              autoFocus
            />
            <TextField
              label="Password"
              type="password"
              value={createUserForm.password}
              onChange={(e) => setCreateUserForm((prev) => ({ ...prev, password: e.target.value }))}
              required
              fullWidth
              size="small"
            />
            <TextField
              label="Display Name"
              value={createUserForm.display_name}
              onChange={(e) => setCreateUserForm((prev) => ({ ...prev, display_name: e.target.value }))}
              fullWidth
              size="small"
            />
            <TextField
              label="Role"
              value={createUserForm.role}
              onChange={(e) => setCreateUserForm((prev) => ({ ...prev, role: e.target.value }))}
              select
              fullWidth
              size="small"
            >
              <MenuItem value="user">user</MenuItem>
              <MenuItem value="devops">devops</MenuItem>
              <MenuItem value="admin">admin</MenuItem>
            </TextField>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateUserOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleCreateUser} disabled={createUserLoading}>
            {createUserLoading ? <CircularProgress size={20} /> : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Disable User Confirm ───────────────────────────────────── */}
      <Dialog open={Boolean(disableUserTarget)} onClose={() => !statusLoadingId && setDisableUserTarget(null)}>
        <DialogTitle>Disable User</DialogTitle>
        <DialogContent>
          <Typography>
            Disable user <strong>{disableUserTarget?.username}</strong>?
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            The user is signed out and cannot sign in. API keys of the user stop working.
            Enable the user to give access again. The user keeps all instances and data.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDisableUserTarget(null)} disabled={Boolean(statusLoadingId)}>Cancel</Button>
          <Button
            variant="contained"
            color="warning"
            onClick={() => disableUserTarget && setUserDisabled(disableUserTarget, true)}
            disabled={Boolean(statusLoadingId)}
          >
            Disable
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Delete User Confirm ────────────────────────────────────── */}
      <Dialog open={Boolean(deleteUserTarget)} onClose={() => setDeleteUserTarget(null)}>
        <DialogTitle>Delete User</DialogTitle>
        <DialogContent>
          <Typography>
            Are you sure you want to delete user <strong>{deleteUserTarget?.username}</strong>?
            This action cannot be undone.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteUserTarget(null)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={handleDeleteUser}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Generate API Key Dialog ────────────────────────────────── */}
      <Dialog
        open={Boolean(generateKeyUserId)}
        onClose={() => setGenerateKeyUserId(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Generate API Key</DialogTitle>
        <DialogContent>
          {generateKeyError && <Alert severity="error" sx={{ mb: 2, mt: 1 }}>{generateKeyError}</Alert>}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
            <TextField
              label="Key Name"
              value={generateKeyForm.name}
              onChange={(e) => setGenerateKeyForm((prev) => ({ ...prev, name: e.target.value }))}
              required
              fullWidth
              size="small"
              autoFocus
            />
            <TextField
              label="Expires In (days)"
              type="number"
              value={generateKeyForm.expires_in_days ?? 90}
              onChange={(e) => {
                const parsed = Math.floor(Number(e.target.value));
                const days = Number.isFinite(parsed) && parsed >= 1 ? parsed : 90;
                setGenerateKeyForm((prev) => ({ ...prev, expires_in_days: days, expires_at: undefined }));
              }}
              required
              fullWidth
              size="small"
              helperText="Default: 90 days"
              slotProps={{ htmlInput: { min: 1 } }}
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setGenerateKeyUserId(null)}>Cancel</Button>
          <Button variant="contained" onClick={handleGenerateKey} disabled={generateKeyLoading}>
            {generateKeyLoading ? <CircularProgress size={20} /> : 'Generate'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Raw Key Modal ──────────────────────────────────────────── */}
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

      {/* ── Reset Password Dialog ────────────────────────────────── */}
      <Dialog
        open={Boolean(resetPasswordTarget)}
        onClose={() => setResetPasswordTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Reset Password</DialogTitle>
        <DialogContent>
          {resetPasswordError && <Alert severity="error" sx={{ mb: 2, mt: 1 }}>{resetPasswordError}</Alert>}
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2, mt: 1 }}>
            Set a new password for <strong>{resetPasswordTarget?.username}</strong>.
            Existing sessions will be revoked.
          </Typography>
          <TextField
            label="New Password"
            type="password"
            value={resetPasswordValue}
            onChange={(e) => setResetPasswordValue(e.target.value)}
            required
            fullWidth
            size="small"
            helperText="Minimum 8 characters"
            error={resetPasswordValue.length > 0 && resetPasswordValue.length < 8}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setResetPasswordTarget(null)}>Cancel</Button>
          <Button
            variant="contained"
            color="warning"
            onClick={handleResetPassword}
            disabled={resetPasswordLoading || resetPasswordValue.length < 8}
          >
            {resetPasswordLoading ? <CircularProgress size={20} /> : 'Reset Password'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Edit Role Dialog ───────────────────────────────────────── */}
      <Dialog
        open={Boolean(editRoleTarget)}
        onClose={() => !editRoleLoading && setEditRoleTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Edit Role</DialogTitle>
        <DialogContent>
          {editRoleError && <Alert severity="error" sx={{ mb: 2, mt: 1 }}>{editRoleError}</Alert>}
          <Typography variant="body2" sx={{ mb: 2, mt: 1 }}>
            Change the role of <strong>{editRoleTarget?.username}</strong>.
          </Typography>
          <TextField
            label="Role"
            value={editRoleValue}
            onChange={(e) => setEditRoleValue(e.target.value as UserRole)}
            select
            fullWidth
            size="small"
          >
            {ROLE_OPTIONS.map((role) => (
              <MenuItem key={role} value={role}>{role}</MenuItem>
            ))}
          </TextField>
          {editRoleTarget && editRoleValue !== editRoleTarget.role && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              The role changes from <strong>{editRoleTarget.role}</strong> to <strong>{editRoleValue}</strong>.
              The user is signed out and must sign in again. API keys of the user keep working and get the new role.
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditRoleTarget(null)} disabled={editRoleLoading}>Cancel</Button>
          <Button
            variant="contained"
            color="warning"
            onClick={handleChangeRole}
            disabled={editRoleLoading || !editRoleTarget || editRoleValue === editRoleTarget.role}
          >
            {editRoleLoading ? <CircularProgress size={20} /> : 'Change Role'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ── Revoke API Key Confirm ─────────────────────────────────── */}
      <Dialog open={Boolean(revokeKeyTarget)} onClose={() => setRevokeKeyTarget(null)}>
        <DialogTitle>Revoke API Key</DialogTitle>
        <DialogContent>
          <Typography>
            Revoke key <strong>{revokeKeyTarget?.key.name}</strong>? It will stop working immediately.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRevokeKeyTarget(null)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={handleRevokeKey}>
            Revoke
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default AdminUsers;
