import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Box,
  Typography,
  TextField,
  Button,
  Paper,
  MenuItem,
  Checkbox,
  FormControlLabel,
  Alert,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { templateService } from '../../api/client';
import { useNotification } from '../../context/NotificationContext';
import type { PublishTemplateResult, StackTemplate, TemplateChartConfig } from '../../types';
import YamlEditor from '../../components/YamlEditor';
import { useEditorErrors, EDITOR_ERROR_HINT } from '../../hooks/useEditorErrors';
import { describeApiError } from '../../utils/apiError';
import LoadingState from '../../components/LoadingState';
import { SAVED_AS_DRAFT_MESSAGE } from '../../utils/templateVersion';
import PublishDialog from './PublishDialog';
import TeamSelect from '../../components/TeamSelect';
import { useTeams } from '../../hooks/useTeams';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import PageHeader from '../../components/PageHeader';
import BottomBar from '../../components/BottomBar';
import EditedTag, { editedFieldSx } from '../../components/EditedTag';

const CATEGORIES = ['Web', 'API', 'Data', 'Infrastructure', 'Other'];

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
  locked_values: string;
  required: boolean;
}

type ValuesField = 'default_values' | 'locked_values';

const ADD_CHART = 'add-chart';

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
  locked_values: '',
  required: false,
});

/** One-line summary of a closed chart card. */
const chartSummary = (chart: ChartFormData): string => {
  const ref = [chart.repository_url.replace(/\/+$/, ''), chart.chart_path].filter(Boolean).join('/');
  return [ref || 'No chart set', chart.chart_version && `version ${chart.chart_version}`].filter(Boolean).join(', ');
};

interface Details {
  name: string;
  description: string;
  category: string;
  version: string;
  defaultBranch: string;
}

const DETAIL_LABELS: [keyof Details, string][] = [
  ['name', 'name'], ['description', 'description'], ['category', 'category'], ['version', 'version'], ['defaultBranch', 'default branch'],
];
const CHART_FIELD_LABELS: [keyof Omit<ChartFormData, 'key' | 'id'>, string][] = [
  ['chart_name', 'chart name'], ['repository_url', 'repository URL'], ['chart_version', 'chart version'],
  ['chart_path', 'chart path'], ['source_repo_url', 'source repo URL'], ['required', 'required'],
  ['default_values', 'default values'], ['locked_values', 'locked values'],
];

/** A label with the Edited tag while the field differs from the loaded value. */
const editedLabel = (label: string, edited: boolean) => <>{label}{edited && <EditedTag />}</>;

// 44 px targets below md, as the other text actions of the epic.
const cardActionSx = { minHeight: { xs: 44, md: 'auto' }, minWidth: { xs: 44, md: 'auto' } };

