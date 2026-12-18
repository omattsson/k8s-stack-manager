import { useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import {
  Box,
  Typography,
  TextField,
  Button,
  Paper,
  Alert,
  Chip,
  Link,
  Menu,
  MenuItem,
} from '@mui/material';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import { AuditHistorySection } from '../../components/AuditHistory';
import AddIcon from '@mui/icons-material/Add';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import { definitionService, templateService } from '../../api/client';
import { useTeams } from '../../hooks/useTeams';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { hasAtLeastRole } from '../../utils/roles';
import type { StackDefinition, ChartConfig, UpgradeCheckResponse } from '../../types';
import PageHeader from '../../components/PageHeader';
import BottomBar from '../../components/BottomBar';
import EditedTag, { editedFieldSx } from '../../components/EditedTag';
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
}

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
});

/** One-line summary of a closed chart card. */
const chartSummary = (chart: ChartFormData): string => {
  const ref = [chart.repository_url.replace(/\/+$/, ''), chart.chart_path].filter(Boolean).join('/');
  return [ref || 'No chart set', chart.chart_version && `version ${chart.chart_version}`].filter(Boolean).join(', ');
};

// 44 px targets below md, as the other text actions of the epic.
const cardActionSx = { minHeight: { xs: 44, md: 'auto' }, minWidth: { xs: 44, md: 'auto' } };

/** Template rules for one chart, from the latest template version. */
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

interface Details {
  name: string;
  description: string;
  defaultBranch: string;
}

const DETAIL_LABELS: [keyof Details, string][] = [['name', 'name'], ['description', 'description'], ['defaultBranch', 'default branch']];
const CHART_FIELD_LABELS: [keyof Omit<ChartFormData, 'key' | 'id'>, string][] = [
  ['chart_name', 'chart name'], ['repository_url', 'repository URL'], ['chart_version', 'chart version'],
  ['chart_path', 'chart path'], ['source_repo_url', 'source repo URL'], ['default_values', 'default values'],
];

// An editor that only reformats line endings or trailing space makes no change.
const sameText = (a: string, b: string) => {
  const norm = (v: string) => v.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  return norm(a) === norm(b);
};

/** A label with the Edited tag while the field differs from the loaded value. */
const editedLabel = (label: string, edited: boolean) => <>{label}{edited && <EditedTag />}</>;
const fieldSx = (edited: boolean) => (edited ? editedFieldSx : undefined);

