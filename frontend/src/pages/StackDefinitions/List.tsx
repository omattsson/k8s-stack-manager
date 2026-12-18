import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box,
  Typography,
  Button,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Chip,
  IconButton,
  Tooltip,
  TextField,
  InputAdornment,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import SystemUpdateAltIcon from '@mui/icons-material/SystemUpdateAlt';
import RocketLaunchIcon from '@mui/icons-material/RocketLaunch';
import SearchIcon from '@mui/icons-material/Search';
import { definitionService, templateService, favoriteService } from '../../api/client';
import FavoriteButton from '../../components/FavoriteButton';
import type { StackDefinition, StackTemplate } from '../../types';
import LoadingState from '../../components/LoadingState';
import EmptyState from '../../components/EmptyState';
import ImportDefinitionDialog from './ImportDefinitionDialog';
import UpgradeDialog from './UpgradeDialog';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { hasAtLeastRole } from '../../utils/roles';
import TeamBadge from '../../components/TeamBadge';

const matchesSearch = (def: StackDefinition, q: string): boolean =>
  [def.name, def.description, def.owner_username].some((v) => (v ?? '').toLowerCase().includes(q));

const List = () => {
  const [definitions, setDefinitions] = useState<StackDefinition[]>([]);
  const [search, setSearch] = useState('');
  const [templates, setTemplates] = useState<Record<string, StackTemplate>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const { user } = useAuth();
  // Creating and importing definitions needs devops or admin (the chart set
  // decides what Helm installs); users start from a template.
  const canCreateDefinitions = hasAtLeastRole(user?.role, 'devops');
  const [upgradeDialogDefId, setUpgradeDialogDefId] = useState<string | null>(null);
  const navigate = useNavigate();
  const { showSuccess } = useNotification();

  const fetchDefinitions = useCallback(async () => {
    try {
      const data = await definitionService.listAll();
      setDefinitions(data || []);
      // Fetch templates and favorites in parallel (best-effort)
      const [tmplList, favs] = await Promise.all([
        templateService.listAll().catch(() => [] as StackTemplate[]),
        favoriteService.list().catch(() => []),
      ]);
      const tmplMap: Record<string, StackTemplate> = {};
      for (const t of tmplList) {
        tmplMap[t.id] = t;
      }
      setTemplates(tmplMap);
      setFavoriteIds(new Set(favs.filter((f) => f.entity_type === 'definition').map((f) => f.entity_id)));
    } catch {
      setError('Failed to load stack definitions');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDefinitions();
  }, [fetchDefinitions]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? definitions.filter((def) => matchesSearch(def, q)) : definitions;
  }, [definitions, search]);

  if (loading) {
    return <LoadingState label="Loading definitions..." />;
  }

  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
        <Typography variant="h4" component="h1">
          Stack Definitions
        </Typography>
        {canCreateDefinitions && (
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button variant="outlined" startIcon={<FileUploadIcon />} onClick={() => setImportDialogOpen(true)}>
              Import
            </Button>
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/stack-definitions/new')}>
              Create Definition
            </Button>
          </Box>
        )}
      </Box>

      {definitions.length === 0 ? (
        <EmptyState
          title="No stack definitions yet"
          description="Create a definition from a template to get started."
          action={
            <Button variant="outlined" onClick={() => navigate('/templates')}>
              Browse Templates
            </Button>
          }
        />
      ) : (
        <>
          <TextField
            size="small"
            label="Search definitions"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon />
                  </InputAdornment>
                ),
              },
            }}
            sx={{ mb: 2, minWidth: 250 }}
          />
          {visible.length === 0 ? (
            <EmptyState title="No definitions match your search" />
          ) : (
            <TableContainer component={Paper}>
              <Table>
                <TableHead>
                  <TableRow>
                    <TableCell>Name</TableCell>
                    <TableCell>Description</TableCell>
                    <TableCell>Default Branch</TableCell>
                    <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>Owner</TableCell>
                    <TableCell>Charts</TableCell>
                    <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>Stacks</TableCell>
                    <TableCell>Source Template</TableCell>
                    <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>Created</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {visible.map((def) => (
                    <TableRow
                      key={def.id}
                      hover
                      sx={{ cursor: 'pointer' }}
                      onClick={() => navigate(`/stack-definitions/${def.id}/edit`)}
                    >
                      <TableCell>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <FavoriteButton entityType="definition" entityId={def.id} size="small" initialFavorited={favoriteIds.has(def.id)} />
                          <Typography variant="body2" sx={{ fontWeight: 'bold' }}>
                            {def.name}
                          </Typography>
                          <TeamBadge teamName={def.team_name} />
                        </Box>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" color="text.secondary" noWrap sx={{ maxWidth: 300 }}>
                          {def.description || '—'}
                        </Typography>
                      </TableCell>
                      <TableCell>{def.default_branch}</TableCell>
                      <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>{def.owner_username ?? '—'}</TableCell>
                      <TableCell>{def.chart_count ?? def.charts?.length ?? '—'}</TableCell>
                      <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>{def.instance_count ?? '—'}</TableCell>
                      <TableCell>
                        {def.source_template_id ? (
                          <Box sx={{ display: 'flex', gap: 0.5, alignItems: 'center', flexWrap: 'wrap' }}>
                            <Chip
                              label={def.source_template_version ? `Template v${def.source_template_version}` : 'Template'}
                              size="small"
                              variant="outlined"
                              onClick={(e) => {
                                e.stopPropagation();
                                navigate(`/templates/${def.source_template_id}`);
                              }}
                            />
                            {templates[def.source_template_id] &&
                              def.source_template_version &&
                              templates[def.source_template_id].version !== def.source_template_version && (
                              <Chip
                                label="Update available"
                                size="small"
                                color="info"
                              />
                            )}
                            <Tooltip title="Check for template upgrades">
                              <IconButton
                                size="small"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setUpgradeDialogDefId(def.id);
                                }}
                                aria-label={`Check upgrades for ${def.name}`}
                              >
                                <SystemUpdateAltIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          </Box>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell sx={{ display: { xs: 'none', md: 'table-cell' } }}>
                        {new Date(def.created_at).toLocaleDateString()}
                      </TableCell>
                      <TableCell align="right" onClick={(e) => e.stopPropagation()}>
                        <Tooltip title="Create instance from this definition">
                          <IconButton
                            size="small"
                            color="primary"
                            onClick={() => navigate(`/stack-instances/new?definition=${def.id}`)}
                            aria-label={`Deploy ${def.name}`}
                          >
                            <RocketLaunchIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </>
      )}

      <ImportDefinitionDialog
        open={importDialogOpen}
        onClose={() => setImportDialogOpen(false)}
        onImported={(created) => {
          showSuccess(`Definition "${created.name}" imported successfully`);
          navigate(`/stack-definitions/${created.id}/edit`);
        }}
      />

      {upgradeDialogDefId && (
        <UpgradeDialog
          definitionId={upgradeDialogDefId}
          open={Boolean(upgradeDialogDefId)}
          onClose={() => setUpgradeDialogDefId(null)}
          onUpgraded={() => fetchDefinitions()}
        />
      )}
    </Box>
  );
};

export default List;
