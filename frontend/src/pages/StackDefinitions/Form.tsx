import { useEffect, useRef, useState, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Box,
  Typography,
  TextField,
  Button,
  Paper,
  IconButton,
  Alert,
  Chip,
  Divider,
  Tooltip,
} from '@mui/material';
import { AuditHistorySection } from '../../components/AuditHistory';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import LockIcon from '@mui/icons-material/Lock';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';
import LinkIcon from '@mui/icons-material/Link';
import { definitionService, templateService, teamService } from '../../api/client';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { hasAtLeastRole } from '../../utils/roles';
import type { StackDefinition, ChartConfig, TemplateChartConfig, Team } from '../../types';
import TeamSelect from '../../components/TeamSelect';
import { defaultTeamId } from '../../utils/teamDefault';
import YamlEditor from '../../components/YamlEditor';
import { useEditorErrors, EDITOR_ERROR_HINT } from '../../hooks/useEditorErrors';
import { describeApiError } from '../../utils/apiError';
import LoadingState from '../../components/LoadingState';
import UpgradeDialog from './UpgradeDialog';
import TemplateLinkDialog from './TemplateLinkDialog';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';

interface ChartFormData {
  /** Stable client key: the list index shifts when a chart is removed. */
  key: string;
  id?: string;
  chart_name: string;
  repository_url: string;
  source_repo_url: string;
  chart_path: string;
  chart_version: string;
  default_values: string;
  deploy_order: number;
}

let chartKeySeq = 0;
const newChartKey = () => `chart-${++chartKeySeq}`;

const emptyChart = (): ChartFormData => ({
  key: newChartKey(),
  chart_name: '',
  repository_url: '',
  source_repo_url: '',
  chart_path: '',
  chart_version: '',
  default_values: '',
  deploy_order: 0,
});

/** Map an API chart config to form data. Null fields become empty strings. */
const toChartFormData = (c: ChartConfig): ChartFormData => ({
  key: newChartKey(),
  id: c.id,
  chart_name: c.chart_name ?? '',
  repository_url: c.repository_url ?? '',
  source_repo_url: c.source_repo_url ?? '',
  chart_path: c.chart_path ?? '',
  chart_version: c.chart_version ?? '',
  default_values: c.default_values ?? '',
  deploy_order: c.deploy_order ?? 0,
});

interface FormValues {
  name: string;
  description: string;
  defaultBranch: string;
  charts: ChartFormData[];
}

/**
 * Serialize the form values for the unsaved-changes check. Normalizes
 * null/undefined to '' and ignores trailing whitespace and CRLF in YAML values,
 * so an editor that only reformats line endings does not mark the form dirty.
 */