const Builder = () => {
  const { id } = useParams<{ id: string }>();
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { showInfo, showSuccess } = useNotification();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [categoryVal, setCategoryVal] = useState('');
  const [version, setVersion] = useState('');
  const [defaultBranch, setDefaultBranch] = useState('master');
  const [isPublished, setIsPublished] = useState(false);
  const [publishedVersion, setPublishedVersion] = useState<string | null>(null);
  const { teams, showTeam } = useTeams({ mine: false });
  const [storedTeamId, setStoredTeamId] = useState('');
  // null: the user has not picked a team. The field shows the stored team. The server keeps an unchanged team.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);
  const teamValue = teamChoice ?? storedTeamId;
  const [publishTarget, setPublishTarget] = useState<StackTemplate | null>(null);
  /** IDs of saved charts the user removed; deleted on the server at save. */
  const [removedChartIds, setRemovedChartIds] = useState<string[]>([]);
  const [charts, setCharts] = useState<ChartFormData[]>([]);
  const [loading, setLoading] = useState(isEdit);
  /** Values when the page opened: the Edited markers and the bar compare with these. */
  const [initial, setInitial] = useState<{ details: Details; charts: ChartFormData[] }>({
    details: { name: '', description: '', category: '', version: '', defaultBranch: 'master' },
    charts: [],
  });
  const detailsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Key of the one chart card that is open. */
  const [openKey, setOpenKey] = useState<string | null>(null);
  // Errors are keyed `${chart.key}:${field}`, so they stay with a chart that moves.
  const { errors: editorErrors, report: reportEditor } = useEditorErrors();
  // Values as stored on the server: the API checks only a changed value on update (#756).
  const storedValues = useRef<Record<string, { default_values: string; locked_values: string }>>({});
  const headingRefs = useRef<Record<string, HTMLElement | null>>({});
  const addChartRef = useRef<HTMLButtonElement | null>(null);
  /** Chart key whose heading gets focus after the next render, or ADD_CHART. */
  const focusTarget = useRef<string | null>(null);
  // Set once a save changed the server: Discard must then reload, not reset.
  const serverChanged = useRef(false);
  const [reloadCount, setReloadCount] = useState(0);
  const chartHasError = (chart: ChartFormData) => (['default_values', 'locked_values'] as ValuesField[]).some((field) => {
    if (!editorErrors[`${chart.key}:${field}`]) return false;
    const stored = chart.id ? storedValues.current[chart.id] : undefined;
    return !stored || stored[field] !== chart[field];
  });
  const hasEditorError = charts.some(chartHasError);

  useEffect(() => {
    if (!focusTarget.current) return;
    if (focusTarget.current === ADD_CHART) addChartRef.current?.focus();
    else headingRefs.current[focusTarget.current]?.focus();
    focusTarget.current = null;
  }, [charts, openKey]);

  useEffect(() => {
    if (!id) return;
    // Ignore a stale response: React StrictMode (development) runs this
    // effect twice, and the route can change before a request returns. A
    // late response would overwrite the edits of the user (#596).
    let stale = false;
    const fetchTemplate = async () => {
      try {
        const data = await templateService.get(id);
        if (stale) return;
        serverChanged.current = false;
        setName(data.name);
        setDescription(data.description);
        setCategoryVal(data.category);
        setVersion(data.version);
        setDefaultBranch(data.default_branch);
        setIsPublished(data.is_published);
        setStoredTeamId(data.team_id ?? '');
        setPublishedVersion(data.published_version ?? null);
        const details = {
          name: data.name, description: data.description, category: data.category,
          version: data.version, defaultBranch: data.default_branch,
        };
        let loadedCharts: ChartFormData[] = [];
        if (data.charts) {
          storedValues.current = Object.fromEntries(
            data.charts.map((c: TemplateChartConfig) => [c.id, { default_values: c.default_values, locked_values: c.locked_values }]),
          );
          const sorted = [...data.charts].sort((a, b) => a.deploy_order - b.deploy_order || a.chart_name.localeCompare(b.chart_name));
          const loaded = sorted.map((c: TemplateChartConfig) => ({
            key: newChartKey(),
            id: c.id,
            chart_name: c.chart_name,
            repository_url: c.repository_url,
            source_repo_url: c.source_repo_url,
            chart_path: c.chart_path,
            chart_version: c.chart_version,
            default_values: c.default_values,
            locked_values: c.locked_values,
            required: c.required,
          }));
          loadedCharts = loaded;
          setCharts(loaded);
          setOpenKey(loaded[0]?.key ?? null);
        }
        setInitial({ details, charts: loadedCharts });
      } catch {
        if (!stale) setError('Failed to load template');
      } finally {
        if (!stale) setLoading(false);
      }
    };
    fetchTemplate();
    return () => {
      stale = true;
    };
  }, [id, reloadCount]);

  const addChart = () => {
    const chart = emptyChart();
    setCharts([...charts, chart]);
    setOpenKey(chart.key);
  };

  const removeChart = (index: number) => {
    const removed = charts[index];
    if (removed?.id) {
      const removedId = removed.id;
      setRemovedChartIds((prev) => (prev.includes(removedId) ? prev : [...prev, removedId]));
    }
    focusTarget.current = (charts[index + 1] ?? charts[index - 1])?.key ?? ADD_CHART;
    setCharts(charts.filter((_c, i) => i !== index));
    // A closed card has no editor to clear its own error.
    reportEditor(`${removed.key}:default_values`, null);
    reportEditor(`${removed.key}:locked_values`, null);
  };

  const moveChart = (index: number, by: -1 | 1) => {
    const next = [...charts];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    focusTarget.current = charts[index].key;
    setCharts(next);
  };

  const updateChart = (index: number, field: keyof ChartFormData, value: string | boolean) => {
    setCharts(charts.map((c, i) => i === index ? { ...c, [field]: value } : c));
  };

  /** Save the template details and charts. Returns the saved template, or null on failure. */
  const persist = async (): Promise<StackTemplate | null> => {
    setError(null);
    setSaving(true);
    try {
      // Publish state is not part of the working copy: use the Publish flow instead.
      const templateData: Partial<StackTemplate> = {
        name,
        description,
        category: categoryVal,
        version,
        default_branch: defaultBranch,
        ...(showTeam && teamChoice !== null ? { team_id: teamChoice } : {}),
      };

      // The position on the page is the deploy order (#828).
      const chartPayload = (chart: ChartFormData, index: number) => ({
        chart_name: chart.chart_name,
        repository_url: chart.repository_url,
        source_repo_url: chart.source_repo_url,
        chart_path: chart.chart_path,
        chart_version: chart.chart_version,
        default_values: chart.default_values,
        locked_values: chart.locked_values,
        deploy_order: index + 1,
        required: chart.required,
      });

      if (!(isEdit && id)) {
        // One request: the API checks every chart first, so a 400 creates nothing and a retry cannot duplicate.
        return await templateService.create({ ...templateData, charts: charts.map(chartPayload) });
      }
      const savedTemplate = await templateService.update(id, templateData);
      serverChanged.current = true;

      // Delete removed charts first, so that a following publish cannot
      // release a chart the user removed.
      for (const chartId of removedChartIds) {
        await templateService.deleteChart(savedTemplate.id, chartId);
        setRemovedChartIds((prev) => prev.filter((cid) => cid !== chartId));
      }

      // Keep the ID of an added chart at once: a retry after a failed chart updates it.
      for (const [index, chart] of charts.entries()) {
        const chartData = chartPayload(chart, index);
        let chartId = chart.id;
        if (chartId) {
          await templateService.updateChart(savedTemplate.id, chartId, chartData);
        } else {
          chartId = (await templateService.addChart(savedTemplate.id, chartData)).id;
          const addedId = chartId;
          setCharts((prev) => prev.map((c) => (c.key === chart.key && !c.id ? { ...c, id: addedId } : c)));
        }
        storedValues.current[chartId] = { default_values: chart.default_values, locked_values: chart.locked_values };
      }
      return savedTemplate;
    } catch (err) {
      setError(await describeApiError(err, 'Failed to save template'));
      return null;
    } finally {
      setSaving(false);
    }
  };

  /** True when users already get a release of this template, so a save only changes the draft. */
  const hasRelease = isEdit && (isPublished || Boolean(publishedVersion));

  const details: Details = { name, description, category: categoryVal, version, defaultBranch };
  const initialCharts = new Map(initial.charts.map((c) => [c.key, c]));
  const chartChanged = (chart: ChartFormData, field: keyof ChartFormData) => {
    const before = initialCharts.get(chart.key);
    return before !== undefined && before[field] !== chart[field];
  };
  const currentKeys = charts.map((c) => c.key);
  const keptBefore = initial.charts.map((c) => c.key).filter((k) => currentKeys.includes(k));
  const keptNow = currentKeys.filter((k) => initialCharts.has(k));
  const dirtyParts = [
    ...DETAIL_LABELS.filter(([field]) => details[field] !== initial.details[field]).map(([, label]) => label),
    ...(teamChoice !== null && teamChoice !== storedTeamId ? ['team'] : []),
    ...charts.flatMap((chart) => CHART_FIELD_LABELS
      .filter(([field]) => chartChanged(chart, field))
      .map(([, label]) => `${initialCharts.get(chart.key)?.chart_name || 'new chart'} ${label}`)),
    ...(keptBefore.join() !== keptNow.join() ? ['chart order'] : []),
    ...charts.filter((c) => !initialCharts.has(c.key)).map((c) => `added ${c.chart_name || 'new chart'}`),
    ...initial.charts.filter((c) => !currentKeys.includes(c.key)).map((c) => `removed ${c.chart_name || 'new chart'}`),
  ];
  const isDirty = dirtyParts.length > 0;
  useUnsavedChanges(isDirty && !saving);

  const handleDiscard = () => {
    const d = initial.details;
    setName(d.name);
    setDescription(d.description);
    setCategoryVal(d.category);
    setVersion(d.version);
    setDefaultBranch(d.defaultBranch);
    setTeamChoice(null);
    setCharts(initial.charts);
    setRemovedChartIds([]);
    setOpenKey(initial.charts[0]?.key ?? null);
    // Closed cards have no editor to clear their errors.
    for (const key of Object.keys(editorErrors)) reportEditor(key, null);
    // A failed save can have changed some charts already: load what the server holds.
    if (serverChanged.current) setReloadCount((n) => n + 1);
    detailsHeadingRef.current?.focus();
  };

  const handleSave = async () => {
    const savedTemplate = await persist();
    if (!savedTemplate) return;
    if (hasRelease) {
      showInfo(SAVED_AS_DRAFT_MESSAGE);
    }
    navigate(`/templates/${savedTemplate.id}`);
  };

  const handleSaveAndPublish = async () => {
    const savedTemplate = await persist();
    if (!savedTemplate) return;
    try {
      setPublishTarget(await templateService.get(savedTemplate.id));
    } catch {
      setPublishTarget(savedTemplate);
    }
  };

  const handlePublishClosed = () => {
    if (!publishTarget) return;
    const targetId = publishTarget.id;
    setPublishTarget(null);
    if (hasRelease) {
      showInfo(SAVED_AS_DRAFT_MESSAGE);
    }
    navigate(`/templates/${targetId}`);
  };

  const handlePublished = (result: PublishTemplateResult, requestedVersion: string) => {
    if (!publishTarget) return;
    const targetId = publishTarget.id;
    const releasedVersion = result.template.published_version || requestedVersion;
    setPublishTarget(null);
    if (result.snapshotCreated) {
      showSuccess(`Published version ${releasedVersion}.`);
    } else {
      showInfo(`No changes since version ${releasedVersion}. No new version was created.`);
    }
    navigate(`/templates/${targetId}`);
  };

  if (loading) {
    return <LoadingState label="Loading template..." />;
  }

  const workingCopy = `Changes go into the working copy${version ? ` (v${version})` : ''}.`;
  const headerLine = !isEdit
    ? 'Save creates a draft. Publish to make it available to definitions.'
    : hasRelease
      ? `${workingCopy} Stacks keep using ${publishedVersion ? `v${publishedVersion}` : 'the released version'} until you publish.`
      : `${workingCopy} Publish to make it available to definitions.`;
  const publishNote = `Publishing makes ${version ? `v${version}` : 'the working copy'} the version new definitions get.${hasRelease ? ' Existing definitions are offered an upgrade.' : ''}`;
  const saveBlocked = saving || !name || hasEditorError;
  const fieldSx = (edited: boolean) => (edited ? editedFieldSx : undefined);

  return (
    <Box>
      <PageHeader
        title={isEdit ? 'Edit template' : 'New template'}
        description={headerLine}
        breadcrumbs={isEdit
          ? [{ label: 'Templates', to: '/templates' }, { label: initial.details.name || 'Template', to: `/templates/${id}` }, { label: 'Edit template' }]
          : [{ label: 'Templates', to: '/templates' }, { label: 'New template' }]}
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      <Paper component="section" aria-labelledby="template-details-title" sx={{ p: 3, mb: 3 }}>
        <Typography id="template-details-title" ref={detailsHeadingRef} tabIndex={-1} variant="h6" component="h2" sx={{ mb: 2 }}>Details</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
          <TextField label={editedLabel('Name', name !== initial.details.name)} sx={fieldSx(name !== initial.details.name)}
            value={name} onChange={(e) => setName(e.target.value)} required />
          <TextField
            label={editedLabel('Category', categoryVal !== initial.details.category)}
            sx={fieldSx(categoryVal !== initial.details.category)}
            value={categoryVal}
            onChange={(e) => setCategoryVal(e.target.value)}
            select
          >
            {CATEGORIES.map((c) => (
              <MenuItem key={c} value={c}>{c}</MenuItem>
            ))}
          </TextField>
          <TextField label={editedLabel('Description', description !== initial.details.description)}
            sx={{ gridColumn: { md: 'span 2' }, ...fieldSx(description !== initial.details.description) }}
            value={description} onChange={(e) => setDescription(e.target.value)} multiline rows={2} />
          <TextField label={editedLabel('Version', version !== initial.details.version)} sx={fieldSx(version !== initial.details.version)}
            value={version} onChange={(e) => setVersion(e.target.value)} />
          <TextField label={editedLabel('Default branch', defaultBranch !== initial.details.defaultBranch)}
            sx={fieldSx(defaultBranch !== initial.details.defaultBranch)}
            value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} />
          {showTeam && teams && <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} />}
        </Box>
      </Paper>

      <Paper sx={{ p: 3, mb: 3 }}>
        <Typography variant="h6" component="h2" sx={{ mb: 2 }}>Charts, in deploy order</Typography>

        {charts.length === 0 && (
          <Typography color="text.secondary" sx={{ mb: 2 }}>No charts added yet. Click "Add chart" to get started.</Typography>
        )}

        {charts.map((chart, index) => {
          const title = `${index + 1}. ${chart.chart_name || 'New chart'}`;
          const open = chart.key === openKey;
          const added = !initialCharts.has(chart.key);
          const changed = CHART_FIELD_LABELS.some(([field]) => chartChanged(chart, field));
          return (
            <Box key={chart.key} sx={{ mb: 2, px: 2, py: open ? 2 : 1.5, border: 1, borderColor: 'divider', borderRadius: 2 }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: open ? 2 : 0 }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography
                    variant="subtitle1"
                    component="h3"
                    tabIndex={-1}
                    ref={(el: HTMLElement | null) => { headingRefs.current[chart.key] = el; }}
                    sx={{ display: 'inline', fontWeight: 600, overflowWrap: 'anywhere' }}
                  >
                    {title}{(added || (!open && changed)) && <EditedTag />}
                  </Typography>
                  {!open && (
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1, overflowWrap: 'anywhere' }}>
                      {chartSummary(chart)}
                      {chartHasError(chart) && <Box component="span" sx={{ color: 'error.main', ml: 1 }}>YAML error</Box>}
                    </Typography>
                  )}
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap' }}>
                  {!open && (
                    <Button size="small" sx={cardActionSx} aria-label={`Edit ${title}`} onClick={() => { focusTarget.current = chart.key; setOpenKey(chart.key); }}>Edit</Button>
                  )}
                  {index > 0 && (
                    <Button size="small" sx={cardActionSx} disabled={saving} aria-label={`Move up ${title}`} onClick={() => moveChart(index, -1)}>Move up</Button>
                  )}
                  {index < charts.length - 1 && (
                    <Button size="small" sx={cardActionSx} disabled={saving} aria-label={`Move down ${title}`} onClick={() => moveChart(index, 1)}>Move down</Button>
                  )}
                  <Button size="small" color="error" sx={cardActionSx} disabled={saving} aria-label={`Remove ${title}`} onClick={() => removeChart(index)}>Remove</Button>
                </Box>
              </Box>
              {open && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, minmax(0, 1fr))' }, gap: 2 }}>
                    <TextField label={editedLabel('Chart name', chartChanged(chart, 'chart_name'))} sx={fieldSx(chartChanged(chart, 'chart_name'))} value={chart.chart_name} onChange={(e) => updateChart(index, 'chart_name', e.target.value)} required size="small" />
                    <TextField label={editedLabel('Repository URL', chartChanged(chart, 'repository_url'))} sx={fieldSx(chartChanged(chart, 'repository_url'))} value={chart.repository_url} onChange={(e) => updateChart(index, 'repository_url', e.target.value)} size="small" />
                    <TextField label={editedLabel('Chart version', chartChanged(chart, 'chart_version'))} sx={fieldSx(chartChanged(chart, 'chart_version'))} value={chart.chart_version} onChange={(e) => updateChart(index, 'chart_version', e.target.value)} size="small" />
                    <TextField label={editedLabel('Chart path', chartChanged(chart, 'chart_path'))} sx={fieldSx(chartChanged(chart, 'chart_path'))} value={chart.chart_path} onChange={(e) => updateChart(index, 'chart_path', e.target.value)} size="small" />
                    <TextField label={editedLabel('Source repo URL', chartChanged(chart, 'source_repo_url'))} sx={fieldSx(chartChanged(chart, 'source_repo_url'))} value={chart.source_repo_url} onChange={(e) => updateChart(index, 'source_repo_url', e.target.value)} size="small" />
                  </Box>
                  <FormControlLabel
                    control={<Checkbox checked={chart.required} onChange={(e) => updateChart(index, 'required', e.target.checked)} />}
                    label={editedLabel('Required: definitions cannot remove this chart', chartChanged(chart, 'required'))}
                  />
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
                    <YamlEditor
                      label="Default values (YAML)"
                      labelEnd={chartChanged(chart, 'default_values') ? <EditedTag /> : undefined}
                      value={chart.default_values}
                      onChange={(val) => updateChart(index, 'default_values', val)}
                      onValidationChange={(message) => reportEditor(`${chart.key}:default_values`, message)}
                      height="200px"
                    />
                    <YamlEditor
                      label="Locked values (YAML)"
                      labelEnd={chartChanged(chart, 'locked_values') ? <EditedTag /> : undefined}
                      value={chart.locked_values}
                      onChange={(val) => updateChart(index, 'locked_values', val)}
                      onValidationChange={(message) => reportEditor(`${chart.key}:locked_values`, message)}
                      height="200px"
                    />
                  </Box>
                </Box>
              )}
            </Box>
          );
        })}

        <Button ref={addChartRef} variant="outlined" startIcon={<AddIcon />} onClick={addChart} disabled={saving}>Add chart</Button>
      </Paper>

      {isDirty && (
        <BottomBar
          label="Page actions"
          summary={`Unsaved changes: ${dirtyParts.join(', ')}`}
          warning={hasEditorError ? EDITOR_ERROR_HINT : publishNote}
          actions={[
            { label: 'Discard', onClick: handleDiscard, disabled: saving },
            { label: 'Save draft', onClick: handleSave, disabled: saveBlocked },
          ]}
          mainAction={{ label: 'Save and publish', onClick: handleSaveAndPublish, disabled: saveBlocked }}
        />
      )}

      {publishTarget && (
        <PublishDialog
          open
          template={publishTarget}
          onClose={handlePublishClosed}
          onPublished={handlePublished}
        />
      )}
    </Box>
  );
};

export default Builder;
