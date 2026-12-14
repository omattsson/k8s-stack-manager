import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  List,
  ListItem,
  ListItemText,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import PersonRemoveIcon from '@mui/icons-material/PersonRemove';
import { teamService, userService } from '../../../api/client';
import type { Team, TeamMember, User } from '../../../types';
import LoadingState from '../../../components/LoadingState';
import { useNotification } from '../../../context/NotificationContext';
import { describeApiError } from '../../../utils/apiError';

interface MembersDialogProps {
  open: boolean;
  team: Team | null;
  onClose: () => void;
}

const MembersDialog = ({ open, team, onClose }: MembersDialogProps) => {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<User | null>(null);
  const [busy, setBusy] = useState(false);
  const { showSuccess } = useNotification();
  const teamId = team?.id;

  const loadMembers = useCallback(async () => {
    if (!teamId) return;
    setMembers(await teamService.listMembers(teamId));
  }, [teamId]);

  useEffect(() => {
    if (!open || !teamId) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setError(null);
    setSelected(null);
    Promise.all([teamService.listMembers(teamId), userService.list()])
      .then(([m, u]) => {
        if (cancelled) return;
        setMembers(m);
        setUsers(u);
      })
      .catch(async (err) => {
        const msg = await describeApiError(err, 'Failed to load the members');
        if (!cancelled) setLoadError(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, teamId]);

  const run = async (action: () => Promise<void>, success: string, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      showSuccess(success);
    } catch (err) {
      setError(await describeApiError(err, fallback));
      setBusy(false);
      return;
    }
    try {
      await loadMembers();
    } catch (err) {
      setError(await describeApiError(err, 'Failed to load the members'));
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = () => {
    if (!teamId || !selected) return;
    const userId = selected.id;
    return run(
      async () => {
        await teamService.addMember(teamId, userId);
        setSelected(null);
      },
      'Member added',
      'Failed to add the member',
    );
  };

  const handleRemove = (member: TeamMember) => {
    if (!teamId) return;
    return run(() => teamService.removeMember(teamId, member.user_id), 'Member removed', 'Failed to remove the member');
  };

  const memberIds = new Set(members.map((m) => m.user_id));
  const candidates = users.filter((u) => !memberIds.has(u.id));

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} maxWidth="sm" fullWidth aria-labelledby="team-members-title">
      <DialogTitle id="team-members-title">Members of {team?.name}</DialogTitle>
      <DialogContent>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}
        {loadError && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {loadError}
          </Alert>
        )}
        {loading ? (
          <LoadingState label="Loading members..." />
        ) : (
          !loadError && (
            <>
              {members.length === 0 ? (
                <Typography color="text.secondary" sx={{ my: 2 }}>
                  No members yet
                </Typography>
              ) : (
                <List dense>
                  {members.map((m) => (
                    <ListItem
                      key={m.user_id}
                      secondaryAction={
                        <Tooltip title="Remove">
                          <span>
                            <IconButton
                              edge="end"
                              size="small"
                              onClick={() => handleRemove(m)}
                              disabled={busy}
                              aria-label={`Remove ${m.username}`}
                            >
                              <PersonRemoveIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      }
                    >
                      <ListItemText primary={m.display_name || m.username} secondary={m.username} />
                      {m.managed_by_idp && <Chip label="SSO group" size="small" sx={{ mr: 2 }} />}
                    </ListItem>
                  ))}
                </List>
              )}
              <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mt: 2 }}>
                <Autocomplete
                  options={candidates}
                  value={selected}
                  onChange={(_, value) => setSelected(value)}
                  getOptionLabel={(u) => `${u.display_name || u.username} (${u.username})`}
                  isOptionEqualToValue={(a, b) => a.id === b.id}
                  sx={{ flex: 1 }}
                  renderInput={(params) => <TextField {...params} label="User" size="small" />}
                />
                <Button variant="contained" onClick={handleAdd} disabled={busy || !selected}>
                  Add
                </Button>
              </Box>
            </>
          )
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default MembersDialog;
