import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import RocketLaunchIcon from '@mui/icons-material/RocketLaunch';
import { templateService, clusterService, teamService } from '../../api/client';
import TtlSelector from '../TtlSelector';
import TeamSelect from '../TeamSelect';
import { useBranding } from '../../context/BrandingContext';
import { stopTimeBounds, stopTimeError } from '../../utils/stopTime';
import type { Cluster, StackTemplate, Team } from '../../types';
import { trackRecentTemplate } from '../../utils/recentTemplates';
import { isNoPublishedVersionError, NO_PUBLISHED_VERSION_MESSAGE } from '../../utils/templateVersion';
import { INSTANCE_NAME_RULE, validateInstanceName } from '../../utils/instanceName';
import { describeNameConflict } from '../../utils/apiError';
import { defaultTeamId } from '../../utils/teamDefault';

interface QuickDeployDialogProps {
  open: boolean;
  onClose: () => void;
  template: StackTemplate | null;
}

const QuickDeployDialog = ({ open, onClose, template }: QuickDeployDialogProps) => {
  const navigate = useNavigate();
  const [instanceName, setInstanceName] = useState('');
  const [description, setDescription] = useState('');
  const [branch, setBranch] = useState('');
  // null: the user has not changed the TTL field. The field shows the server
  // default and the request leaves out ttl_minutes, so the server applies its
  // own default (DEFAULT_INSTANCE_TTL_MINUTES).
  const { defaultTtlMinutes, maxTtlDays } = useBranding();
  const [ttlChoice, setTtlChoice] = useState<number | null>(null);
  const ttlMinutes = ttlChoice ?? defaultTtlMinutes;
  // "Custom stop time": a fixed stop time (expires_at) instead of a TTL.
  const [stopTime, setStopTime] = useState<string | null | undefined>(undefined);
  const stopTimeInvalid = stopTime !== undefined && stopTimeError(stopTime, stopTimeBounds(maxTtlDays)) !== null;
  const [clusterId, setClusterId] = useState('');
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // null: a team list is not loaded or failed. The field is then hidden and the
  // request leaves out team_id, so the server applies its own default (#120).
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [myTeams, setMyTeams] = useState<Team[] | null>(null);
  // null: the user has not picked a team. The field follows the template.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    // A kept-mounted dialog must not use the lists of the last open: their
    // default could differ from the server default.
    setTeams(null);
    setMyTeams(null);
    let stale = false;
    Promise.all([teamService.list().catch(() => null), teamService.listMine().catch(() => null)]).then(
      ([all, mine]) => {
        if (stale) return;
        setTeams(all);
        setMyTeams(mine);
      },
    );
    return () => {
      stale = true;
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      setInstanceName('');
      setDescription('');
      setBranch(template?.default_branch || 'master');
      setTtlChoice(null);
      setStopTime(undefined);
      setTeamChoice(null);
      setClusterId('');
      setError(null);
      setNameError(null);
      setDeploying(false);

      clusterService.list().then((data) => {
        setClusters(data || []);
        if (data?.length === 1) {
          setClusterId(data[0].id);
        }
      }).catch(() => {
        setClusters([]);
      });
    }
  }, [open, template]);

  const showTeam = teams !== null && myTeams !== null && teams.length > 0;
  const teamValue = teamChoice ?? (showTeam ? defaultTeamId(template?.team_id, teams, myTeams) : '');

  const handleDeploy = async () => {
    if (!template) return;
    const invalid = validateInstanceName(instanceName.trim());
    if (invalid) {
      setNameError(invalid);
      return;
    }
    setNameError(null);
    setError(null);
    setDeploying(true);

    try {
      const result = await templateService.quickDeploy(template.id, {
        instance_name: instanceName.trim(),
        instance_description: description.trim() || undefined,
        branch: branch.trim() || undefined,
        cluster_id: clusterId || undefined,
        ...(showTeam ? { team_id: teamValue } : {}),
        ...(stopTime ? { expires_at: stopTime } : ttlChoice !== null ? { ttl_minutes: ttlChoice } : {}),
      });
      // Track in recently used templates
      trackRecentTemplate({ id: template.id, name: template.name });
      onClose();
      navigate(`/stack-instances/${result.instance.id}`);
    } catch (err: unknown) {
      const message = isNoPublishedVersionError(err)
        ? NO_PUBLISHED_VERSION_MESSAGE
        : describeNameConflict(err) ||
          (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
          'Failed to deploy. Please try again.';
      setError(message);
    } finally {
      setDeploying(false);
    }
  };

  const deployButtonLabel = deploying ? 'Deploying...' : (error ? 'Retry' : 'Deploy');

  return (
    <Dialog open={open} onClose={deploying ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <RocketLaunchIcon color="primary" />
          <Typography variant="h6" component="span">
            Quick Deploy: {template?.name}
          </Typography>
        </Box>
      </DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label="Instance Name"
            value={instanceName}
            onChange={(e) => {
              const value = e.target.value;
              setInstanceName(value);
              // Validate live once the user types; an empty field is reported on submit.
              setNameError(value.trim() ? validateInstanceName(value.trim()) : null);
            }}
            required
            error={!!nameError}
            helperText={nameError ?? INSTANCE_NAME_RULE}
            size="small"
            autoFocus
          />
          <TextField
            label="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            size="small"
            multiline
            rows={2}
          />
          <TextField
            label="Branch"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            size="small"
            helperText="Git branch to deploy"
          />
          {showTeam && <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} size="small" />}
          <TtlSelector
            value={ttlMinutes}
            onChange={setTtlChoice}
            stopTime={stopTime}
            onStopTimeChange={setStopTime}
            disabled={deploying}
          />
          {clusters.length > 1 && (
            <TextField
              select
              label="Cluster"
              value={clusterId}
              onChange={(e) => setClusterId(e.target.value)}
              size="small"
            >
              <MenuItem value="">Auto (default cluster)</MenuItem>
              {clusters.map((c) => (
                <MenuItem key={c.id} value={c.id}>
                  {c.name}{c.is_default ? ' (default)' : ''}
                </MenuItem>
              ))}
            </TextField>
          )}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} disabled={deploying}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={handleDeploy}
          disabled={deploying || stopTimeInvalid}
          startIcon={deploying ? <CircularProgress size={18} /> : <RocketLaunchIcon />}
        >
          {deployButtonLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default QuickDeployDialog;
