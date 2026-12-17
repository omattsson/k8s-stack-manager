import { useState, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Tabs,
  Tab,
  Chip,
  Alert,
  CircularProgress,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import ThemedDiffViewer from '../ThemedDiffViewer';
import { instanceService } from '../../api/client';
import type { DeployPreviewResponse, ChartDeployPreview } from '../../types';

interface DeployPreviewDialogProps {
  open: boolean;
  instanceId: string | number;
  instanceName: string;
  onConfirm: () => void;
  onClose: () => void;
}

const DeployPreviewDialog = ({
  open,
  instanceId,
  instanceName,
  onConfirm,
  onClose,
}: DeployPreviewDialogProps) => {
  // Side by side needs the width of a desktop; a phone gets one column.
  const theme = useTheme();
  const splitView = useMediaQuery(theme.breakpoints.up('md'));
  const [preview, setPreview] = useState<DeployPreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState(0);

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setLoading(true);
    setError(null);
    setPreview(null);
    setActiveTab(0);

    instanceService
      .deployPreview(instanceId)
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch(() => {
        if (!cancelled) setError('Failed to load deploy preview');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [open, instanceId]);

  const chartsWithChanges = useMemo(
    () => (preview?.charts ?? []).filter((c) => c.has_changes),
    [preview],
  );

  const chartsUnchanged = useMemo(
    () => (preview?.charts ?? []).filter((c) => !c.has_changes),
    [preview],
  );

  const activeChart: ChartDeployPreview | undefined = chartsWithChanges[activeTab];
  // The API sends empty previous values for a chart that was never deployed (#755).
  // shortcut: a chart deployed with empty values also reads as new; add an API flag if that matters.
  const firstDeploy = !!preview?.charts.length && preview.charts.every((c) => !c.previous_values);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="lg"
      // A diff fills the screen height; loading, error and no changes stay small (#755).
      slotProps={{ paper: { sx: { height: activeChart ? '100%' : undefined } } }}
    >
      <DialogTitle>{firstDeploy ? 'First deploy' : 'Review Changes'} — {instanceName}</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column' }}>
        {loading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
            <CircularProgress />
          </Box>
        )}

        {error && (
          <Alert severity="warning">
            Failed to load deploy preview. You can still proceed with deployment.
          </Alert>
        )}

        {preview && !loading && !error && (
          <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            {/* Summary chips */}
            <Box sx={{ display: 'flex', gap: 1, mb: 2, flexWrap: 'wrap' }}>
              {chartsWithChanges.length > 0 && (
                <Chip
                  label={`${chartsWithChanges.length} chart${chartsWithChanges.length > 1 ? 's' : ''} changed`}
                  color="warning"
                  size="small"
                  variant="outlined"
                />
              )}
              {chartsUnchanged.length > 0 && (
                <Chip
                  label={`${chartsUnchanged.length} unchanged`}
                  color="success"
                  size="small"
                  variant="outlined"
                />
              )}
            </Box>

            {chartsWithChanges.length === 0 ? (
              <Alert severity="info">
                No value changes detected. The deployment will use the same values as the last deploy.
              </Alert>
            ) : (
              <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                {chartsWithChanges.length > 1 && (
                  <Tabs
                    value={activeTab}
                    onChange={(_e, v: number) => setActiveTab(v)}
                    variant="scrollable"
                    scrollButtons="auto"
                    sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}
                  >
                    {chartsWithChanges.map((chart, index) => (
                      <Tab
                        key={chart.chart_name}
                        label={chart.chart_name}
                        id={`preview-tab-${index}`}
                        aria-controls={`preview-tabpanel-${index}`}
                      />
                    ))}
                  </Tabs>
                )}

                {activeChart && (
                  <Box
                    role="tabpanel"
                    id={`preview-tabpanel-${activeTab}`}
                    aria-labelledby={`preview-tab-${activeTab}`}
                    sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
                  >
                    {chartsWithChanges.length === 1 && (
                      <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                        {activeChart.chart_name}
                      </Typography>
                    )}
                    <Box
                      // A long file scrolls: keyboard users need to reach the box.
                      tabIndex={0}
                      role="region"
                      aria-label={`${activeChart.chart_name} values`}
                      sx={{ flex: 1, minHeight: 0, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'auto' }}
                    >
                      {activeChart.previous_values ? (
                        <ThemedDiffViewer
                          oldValue={activeChart.previous_values}
                          newValue={activeChart.pending_values || ''}
                          splitView={splitView}
                          leftTitle="Previous Values"
                          rightTitle="Pending Values"
                          showDiffOnly={false}
                        />
                      ) : (
                        <Typography
                          component="pre"
                          variant="body2"
                          sx={{ m: 0, p: 2, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: (t) => t.typography.fontFamilyMono }}
                        >
                          {activeChart.pending_values}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                )}
              </Box>
            )}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          color="success"
          onClick={onConfirm}
        >
          {loading ? 'Deploy anyway' : 'Deploy'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default DeployPreviewDialog;
