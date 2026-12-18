import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Box,
  Typography,
  TextField,
  Paper,
  Alert,
  Switch,
  FormControlLabel,
} from '@mui/material';
import { templateService } from '../../api/client';
import { useTeams } from '../../hooks/useTeams';
import type { StackTemplate, TemplateChartConfig } from '../../types';
import TeamSelect from '../../components/TeamSelect';
import { defaultTeamId } from '../../utils/teamDefault';
import YamlEditor from '../../components/YamlEditor';
import PageHeader from '../../components/PageHeader';
import BottomBar from '../../components/BottomBar';
import { useEditorErrors, EDITOR_ERROR_HINT } from '../../hooks/useEditorErrors';
import { describeApiError } from '../../utils/apiError';
import LoadingState from '../../components/LoadingState';
import { trackRecentTemplate } from '../../utils/recentTemplates';
import {
  isNoPublishedVersionError,
  NO_PUBLISHED_VERSION_MESSAGE,
  UNPUBLISHED_TEMPLATE_MESSAGE,
} from '../../utils/templateVersion';

interface ChartOverride {
  chart: TemplateChartConfig;
  values: string;
  enabled: boolean;
}

const Instantiate = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [template, setTemplate] = useState<StackTemplate | null>(null);
  const [defName, setDefName] = useState('');
  const [defDescription, setDefDescription] = useState('');
  const [chartOverrides, setChartOverrides] = useState<ChartOverride[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors: editorErrors, report: reportEditor } = useEditorErrors();
  // An excluded chart or an unchanged default is not sent, so its error does not count.
  const hasEditorError = chartOverrides.some(
    (co, i) => co.enabled && co.values !== co.chart.default_values && Boolean(editorErrors[`${i}:values`]),
  );
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  // The field is hidden and the request omits team_id until the list loads, so the server keeps
  // the team of the template (#120). An instantiate has no creator rule: no own teams.
  const { teams, showTeam } = useTeams({ mine: false });
  // null: the user has not picked a team. The field shows the team of the template.
  const [teamChoice, setTeamChoice] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    // Ignore a stale response. React StrictMode (development) runs this
    // effect twice; a late second response overwrote the name the user had
    // already typed.
    let stale = false;
    const fetchTemplate = async () => {
      try {
        const data = await templateService.get(id);
        if (stale) return;
        setTemplate(data);
        setDefName(`${data.name} - My Stack`);
        setDefDescription(data.description);
        // Show what users get: the release charts. Fall back to the working
        // copy only when there is no release (the API then rejects the submit).
        const charts = Array.isArray(data.published_charts) ? data.published_charts : data.charts;
        if (charts) {
          setChartOverrides(
            charts.map((chart) => ({
              chart,
              values: chart.default_values,
              enabled: chart.required || true,
            }))
          );
        }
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
  }, [id]);

  const teamValue = teamChoice ?? (showTeam && teams ? defaultTeamId(template?.team_id, teams, []) : '');

  const updateOverride = (index: number, values: string) => {
    setChartOverrides((prev) =>
      prev.map((co, i) => (i === index ? { ...co, values } : co))
    );
  };

  const toggleChart = (index: number) => {
    setChartOverrides((prev) =>
      prev.map((co, i) => {
        if (i !== index) return co;
        if (co.chart.required) return co;
        return { ...co, enabled: !co.enabled };
      })
    );
  };

  /** Create the definition, then open its edit page or, with `addStack`, New stack. */
  const handleInstantiate = async (addStack = false) => {
    if (!id) return;
    setError(null);
    setSaving(true);
    try {
      const overridesMap: Record<string, string> = {};
      chartOverrides
        .filter((co) => co.enabled)
        .forEach((co) => {
          if (co.values !== co.chart.default_values) {
            // Key by chart name: the API accepts names, and legacy release
            // charts can lack IDs.
            overridesMap[co.chart.chart_name] = co.values;
          }
        });

      const excluded = chartOverrides.filter((co) => !co.enabled).map((co) => co.chart.chart_name);
      const definition = await templateService.instantiate(id, {
        name: defName,
        description: defDescription,
        chart_overrides: Object.keys(overridesMap).length > 0 ? overridesMap : undefined,
        ...(excluded.length > 0 ? { excluded_charts: excluded } : {}),
        ...(showTeam ? { team_id: teamValue } : {}),
      });
      // Track in recently used templates
      if (template) {
        trackRecentTemplate({ id: template.id, name: template.name });
      }
      navigate(addStack ? `/stack-instances/new?definition=${definition.id}` : `/stack-definitions/${definition.id}/edit`);
    } catch (err) {
      setError(isNoPublishedVersionError(err) ? NO_PUBLISHED_VERSION_MESSAGE : await describeApiError(err, 'Failed to instantiate template'));
    } finally {
      setSaving(false);
    }
  };

  /** True when the API reports that the template has no release. */
  const noRelease = Boolean(
    template
    && (template.is_published === false || template.published_charts === null || template.published_version === null),
  );

  if (loading) {
    return <LoadingState label="Loading template..." />;
  }

  if (error && !template) {
    return <Alert severity="error">{error}</Alert>;
  }

  const name = template?.name ?? '';
  const included = chartOverrides.filter((co) => co.enabled).length;
  const quoted = defName.trim() ? ` “${defName.trim()}”` : '';
  const createBlocked = saving || !defName.trim() || noRelease || hasEditorError;

  return (
    <Box>
      <PageHeader
        title={`Use ${name}`}
        description={`This creates a stack definition from ${template?.published_version ? `template v${template.published_version}` : 'the template'}. You then create stacks from the definition.`}
        breadcrumbs={[{ label: 'Templates', to: '/templates' }, { label: name, to: `/templates/${id}` }, { label: `Use ${name}` }]}
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {noRelease && !error && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {template?.is_published === false && template.published_version
            ? UNPUBLISHED_TEMPLATE_MESSAGE
            : NO_PUBLISHED_VERSION_MESSAGE}
        </Alert>
      )}

      <Paper component="section" aria-labelledby="definition-title" sx={{ p: 3, mb: 3 }}>
        <Typography id="definition-title" variant="h6" component="h2" sx={{ mb: 2 }}>Definition</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
          <TextField
            label="Definition name"
            value={defName}
            onChange={(e) => setDefName(e.target.value)}
            onBlur={() => setTouched((prev) => ({ ...prev, defName: true }))}
            required
            error={touched.defName === true && !defName.trim()}
            helperText={touched.defName === true && !defName.trim() ? 'Definition name is required' : undefined}
          />
          <TextField
            label="Description"
            value={defDescription}
            onChange={(e) => setDefDescription(e.target.value)}
            multiline
            maxRows={4}
          />
          {showTeam && teams && <TeamSelect teams={teams} value={teamValue} onChange={setTeamChoice} />}
        </Box>
      </Paper>

      {chartOverrides.map((co, index) => {
        const titleId = `chart-${index}-title`;
        const reasonId = `chart-${index}-required`;
        return (
          <Paper key={co.chart.id || co.chart.chart_name} component="section" aria-labelledby={titleId} sx={{ p: 3, mb: 2 }}>
            <Typography id={titleId} variant="h6" component="h2" sx={{ mb: 1 }}>{index + 1}. {co.chart.chart_name}</Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mb: co.enabled ? 2 : 0 }}>
              <FormControlLabel
                control={(
                  <Switch
                    checked={co.enabled}
                    disabled={co.chart.required}
                    onChange={() => toggleChart(index)}
                    slotProps={{ input: co.chart.required ? { 'aria-describedby': reasonId } : {} }}
                  />
                )}
                label="Include"
              />
              {co.chart.required && (
                <Typography id={reasonId} variant="body2" color="text.secondary">Required by the template</Typography>
              )}
            </Box>

            {co.enabled && (
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: co.chart.locked_values ? 'repeat(2, minmax(0, 1fr))' : '1fr' }, gap: 2 }}>
                <YamlEditor
                  label="Values (YAML)"
                  value={co.values}
                  onChange={(val) => updateOverride(index, val)}
                  onValidationChange={(message) => reportEditor(`${index}:values`, message)}
                  height="250px"
                />
                {co.chart.locked_values && (
                  <Box>
                    <YamlEditor
                      label="Locked values"
                      value={co.chart.locked_values}
                      onChange={() => {}}
                      readOnly
                      height="250px"
                    />
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                      Set by the template. Stacks cannot change these.
                    </Typography>
                  </Box>
                )}
              </Box>
            )}
          </Paper>
        );
      })}

      <BottomBar
        label="Page actions"
        summary={`Create definition${quoted} with ${included} ${included === 1 ? 'chart' : 'charts'}`}
        warning={hasEditorError ? EDITOR_ERROR_HINT : undefined}
        actions={[
          { label: 'Cancel', onClick: () => navigate(`/templates/${id}`) },
          { label: 'Create definition', onClick: () => handleInstantiate(), disabled: createBlocked },
        ]}
        mainAction={{ label: 'Create and add a stack', onClick: () => handleInstantiate(true), disabled: createBlocked }}
      />
    </Box>
  );
};

export default Instantiate;
