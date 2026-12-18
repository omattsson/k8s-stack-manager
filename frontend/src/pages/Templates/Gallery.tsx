import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, Link as RouterLink } from 'react-router-dom';
import { scrollFocusIntoView } from '../../utils/scrollFocusIntoView';
import {
  Box,
  Typography,
  Grid,
  Card,
  CardContent,
  CardActions,
  Button,
  ButtonGroup,
  Link,
  TextField,
  Chip,
  Alert,
  Tabs,
  Tab,
  InputAdornment,
  Checkbox,
  Paper,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  List,
  ListItem,
  ListItemText,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import PublishIcon from '@mui/icons-material/Publish';
import UnpublishedIcon from '@mui/icons-material/Unpublished';
import { templateService, favoriteService } from '../../api/client';
import FavoriteButton from '../../components/FavoriteButton';
import QuickDeployDialog from '../../components/QuickDeployDialog';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useAuth } from '../../context/AuthContext';
import { useNotification } from '../../context/NotificationContext';
import type { StackTemplate, BulkTemplateResponse } from '../../types';
import LoadingState from '../../components/LoadingState';
import EmptyState from '../../components/EmptyState';
import { getRecentTemplates } from '../../utils/recentTemplates';
import TeamBadge from '../../components/TeamBadge';
import PageHeader from '../../components/PageHeader';

const CATEGORIES = ['All', 'Web', 'API', 'Data', 'Infrastructure', 'Other'];

const matchesTab = (t: StackTemplate, tab: number, isDevOps: boolean, userId?: string): boolean => {
  if (isDevOps) {
    if (tab === 0 && !t.is_published) return false;
    if (tab === 1 && t.owner_id !== userId) return false;
    if (tab === 2 && t.is_published) return false;
    return true;
  }
  return t.is_published;
};

