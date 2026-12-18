import { useCallback, useEffect, useId, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Box,
  Link,
  Typography,
  Paper,
  Chip,
  Button,
  Alert,
  Tabs,
  Tab,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  CircularProgress,
  Menu,
  MenuItem,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import { AuditHistorySection } from '../../components/AuditHistory';
import { templateService } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type { PublishTemplateResult, StackTemplate, TemplateChartConfig, TemplateVersion, VersionDiffResponse } from '../../types';
import { scrollBoxFocusSx } from '../../utils/visuallyHidden';
import { FONT_FAMILY_MONO } from '../../theme/typography';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import QuickDeployDialog from '../../components/QuickDeployDialog';
import ChartDiffList from '../../components/ChartDiffList';
import TemplateFieldDiffList, { diffSideTitle, templateFieldDiffs } from '../../components/TemplateFieldDiffList';
import ConfirmDialog from '../../components/ConfirmDialog';
import VersionHistory from './VersionHistory';
import PublishDialog from './PublishDialog';
import CloneTemplateDialog from './CloneTemplateDialog';

const metaValueSx = { color: 'text.primary', fontWeight: 600 };

const ValuesBox = ({ label, name, values }: { label: string; name: string; values: string }) => (
  <Box sx={{ minWidth: 0 }}>
    <Typography variant="subtitle2" component="h3" sx={{ mb: 0.5 }}>{label}</Typography>
    {values ? (
      <Box
        component="pre"
        // A long file scrolls: keyboard users need to reach the box.
        tabIndex={0}
        role="region"
        aria-label={name}
        sx={{
          m: 0, p: 1.5, height: 150, overflow: 'auto', borderRadius: 1, border: 1, borderColor: 'divider',
          bgcolor: (t) => t.palette.tokens.codeBg, fontFamily: FONT_FAMILY_MONO, fontSize: 13, ...scrollBoxFocusSx,
        }}
      >
        {values}
      </Box>
    ) : (
      <Typography variant="body2" color="text.secondary">None</Typography>
    )}
  </Box>
);

const ChartCard = ({ chart, position }: { chart: TemplateChartConfig; position: number }) => {
  const id = useId();
  // The first chart shows its values; the others open on request.
  const [open, setOpen] = useState(position === 1);
  const title = `${position}. ${chart.chart_name}`;
  const ref = [chart.repository_url.replace(/\/+$/, ''), chart.chart_path].filter(Boolean).join('/');
  const source = chart.source_repo_url;
  return (
    <Paper component="section" aria-labelledby={`${id}-title`} variant="outlined" sx={{ px: 3, py: 2, mb: 2, borderRadius: 2 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2, mb: 1.5 }}>
        <Typography id={`${id}-title`} variant="subtitle1" component="h2" sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        {position > 1 && (
          <Button size="small" aria-expanded={open} aria-controls={open ? `${id}-values` : undefined} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide values' : 'Show values'}
          </Button>
        )}
      </Box>
      <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', columnGap: 3, rowGap: 0.5, m: 0, typography: 'body2' }}>
        <Box component="dt" sx={{ color: 'text.secondary' }}>Chart</Box>
        <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>
          {ref ? <Box component="code" sx={{ fontFamily: FONT_FAMILY_MONO }}>{ref}</Box> : 'Not set'}
          {chart.chart_version && ` version ${chart.chart_version}`}
        </Box>
        {source && (
          <>
            <Box component="dt" sx={{ color: 'text.secondary' }}>Source repo</Box>
            <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>
              {/^https?:\/\//i.test(source) ? <Link href={source} target="_blank" rel="noopener noreferrer">{source}</Link> : source}
            </Box>
          </>
        )}
        <Box component="dt" sx={{ color: 'text.secondary' }}>Required</Box>
        <Box component="dd" sx={{ m: 0 }}>{chart.required ? 'Yes, definitions cannot remove it' : 'No'}</Box>
      </Box>
      {open && (
        <Box id={`${id}-values`} sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 2, mt: 2 }}>
          <ValuesBox label="Default values" name={`Default values of ${chart.chart_name}`} values={chart.default_values} />
          <ValuesBox label="Locked values (stacks cannot change these)" name={`Locked values of ${chart.chart_name}`} values={chart.locked_values} />
        </Box>
      )}
    </Paper>
  );
};

