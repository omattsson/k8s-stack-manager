import { useEffect, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Alert,
  Card,
  CardContent,
  CardActionArea,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Button,
  LinearProgress,
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import { analyticsService } from '../../api/client';
import type { OverviewStats, TemplateStats, UserStats } from '../../types';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { scrollBoxFocusSx } from '../../utils/visuallyHidden';

const formatRelativeTime = (dateStr: string | null): string => {
  if (!dateStr) return 'N/A';
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins} minute${diffMins === 1 ? '' : 's'} ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? '' : 's'} ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 30) return `${diffDays} day${diffDays === 1 ? '' : 's'} ago`;
    return date.toLocaleDateString();
  } catch {
    return 'N/A';
  }
};

/** One overview number. With `to`, the whole card links to the list behind the number. */
const StatCard = ({ label, value, sub, to }: { label: string; value: number; sub?: string; to?: string }) => {
  const body = (
    <CardContent>
      <Typography variant="body2" color="text.secondary">{label}</Typography>
      <Typography variant="h5" component="div" sx={{ fontWeight: 700 }}>{value.toLocaleString('en-US')}</Typography>
      {sub && <Typography variant="caption" color="text.secondary">{sub}</Typography>}
    </CardContent>
  );
  return (
    <Card sx={{ flex: '1 1 160px' }}>
      {to ? <CardActionArea component={Link} to={to} sx={{ height: '100%' }}>{body}</CardActionArea> : body}
    </Card>
  );
};

const successRateColor = (rate: number): 'success' | 'warning' | 'error' => {
  if (rate > 80) return 'success';
  if (rate > 50) return 'warning';
  return 'error';
};