const matchesSearchAndCategory = (t: StackTemplate, search: string, category: string): boolean => {
  if (category !== 'All' && t.category !== category) return false;
  if (!search) return true;
  const q = search.toLowerCase();
  return t.name.toLowerCase().includes(q) || (t.description ?? '').toLowerCase().includes(q);
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const EMPTY_TAB_TITLES = ['No published templates yet', 'No templates yet', 'No drafts yet'];

type BulkAction = 'delete' | 'publish' | 'unpublish';

const BULK_ACTION_LABELS: Record<BulkAction, string> = {
  delete: 'Delete',
  publish: 'Publish',
  unpublish: 'Unpublish',
};

/**
 * Explain a per-template error of a bulk delete. Known API reasons get the
 * next step for the user; other reasons stay as they are.
 * @param error - The error text of one result item
 * @returns The text to show
 */
export const describeBulkDeleteError = (error: string | undefined): string => {
  const text = (error ?? '').trim();
  if (!text) return 'Failed';
  if (/^template is published$/i.test(text)) {
    return 'The template is published. Unpublish it first, then delete it.';
  }
  const used = /^template is used by (\d+) definition\(s\)$/i.exec(text);
  if (used) {
    return `The template is used by ${used[1]} definition(s). Delete these definitions first.`;
  }
  return text;
};

interface TemplateCardProps {
  template: StackTemplate;
  isSelected: boolean;
  bulkSelectionEnabled: boolean;
  isFavorite: boolean;
  onToggleSelect: (id: string) => void;
  onNavigate: (path: string) => void;
  onQuickDeploy: (t: StackTemplate) => void;
}

const TemplateCard = ({ template, isSelected, bulkSelectionEnabled, isFavorite, onToggleSelect, onNavigate, onQuickDeploy }: TemplateCardProps) => (
  <Card
    variant="outlined"
    sx={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      outline: isSelected ? 2 : 0,
      outlineColor: 'primary.main',
      outlineStyle: 'solid',
    }}
  >
    <CardContent sx={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          {bulkSelectionEnabled && (
            <Checkbox
              checked={isSelected}
              onChange={() => onToggleSelect(template.id)}
              onClick={(e) => e.stopPropagation()}
              slotProps={{ input: { 'aria-label': `Select ${template.name}` } }}
              size="small"
            />
          )}
          <FavoriteButton entityType="template" entityId={template.id} size="small" initialFavorited={isFavorite} />
          <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>
            <Link component={RouterLink} to={`/templates/${template.id}`}>{template.name}</Link>
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center', flexShrink: 0 }}>
          {!template.is_published && <Chip label="Draft" size="small" color="warning" />}
          {template.version && <Chip label={`v${template.version}`} size="small" />}
        </Box>
      </Box>
      {template.description && (
        <Typography variant="body2" color="text.secondary">
          {template.description}
        </Typography>
      )}
      {template.owner_username && (
        <Typography variant="body2" color="text.secondary">
          By {template.owner_username}
        </Typography>
      )}
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', typography: 'caption', color: 'text.secondary' }}>
        <TeamBadge teamName={template.team_name} />
        {template.category && <Chip label={template.category} size="small" variant="outlined" />}
        {template.chart_count != null && <span>{plural(template.chart_count, 'chart')}</span>}
        {template.definition_count != null && template.definition_count > 0 && (
          <span>Used by {plural(template.definition_count, 'definition')}</span>
        )}
      </Box>
    </CardContent>
    <CardActions sx={{ borderTop: 1, borderColor: 'divider', flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
      {template.is_published && (
        <Button size="small" variant="contained" onClick={() => onNavigate(`/templates/${template.id}/use`)}>
          Use template
        </Button>
      )}
      {template.is_published && (
        <Button size="small" variant="outlined" onClick={() => onQuickDeploy(template)}>
          Quick deploy
        </Button>
      )}
      <Button size="small" variant="outlined" onClick={() => onNavigate(`/templates/${template.id}`)}>
        Preview
      </Button>
    </CardActions>
  </Card>
);

const Gallery = () => {
  const [templates, setTemplates] = useState<StackTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [tab, setTab] = useState(0);
  const { user } = useAuth();
  const navigate = useNavigate();
  const { showSuccess, showError } = useNotification();
  const [quickDeployTemplate, setQuickDeployTemplate] = useState<StackTemplate | null>(null);
  const isDevOps = user?.role === 'devops' || user?.role === 'admin';
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Bulk operation state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkAction, setBulkAction] = useState<BulkAction | null>(null);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkResultOpen, setBulkResultOpen] = useState(false);
  const [bulkResult, setBulkResult] = useState<BulkTemplateResponse | null>(null);

  const recentTemplates = useMemo(() => getRecentTemplates(), []);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());

  const fetchTemplates = useCallback(async () => {
    try {
      setLoading(true);
      const [data, favs] = await Promise.all([
        templateService.listAll(),
        favoriteService.list().catch(() => []),
      ]);
      setTemplates(data || []);
      setFavoriteIds(new Set(favs.filter((f) => f.entity_type === 'template').map((f) => f.entity_id)));
    } catch {
      setError('Failed to load templates');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTemplates();
  }, [fetchTemplates]);

  // Clear selection when switching tabs
  useEffect(() => {
    setSelectedIds(new Set());
  }, [tab]);

  const tabCounts = useMemo(
    () => [0, 1, 2].map((i) => templates.filter((t) => matchesTab(t, i, isDevOps, user?.id)).length),
    [templates, isDevOps, user?.id],
  );

  const filtered = useMemo(() => {
    return templates.filter((t) =>
      matchesTab(t, tab, isDevOps, user?.id) && matchesSearchAndCategory(t, search, category),
    );
  }, [templates, tab, category, search, isDevOps, user?.id]);

  // Bulk selection is enabled on My Templates (tab 1) and All Drafts (tab 2) for devops users
  const bulkSelectionEnabled = isDevOps && (tab === 1 || tab === 2);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const allFilteredIds = new Set(filtered.map((t) => t.id));
      const allFilteredSelected = filtered.every((t) => prev.has(t.id));
      if (allFilteredSelected) {
        // Remove only filtered IDs
        const next = new Set(prev);
        for (const id of allFilteredIds) {
          next.delete(id);
        }
        return next;
      }
      // Add all filtered IDs
      return new Set([...prev, ...allFilteredIds]);
    });
  }, [filtered]);

  const selectedTemplates = useMemo(() => {
    return templates.filter((t) => selectedIds.has(t.id));
  }, [templates, selectedIds]);

  const handleBulkActionClick = useCallback((action: BulkAction) => {
    setBulkAction(action);
    setBulkConfirmOpen(true);
  }, []);

  const handleBulkConfirm = useCallback(async () => {
    if (!bulkAction || selectedIds.size === 0) return;

    setBulkConfirmOpen(false);
    setBulkLoading(true);

    const ids = Array.from(selectedIds);
    try {
      let result: BulkTemplateResponse;
      switch (bulkAction) {
        case 'delete':
          result = await templateService.bulkDelete(ids);
          break;
        case 'publish':
          result = await templateService.bulkPublish(ids);
          break;
        case 'unpublish':
          result = await templateService.bulkUnpublish(ids);
          break;
      }
      setBulkResult(result);
      setBulkResultOpen(true);
      // The action is done (also on partial failure): clear the selection so
      // the toolbar does not show templates that are deleted or already changed.
      setSelectedIds(new Set());

      if (result.failed === 0) {
        showSuccess(`Bulk ${bulkAction}: ${result.succeeded}/${result.total} succeeded`);
      } else {
        showError(`Bulk ${bulkAction}: ${result.failed}/${result.total} failed`);
      }
      await fetchTemplates();
    } catch {
      showError(`Bulk ${bulkAction} failed`);
    } finally {
      setBulkLoading(false);
    }
  }, [bulkAction, selectedIds, showSuccess, showError, fetchTemplates]);

  const handleBulkResultClose = useCallback(() => {
    setBulkResultOpen(false);
    setBulkResult(null);
    setSelectedIds(new Set());
    setBulkAction(null);
  }, []);

  const handleBulkConfirmCancel = useCallback(() => {
    setBulkConfirmOpen(false);
    setBulkAction(null);
  }, []);

  const selectedFilteredCount = useMemo(
    () => filtered.filter((t) => selectedIds.has(t.id)).length,
    [filtered, selectedIds],
  );
  const allFilteredSelected = filtered.length > 0 && selectedFilteredCount === filtered.length;
  const someFilteredSelected = selectedFilteredCount > 0 && selectedFilteredCount < filtered.length;

  // Recent templates that match loaded templates (to verify they still exist)
  const resolvedRecentTemplates = useMemo(() => {
    const templateMap = new Map(templates.map((t) => [t.id, t]));
    return recentTemplates
      .filter((rt) => templateMap.has(rt.id))
      .map((rt) => templateMap.get(rt.id)!);
  }, [templates, recentTemplates]);

  if (loading) {
    return <LoadingState label="Loading templates..." />;
  }

  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }

  const templatePlural = selectedTemplates.length === 1 ? '' : 's';
  const bulkActionLabel = bulkAction ? BULK_ACTION_LABELS[bulkAction] : '';
  const selectedPublished = selectedTemplates.filter((t) => t.is_published);
  const publishedNote = selectedPublished.length > 0
    ? ` Published templates cannot be deleted. Unpublish them first: ${selectedPublished.map((t) => t.name).join(', ')}.`
    : '';
  const bulkConfirmMessage = bulkAction === 'delete'
    ? `You are about to permanently delete ${selectedTemplates.length} template${templatePlural}: ${selectedTemplates.map((t) => t.name).join(', ')}. This action cannot be undone. Only unpublished templates that no definition uses can be deleted.${publishedNote}`
    : `${bulkActionLabel} ${selectedTemplates.length} template${templatePlural}?`;

  const newTemplateButton = (
    <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/templates/new')}>
      New template
    </Button>
  );

  const categoryGroup = (stacked = false) => (
    <ButtonGroup aria-label="Category" orientation={stacked ? 'vertical' : 'horizontal'} fullWidth={stacked}>
      {CATEGORIES.map((cat) => (
        <Button
          key={cat}
          aria-pressed={category === cat}
          variant={category === cat ? 'contained' : 'outlined'}
          onClick={() => setCategory(cat)}
        >
          {cat}
        </Button>
      ))}
    </ButtonGroup>
  );

  return (
    <Box>
      <PageHeader
        title="Templates"
        description="Ready-made stacks published by your platform team. Use one to create a definition."
        actions={isDevOps && newTemplateButton}
      />

      {isDevOps ? (
        <Tabs value={tab} onChange={(_e, v: number) => setTab(v)} sx={{ mb: 2, borderBottom: 1, borderColor: 'divider' }}>
          <Tab label={`Published (${tabCounts[0]})`} />
          <Tab label={`My templates (${tabCounts[1]})`} />
          <Tab label={`All drafts (${tabCounts[2]})`} />
        </Tabs>
      ) : null}

      <Box sx={{ display: 'flex', gap: 1.5, mb: 2, flexWrap: 'wrap', alignItems: 'center' }}>
        <TextField
          size="small"
          placeholder="Search name or description"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          slotProps={{
            htmlInput: { 'aria-label': 'Search name or description' },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon />
                </InputAdornment>
              ),
            },
          }}
          sx={{ flex: '1 1 320px' }}
        />
        {phone ? (
          <Button variant="outlined" aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}>
            Filters
          </Button>
        ) : categoryGroup()}
      </Box>

      <Dialog open={phone && filtersOpen} onClose={() => setFiltersOpen(false)} fullWidth aria-labelledby="template-filters-title">
        <DialogTitle id="template-filters-title">Filters</DialogTitle>
        <DialogContent>{categoryGroup(true)}</DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={() => setFiltersOpen(false)}>Done</Button>
        </DialogActions>
      </Dialog>

      {/* Bulk Action Toolbar */}
      {selectedIds.size > 0 && (
        <Paper
          sx={{
            p: 1.5,
            mb: 3,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 2,
            bgcolor: 'primary.dark',
            color: 'primary.contrastText',
            // The theme's primary focus ring does not show on this background.
            '& .MuiButtonBase-root.Mui-focusVisible': { outlineColor: 'primary.contrastText' },
          }}
          role="toolbar"
          aria-label="Bulk actions"
        >
          <Typography variant="body2" sx={{ fontWeight: 'bold', mr: 1 }}>
            {selectedIds.size} selected
          </Typography>
          {/* Publish: only on All Drafts */}
          {tab === 2 && (
            <Button
              size="small"
              variant="contained"
              color="success"
              startIcon={bulkLoading ? <CircularProgress size={16} color="inherit" /> : <PublishIcon />}
              onClick={() => handleBulkActionClick('publish')}
              disabled={bulkLoading}
            >
              Publish ({selectedIds.size})
            </Button>
          )}
          {/* Unpublish: on My Templates tab */}
          {tab === 1 && (
            <Button
              size="small"
              variant="contained"
              color="warning"
              startIcon={bulkLoading ? <CircularProgress size={16} color="inherit" /> : <UnpublishedIcon />}
              onClick={() => handleBulkActionClick('unpublish')}
              disabled={bulkLoading}
            >
              Unpublish ({selectedIds.size})
            </Button>
          )}
          <Button
            size="small"
            variant="contained"
            color="error"
            startIcon={bulkLoading ? <CircularProgress size={16} color="inherit" /> : <DeleteIcon />}
            onClick={() => handleBulkActionClick('delete')}
            disabled={bulkLoading}
          >
            Delete ({selectedIds.size})
          </Button>
          <Box sx={{ flex: 1 }} />
          <Button
            size="small"
            variant="outlined"
            sx={{ color: 'primary.contrastText', borderColor: 'primary.contrastText' }}
            onClick={() => setSelectedIds(new Set())}
            disabled={bulkLoading}
          >
            Clear Selection
          </Button>
        </Paper>
      )}

      {/* Recently Used section — only on Published tab */}
      {tab === 0 && resolvedRecentTemplates.length > 0 && (
        <Box sx={{ mb: 3 }}>
          <Typography variant="h6" component="h2" gutterBottom>
            Recently used
          </Typography>
          <Box sx={{ display: 'flex', overflowX: 'auto', gap: 2, pb: 1 }}>
            {resolvedRecentTemplates.map((template) => (
              <Card
                key={template.id}
                variant="outlined"
                // The ring inside the card: the row that scrolls clips what is outside.
                sx={{ minWidth: 200, maxWidth: 250, flexShrink: 0, cursor: 'pointer', '&:focus-visible': { outlineOffset: -2 } }}
                onClick={() => navigate(`/templates/${template.id}`)}
                onFocus={scrollFocusIntoView}
                tabIndex={0}
                role="button"
                aria-label={`Open template ${template.name}`}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/templates/${template.id}`); } }}
              >
                <CardContent sx={{ py: 1.5, px: 2, '&:last-child': { pb: 1.5 } }}>
                  <Typography variant="subtitle2" component="div" noWrap>
                    {template.name}
                  </Typography>
                  {template.category && (
                    <Typography variant="caption" color="text.secondary" noWrap component="div">
                      {template.category}
                    </Typography>
                  )}
                </CardContent>
              </Card>
            ))}
          </Box>
        </Box>
      )}

      {/* Select All header for bulk selection */}
      {bulkSelectionEnabled && filtered.length > 0 && (
        <Box sx={{ display: 'flex', alignItems: 'center', mb: 1, ml: 1 }}>
          <Checkbox
            checked={allFilteredSelected}
            indeterminate={someFilteredSelected}
            onChange={toggleSelectAll}
            slotProps={{ input: { 'aria-label': 'Select all templates' } }}
            size="small"
          />
          <Typography variant="body2" color="text.secondary">
            {allFilteredSelected ? 'Deselect all' : 'Select all'} ({filtered.length})
          </Typography>
        </Box>
      )}

      {tabCounts[isDevOps ? tab : 0] === 0 ? (
        <EmptyState
          title={EMPTY_TAB_TITLES[isDevOps ? tab : 0]}
          description="A template is a reusable starting point: charts, default values and locked values. Admins and devops publish them; anyone can use them."
          action={isDevOps && (
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
              {newTemplateButton}
              <Link component={RouterLink} to="/stack-definitions" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 'auto' } }}>
                Import a definition instead
              </Link>
            </Box>
          )}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No templates found"
          description="Try adjusting your search or filters."
        />
      ) : (
        <Grid container spacing={1.5}>
          {filtered.map((template) => (
            <Grid key={template.id} size={{ xs: 12, md: 4 }}>
              <TemplateCard
                template={template}
                isSelected={selectedIds.has(template.id)}
                bulkSelectionEnabled={bulkSelectionEnabled}
                isFavorite={favoriteIds.has(template.id)}
                onToggleSelect={toggleSelect}
                onNavigate={navigate}
                onQuickDeploy={setQuickDeployTemplate}
              />
            </Grid>
          ))}
        </Grid>
      )}

      <QuickDeployDialog
        open={!!quickDeployTemplate}
        onClose={() => setQuickDeployTemplate(null)}
        template={quickDeployTemplate}
      />

      {/* Bulk Confirm Dialog */}
      <ConfirmDialog
        open={bulkConfirmOpen}
        title={`Confirm Bulk ${bulkActionLabel}`}
        message={bulkConfirmMessage}
        onConfirm={handleBulkConfirm}
        onCancel={handleBulkConfirmCancel}
        confirmText={bulkActionLabel || 'Confirm'}
      />

      {/* Bulk Results Dialog */}
      <Dialog open={bulkResultOpen} onClose={handleBulkResultClose} maxWidth="sm" fullWidth aria-labelledby="bulk-template-result-title">
        <DialogTitle id="bulk-template-result-title">
          Bulk Operation Results
        </DialogTitle>
        <DialogContent>
          {bulkResult && (
            <Box>
              <Box sx={{ display: 'flex', gap: 2, mb: 2 }}>
                <Alert severity="success" sx={{ flex: 1 }}>
                  {bulkResult.succeeded} succeeded
                </Alert>
                {bulkResult.failed > 0 && (
                  <Alert severity="error" sx={{ flex: 1 }}>
                    {bulkResult.failed} failed
                  </Alert>
                )}
              </Box>
              <List dense>
                {bulkResult.results.map((item) => (
                  <ListItem key={item.template_id}>
                    <ListItemText
                      primary={item.template_name}
                      secondary={
                        item.status === 'error'
                          ? (bulkAction === 'delete' ? describeBulkDeleteError(item.error) : item.error)
                          : 'Success'
                      }
                      slotProps={{
                        secondary: {
                          sx: { color: item.status === 'error' ? 'error.main' : 'success.main' },
                        },
                      }}
                    />
                  </ListItem>
                ))}
              </List>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={handleBulkResultClose} variant="contained">
            Close
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default Gallery;
