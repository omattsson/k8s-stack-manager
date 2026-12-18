import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Box,
  Typography,
  Button,
  Alert,
  Tabs,
  Tab,
  Autocomplete,
  TextField,
  FormControlLabel,
  Switch,
} from '@mui/material';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import EmptyState from '../../components/EmptyState';
import { instanceService } from '../../api/client';
import { useNotification } from '../../context/NotificationContext';
import type {
  StackInstance,
  CompareInstancesResponse,
  CompareChartDiff,
} from '../../types';
import ThemedDiffViewer from '../../components/ThemedDiffViewer';
import TeamBadge from '../../components/TeamBadge';
import { countChangedLines } from '../../utils/countChangedLines';

const getTabLabel = (chart: CompareChartDiff): string => {
  // null means the chart is not on that side; an empty string is a chart with no values.
  if (chart.left_values == null) return `${chart.chart_name} (right only)`;
  if (chart.right_values == null) return `${chart.chart_name} (left only)`;
  if (!chart.has_differences) return `${chart.chart_name} (no changes)`;
  const n = countChangedLines(chart.left_values ?? '', chart.right_values ?? '');
  return `${chart.chart_name} (${n} ${n === 1 ? 'change' : 'changes'})`;
};

const optionLabel = (option: StackInstance) =>
  option.owner_username ? `${option.name} (${option.owner_username})` : option.name;

interface PickerProps {
  label: string;
  instances: StackInstance[];
  value: StackInstance | null;
  onChange: (id: string | null) => void;
}

/** One stack picker with the definition, branch and owner of the picked stack under it. */
const Picker = ({ label, instances, value, onChange }: PickerProps) => (
  <Box sx={{ flex: 1, minWidth: 0 }}>
    <Autocomplete
      options={instances}
      getOptionLabel={optionLabel}
      value={value}
      onChange={(_e, v) => onChange(v?.id ?? null)}
      renderInput={(params) => <TextField {...params} label={label} size="small" />}
      // Names are unique only with UNIQUE_INSTANCE_NAMES: key by id and show the namespace.
      renderOption={({ key: _key, ...props }, option) => (
        <Box component="li" key={option.id} {...props}>
          <Box>
            <Typography variant="body2">{optionLabel(option)}</Typography>
            <Typography variant="caption" color="text.secondary">
              {option.branch} · {option.namespace}
            </Typography>
          </Box>
        </Box>
      )}
      isOptionEqualToValue={(option, v) => option.id === v.id}
    />
    {value && (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5, flexWrap: 'wrap' }}>
        <Typography variant="caption" color="text.secondary">
          {[value.definition_name, value.branch, value.owner_username].filter(Boolean).join(' · ')}
        </Typography>
        <TeamBadge teamName={value.team_name} />
      </Box>
    )}
  </Box>
);

