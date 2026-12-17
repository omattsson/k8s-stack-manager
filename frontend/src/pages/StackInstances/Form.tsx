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
import { instanceService, definitionService, clusterService } from '../../api/client';
import { useTeams } from '../../hooks/useTeams';
import type { StackDefinition, Cluster, StackInstance } from '../../types';
import TtlSelector from '../../components/TtlSelector';
import TeamSelect from '../../components/TeamSelect';
import BranchSelector from '../../components/BranchSelector';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import { useBranding } from '../../context/BrandingContext';
import { stopTimeBounds, stopTimeError } from '../../utils/stopTime';
import LoadingState from '../../components/LoadingState';
import { INSTANCE_NAME_MAX_LENGTH, INSTANCE_NAME_RULE, previewNamespace, validateInstanceName } from '../../utils/instanceName';
import { useAuth } from '../../context/AuthContext';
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
  // Own stacks for the usage of the limit; null when they did not load.
  const [myInstances, setMyInstances] = useState<StackInstance[] | null>(null);
  const [selectedDefId, setSelectedDefId] = useState('');
  const [selectedClusterId, setSelectedClusterId] = useState('');
  const [name, setName] = useState('');
  const [branch, setBranch] = useState('');
  // Repository URLs of the charts of the picked definition: the list does not load the charts.
  const [repoUrls, setRepoUrls] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  // null: the user has not changed the TTL field. The field shows the server
  // default and the request leaves out ttl_minutes, so the server applies its
  // own default (DEFAULT_INSTANCE_TTL_MINUTES).
  const { defaultTtlMinutes, maxTtlDays } = useBranding();
  const { user } = useAuth();
  const [ttlChoice, setTtlChoice] = useState<number | null>(null);
  const ttlMinutes = ttlChoice ?? defaultTtlMinutes;
  // The field is hidden and the request leaves out team_id until the lists load, so the server
  // applies its own default (#120). The form waits for the lists (a load error shows at once), so the field does not appear late.
  const { teams, myTeams, showTeam, loading: teamsLoading } = useTeams();
  // null: the user has not picked a team. The field follows the definition.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);
  // "Custom stop time": a fixed stop time (expires_at) instead of a TTL.
  const [stopTime, setStopTime] = useState<string | null | undefined>(undefined);
  const stopTimeInvalid = stopTime !== undefined && stopTimeError(stopTime, stopTimeBounds(maxTtlDays)) !== null;
  // The button the user clicked, while the create request runs.
  const [saving, setSaving] = useState<false | 'create' | 'deploy'>(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);

  useEffect(() => {
    // Ignore a stale response: React StrictMode (development) runs this
    // effect twice, and the route can change before a request returns. A
    // late response would replace the definition the user picked (#596).
    let stale = false;
    const fetchData = async () => {
      try {
        const [defs, cls] = await Promise.all([definitionService.listAll(), clusterService.list()]);
        if (stale) return;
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

  // Apart from the form data: without it the form still works, only the usage is left out.
  useEffect(() => {
    let stale = false;
    instanceService.listAll({ owner: 'me' })
      .then((list) => { if (!stale) setMyInstances(list); })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    setRepoUrls([]);
    if (!selectedDefId) return;
    let stale = false;
    definitionService.get(selectedDefId)
      .then((def) => { if (!stale) setRepoUrls((def.charts ?? []).map((c) => c.source_repo_url ?? '')); })
      .catch(() => {}); // Without the URLs the user types the branch.
    return () => {
      stale = true;
    };
  }, [selectedDefId]);

  useEffect(() => {
    const def = definitions.find((d) => d.id === selectedDefId);
    if (def) {
      setBranch(def.default_branch || 'master');
    }
  }, [selectedDefId, definitions]);

  const selectedDef = definitions.find((d) => d.id === selectedDefId);
  const teamValue = teamChoice ?? (showTeam && teams && myTeams ? defaultTeamId(selectedDef?.team_id, teams, myTeams) : '');

  // Show the rule violation only after the user has typed something.
  const nameError = name ? validateInstanceName(name) : null;
  const namespace = previewNamespace(name, user?.username ?? '');
  const namespaceHint = namespace ? `Namespace: ${namespace}` : 'The namespace is generated from the name and the owner.';

  const isDirty = name !== '' || selectedClusterId !== '' || ttlChoice !== null || stopTime !== undefined
    || teamChoice !== null || (selectedDefId !== '' && selectedDefId !== requestedDefId)
    || (selectedDef !== undefined && branch !== (selectedDef.default_branch || 'master'));
  useUnsavedChanges(isDirty && !saving);

  const handleCreate = async (deploy: boolean) => {
    setError(null);
    setSuggestions([]);
    setSaving(deploy ? 'deploy' : 'create');
    try {
      const instance = await instanceService.create({
        stack_definition_id: selectedDefId,
        name,
        branch,
        ...(showTeam ? { team_id: teamValue } : {}),
        ...(selectedClusterId ? { cluster_id: selectedClusterId } : {}),
        ...(stopTime ? { expires_at: stopTime } : ttlChoice !== null ? { ttl_minutes: ttlChoice } : {}),
      });
      navigate(`/stack-instances/${instance.id}${deploy ? '?deploy=1' : ''}`);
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

  const createDisabled = saving !== false || !name || !selectedDefId || nameError !== null || stopTimeInvalid;

  const handleSuggestionClick = (suggestion: string) => {
    setName(suggestion);
    setSuggestions([]);
    setError(null);
  };

  if (loading || (teamsLoading && !error)) {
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

          {showTeam && teams && <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} />}

          <TextField
            label="Instance Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            fullWidth
            helperText={nameError
              ?? `${INSTANCE_NAME_RULE} ${name.length}/${INSTANCE_NAME_MAX_LENGTH} characters. ${namespaceHint}`}
            error={nameError !== null}
            slotProps={{ htmlInput: { maxLength: INSTANCE_NAME_MAX_LENGTH } }}
          />

          <BranchSelector repoUrl={repoUrls} value={branch} onChange={setBranch} disabled={!selectedDefId} />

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
                    {/* The cluster summary for roles below devops has no health. */}
                    {c.health_status && (
                      <Chip label={c.health_status} size="small" color={healthColor} />
                    )}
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
              // The rule of CountForInstanceLimit: stacks without a cluster count on the default cluster.
              const used = myInstances?.filter((i) => i.cluster_id === selected.id || (selected.is_default && !i.cluster_id)).length;
              return (
                <Alert severity="info">
                  This cluster allows a maximum of {selected.max_instances_per_user} instances per user.
                  {used !== undefined && ` You use ${used} of ${selected.max_instances_per_user}.`}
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
          <Button variant="outlined" onClick={() => handleCreate(false)} disabled={createDisabled}>
            {saving === 'create' ? 'Creating...' : 'Create Instance'}
          </Button>
          <Button variant="contained" onClick={() => handleCreate(true)} disabled={createDisabled}>
            {saving === 'deploy' ? 'Creating...' : 'Create and deploy'}
          </Button>
        </Box>
      </Paper>
    </Box>
  );
};

export default Form;