const serializeFormValues = (v: FormValues): string => {
  const text = (s: string | null | undefined) => (s ?? '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
  return JSON.stringify({
    name: text(v.name),
    description: text(v.description),
    defaultBranch: text(v.defaultBranch),
    charts: v.charts.map((c) => ({
      id: c.id ?? null,
      chart_name: text(c.chart_name),
      repository_url: text(c.repository_url),
      source_repo_url: text(c.source_repo_url),
      chart_path: text(c.chart_path),
      chart_version: text(c.chart_version),
      default_values: text(c.default_values),
      deploy_order: Number(c.deploy_order) || 0,
    })),
  });
};

const Form = () => {
  const { id } = useParams<{ id: string }>();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { showSuccess, showError } = useNotification();
  const { user } = useAuth();
  // Adding or removing charts and changing a chart source (name, repository,
  // path, version) needs devops or admin; the backend enforces the same rule.
  const canManageCharts = hasAtLeastRole(user?.role, 'devops');

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('master');
  const [sourceTemplateId, setSourceTemplateId] = useState<string | undefined>();
  const [sourceTemplateVersion, setSourceTemplateVersion] = useState<string | undefined>();
  const [sourceTemplateName, setSourceTemplateName] = useState<string | undefined>();
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [charts, setCharts] = useState<ChartFormData[]>([]);
  /** IDs of saved charts the user removed; deleted on the server at save. */
  const [removedChartIds, setRemovedChartIds] = useState<string[]>([]);
  const [templateCharts, setTemplateCharts] = useState<TemplateChartConfig[]>([]);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors: editorErrors, report: reportEditor, removeIndex: removeEditorErrors } = useEditorErrors();
  // Values as stored on the server: the API checks only a changed value on update (#756).
  const storedValues = useRef<Record<string, string>>({});
  // The definition that a failed save already created: a retry updates it.
  const createdId = useRef<string | null>(null);
  const hasEditorError = Object.keys(editorErrors).some((key) => {
    const chart = charts[Number(key.split(':')[0])];
    if (!chart) return false;
    const stored = chart.id ? storedValues.current[chart.id] : undefined;
    return stored === undefined || stored !== chart.default_values;
  });
  const [exporting, setExporting] = useState(false);
  const [upgradeDialogOpen, setUpgradeDialogOpen] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  // Baseline for the unsaved-changes check. Kept in state (not a ref) so that
  // isDirty recomputes when the loaded definition becomes the baseline.
  const [baseline, setBaseline] = useState<string>(() =>
    serializeFormValues({ name: '', description: '', defaultBranch: 'master', charts: [] }),
  );
  // null: a team list is not loaded or failed. The field is then hidden and
  // the request omits team_id (#120).
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [myTeams, setMyTeams] = useState<Team[] | null>(null);
  const [storedTeamId, setStoredTeamId] = useState<string | undefined>();
  // null: the user has not picked a team. The field shows baseTeam.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);
  const showTeam = teams !== null && myTeams !== null && teams.length > 0;
  // Create: the creator's only team. Edit: the stored team, without the creator rule.
  const baseTeam = showTeam ? defaultTeamId(isEdit ? storedTeamId : undefined, teams, myTeams) : '';
  const teamValue = teamChoice ?? baseTeam;
  const teamChanged = teamChoice !== null && teamChoice !== baseTeam;
  const isDirty = useMemo(
    () => serializeFormValues({ name, description, defaultBranch, charts }) !== baseline || teamChanged,
    [name, description, defaultBranch, charts, baseline, teamChanged],
  );

  useUnsavedChanges(isDirty && !saving);

  useEffect(() => {
    let stale = false;
    Promise.all([
      teamService.list().catch(() => null),
      isEdit ? Promise.resolve<Team[]>([]) : teamService.listMine().catch(() => null),
    ]).then(([all, mine]) => {
      if (stale) return;
      setTeams(all);
      setMyTeams(mine);
    });
    return () => {
      stale = true;
    };
  }, [isEdit]);

  useEffect(() => {
    if (!id) return;
    // Ignore a stale response: React StrictMode (development) runs this
    // effect twice, and the route can change before a request returns. A
    // late response would overwrite the edits of the user (#596).
    let stale = false;
    const fetchDefinition = async () => {
      try {
        const data = await definitionService.get(id);
        if (stale) return;
        const loadedCharts = (data.charts ?? []).map(toChartFormData);
        setName(data.name ?? '');
        setDescription(data.description ?? '');
        setDefaultBranch(data.default_branch ?? '');
        setSourceTemplateId(data.source_template_id);
        setSourceTemplateVersion(data.source_template_version);
        setStoredTeamId(data.team_id);
        storedValues.current = Object.fromEntries(loadedCharts.map((c) => [c.id, c.default_values]));
        setCharts(loadedCharts);
        setBaseline(serializeFormValues({
          name: data.name ?? '',
          description: data.description ?? '',
          defaultBranch: data.default_branch ?? '',
          charts: loadedCharts,
        }));
        if (data.source_template_id) {
          await loadSourceTemplate(data.source_template_id, () => stale);
        }
      } catch {
        if (!stale) setError('Failed to load definition');
      } finally {
        if (!stale) setLoading(false);
      }
    };
    fetchDefinition();
    return () => {
      stale = true;
    };
  }, [id]);

  /**
   * Loads the name and the charts of the source template (best effort).
   * isStale tells the caller's effect that its response is stale.
   */
  const loadSourceTemplate = async (templateId: string, isStale: () => boolean = () => false) => {
    try {
      const tmpl = await templateService.get(templateId);
      if (isStale()) return;
      setSourceTemplateName(tmpl.name);
      setTemplateCharts(tmpl.charts || []);
    } catch {
      // Template fetch is best-effort
    }
  };

  const handleLinked = async (updated: StackDefinition) => {
    setLinkDialogOpen(false);
    setSourceTemplateId(updated.source_template_id || undefined);
    setSourceTemplateVersion(updated.source_template_version || undefined);
    setSourceTemplateName(undefined);
    setTemplateCharts([]);
    if (updated.source_template_id) {
      await loadSourceTemplate(updated.source_template_id);
      showSuccess('Template link saved');
    } else {
      showSuccess('Template link removed');
    }
  };

  const addChart = () => {
    setCharts([...charts, emptyChart()]);
  };

  const removeChart = (index: number) => {
    const removedId = charts[index]?.id;
    if (removedId) {
      setRemovedChartIds((prev) => (prev.includes(removedId) ? prev : [...prev, removedId]));
    }
    setCharts(charts.filter((_c, i) => i !== index));
    removeEditorErrors(index);
  };

  const updateChart = (index: number, field: keyof ChartFormData, value: string | number) => {
    setCharts(charts.map((c, i) => (i === index ? { ...c, [field]: value } : c)));
  };

  const handleSave = async () => {
    setError(null);
    setSaving(true);
    try {
      const defData: Partial<StackDefinition> = {
        name,
        description,
        default_branch: defaultBranch,
        // An update keeps the stored team unless the user changed it.
        ...(showTeam && (!isEdit || teamChanged) ? { team_id: teamValue } : {}),
      };

      const targetId = (isEdit && id) || createdId.current;
      let saved: StackDefinition;
      if (targetId) {
        saved = await definitionService.update(targetId, defData);
        // The stored team is now the sent one: a retry after a failed chart step compares with it.
        if ('team_id' in defData) setStoredTeamId(defData.team_id);
      } else {
        saved = await definitionService.create(defData);
        createdId.current = saved.id;
      }

      for (const chartId of removedChartIds) {
        await definitionService.deleteChart(saved.id, chartId);
        setRemovedChartIds((prev) => prev.filter((cid) => cid !== chartId));
      }

      // Keep the ID of an added chart at once: a retry after a failed chart updates it.
      for (const chart of charts) {
        const chartData = {
          chart_name: chart.chart_name,
          repository_url: chart.repository_url,
          source_repo_url: chart.source_repo_url,
          chart_path: chart.chart_path,
          chart_version: chart.chart_version,
          default_values: chart.default_values,
          deploy_order: chart.deploy_order,
        };
        let chartId = chart.id;
        if (chartId) {
          await definitionService.updateChart(saved.id, chartId, chartData);
        } else {
          chartId = (await definitionService.addChart(saved.id, chartData)).id;
          const addedId = chartId;
          setCharts((prev) => prev.map((c) => (c.key === chart.key && !c.id ? { ...c, id: addedId } : c)));
        }
        storedValues.current[chartId] = chart.default_values;
      }

      navigate('/stack-definitions');
    } catch (err) {
      setError(await describeApiError(err, 'Failed to save definition'));
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    if (!id) return;
    setExporting(true);
    try {
      const bundle = await definitionService.exportDefinition(id);
      const json = JSON.stringify(bundle, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${name || 'definition'}-export.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showSuccess('Definition exported successfully');
    } catch {
      showError('Failed to export definition');
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return <LoadingState label="Loading definition..." />;
  }

  if (!isEdit && !canManageCharts) {
    return (
      <Box>
        <Typography variant="h4" component="h1" gutterBottom>
          Create Stack Definition
        </Typography>
        <Alert severity="info" sx={{ mb: 2 }}>
          Only devops and admin users can create a definition. Start from a template instead.
        </Alert>
        <Button variant="outlined" onClick={() => navigate('/templates')}>
          Browse Templates
        </Button>
      </Box>
    );
  }

  return (
    <Box>
      <Typography variant="h4" component="h1" gutterBottom>
        {isEdit ? 'Edit Stack Definition' : 'Create Stack Definition'}
      </Typography>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {sourceTemplateId && (
        <Alert severity="info" sx={{ mb: 2 }}>
          Derived from template
          {sourceTemplateName && ` ${sourceTemplateName}`}
          {sourceTemplateVersion && ` (v${sourceTemplateVersion})`}.{' '}
          <Chip
            label="View Template"
            size="small"
            onClick={() => navigate(`/templates/${sourceTemplateId}`)}
            sx={{ cursor: 'pointer' }}
          />
          {' '}
          <Chip
            icon={<SystemUpdateAltIcon />}
            label="Check for Upgrades"
            size="small"
            color="primary"
            variant="outlined"
            onClick={() => setUpgradeDialogOpen(true)}
            sx={{ cursor: 'pointer' }}
          />
          {canManageCharts && id && (
            <>
              {' '}
              <Chip
                icon={<LinkIcon />}
                label="Change Link"
                size="small"
                variant="outlined"
                onClick={() => setLinkDialogOpen(true)}
                sx={{ cursor: 'pointer' }}
              />
            </>
          )}
        </Alert>
      )}

      {!sourceTemplateId && canManageCharts && id && !loading && (
        <Box sx={{ mb: 2 }}>
          <Button size="small" variant="outlined" startIcon={<LinkIcon />} onClick={() => setLinkDialogOpen(true)}>
            Link to a Template
          </Button>
        </Box>
      )}

      <Paper sx={{ p: 3, mb: 3 }}>
        <Typography variant="h6" component="h2" gutterBottom>Definition Details</Typography>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => setTouched((prev) => ({ ...prev, name: true }))}
            required
            fullWidth
            error={touched.name === true && !name.trim()}
            helperText={touched.name === true && !name.trim() ? 'Name is required' : undefined}
          />
          <TextField
            label="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            fullWidth
            multiline
            rows={2}
            helperText={`${description.length}/200`}
            error={description.length > 200}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
          <TextField label="Default Branch" value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} sx={{ maxWidth: 300 }} />
          {showTeam && (
            <Box sx={{ maxWidth: 300 }}>
              <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} />
            </Box>
          )}
        </Box>
      </Paper>

      <Paper sx={{ p: 3, mb: 3 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
          <Typography variant="h6" component="h2">Charts</Typography>
          {canManageCharts && <Button startIcon={<AddIcon />} onClick={addChart}>Add Chart</Button>}
        </Box>
        {!canManageCharts && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Only devops and admin users can add or remove charts or change a chart source.
          </Typography>
        )}

        {charts.length === 0 && (
          <Typography color="text.secondary">No charts added yet.</Typography>
        )}

        {charts.map((chart, index) => {
          const matchingTemplateChart = templateCharts.find(
            (tc) => tc.chart_name === chart.chart_name
          );
          const isRequired = matchingTemplateChart?.required === true;
          const lockedValues = matchingTemplateChart?.locked_values || '';

          return (
          <Box key={chart.key} sx={{ mb: 3, p: 2, border: 1, borderColor: 'divider', borderRadius: 1 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography variant="subtitle1" component="h3">Chart #{index + 1}</Typography>
                {isRequired && (
                  <Tooltip title="Required by template — cannot be removed">
                    <Chip icon={<LockIcon />} label="Required by template" size="small" color="info" variant="outlined" />
                  </Tooltip>
                )}
              </Box>
              {!isRequired && canManageCharts && (
              <IconButton onClick={() => removeChart(index)} disabled={saving} size="small" color="error" aria-label={`Remove chart ${charts[index]?.chart_name || index + 1}`}>
                <DeleteIcon />
              </IconButton>
              )}
            </Box>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Box sx={{ display: 'flex', gap: 2 }}>
                <TextField label="Chart Name" value={chart.chart_name} onChange={(e) => updateChart(index, 'chart_name', e.target.value)} disabled={!canManageCharts} fullWidth required size="small" />
                <TextField label="Deploy Order" type="number" value={chart.deploy_order} onChange={(e) => updateChart(index, 'deploy_order', Number.parseInt(e.target.value) || 0)} sx={{ width: 120 }} size="small" />
              </Box>
              <TextField label="Repository URL" value={chart.repository_url} onChange={(e) => updateChart(index, 'repository_url', e.target.value)} disabled={!canManageCharts} fullWidth size="small" />
              <TextField label="Source Repo URL" value={chart.source_repo_url} onChange={(e) => updateChart(index, 'source_repo_url', e.target.value)} fullWidth size="small" />
              <Box sx={{ display: 'flex', gap: 2 }}>
                <TextField label="Chart Path" value={chart.chart_path} onChange={(e) => updateChart(index, 'chart_path', e.target.value)} disabled={!canManageCharts} fullWidth size="small" />
                <TextField label="Chart Version" value={chart.chart_version} onChange={(e) => updateChart(index, 'chart_version', e.target.value)} disabled={!canManageCharts} sx={{ width: 150 }} size="small" />
              </Box>
              <Divider />
              <YamlEditor
                label="Default Values (YAML)"
                value={chart.default_values}
                onChange={(val) => updateChart(index, 'default_values', val)}
                onValidationChange={(message) => reportEditor(`${index}:default_values`, message)}
                height="200px"
              />
              {lockedValues && (
                <Box sx={{ mt: 2 }}>
                  <YamlEditor
                    label="Locked Values (from template — cannot be overridden)"
                    value={lockedValues}
                    onChange={() => {}}
                    readOnly={true}
                    height="150px"
                  />
                </Box>
              )}
            </Box>
          </Box>
          );
        })}
      </Paper>

      <Box sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end' }}>
        {isEdit && (
          <Button
            variant="outlined"
            startIcon={<FileDownloadIcon />}
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? 'Exporting...' : 'Export'}
          </Button>
        )}
        <Button variant="outlined" onClick={() => navigate('/stack-definitions')}>
          Cancel
        </Button>
        {hasEditorError && (
          <Typography variant="body2" color="error" role="alert" data-testid="yaml-error-hint" sx={{ alignSelf: 'center' }}>
            {EDITOR_ERROR_HINT}
          </Typography>
        )}
        <Button variant="contained" onClick={handleSave} disabled={saving || !name.trim() || hasEditorError}>
          {saving ? 'Saving...' : 'Save Definition'}
        </Button>
      </Box>

      {canManageCharts && id && (
        <TemplateLinkDialog
          definitionId={id}
          open={linkDialogOpen}
          currentTemplateId={sourceTemplateId}
          currentVersion={sourceTemplateVersion}
          onClose={() => setLinkDialogOpen(false)}
          onLinked={handleLinked}
        />
      )}

      {sourceTemplateId && id && (
        <UpgradeDialog
          definitionId={id}
          open={upgradeDialogOpen}
          onClose={() => setUpgradeDialogOpen(false)}
          onUpgraded={() => {
            setUpgradeDialogOpen(false);
            navigate('/stack-definitions');
          }}
        />
      )}
      {isEdit && id && <AuditHistorySection entityId={id} />}
    </Box>
  );
};

export default Form;
