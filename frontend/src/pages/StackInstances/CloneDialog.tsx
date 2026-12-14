import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
} from '@mui/material';
import { instanceService, teamService } from '../../api/client';
import TtlSelector from '../../components/TtlSelector';
import TeamSelect from '../../components/TeamSelect';
import type { StackInstance, Team } from '../../types';
import { defaultTeamId } from '../../utils/teamDefault';
import { useBranding } from '../../context/BrandingContext';
import { hasFixedStopTime, stopTimeBounds, stopTimeError } from '../../utils/stopTime';
import { describeApiError, describeNameConflict } from '../../utils/apiError';
import {
  INSTANCE_NAME_MAX_LENGTH,
  INSTANCE_NAME_RULE,
  suggestCloneName,
  validateInstanceName,
} from '../../utils/instanceName';

interface CloneDialogProps {
  open: boolean;
  /** The instance to copy. */
  source: StackInstance;
  onClose: () => void;
  /** Called with the new instance after a successful clone. */
  onCloned: (cloned: StackInstance) => void;
}

/**
 * Asks for the name, branch, team and TTL of a copy of an instance, then clones it.
 * The name is checked live with the instance name rule (RFC 1123 label).
 */
const CloneDialog = ({ open, source, onClose, onCloned }: CloneDialogProps) => {
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  const [ttlMinutes, setTtlMinutes] = useState(0);
  // A fixed stop time (expires_at) instead of a TTL. It starts with a future
  // fixed stop time of the source.
  const { maxTtlDays } = useBranding();
  const [stopTime, setStopTime] = useState<string | null | undefined>(undefined);
  // The future stop time of the source is valid as it is (also less than
  // 15 minutes away); a changed time must be in the picker range.
  const sourceStopTime = hasFixedStopTime(source) && new Date(source.expires_at as string).getTime() > Date.now()
    ? source.expires_at
    : undefined;
  const stopTimeInvalid = stopTime !== undefined && stopTime !== sourceStopTime
    && stopTimeError(stopTime, stopTimeBounds(maxTtlDays)) !== null;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // null: the team list is not loaded or failed. The field is then hidden and
  // the request leaves out team_id, so the server applies the team of the
  // source (#120).
  const [teams, setTeams] = useState<Team[] | null>(null);
  // null: the user has not picked a team. The field shows the team of the source.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName(suggestCloneName(source.name));
      setBranch(source.branch);
      setTtlMinutes(source.ttl_minutes ?? 0);
      setStopTime(sourceStopTime);
      setError(null);
      setSubmitting(false);
    }
    // Fields only: the page makes a new instance object on every status update.
  }, [open, source.id, source.name, source.branch, source.ttl_minutes, sourceStopTime]);

  useEffect(() => {
    if (!open) return;
    setTeamChoice(null);
    // A kept-mounted dialog must not use the list of the last open: its
    // default could differ from the server default.
    setTeams(null);
    let stale = false;
    teamService.list().catch(() => null).then((list) => {
      if (!stale) setTeams(list);
    });
    return () => {
      stale = true;
    };
  }, [open]);

  const showTeam = teams !== null && teams.length > 0;
  // A clone has no creator rule: the empty list of own teams turns it off, as in the backend.
  const teamValue = teamChoice ?? (showTeam ? defaultTeamId(source.team_id, teams, []) : '');

  const nameError = validateInstanceName(name);
  // When the user keeps the suggested name, the server picks a free `<name>-copy[-N]`.
  const nameEdited = name !== suggestCloneName(source.name);

  const handleSubmit = async () => {
    if (nameError) return;
    setSubmitting(true);
    setError(null);
    try {
      const cloned = await instanceService.clone(source.id, {
        ...(nameEdited ? { name } : {}),
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(showTeam ? { team_id: teamValue } : {}),
        ...(stopTime ? { expires_at: stopTime } : { ttl_minutes: ttlMinutes }),
      });
      onCloned(cloned);
    } catch (err) {
      setError(describeNameConflict(err) ?? (await describeApiError(err, 'Failed to clone instance')));
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={submitting ? undefined : onClose}
      maxWidth="sm"
      fullWidth
      aria-labelledby="clone-dialog-title"
    >
      <DialogTitle id="clone-dialog-title">Clone Instance</DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <Alert severity="info">
            The copy gets the value overrides, branch overrides and quota override of &quot;{source.name}&quot;.
          </Alert>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            fullWidth
            error={nameError !== null}
            helperText={nameError ?? `${INSTANCE_NAME_RULE} ${name.length}/${INSTANCE_NAME_MAX_LENGTH}`}
          />
          <TextField
            label="Branch"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            fullWidth
            helperText="Leave empty to use the branch of the source"
          />
          {showTeam && <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} />}
          <TtlSelector
            value={ttlMinutes}
            onChange={setTtlMinutes}
            stopTime={stopTime}
            onStopTimeChange={setStopTime}
            acceptStopTime={sourceStopTime}
            disabled={submitting}
          />
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={submitting}>Cancel</Button>
        <Button
          variant="contained"
          onClick={handleSubmit}
          disabled={submitting || nameError !== null || stopTimeInvalid}
          startIcon={submitting ? <CircularProgress size={18} /> : undefined}
        >
          {submitting ? 'Cloning...' : 'Create Clone'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default CloneDialog;
