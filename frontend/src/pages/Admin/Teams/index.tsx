import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import PeopleIcon from '@mui/icons-material/People';
import { teamService } from '../../../api/client';
import type { Team } from '../../../types';
import LoadingState from '../../../components/LoadingState';
import EmptyState from '../../../components/EmptyState';
import ConfirmDialog from '../../../components/ConfirmDialog';
import MembersDialog from './MembersDialog';
import { useNotification } from '../../../context/NotificationContext';
import { describeApiError } from '../../../utils/apiError';

interface FormState {
  name: string;
  description: string;
  oidcGroup: string;
}

const emptyForm: FormState = { name: '', description: '', oidcGroup: '' };

// Limits of models.Team.Validate.
const NAME_MAX = 100;
const DESCRIPTION_MAX = 500;
const GROUP_MAX = 255;

const Teams = () => {
  const [teams, setTeams] = useState<Team[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Team | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The target outlives the open flag, so the confirm text keeps the name while it fades out.
  const [deleteTarget, setDeleteTarget] = useState<Team | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [membersTeam, setMembersTeam] = useState<Team | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const { showSuccess, showError } = useNotification();

  // Only the latest list request may set the state.
  const fetchSeq = useRef(0);
  const fetchTeams = useCallback(async () => {
    const seq = ++fetchSeq.current;
    try {
      const list = await teamService.list();
      if (seq !== fetchSeq.current) return;
      setTeams(list);
      setError(null);
    } catch (err) {
      const msg = await describeApiError(err, 'Failed to load teams');
      if (seq === fetchSeq.current) setError(msg);
    } finally {
      if (seq === fetchSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTeams();
  }, [fetchTeams]);

  const openDialog = (team: Team | null) => {
    setEditing(team);
    setForm(team ? { name: team.name, description: team.description, oidcGroup: team.oidc_group ?? '' } : emptyForm);
    setFormError(null);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    const name = form.name.trim();
    const description = form.description.trim();
    const oidcGroup = form.oidcGroup.trim();
    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        // A blank group removes the mapping.
        await teamService.update(editing.id, { name, description, oidc_group: oidcGroup });
        showSuccess('Team updated');
      } else {
        await teamService.create({ name, description, ...(oidcGroup && { oidc_group: oidcGroup }) });
        showSuccess('Team created');
      }
      setDialogOpen(false);
      await fetchTeams();
    } catch (err) {
      setFormError(await describeApiError(err, 'Failed to save the team'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleteOpen(false);
    try {
      await teamService.delete(deleteTarget.id);
      showSuccess('Team deleted');
    } catch (err) {
      showError(await describeApiError(err, 'Failed to delete the team'));
    }
    await fetchTeams();
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 2, mb: 3 }}>
        <Typography variant="h4" component="h1">
          Teams
        </Typography>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => openDialog(null)}>
          New team
        </Button>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading && <LoadingState label="Loading teams..." />}

      {!loading && !error && teams.length === 0 && (
        <EmptyState
          icon={<GroupsOutlinedIcon />}
          title="No teams yet"
          description="A team groups users and their stacks. It gives no extra rights."
        />
      )}

      {!loading && !error && teams.length > 0 && (
        <TableContainer component={Paper}>
          <Table>
            <TableHead>
              <TableRow>
                <TableCell>Name</TableCell>
                <TableCell>Description</TableCell>
                <TableCell>OIDC group</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {teams.map((team) => (
                <TableRow key={team.id}>
                  <TableCell>{team.name}</TableCell>
                  <TableCell>{team.description}</TableCell>
                  <TableCell>{team.oidc_group}</TableCell>
                  <TableCell align="right">
                    <Tooltip title="Members">
                      <IconButton
                        size="small"
                        onClick={() => {
                          setMembersTeam(team);
                          setMembersOpen(true);
                        }}
                        aria-label={`Manage members of ${team.name}`}
                      >
                        <PeopleIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title="Edit">
                      <IconButton size="small" onClick={() => openDialog(team)} aria-label={`Edit ${team.name}`}>
                        <EditIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title="Delete">
                      <IconButton size="small" onClick={() => {
                          setDeleteTarget(team);
                          setDeleteOpen(true);
                        }} aria-label={`Delete ${team.name}`}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      <Dialog open={dialogOpen} onClose={() => !saving && setDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{editing ? 'Edit team' : 'New team'}</DialogTitle>
        <DialogContent>
          {formError && <Alert severity="error" sx={{ mb: 2 }}>{formError}</Alert>}
          <TextField
            label="Name"
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            fullWidth
            margin="normal"
            required
            slotProps={{ htmlInput: { maxLength: NAME_MAX } }}
          />
          <TextField
            label="Description"
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            fullWidth
            margin="normal"
            multiline
            minRows={2}
            slotProps={{ htmlInput: { maxLength: DESCRIPTION_MAX } }}
          />
          <TextField
            label="OIDC group"
            value={form.oidcGroup}
            onChange={(e) => setForm((f) => ({ ...f, oidcGroup: e.target.value }))}
            fullWidth
            margin="normal"
            helperText="Members of this identity-provider group join or leave the team at SSO login, when group sync is on."
            slotProps={{ htmlInput: { maxLength: GROUP_MAX } }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} variant="contained" disabled={saving || !form.name.trim()}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

      <MembersDialog key={membersTeam?.id} open={membersOpen} team={membersTeam} onClose={() => setMembersOpen(false)} />

      <ConfirmDialog
        open={deleteOpen}
        title="Delete team"
        message={`Delete the team "${deleteTarget?.name ?? ''}"? Its members are removed, and its stacks, definitions and templates lose the team. The stacks themselves stay.`}
        confirmText="Delete"
        onConfirm={handleDelete}
        onCancel={() => setDeleteOpen(false)}
      />
    </Box>
  );
};

export default Teams;
