import { useEffect, useRef, useState, useMemo } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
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
  Link,
  Menu,
  MenuItem,
} from '@mui/material';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import { AuditHistorySection } from '../../components/AuditHistory';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import LockIcon from '@mui/icons-material/Lock';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import { definitionService, templateService } from '../../api/client';
import { useTeams } from '../../hooks/useTeams';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { hasAtLeastRole } from '../../utils/roles';
import type { StackDefinition, ChartConfig, UpgradeCheckResponse } from '../../types';
import PageHeader from '../../components/PageHeader';
import Note from '../../components/Note';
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

/** Template rules for one chart, from the snapshot of the linked version. */
interface TemplateChartRule {
  chart_name: string;
  required: boolean;
  locked_values: string;
}

const joinNames = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

const upgradeSentence = (u: UpgradeCheckResponse) => {
  const c = u.changes;
  const parts = [
    c?.charts_modified.length ? `changes ${joinNames(c.charts_modified)}` : '',
    c?.charts_added.length ? `adds ${joinNames(c.charts_added)}` : '',
    c?.charts_removed.length ? `removes ${joinNames(c.charts_removed)}` : '',
  ].filter(Boolean);
  return `Version ${u.latest_version} is available.${parts.length ? ` It ${joinNames(parts)}.` : ''}`;
};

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
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [instanceCount, setInstanceCount] = useState<number | undefined>();
  const [upgrade, setUpgrade] = useState<UpgradeCheckResponse | null>(null);
  const [charts, setCharts] = useState<ChartFormData[]>([]);
  /** IDs of saved charts the user removed; deleted on the server at save. */
  const [removedChartIds, setRemovedChartIds] = useState<string[]>([]);
  const [templateCharts, setTemplateCharts] = useState<TemplateChartRule[]>([]);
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
  // The field is hidden and the request omits team_id until the lists load (#120).
  // Edit has no creator rule, so it does not load the own teams.
  const { teams, myTeams, showTeam } = useTeams({ mine: !isEdit });
  const [storedTeamId, setStoredTeamId] = useState<string | undefined>();
  // null: the user has not picked a team. The field shows baseTeam.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);
  // Create: the creator's only team. Edit: the stored team, without the creator rule.
  const baseTeam = showTeam && teams && myTeams ? defaultTeamId(isEdit ? storedTeamId : undefined, teams, myTeams) : '';
  const teamValue = teamChoice ?? baseTeam;
  const teamChanged = teamChoice !== null && teamChoice !== baseTeam;
  const isDirty = useMemo(
    () => serializeFormValues({ name, description, defaultBranch, charts }) !== baseline || teamChanged,
    [name, description, defaultBranch, charts, baseline, teamChanged],
  );

  useUnsavedChanges(isDirty && !saving);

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
        setInstanceCount(data.instance_count);
        setStoredTeamId(data.team_id);
        storedValues.current = Object.fromEntries(loadedCharts.map((c) => [c.id, c.default_values]));
        setCharts(loadedCharts);
        setBaseline(serializeFormValues({
          name: data.name ?? '',
          description: data.description ?? '',
          defaultBranch: data.default_branch ?? '',
          charts: loadedCharts,
        }));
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

  // The rules come from the linked version, not the working copy of the template.
  // Best effort: the page works without them.
  useEffect(() => {
    setSourceTemplateName(undefined);
    setTemplateCharts([]);
    setUpgrade(null);
    if (!id || !sourceTemplateId) return;
    let stale = false;
    (async () => {
      try {
        const match = (await templateService.listVersions(sourceTemplateId)).find((v) => v.version === sourceTemplateVersion);
        if (!match || stale) return;
        const version = await templateService.getVersion(sourceTemplateId, match.id);
        if (stale || !version.snapshot) return;
        setSourceTemplateName(version.snapshot.template.name);
        setTemplateCharts(version.snapshot.charts.map((c) => ({
          chart_name: c.chart_name, required: c.is_required, locked_values: c.locked_values,
        })));
      } catch {
        // Best effort.
      }
    })();
    (async () => {
      try {
        const res = await definitionService.checkUpgrade(id);
        if (!stale && res?.upgrade_available) setUpgrade(res);
      } catch {
        // Best effort.
      }
    })();
    return () => {
      stale = true;
    };
  }, [id, sourceTemplateId, sourceTemplateVersion]);

  const handleLinked = (updated: StackDefinition) => {
    setLinkDialogOpen(false);
    setSourceTemplateId(updated.source_template_id || undefined);
    setSourceTemplateVersion(updated.source_template_version || undefined);
    showSuccess(updated.source_template_id ? 'Template link saved' : 'Template link removed');
  };

  const handleRemoveLink = async () => {
    setMoreAnchor(null);
    if (!id) return;
    try {
      handleLinked(await definitionService.setTemplateLink(id, '', ''));
    } catch (err) {
      showError(await describeApiError(err, 'Failed to remove the template link'));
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
        <PageHeader title="New definition" breadcrumbs={[{ label: 'Definitions', to: '/stack-definitions' }, { label: 'New' }]} />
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
      <PageHeader
        title={isEdit ? 'Edit definition' : 'New definition'}
        breadcrumbs={[{ label: 'Definitions', to: '/stack-definitions' }, { label: isEdit ? name || 'Definition' : 'New' }]}
        actions={isEdit && (
          <>
            <Button variant="outlined" startIcon={<FileDownloadIcon />} onClick={handleExport} disabled={exporting}>
              {exporting ? 'Exporting...' : 'Export'}
            </Button>
            {canManageCharts && (
              <>
                <Button
                  id="definition-more-button"
                  variant="outlined"
                  endIcon={<ArrowDropDownIcon />}
                  aria-controls={moreAnchor ? 'definition-more-menu' : undefined}
                  aria-haspopup="menu"
                  aria-expanded={moreAnchor ? 'true' : undefined}
                  onClick={(e) => setMoreAnchor(e.currentTarget)}
                >
                  More
                </Button>
                <Menu
                  id="definition-more-menu"
                  anchorEl={moreAnchor}
                  open={Boolean(moreAnchor)}
                  onClose={() => setMoreAnchor(null)}
                  slotProps={{ list: { 'aria-labelledby': 'definition-more-button' } }}
                >
                  {sourceTemplateId
                    ? [
                        <MenuItem key="change" onClick={() => { setMoreAnchor(null); setLinkDialogOpen(true); }}>Change link</MenuItem>,
                        <MenuItem key="remove" onClick={handleRemoveLink}>Remove link</MenuItem>,
                      ]
                    : <MenuItem onClick={() => { setMoreAnchor(null); setLinkDialogOpen(true); }}>Link to a template</MenuItem>}
                </Menu>
              </>
            )}
          </>
        )}
      >
        {isEdit && instanceCount ? (
          <Typography color="text.secondary" sx={{ mt: 0.5 }}>
            {instanceCount === 1
              ? 'Used by 1 stack. It gets the change on its next deploy.'
              : `Used by ${instanceCount} stacks. They get the change on their next deploy.`}
          </Typography>
        ) : null}
      </PageHeader>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {isEdit && sourceTemplateId && (
        <Box sx={{ mb: 3 }}>
          <Note tone={upgrade ? 'warning' : 'neutral'}>
            From template{' '}
            <Link component={RouterLink} to={`/templates/${sourceTemplateId}`}>{sourceTemplateName ?? 'the template'}</Link>
            {sourceTemplateVersion && ` v${sourceTemplateVersion}`}.
            {upgrade && (
              <>
                {' '}{upgradeSentence(upgrade)}{' '}
                <Link component="button" type="button" onClick={() => setUpgradeDialogOpen(true)} sx={{ verticalAlign: 'baseline' }}>
                  Review upgrade
                </Link>
              </>
            )}
          </Note>
        </Box>
      )}

      <Paper component="section" aria-labelledby="definition-details-heading" sx={{ p: 3, mb: 3 }}>
        <Typography id="definition-details-heading" variant="h6" component="h2" gutterBottom>Details</Typography>
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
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
          <TextField label="Default branch" value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} fullWidth />
          <TextField
            label="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            fullWidth
            multiline
            rows={2}
            sx={{ gridColumn: { md: 'span 2' } }}
          />
          {showTeam && teams && (
            <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} />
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