const Compare = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { showError } = useNotification();

  const [instances, setInstances] = useState<StackInstance[]>([]);
  const [loadingInstances, setLoadingInstances] = useState(true);
  const [leftId, setLeftId] = useState<string | null>(searchParams.get('left'));
  const [rightId, setRightId] = useState<string | null>(searchParams.get('right'));
  const [result, setResult] = useState<CompareInstancesResponse | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [showUnchanged, setShowUnchanged] = useState(false);

  useEffect(() => {
    const fetchInstances = async () => {
      try {
        const data = await instanceService.listAll();
        setInstances(data || []);
      } catch {
        showError('Failed to load the stack list');
      } finally {
        setLoadingInstances(false);
      }
    };
    fetchInstances();
  }, [showError]);

  const runComparison = useCallback(async (left: string, right: string) => {
    setComparing(true);
    setCompareError(null);
    setResult(null);
    try {
      const data = await instanceService.compareInstances(left, right);
      setResult(data);
    } catch {
      setCompareError('Failed to compare stacks. Please try again.');
    } finally {
      setComparing(false);
    }
  }, []);

  // Auto-trigger comparison if URL has both params and instances are loaded
  const hasAutoTriggered = useRef(false);
  useEffect(() => {
    if (!loadingInstances && leftId && rightId && !hasAutoTriggered.current) {
      hasAutoTriggered.current = true;
      runComparison(leftId, rightId);
    }
  }, [loadingInstances, leftId, rightId, runComparison]);

  const handleCompare = () => {
    if (!leftId || !rightId) return;
    // A new comparison starts on its first chart.
    setSearchParams({ left: leftId, right: rightId });
    runComparison(leftId, rightId);
  };

  const charts = result?.charts ?? [];
  const activeTab = Math.max(0, charts.findIndex((c) => c.chart_name === searchParams.get('chart')));
  const activeChart = charts[activeTab];

  const selectChart = (index: number) => {
    setSearchParams((p) => {
      p.set('chart', charts[index].chart_name);
      return p;
    }, { replace: true });
  };

  const leftInstance = instances.find((i) => i.id === leftId) ?? null;
  const rightInstance = instances.find((i) => i.id === rightId) ?? null;

  if (loadingInstances) {
    return <LoadingState label="Loading stacks..." />;
  }

  return (
    <Box>
      <PageHeader
        title="Compare stacks"
        description="See how the merged values of two stacks differ, chart by chart."
        breadcrumbs={[{ label: 'Stacks', to: '/' }, { label: 'Compare stacks' }]}
      />

      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 2, mb: 3, alignItems: { xs: 'stretch', sm: 'flex-start' } }}>
        <Picker label="Left" instances={instances} value={leftInstance} onChange={(id) => { setLeftId(id); setResult(null); }} />
        <Picker label="Right" instances={instances} value={rightInstance} onChange={(id) => { setRightId(id); setResult(null); }} />
        <Button
          variant="contained"
          startIcon={<CompareArrowsIcon />}
          onClick={handleCompare}
          disabled={!leftId || !rightId || leftId === rightId || comparing}
        >
          Compare
        </Button>
      </Box>

      {leftId && rightId && leftId === rightId && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Pick two different stacks to compare.
        </Alert>
      )}

      {comparing && <LoadingState label="Comparing stacks..." />}

      {compareError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {compareError}
        </Alert>
      )}

      {!comparing && !compareError && !result && <EmptyState title="Pick two stacks to compare" />}

      {result && charts.length === 0 && <Alert severity="info">No charts found for comparison.</Alert>}

      {result && activeChart && (
        <Box>
          <Tabs
            value={activeTab}
            onChange={(_e, index: number) => selectChart(index)}
            variant="scrollable"
            scrollButtons="auto"
            sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}
          >
            {charts.map((chart, index) => (
              <Tab
                key={chart.chart_name}
                label={getTabLabel(chart)}
                id={`chart-tab-${index}`}
                aria-controls="chart-tabpanel"
              />
            ))}
          </Tabs>

          <Box
            role="tabpanel"
            id="chart-tabpanel"
            aria-labelledby={`chart-tab-${activeTab}`}
            sx={{ border: 1, borderColor: 'divider', borderRadius: 1, minWidth: 0 }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap', px: 2, py: 1, borderBottom: 1, borderColor: 'divider' }}>
              <Typography variant="body2" color="text.secondary">
                Merged values: shared values, then chart defaults, then stack overrides, then locked template values
              </Typography>
              <FormControlLabel
                control={<Switch checked={showUnchanged} onChange={(e) => setShowUnchanged(e.target.checked)} />}
                label="Show unchanged lines"
              />
            </Box>
            <Box sx={{ overflow: 'auto' }}>
              <ThemedDiffViewer
                oldValue={activeChart.left_values ?? ''}
                newValue={activeChart.right_values ?? ''}
                splitView={false}
                // One column draws only leftTitle.
                leftTitle={`Left: ${result.left.name} · Right: ${result.right.name}`}
                showDiffOnly={!showUnchanged}
                extraLinesSurroundingDiff={0}
              />
            </Box>
          </Box>
        </Box>
      )}
    </Box>
  );
};

export default Compare;
