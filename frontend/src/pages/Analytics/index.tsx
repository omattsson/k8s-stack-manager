import { useEffect, useState, useCallback, useId } from 'react';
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
  TableHead,
  TableRow,
  Paper,
  Button,
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import { analyticsService } from '../../api/client';
import type { OverviewStats, TemplateStats, UserStats } from '../../types';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import TableScrollBox from '../../components/TableScrollBox';
import EntityLink from '../../components/EntityLink';
import { toneChipProps } from '../../components/StatusChip';

const formatRelativeTime = (dateStr: string | null): string => {
  if (!dateStr) return 'N/A';
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins} min ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? '' : 's'} ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 30) return `${diffDays} days ago`;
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

/** Below this success rate the percent is shown in warning ink (the text still says it). */
const LOW_RATE = 90;
const TOP_USERS = 5;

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
  const [showAllUsers, setShowAllUsers] = useState(false);
  const usersTableId = useId();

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
  // The API returns users unsorted: the most recent first, never active last.
  const activeAt = (u: UserStats) => (u.last_active ? Date.parse(u.last_active) || 0 : 0);
  const byActivity = [...users].sort((a, b) => activeAt(b) - activeAt(a));
  const visibleUsers = showAllUsers ? byActivity : byActivity.slice(0, TOP_USERS);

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

          <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
            Template usage
          </Typography>
          {templatesError ? (
            <Alert severity="error" sx={{ mb: 4 }}>Failed to load template statistics</Alert>
          ) : (
            <Paper sx={{ mb: 4 }}>
              <TableScrollBox label="Template usage">
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Template</TableCell>
                      <TableCell>Category</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell align="right">Definitions</TableCell>
                      <TableCell align="right">Stacks</TableCell>
                      <TableCell align="right">Deploys</TableCell>
                      <TableCell align="right">Succeeded</TableCell>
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
                          <TableCell>
                            <EntityLink entityType="stack_template" entityId={t.template_id} entityName={t.template_name} />
                          </TableCell>
                          <TableCell>{t.category || '—'}</TableCell>
                          <TableCell>
                            <Chip label={t.is_published ? 'Published' : 'Draft'} size="small" {...toneChipProps(t.is_published ? 'ok' : 'neutral')} />
                          </TableCell>
                          <TableCell align="right">{t.definition_count}</TableCell>
                          <TableCell align="right">{t.instance_count}</TableCell>
                          <TableCell align="right">{t.deploy_count.toLocaleString('en-US')}</TableCell>
                          <TableCell align="right">
                            {t.deploy_count === 0 ? (
                              <Typography variant="body2" color="text.secondary" aria-label="No deploys">
                                —
                              </Typography>
                            ) : (
                              <Typography
                                variant="body2"
                                sx={Math.round(t.success_rate) < LOW_RATE ? { color: (th) => th.palette.tokens.warnInk, fontWeight: 600 } : undefined}
                              >
                                {Math.round(t.success_rate)}%
                              </Typography>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </TableScrollBox>
            </Paper>
          )}

          {/* GET /analytics/users is admin only. */}
          {isAdmin && (
            <>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap', mb: 1 }}>
                <Typography variant="h6" component="h2">
                  User activity
                </Typography>
                {!usersError && users.length > TOP_USERS && (
                  <Button size="small" aria-expanded={showAllUsers} aria-controls={usersTableId} onClick={() => setShowAllUsers((v) => !v)}>
                    {showAllUsers ? `Show top ${TOP_USERS}` : `Show all ${users.length}`}
                  </Button>
                )}
              </Box>
              {usersError ? (
                <Alert severity="error">Failed to load user activity</Alert>
              ) : (
                <Paper>
                  <TableScrollBox label="User activity" id={usersTableId}>
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>User</TableCell>
                          <TableCell align="right">Stacks</TableCell>
                          <TableCell align="right">Deploys</TableCell>
                          <TableCell align="right">Last active</TableCell>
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
                          visibleUsers.map((u) => (
                            <TableRow key={u.user_id}>
                              <TableCell>{u.username}</TableCell>
                              <TableCell align="right">{u.instance_count}</TableCell>
                              <TableCell align="right">{u.deploy_count.toLocaleString('en-US')}</TableCell>
                              <TableCell align="right">{formatRelativeTime(u.last_active)}</TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </TableScrollBox>
                </Paper>
              )}
            </>
          )}
        </>
      )}
    </Box>
  );
};

export default Analytics;