const Analytics = () => {
  const { user } = useAuth();
  // GET /analytics/users is admin-only. Devops users see the overview and
  // the template statistics only.
  const isAdmin = user?.role === 'admin';
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [templates, setTemplates] = useState<TemplateStats[]>([]);
  const [users, setUsers] = useState<UserStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [templatesError, setTemplatesError] = useState(false);
  const [usersError, setUsersError] = useState(false);
  const [allFailed, setAllFailed] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setTemplatesError(false);
    setUsersError(false);
    // Load each section on its own, so that one failed request does not
    // hide the sections that loaded.
    const [overviewResult, templateResult, userResult] = await Promise.allSettled([
      analyticsService.getOverview(),
      analyticsService.getTemplateStats(),
      isAdmin ? analyticsService.getUserStats() : Promise.resolve([] as UserStats[]),
    ]);
    if (overviewResult.status === 'fulfilled') {
      setOverview(overviewResult.value);
    } else {
      setOverview(null);
    }
    if (templateResult.status === 'fulfilled') {
      setTemplates(templateResult.value || []);
    } else {
      setTemplates([]);
      setTemplatesError(true);
    }
    if (userResult.status === 'fulfilled') {
      setUsers(userResult.value || []);
    } else {
      setUsers([]);
      setUsersError(true);
    }
    const failed = overviewResult.status === 'rejected'
      && templateResult.status === 'rejected'
      && (!isAdmin || userResult.status === 'rejected');
    setAllFailed(failed);
    if (failed) {
      setError('Failed to load analytics data');
    } else if (overviewResult.status === 'rejected') {
      setError('Failed to load the analytics overview');
    }
    setLoading(false);
  }, [isAdmin]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const retention = overview?.deploy_log_retention_days ?? 0;
  let purpose = 'Usage of templates, stacks and deploys.';
  if (overview) {
    purpose = retention > 0
      ? `Usage of templates, stacks and deploys over the last ${retention} days. Older deploy logs are deleted.`
      : 'Usage of templates, stacks and deploys. Deploy logs are kept without limit.';
  }
  const drafts = templates.filter((t) => !t.is_published).length;

  return (
    <Box>
      <PageHeader
        title="Analytics"
        description={purpose}
        actions={
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={fetchData} disabled={loading}>
            Refresh
          </Button>
        }
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading && <LoadingState label="Loading analytics..." />}

      {!loading && !allFailed && (
        <>
          {overview && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, mb: 4 }}>
              <StatCard label="Stacks" value={overview.total_instances} sub={`${overview.running_instances.toLocaleString('en-US')} running`} to="/?scope=all" />
              <StatCard label="Deploys" value={overview.total_deploys} />
              <StatCard label="Definitions" value={overview.total_definitions} to="/stack-definitions" />
              <StatCard label="Templates" value={overview.total_templates} sub={drafts > 0 ? `${drafts} draft${drafts === 1 ? '' : 's'}` : undefined} to="/templates" />
              {/* /admin/users is admin only. */}
              <StatCard label="Users" value={overview.total_users} to={isAdmin ? '/admin/users' : undefined} />
            </Box>
          )}

          {/* Template Usage Table */}
          <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
            Template Usage
          </Typography>
          {templatesError ? (
            <Alert severity="error" sx={{ mb: 4 }}>Failed to load template statistics</Alert>
          ) : (
            <TableContainer component={Paper} tabIndex={0} role="region" aria-label="Template usage" sx={{ mb: 4, ...scrollBoxFocusSx }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Name</TableCell>
                    <TableCell>Category</TableCell>
                    <TableCell>Published</TableCell>
                    <TableCell align="right">Definitions</TableCell>
                    <TableCell align="right">Instances</TableCell>
                    <TableCell align="right">Deploys</TableCell>
                    <TableCell>Success Rate</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {templates.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} align="center">
                        <Typography color="text.secondary" sx={{ py: 2 }}>
                          No template data available
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ) : (
                    templates.map((t) => (
                      <TableRow key={t.template_id}>
                        <TableCell>{t.template_name}</TableCell>
                        <TableCell>{t.category || '—'}</TableCell>
                        <TableCell>
                          <Chip
                            label={t.is_published ? 'Published' : 'Draft'}
                            size="small"
                            color={t.is_published ? 'success' : 'default'}
                            variant="outlined"
                          />
                        </TableCell>
                        <TableCell align="right">{t.definition_count}</TableCell>
                        <TableCell align="right">{t.instance_count}</TableCell>
                        <TableCell align="right">{t.deploy_count}</TableCell>
                        <TableCell sx={{ minWidth: 150 }}>
                          {t.deploy_count === 0 ? (
                            <Typography variant="body2" color="text.secondary" aria-label="No deploys">
                              —
                            </Typography>
                          ) : (
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <LinearProgress
                                variant="determinate"
                                value={t.success_rate}
                                color={successRateColor(t.success_rate)}
                                sx={{ flexGrow: 1 }}
                                aria-label={`Success rate ${t.template_name}`}
                              />
                              <Typography variant="body2" sx={{ minWidth: 40 }}>
                                {t.success_rate.toFixed(0)}%
                              </Typography>
                            </Box>
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          )}

          {/* User Activity Table (admin only) */}
          {isAdmin && (
            <>
              <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
                User Activity
              </Typography>
              {usersError ? (
                <Alert severity="error">Failed to load user activity</Alert>
              ) : (
                <TableContainer component={Paper} tabIndex={0} role="region" aria-label="User activity" sx={scrollBoxFocusSx}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Username</TableCell>
                        <TableCell align="right">Instances</TableCell>
                        <TableCell align="right">Deploys</TableCell>
                        <TableCell>Last Active</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {users.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} align="center">
                            <Typography color="text.secondary" sx={{ py: 2 }}>
                              No user data available
                            </Typography>
                          </TableCell>
                        </TableRow>
                      ) : (
                        users.map((u) => (
                          <TableRow key={u.user_id}>
                            <TableCell>{u.username}</TableCell>
                            <TableCell align="right">{u.instance_count}</TableCell>
                            <TableCell align="right">{u.deploy_count}</TableCell>
                            <TableCell>{formatRelativeTime(u.last_active)}</TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}
            </>
          )}
        </>
      )}
    </Box>
  );
};

export default Analytics;
