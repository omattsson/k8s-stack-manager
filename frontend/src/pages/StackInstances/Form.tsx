import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Box,
  Typography,
  TextField,
  Button,
  Paper,
  MenuItem,
  Alert,
  Chip,
} from '@mui/material';
import axios from 'axios';
import { instanceService, definitionService, clusterService, teamService } from '../../api/client';
import type { StackDefinition, Cluster, Team } from '../../types';
import TtlSelector from '../../components/TtlSelector';
import { useBranding } from '../../context/BrandingContext';
import { stopTimeBounds, stopTimeError } from '../../utils/stopTime';
import LoadingState from '../../components/LoadingState';
import { INSTANCE_NAME_MAX_LENGTH, INSTANCE_NAME_RULE, validateInstanceName } from '../../utils/instanceName';
import { describeApiError } from '../../utils/apiError';
import { defaultTeamId } from '../../utils/teamDefault';

interface ConflictResponse {
  error: string;
  message: string;
  suggestions: string[];
}

const Form = () => {
  const navigate = useNavigate();
  // ?definition=<id> (the deploy button of the Definitions list) preselects
  // that definition when it is in the list.
  const [searchParams] = useSearchParams();
  const requestedDefId = searchParams.get('definition');

  const [definitions, setDefinitions] = useState<StackDefinition[]>([]);
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [selectedDefId, setSelectedDefId] = useState('');
  const [selectedClusterId, setSelectedClusterId] = useState('');
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('master');
  const [loading, setLoading] = useState(true);
  // null: the user has not changed the TTL field. The field shows the server
  // default and the request leaves out ttl_minutes, so the server applies its
  // own default (DEFAULT_INSTANCE_TTL_MINUTES).
  const { defaultTtlMinutes, maxTtlDays } = useBranding();
  const [ttlChoice, setTtlChoice] = useState<number | null>(null);
  const ttlMinutes = ttlChoice ?? defaultTtlMinutes;
  // null: a team list failed to load. The field is then hidden and the request
  // leaves out team_id, so the server applies its own default (#120).
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [myTeams, setMyTeams] = useState<Team[] | null>(null);
  // null: the user has not picked a team. The field follows the definition.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);
  // "Custom stop time": a fixed stop time (expires_at) instead of a TTL.
  const [stopTime, setStopTime] = useState<string | null | undefined>(undefined);
  const stopTimeInvalid = stopTime !== undefined && stopTimeError(stopTime, stopTimeBounds(maxTtlDays)) !== null;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);

  useEffect(() => {
    // Ignore a stale response: React StrictMode (development) runs this
    // effect twice, and the route can change before a request returns. A
    // late response would replace the definition the user picked (#596).
    let stale = false;
    const fetchData = async () => {
      try {
        const [defs, cls, allTeams, mine] = await Promise.all([
          definitionService.listAll(),
          clusterService.list(),
          teamService.list().catch(() => null),
          teamService.listMine().catch(() => null),
        ]);
        if (stale) return;
        setTeams(allTeams);
        setMyTeams(mine);
        const list = defs || [];
        setDefinitions(list);
        setClusters(cls || []);
        if (requestedDefId && list.some((d) => d.id === requestedDefId)) {
          setSelectedDefId(requestedDefId);
        }
      } catch {
        if (!stale) setError('Failed to load form data');
      } finally {
        if (!stale) setLoading(false);
      }
    };
    fetchData();
    return () => {
      stale = true;
    };
  }, [requestedDefId]);

  useEffect(() => {
    const def = definitions.find((d) => d.id === selectedDefId);
    if (def) {
      setBranch(def.default_branch || 'master');
    }
  }, [selectedDefId, definitions]);

  const selectedDef = definitions.find((d) => d.id === selectedDefId);
  const showTeam = teams !== null && myTeams !== null && teams.length > 0;
  const teamValue = teamChoice ?? (showTeam ? defaultTeamId(selectedDef?.team_id, teams, myTeams) : '');

  // Show the rule violation only after the user has typed something.
  const nameError = name ? validateInstanceName(name) : null;

  const handleCreate = async () => {
    setError(null);
    setSuggestions([]);
    setSaving(true);
    try {
      const instance = await instanceService.create({
        stack_definition_id: selectedDefId,
        name,
        branch,
        ...(showTeam ? { team_id: teamValue } : {}),
        ...(selectedClusterId ? { cluster_id: selectedClusterId } : {}),
        ...(stopTime ? { expires_at: stopTime } : ttlChoice !== null ? { ttl_minutes: ttlChoice } : {}),
      });
      navigate(`/stack-instances/${instance.id}`);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        const data = err.response.data as ConflictResponse;
        if (data.suggestions && data.suggestions.length > 0) {
          setError(data.message || data.error || 'Name already taken');
          setSuggestions(data.suggestions);
        } else {
          setError(data.message || data.error || 'You have reached the instance limit for this cluster');
        }
      } else {
        setError(await describeApiError(err, 'Failed to create instance'));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSuggestionClick = (suggestion: string) => {
    setName(suggestion);
    setSuggestions([]);
    setError(null);
  };

  if (loading) {
    return <LoadingState label="Loading..." />;
  }

  return (
    <Box>
      <Typography variant="h4" component="h1" gutterBottom>
        Create Stack Instance
      </Typography>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
          {suggestions.length > 0 && (
            <Box sx={{ mt: 1, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <Typography variant="body2">Try:</Typography>
              {suggestions.map((s) => (
                <Chip
                  key={s}
                  label={s}
                  size="small"
                  onClick={() => handleSuggestionClick(s)}
                  clickable
                  color="primary"
                  variant="outlined"
                />
              ))}
            </Box>
          )}
        </Alert>
      )}

      <Paper sx={{ p: 3 }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <TextField
            label="Stack Definition"
            value={selectedDefId}
            onChange={(e) => setSelectedDefId(e.target.value)}
            select
            required
            fullWidth
          >
            {definitions.length === 0 ? (
              <MenuItem disabled value="">No definitions available</MenuItem>
            ) : (
              definitions.map((def) => (
                <MenuItem key={def.id} value={def.id}>
                  {def.name} {def.description && `— ${def.description}`}
                </MenuItem>
              ))
            )}
          </TextField>

          {showTeam && (
            <TextField
              label="Team"
              value={teamValue}
              onChange={(e) => setTeamChoice(e.target.value)}
              select
              fullWidth
              slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
              helperText="Groups the stack for filtering. It gives no extra rights."
            >
              <MenuItem value="">
                <em>No team</em>
              </MenuItem>
              {teams.map((t) => (
                <MenuItem key={t.id} value={t.id}>
                  {t.name}
                </MenuItem>
              ))}
            </TextField>
          )}

          <TextField
            label="Instance Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            fullWidth
            helperText={nameError
              ?? `${INSTANCE_NAME_RULE} ${name.length}/${INSTANCE_NAME_MAX_LENGTH} characters. The namespace is generated from the name and the owner.`}
            error={nameError !== null}
            slotProps={{ htmlInput: { maxLength: INSTANCE_NAME_MAX_LENGTH } }}
          />

          <TextField
            label="Branch"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            fullWidth
          />

          <TtlSelector value={ttlMinutes} onChange={setTtlChoice} stopTime={stopTime} onStopTimeChange={setStopTime} />

          {clusters.length > 0 && (
            <TextField
              label="Cluster"
              value={selectedClusterId}
              onChange={(e) => setSelectedClusterId(e.target.value)}
              select
              fullWidth
              helperText="Select a cluster or leave empty to use the default cluster"
            >
              <MenuItem value="">
                <em>Default cluster</em>
              </MenuItem>
              {clusters.map((c) => {
                const healthColor = c.health_status === 'healthy' ? 'success' : c.health_status === 'degraded' ? 'warning' : c.health_status === 'unreachable' ? 'error' : 'default';
                return (
                <MenuItem key={c.id} value={c.id}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    {c.name}
                    {c.region && (
                      <Chip label={c.region} size="small" variant="outlined" />
                    )}
                    <Chip
                      label={c.health_status || 'unknown'}
                      size="small"
                      color={healthColor}
                    />
                    {c.is_default && (
                      <Chip label="Default" size="small" variant="outlined" color="primary" />
                    )}
                  </Box>
                </MenuItem>
                );
              })}
            </TextField>
          )}

          {(() => {
            const selected = selectedClusterId
              ? clusters.find((c) => c.id === selectedClusterId)
              : clusters.find((c) => c.is_default);
            if (selected && selected.max_instances_per_user > 0) {
              return (
                <Alert severity="info">
                  This cluster allows a maximum of {selected.max_instances_per_user} instances per user.
                </Alert>
              );
            }
            return null;
          })()}
        </Box>

        <Box sx={{ display: 'flex', gap: 2, mt: 3, justifyContent: 'flex-end' }}>
          <Button variant="outlined" onClick={() => navigate('/')}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleCreate}
            disabled={saving || !name || !selectedDefId || nameError !== null || stopTimeInvalid}
          >
            {saving ? 'Creating...' : 'Create Instance'}
          </Button>
        </Box>
      </Paper>
    </Box>
  );
};

export default Form;