interface StatusMessage {
  severity: 'success' | 'info' | 'error';
  text: string;
}

const Preview = () => {
  const { id } = useParams<{ id: string }>();
  const [template, setTemplate] = useState<StackTemplate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { user } = useAuth();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState(0);
  const [publishOpen, setPublishOpen] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<StatusMessage | null>(null);
  const [versions, setVersions] = useState<TemplateVersion[] | null>(null);
  const [versionsError, setVersionsError] = useState(false);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [quickDeployOpen, setQuickDeployOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [changes, setChanges] = useState<VersionDiffResponse | null>(null);
  const [confirmUnpublishOpen, setConfirmUnpublishOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  /** Chart view chosen by a manager. Null: use the default for the user. */
  const [chartsViewChoice, setChartsViewChoice] = useState<'working' | 'released' | null>(null);

  const isDevOps = user?.role === 'devops' || user?.role === 'admin';
  const isOwner = Boolean(template && user && template.owner_id === user.id);
  const canManage = isDevOps && (isOwner || user?.role === 'admin');

  const loadTemplate = useCallback(async () => {
    if (!id) return;
    try {
      const data = await templateService.get(id);
      setTemplate(data);
    } catch {
      setError('Failed to load template');
    } finally {
      setLoading(false);
    }
  }, [id]);

  const loadVersions = useCallback(async () => {
    if (!id) return;
    try {
      setVersions((await templateService.listVersions(id)) || []);
      setVersionsError(false);
    } catch {
      setVersionsError(true);
    }
  }, [id]);

  useEffect(() => {
    loadTemplate();
    loadVersions();
  }, [loadTemplate, loadVersions]);


  const handlePublished = async (result: PublishTemplateResult, requestedVersion: string) => {
    setPublishOpen(false);
    const releasedVersion = result.template.published_version || template?.published_version || requestedVersion;
    setStatusMessage(
      result.snapshotCreated
        ? { severity: 'success', text: `Published version ${releasedVersion}.` }
        : { severity: 'info', text: `No changes since version ${releasedVersion}. No new version was created.` },
    );
    await Promise.all([loadTemplate(), loadVersions()]);
  };

  const handleUnpublish = async () => {
    if (!id) return;
    setConfirmUnpublishOpen(false);
    setUnpublishing(true);
    try {
      await templateService.unpublish(id);
      setStatusMessage({ severity: 'info', text: 'Template unpublished. Users cannot use it until you publish it again.' });
      await loadTemplate();
    } catch {
      setStatusMessage({ severity: 'error', text: 'Failed to unpublish template' });
    } finally {
      setUnpublishing(false);
    }
  };

  const handleShowChanges = async () => {
    if (!id || !template?.published_version) return;
    setChangesOpen(true);
    setChangesLoading(true);
    setChangesError(null);
    setChanges(null);
    try {
      let releaseId = template.published_version_id ?? undefined;
      if (!releaseId) {
        const list = versions ?? await templateService.listVersions(id);
        releaseId = (list.find((v) => v.version === template.published_version) ?? list[0])?.id;
      }
      if (!releaseId) {
        setChangesError('No release found to compare with.');
        return;
      }
      setChanges(await templateService.diffVersions(id, releaseId));
    } catch {
      setChangesError('Failed to load changes');
    } finally {
      setChangesLoading(false);
    }
  };

  if (loading) {
    return <LoadingState label="Loading template..." />;
  }

  if (error || !template) {
    return <Alert severity="error">{error || 'Template not found'}</Alert>;
  }

  // Users who cannot manage the template see what they get (the release).
  // Managers see the working copy and can switch to the release.
  const releasedCharts = Array.isArray(template.published_charts) ? template.published_charts : null;
  const chartsView: 'working' | 'released' = releasedCharts
    ? (canManage ? (chartsViewChoice ?? 'working') : 'released')
    : 'working';
  const displayedCharts = (chartsView === 'released' ? releasedCharts : template.charts) ?? [];
  const releasedLabel = `Released (v${template.published_version ?? '?'})`;

  const fromMenu = (run: () => void) => () => {
    setMoreAnchor(null);
    run();
  };
  const moreItems = [
    canManage && <MenuItem key="publish" onClick={fromMenu(() => setPublishOpen(true))}>Publish</MenuItem>,
    canManage && template.is_published && (
      <MenuItem key="unpublish" onClick={fromMenu(() => setConfirmUnpublishOpen(true))} disabled={unpublishing}>
        {unpublishing ? 'Unpublishing...' : 'Unpublish'}
      </MenuItem>
    ),
    isDevOps && <MenuItem key="clone" onClick={fromMenu(() => setCloneOpen(true))}>Clone as template</MenuItem>,
    template.is_published && <MenuItem key="quick" onClick={fromMenu(() => setQuickDeployOpen(true))}>Quick deploy</MenuItem>,
  ].filter(Boolean);
  const showWorkingCopy = canManage && template.version && (template.has_unpublished_changes || !template.published_version);
  const count = template.definition_count;

  return (
    <Box>
      <PageHeader
        title={template.name}
        description={template.description || undefined}
        breadcrumbs={[{ label: 'Templates', to: '/templates' }, { label: template.name }]}
        actions={
          <>
            {template.is_published && (
              <Button variant="contained" onClick={() => navigate(`/templates/${id}/use`)}>
                Use template
              </Button>
            )}
            {canManage && (
              <Button variant="outlined" onClick={() => navigate(`/templates/${id}/edit`)}>
                Edit
              </Button>
            )}
            {moreItems.length > 0 && (
              <>
                <Button
                  id="template-more-button"
                  variant="outlined"
                  endIcon={<ArrowDropDownIcon />}
                  aria-controls={moreAnchor ? 'template-more-menu' : undefined}
                  aria-haspopup="menu"
                  aria-expanded={moreAnchor ? 'true' : undefined}
                  onClick={(e) => setMoreAnchor(e.currentTarget)}
                >
                  More
                </Button>
                <Menu
                  id="template-more-menu"
                  anchorEl={moreAnchor}
                  open={Boolean(moreAnchor)}
                  onClose={() => setMoreAnchor(null)}
                  slotProps={{ list: { 'aria-labelledby': 'template-more-button' } }}
                >
                  {moreItems}
                </Menu>
              </>
            )}
          </>
        }
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mt: 1, flexWrap: 'wrap', color: 'text.secondary' }}>
          <Chip label={template.is_published ? 'Published' : 'Draft'} color={template.is_published ? 'success' : 'default'} size="small" />
          {template.published_version && (
            <span>Released <Box component="strong" sx={metaValueSx}>v{template.published_version}</Box></span>
          )}
          {/* The working copy is for managers only; other users get the release. */}
          {showWorkingCopy && (
            <span>Working copy <Box component="strong" sx={metaValueSx}>v{template.version} (draft)</Box></span>
          )}
          {!canManage && !template.published_version && template.version && (
            <span>Version <Box component="strong" sx={metaValueSx}>v{template.version}</Box></span>
          )}
          {template.category && (
            <span>Category <Box component="strong" sx={metaValueSx}>{template.category}</Box></span>
          )}
          {template.default_branch && (
            <span>Default branch <Box component="strong" sx={metaValueSx}>{template.default_branch}</Box></span>
          )}
          {count != null && (
            <span>Used by <Box component="strong" sx={metaValueSx}>{count} {count === 1 ? 'definition' : 'definitions'}</Box></span>
          )}
        </Box>
      </PageHeader>

      {statusMessage && (
        <Alert severity={statusMessage.severity} sx={{ mb: 2 }} onClose={() => setStatusMessage(null)}>
          {statusMessage.text}
        </Alert>
      )}

      {canManage && template.has_unpublished_changes && template.published_version && (
        <Alert
          severity="info"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={handleShowChanges}>
              Show changes
            </Button>
          }
        >
          Unpublished changes. Users get version {template.published_version}.
        </Alert>
      )}

      <Tabs
        value={activeTab}
        onChange={(_e, newValue: number) => setActiveTab(newValue)}
        sx={{ mb: 3, borderBottom: 1, borderColor: 'divider' }}
      >
        <Tab label={`Charts (${displayedCharts.length})`} />
        <Tab label={versions ? `Versions (${versions.length})` : 'Versions'} />
      </Tabs>

      {activeTab === 0 && (
        <Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2 }}>
            <Typography variant="subtitle2" component="p" color="text.secondary">
              {chartsView === 'released' ? releasedLabel : 'Working copy'}
            </Typography>
            {canManage && releasedCharts && (
              <ToggleButtonGroup
                size="small"
                exclusive
                value={chartsView}
                onChange={(_e, value: 'working' | 'released' | null) => {
                  if (value) setChartsViewChoice(value);
                }}
                aria-label="Chart version shown"
              >
                <ToggleButton value="working">Working copy</ToggleButton>
                <ToggleButton value="released">{releasedLabel}</ToggleButton>
              </ToggleButtonGroup>
            )}
          </Box>
          {displayedCharts.length === 0 ? (
            <Typography color="text.secondary">No charts configured.</Typography>
          ) : (
            displayedCharts.map((chart, i) => (
              <ChartCard key={chart.id || chart.chart_name} chart={chart} position={i + 1} />
            ))
          )}
        </Box>
      )}

      {activeTab === 1 && id && (
        versionsError ? <Alert severity="error">Failed to load version history</Alert>
          : versions ? <VersionHistory templateId={id} versions={versions} />
            : <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress /></Box>
      )}

      <QuickDeployDialog open={quickDeployOpen} onClose={() => setQuickDeployOpen(false)} template={template} />

      {isDevOps && (
        <CloneTemplateDialog
          open={cloneOpen}
          template={template}
          onClose={() => setCloneOpen(false)}
          onCloned={(cloned) => {
            setCloneOpen(false);
            navigate(`/templates/${cloned.id}/edit`);
          }}
        />
      )}

      {canManage && (
        <PublishDialog
          open={publishOpen}
          template={template}
          onClose={() => setPublishOpen(false)}
          onPublished={handlePublished}
        />
      )}

      <ConfirmDialog
        open={confirmUnpublishOpen}
        title="Unpublish template?"
        message="Users cannot use this template (Use Template and Quick Deploy) until you publish it again. Existing definitions and instances do not change."
        confirmText="Unpublish"
        onConfirm={handleUnpublish}
        onCancel={() => setConfirmUnpublishOpen(false)}
      />

      <Dialog open={changesOpen} onClose={() => setChangesOpen(false)} maxWidth="lg" fullWidth>
        <DialogTitle>
          Unpublished changes
          <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
            Version {template.published_version} vs working copy
          </Typography>
        </DialogTitle>
        <DialogContent dividers>
          {changesLoading && (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
              <CircularProgress />
            </Box>
          )}
          {changesError && <Alert severity="error">{changesError}</Alert>}
          {changes && (
            <>
              <TemplateFieldDiffList
                diffs={templateFieldDiffs(changes)}
                leftTitle={diffSideTitle(changes.left)}
                rightTitle="Working copy"
              />
              <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>Charts</Typography>
              <ChartDiffList
                chartDiffs={changes.chart_diffs}
                leftTitle={diffSideTitle(changes.left)}
                rightTitle="Working copy"
                emptyMessage="No chart changes."
              />
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setChangesOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>

      {id && <AuditHistorySection entityId={id} />}
    </Box>
  );
};

export default Preview;