const DefinitionForm = () => {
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
  /** Chart versions of the linked template version, by chart name. */
  const [pinnedVersions, setPinnedVersions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Errors are keyed `${chart.key}:default_values`, so they stay with a chart that moves.
  const { errors: editorErrors, report: reportEditor } = useEditorErrors();
  /** Key of the one chart card that is open. */
  const [openKey, setOpenKey] = useState<string | null>(null);
  const headingRefs = useRef<Record<string, HTMLElement | null>>({});
  const addChartRef = useRef<HTMLButtonElement | null>(null);
  /** Chart key whose heading gets focus after the next render, or ADD_CHART. */
  const focusTarget = useRef<string | null>(null);
  // Values as stored on the server: the API checks only a changed value on update (#756).
  const storedValues = useRef<Record<string, string>>({});
  // The definition that a failed save already created: a retry updates it.
  const createdId = useRef<string | null>(null);
  const chartHasError = (chart: ChartFormData) => {
    if (!editorErrors[`${chart.key}:default_values`]) return false;
    const stored = chart.id ? storedValues.current[chart.id] : undefined;
    return stored === undefined || stored !== chart.default_values;
  };
  const hasEditorError = charts.some(chartHasError);

  useEffect(() => {
    if (!focusTarget.current) return;
    if (focusTarget.current === ADD_CHART) addChartRef.current?.focus();
    else headingRefs.current[focusTarget.current]?.focus();
    focusTarget.current = null;
  }, [charts, openKey]);
  const [exporting, setExporting] = useState(false);
  const [upgradeDialogOpen, setUpgradeDialogOpen] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  /** Values when the page opened: the Edited markers and the bar compare with these. */
  const [initial, setInitial] = useState<{ details: Details; charts: ChartFormData[] }>({
    details: { name: '', description: '', defaultBranch: 'master' },
    charts: [],
  });
  const detailsHeadingRef = useRef<HTMLHeadingElement | null>(null);
  // Set once a save changed the server: Discard must then reload, not reset.
  const serverChanged = useRef(false);
  const [reloadCount, setReloadCount] = useState(0);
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

  const details: Details = { name, description, defaultBranch };
  const detailChanged = (field: keyof Details) => !sameText(details[field], initial.details[field]);
  const initialCharts = new Map(initial.charts.map((c) => [c.key, c]));
  const chartChanged = (chart: ChartFormData, field: keyof ChartFormData) => {
    const before = initialCharts.get(chart.key);
    return before !== undefined && !sameText(before[field] ?? '', chart[field] ?? '');
  };
  const currentKeys = charts.map((c) => c.key);
  const keptBefore = initial.charts.map((c) => c.key).filter((k) => currentKeys.includes(k));
  const keptNow = currentKeys.filter((k) => initialCharts.has(k));
  const dirtyParts = [
    ...DETAIL_LABELS.filter(([field]) => detailChanged(field)).map(([, label]) => label),
    ...(teamChanged ? ['team'] : []),
    ...charts.flatMap((chart) => CHART_FIELD_LABELS
      .filter(([field]) => chartChanged(chart, field))
      .map(([, label]) => `${initialCharts.get(chart.key)?.chart_name || 'new chart'} ${label}`)),
    ...(keptBefore.join() !== keptNow.join() ? ['chart order'] : []),
    ...charts.filter((c) => !initialCharts.has(c.key)).map((c) => `added ${c.chart_name || 'new chart'}`),
    ...initial.charts.filter((c) => !currentKeys.includes(c.key)).map((c) => `removed ${c.chart_name || 'new chart'}`),
  ];
  const isDirty = dirtyParts.length > 0;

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
        serverChanged.current = false;
        const loadedCharts = [...(data.charts ?? [])]
          .sort((a, b) => (a.deploy_order ?? 0) - (b.deploy_order ?? 0) || (a.chart_name ?? '').localeCompare(b.chart_name ?? ''))
          .map(toChartFormData);
        setName(data.name ?? '');
        setDescription(data.description ?? '');
        setDefaultBranch(data.default_branch ?? '');
        setSourceTemplateId(data.source_template_id);
        setSourceTemplateVersion(data.source_template_version);
        setInstanceCount(data.instance_count);
        setStoredTeamId(data.team_id);
        storedValues.current = Object.fromEntries(loadedCharts.map((c) => [c.id, c.default_values]));
        setCharts(loadedCharts);
        setOpenKey(loadedCharts[0]?.key ?? null);
        setInitial({
          details: { name: data.name ?? '', description: data.description ?? '', defaultBranch: data.default_branch ?? '' },
          charts: loadedCharts,
        });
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
  }, [id, reloadCount]);

  // Required charts and locked values come from the latest version, as the API
  // and the deploy apply them (releasedTemplateCharts); the name and the chart
  // version pins come from the linked version. Best effort: the page works without them.
  useEffect(() => {
    setSourceTemplateName(undefined);
    setTemplateCharts([]);
    setPinnedVersions({});
    setUpgrade(null);
    if (!id || !sourceTemplateId) return;
    let stale = false;
    (async () => {
      try {
        // Newest first, as the API lists them.
        const versions = await templateService.listVersions(sourceTemplateId);
        const latest = versions[0];
        const linked = versions.find((v) => v.version === sourceTemplateVersion);
        if (!latest || stale) return;
        // shortcut: a snapshot before schema 1 has no chart rules (the API then reads the working copy); rare legacy data.
        const [latestVersion, linkedVersion] = await Promise.all([
          templateService.getVersion(sourceTemplateId, latest.id),
          linked && linked.id !== latest.id ? templateService.getVersion(sourceTemplateId, linked.id) : undefined,
        ]);
        if (stale) return;
        const linkedSnapshot = linked ? (linkedVersion ?? latestVersion).snapshot : undefined;
        setSourceTemplateName((linkedSnapshot ?? latestVersion.snapshot)?.template.name);
        setTemplateCharts((latestVersion.snapshot?.charts ?? []).map((c) => ({
          chart_name: c.chart_name, required: c.is_required, locked_values: c.locked_values,
        })));
        setPinnedVersions(Object.fromEntries((linkedSnapshot?.charts ?? [])
          .filter((c) => c.chart_version)
          .map((c) => [c.chart_name, c.chart_version as string])));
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
    const chart = emptyChart();
    focusTarget.current = chart.key;
    setCharts([...charts, chart]);
    setOpenKey(chart.key);
  };

  const removeChart = (index: number) => {
    const removed = charts[index];
    if (removed.id) {
      const removedId = removed.id;
      setRemovedChartIds((prev) => (prev.includes(removedId) ? prev : [...prev, removedId]));
    }
    focusTarget.current = (charts[index + 1] ?? charts[index - 1])?.key ?? ADD_CHART;
    setCharts(charts.filter((_c, i) => i !== index));
    // A closed card has no editor to clear its own error.
    reportEditor(`${removed.key}:default_values`, null);
  };

  const moveChart = (index: number, by: -1 | 1) => {
    const next = [...charts];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    focusTarget.current = charts[index].key;
    setCharts(next);
  };

  const updateChart = (index: number, field: keyof ChartFormData, value: string) => {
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
        serverChanged.current = true;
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
      for (const [index, chart] of charts.entries()) {
        const chartData = {
          chart_name: chart.chart_name,
          repository_url: chart.repository_url,
          source_repo_url: chart.source_repo_url,
          chart_path: chart.chart_path,
          chart_version: chart.chart_version,
          default_values: chart.default_values,
          deploy_order: index + 1,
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

      // A new definition opens in edit mode, so the next change is an update.
      if (isEdit) navigate('/stack-definitions');
      else navigate(`/stack-definitions/${saved.id}/edit`, { replace: true });
    } catch (err) {
      setError(await describeApiError(err, 'Failed to save definition'));
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    // A failed create left a definition on the server: open it.
    if (createdId.current) {
      navigate(`/stack-definitions/${createdId.current}/edit`, { replace: true });
      return;
    }
    setError(null);
    const d = initial.details;
    setName(d.name);
    setDescription(d.description);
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
        <Typography id="definition-details-heading" ref={detailsHeadingRef} tabIndex={-1} variant="h6" component="h2" gutterBottom>Details</Typography>
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
          <TextField
            label={editedLabel('Name', detailChanged('name'))}
            sx={fieldSx(detailChanged('name'))}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => setTouched((prev) => ({ ...prev, name: true }))}
            required
            fullWidth
            error={touched.name === true && !name.trim()}
            helperText={touched.name === true && !name.trim() ? 'Name is required' : undefined}
          />
          <TextField label={editedLabel('Default branch', detailChanged('defaultBranch'))} sx={fieldSx(detailChanged('defaultBranch'))}
            value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} fullWidth />
          <TextField
            label={editedLabel('Description', detailChanged('description'))}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            fullWidth
            multiline
            rows={2}
            sx={{ gridColumn: { md: 'span 2' }, ...fieldSx(detailChanged('description')) }}
          />
          {showTeam && teams && (
            <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} />
          )}
        </Box>
      </Paper>

      <Paper component="section" aria-labelledby="definition-charts-heading" sx={{ p: 3, mb: 3 }}>
        <Typography id="definition-charts-heading" variant="h6" component="h2" sx={{ mb: 2 }}>Charts, in deploy order</Typography>
        {!canManageCharts && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Only devops and admin users can add or remove charts or change a chart source.
          </Typography>
        )}

        {charts.length === 0 && (
          <Typography color="text.secondary" sx={{ mb: 2 }}>No charts added yet.</Typography>
        )}

        {charts.map((chart, index) => {
          const rule = templateCharts.find((tc) => tc.chart_name === chart.chart_name);
          const isRequired = rule?.required === true;
          const lockedValues = rule?.locked_values || '';
          const pin = pinnedVersions[chart.chart_name];
          const pinned = pin && pin !== chart.chart_version ? `Template v${sourceTemplateVersion} pins ${pin}` : undefined;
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
                  {isRequired && <Chip label="Required by template" size="small" variant="outlined" sx={{ ml: 1 }} />}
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
                  {canManageCharts && !isRequired && (
                    <Button size="small" color="error" sx={cardActionSx} disabled={saving} aria-label={`Remove ${title}`} onClick={() => removeChart(index)}>Remove</Button>
                  )}
                </Box>
              </Box>
              {open && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(3, minmax(0, 1fr))' }, gap: 2 }}>
                    <TextField label={editedLabel('Chart name', chartChanged(chart, 'chart_name'))} sx={fieldSx(chartChanged(chart, 'chart_name'))} value={chart.chart_name} onChange={(e) => updateChart(index, 'chart_name', e.target.value)} disabled={!canManageCharts} required size="small" />
                    <TextField label={editedLabel('Repository URL', chartChanged(chart, 'repository_url'))} sx={fieldSx(chartChanged(chart, 'repository_url'))} value={chart.repository_url} onChange={(e) => updateChart(index, 'repository_url', e.target.value)} disabled={!canManageCharts} size="small" />
                    <TextField label={editedLabel('Chart version', chartChanged(chart, 'chart_version'))} sx={fieldSx(chartChanged(chart, 'chart_version'))} value={chart.chart_version} onChange={(e) => updateChart(index, 'chart_version', e.target.value)} disabled={!canManageCharts} helperText={pinned} size="small" />
                    <TextField label={editedLabel('Chart path', chartChanged(chart, 'chart_path'))} sx={fieldSx(chartChanged(chart, 'chart_path'))} value={chart.chart_path} onChange={(e) => updateChart(index, 'chart_path', e.target.value)} disabled={!canManageCharts} size="small" />
                    <TextField label={editedLabel('Source repo URL', chartChanged(chart, 'source_repo_url'))} sx={fieldSx(chartChanged(chart, 'source_repo_url'))} value={chart.source_repo_url} onChange={(e) => updateChart(index, 'source_repo_url', e.target.value)} size="small" />
                  </Box>
                  <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: lockedValues ? 'repeat(2, minmax(0, 1fr))' : '1fr' }, gap: 2 }}>
                    <YamlEditor
                      label="Default values (YAML)"
                      labelEnd={chartChanged(chart, 'default_values') ? <EditedTag /> : undefined}
                      value={chart.default_values}
                      onChange={(val) => updateChart(index, 'default_values', val)}
                      onValidationChange={(message) => reportEditor(`${chart.key}:default_values`, message)}
                      height="200px"
                    />
                    {lockedValues && (
                      <YamlEditor label="Locked by the template" value={lockedValues} onChange={() => {}} readOnly height="200px" />
                    )}
                  </Box>
                </Box>
              )}
            </Box>
          );
        })}

        {canManageCharts && (
          <Button ref={addChartRef} variant="outlined" startIcon={<AddIcon />} onClick={addChart} disabled={saving}>Add chart</Button>
        )}
      </Paper>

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

      {isDirty && (
        <BottomBar
          label="Page actions"
          summary={`Unsaved changes: ${dirtyParts.join(', ')}`}
          warning={hasEditorError
            ? EDITOR_ERROR_HINT
            : instanceCount
              ? `${instanceCount === 1 ? '1 stack uses' : `${instanceCount} stacks use`} this definition. Running stacks change only when they deploy again.`
              : undefined}
          actions={[{ label: 'Discard', onClick: handleDiscard, disabled: saving }]}
          mainAction={{ label: 'Save', onClick: handleSave, disabled: saving || !name.trim() || hasEditorError }}
        />
      )}
    </Box>
  );
};

// /new and /:id/edit render this in one place: the key gives each definition a fresh form.
const Form = () => {
  const { id } = useParams<{ id: string }>();
  return <DefinitionForm key={id ?? 'new'} />;
};

export default Form;
