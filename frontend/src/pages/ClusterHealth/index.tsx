import { useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import {
  Box,
  Typography,
  Alert,
  Card,
  CardContent,
  Grid,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Paper,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  FormControlLabel,
  Switch,
  LinearProgress,
  Link as MuiLink,
  TextField,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { Link } from 'react-router-dom';
import type { SelectChangeEvent } from '@mui/material';
import { adminService, clusterService, instanceService } from '../../api/client';
import type {
  Cluster,
  ClusterSummary,
  NodeStatusInfo,
  ClusterNamespaceInfo,
  NamespaceResourceUsage,
  StackInstance,
} from '../../types';
import { useAuth } from '../../context/AuthContext';
import Note from '../../components/Note';
import TableScrollBox from '../../components/TableScrollBox';
import { toneChipProps, type Tone } from '../../components/StatusChip';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import { formatCpuCores, formatMemoryQuantity, quantityPercent } from '../../utils/quantity';

const AUTO_REFRESH_INTERVAL = 30000;

/** "11.2 of 15 cores" when both values share a unit, else "128 MiB of 1 GiB". */
const ofPair = (a: string, b: string, sep = ' of '): string => {
  const unit = (v: string) => v.slice(v.lastIndexOf(' ') + 1);
  return unit(a) === unit(b) && a.includes(' ') ? `${a.slice(0, a.lastIndexOf(' '))}${sep}${b}` : `${a}${sep}${b}`;
};

/** Seconds, then minutes, since a time. Only this text re-renders each second. */
const UpdatedAgo = ({ at }: { at: number }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [at]);
  const s = Math.max(0, Math.floor((now - at) / 1000));
  return <>Updated {s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`} ago.</>;
};

interface SummaryResourceCardProps {
  title: string;
  requested?: string;
  allocatable: string;
  capacity: string;
  format: (quantity: string) => string;
}

/**
 * Summary card for one resource. It shows the sum of the pod requests against
 * the allocatable amount. Requests are not real use. When the API sends no
 * requested value, the card shows only the allocatable amount and no bar.
 */
const SummaryResourceCard = ({ title, requested, allocatable, capacity, format }: SummaryResourceCardProps) => {
  const percent = requested ? quantityPercent(requested, allocatable) : 0;
  return (
    <Card sx={{ height: '100%' }}>
      <CardContent>
        <Typography color="text.secondary" gutterBottom>
          {requested ? `${title} requested` : `${title} allocatable`}
        </Typography>
        <Typography variant="h5" component="div">
          {requested ? ofPair(format(requested), format(allocatable)) : format(allocatable)}
        </Typography>
        {requested ? (
          <>
            <LinearProgress
              variant="determinate"
              value={Math.min(percent, 100)}
              color={getUsageColor(percent)}
              aria-label={`${title} requested ${percent}%`}
              sx={{ mt: 1 }}
            />
            {percent > 90 && (
              <Typography variant="caption" component="div" sx={{ color: (t) => t.palette.tokens.warnInk, mt: 0.5 }}>
                Above 90%: new stacks may not schedule
              </Typography>
            )}
          </>
        ) : (
          <Typography variant="caption" color="text.secondary">
            Allocatable. Capacity {format(capacity)}.
          </Typography>
        )}
      </CardContent>
    </Card>
  );
};

const hasQuota = (used: string, limit: string): boolean => !!(used || limit);

/** A node condition type in words: "MemoryPressure" gives "Memory pressure". */
const conditionWords = (type: string): string => {
  const [first, ...rest] = type.replace(/([a-z])([A-Z])|([A-Z])([A-Z][a-z])/g, '$1$3 $2$4').split(' ');
  return [first, ...rest.map((w) => w.toLowerCase())].join(' ');
};

const TONE_RANK: Record<Tone, number> = { error: 0, warning: 1, info: 2, neutral: 2, ok: 3 };

/** The status word of a node: a problem names its condition (#832). */
const nodeStatus = (node: NodeStatusInfo): { word: string; tone: Tone; message?: string } => {
  const problem = node.conditions.find((c) => c.type !== 'Ready' && c.status === 'True');
  if (node.status === 'Ready') return problem ? { word: conditionWords(problem.type), tone: 'warning' } : { word: 'Ready', tone: 'ok' };
  const message = node.conditions.find((c) => c.type === 'Ready')?.message;
  return { word: problem ? conditionWords(problem.type) : 'Not ready', tone: 'error', message };
};

interface NamespaceRow {
  name: string;
  phase: string;
  /** Undefined: no stack owns it. Null: the stack list did not load. */
  stack?: StackInstance | null;
  orphaned: boolean;
  /** Undefined: no quota. Null: the quota use did not load. */
  usage?: NamespaceResourceUsage | null;
}

const OrphanedLink = ({ row }: { row: NamespaceRow }) =>
  row.orphaned ? <> <MuiLink component={Link} to="/admin/orphaned-namespaces">Orphaned</MuiLink></> : null;

const StackCell = ({ row }: { row: NamespaceRow }) => {
  if (row.stack === null) return <>Unknown<OrphanedLink row={row} /></>;
  if (row.stack) return <MuiLink component={Link} to={`/stack-instances/${row.stack.id}`}>{row.stack.name}</MuiLink>;
  return (
    <>
      <Typography component="span" variant="body2" color="text.secondary">None</Typography>
      <OrphanedLink row={row} />
    </>
  );
};

/** The CPU, memory and pod text of a namespace: "1.2 / 2 cores", "No quota" or "Unknown". */
const usageCells = (usage: NamespaceResourceUsage | null | undefined, sep = ' / ') => {
  if (usage === null) return { cpu: 'Unknown', memory: 'Unknown', pods: 'Unknown' };
  if (!usage) return { cpu: 'No quota', memory: 'No quota', pods: 'No quota' };
  const pair = (used: string, limit: string, format: (v: string) => string) => {
    if (!hasQuota(used, limit)) return 'No quota';
    return limit ? ofPair(format(used || '0'), format(limit), sep) : `${format(used || '0')}, no limit`;
  };
  return {
    cpu: pair(usage.cpu_used, usage.cpu_limit, (v) => `${formatCpuCores(v)} cores`),
    memory: pair(usage.memory_used, usage.memory_limit, formatMemoryQuantity),
    pods: usage.pod_limit > 0 ? `${usage.pod_count}${sep}${usage.pod_limit}` : `${usage.pod_count} pods`,
  };
};

/** The quota use of a namespace as one phone line: "CPU 0.2 of 2 cores, memory 1 of 2 GiB, 5 of 50 pods". */
const usageLine = (usage: NamespaceResourceUsage | null | undefined): string => {
  if (usage === null) return 'Quota use unknown';
  if (!usage) return 'No quota';
  const { cpu, memory, pods } = usageCells(usage, ' of ');
  return `CPU ${cpu}, memory ${memory}, ${pods}${usage.pod_limit > 0 ? ' pods' : ''}`;
};

const PhoneStack = ({ row }: { row: NamespaceRow }) => {
  if (row.stack === null) return <>Stack unknown.<OrphanedLink row={row} /></>;
  if (row.stack) return <>Stack <MuiLink component={Link} to={`/stack-instances/${row.stack.id}`}>{row.stack.name}</MuiLink></>;
  return <>No stack.<OrphanedLink row={row} /></>;
};

/** One phone list row: a name and a chip, then lines of detail. */
const PhoneItem = ({ name, mono, chip, children }: { name: string; mono?: boolean; chip: ReactNode; children: ReactNode }) => (
  <Box component="li" sx={{ px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}>
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
      <Typography variant="body2" sx={{ fontWeight: 600, fontFamily: mono ? 'monospace' : undefined, overflowWrap: 'anywhere' }}>{name}</Typography>
      {chip}
    </Box>
    {children}
  </Box>
);

const listSx = { listStyle: 'none', m: 0, p: 0 };

const getUsageColor = (percent: number): 'error' | 'warning' | 'success' => {
  if (percent > 90) return 'error';
  if (percent > 70) return 'warning';
  return 'success';
};

const nodeHealthColor = (ready: number, total: number): 'success' | 'warning' | 'error' => {
  if (total === 0) return 'error';
  if (ready === total) return 'success';
  if (ready > 0) return 'warning';
  return 'error';
};

const ClusterHealth = () => {
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [selectedCluster, setSelectedCluster] = useState<string>('');
  const [summary, setSummary] = useState<ClusterSummary | null>(null);
  const [nodes, setNodes] = useState<NodeStatusInfo[]>([]);
  const [namespaces, setNamespaces] = useState<ClusterNamespaceInfo[]>([]);
  const [utilization, setUtilization] = useState<NamespaceResourceUsage[] | null>([]);
  const [stacks, setStacks] = useState<StackInstance[] | null>([]);
  /** Undefined: not asked for. Null: the list did not load. */
  const [orphaned, setOrphaned] = useState<Set<string> | null>();
  const [nsFilter, setNsFilter] = useState('');
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const requestRef = useRef(0);

  // Fetch cluster list
  useEffect(() => {
    const fetchClusters = async () => {
      try {
        const data = await clusterService.list();
        setClusters(data);
        if (data.length > 0) {
          const defaultCluster = data.find((c) => c.is_default);
          setSelectedCluster(defaultCluster ? defaultCluster.id : data[0].id);
        } else {
          setLoading(false);
        }
      } catch {
        setError('Failed to load clusters');
        setLoading(false);
      }
    };
    fetchClusters();
  }, []);

  // Fetch health data when cluster changes
  const fetchHealthData = useCallback(async () => {
    if (!selectedCluster) return;
    // Only the newest request may set the state: an older answer can arrive last.
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      // The orphaned list covers only the default cluster, and only admins may read it.
      const onDefault = clusters.find((c) => c.id === selectedCluster)?.is_default === true;
      const askOrphaned = isAdmin && onDefault;
      const [summaryData, nodesData, namespacesData, utilizationData, stackData, orphanedData] = await Promise.all([
        clusterService.getHealthSummary(selectedCluster),
        clusterService.getNodes(selectedCluster),
        clusterService.getNamespaces(selectedCluster),
        clusterService.getUtilization(selectedCluster).catch(() => null),
        instanceService.listAll({ cluster_id: selectedCluster }).catch(() => null),
        askOrphaned ? adminService.listOrphanedNamespaces(false).catch(() => null) : null,
      ]);
      if (request !== requestRef.current) return;
      setSummary(summaryData);
      setNodes(nodesData ?? []);
      setNamespaces(namespacesData ?? []);
      setUtilization(utilizationData ? utilizationData.namespaces ?? [] : null);
      setStacks(stackData);
      setOrphaned(askOrphaned ? orphanedData && new Set(orphanedData.map((o) => o.name)) : undefined);
      setLoadedAt(Date.now());
    } catch {
      if (request === requestRef.current) setError('Failed to load cluster health data');
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [selectedCluster, clusters, isAdmin]);

  useEffect(() => {
    fetchHealthData();
  }, [fetchHealthData]);

  // Auto-refresh
  useEffect(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (autoRefresh && selectedCluster) {
      intervalRef.current = setInterval(fetchHealthData, AUTO_REFRESH_INTERVAL);
    }
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [autoRefresh, selectedCluster, fetchHealthData]);

  const handleClusterChange = (event: SelectChangeEvent<string>) => {
    setSelectedCluster(event.target.value);
    // The data of the old cluster must not show as the data of the new one.
    setSummary(null);
    setLoadedAt(null);
  };

  const purpose = 'Nodes, capacity and namespaces of one cluster.';

  const nodeRows = nodes
    .map((node) => ({ node, ...nodeStatus(node) }))
    .sort((x, y) => TONE_RANK[x.tone] - TONE_RANK[y.tone] || x.node.name.localeCompare(y.node.name));

  const stackByNamespace = new Map((stacks ?? []).map((st) => [st.namespace, st]));
  const usageByNamespace = new Map((utilization ?? []).map((u) => [u.namespace, u]));
  const namespaceRows: NamespaceRow[] = namespaces.map((ns) => ({
    name: ns.name,
    phase: ns.phase,
    stack: stacks === null ? null : stackByNamespace.get(ns.name),
    orphaned: orphaned?.has(ns.name) ?? false,
    usage: utilization === null ? null : usageByNamespace.get(ns.name),
  }));
  // Problems first: a phase other than Active, then orphaned namespaces.
  const nsRank = (r: NamespaceRow) => (r.phase !== 'Active' ? 0 : r.orphaned ? 1 : 2);
  namespaceRows.sort((x, y) => nsRank(x) - nsRank(y) || x.name.localeCompare(y.name));
  const needle = nsFilter.trim().toLowerCase();
  const visibleNamespaces = needle
    ? namespaceRows.filter((r) => r.name.toLowerCase().includes(needle) || (r.stack?.name.toLowerCase().includes(needle) ?? false))
    : namespaceRows;

  if (clusters.length === 0 && !loading && !error) {
    return (
      <Box>
        <PageHeader title="Cluster health" description={purpose} />
        <Alert severity="info">No clusters registered. Add a cluster first.</Alert>
      </Box>
    );
  }

  return (
    <Box>
      <PageHeader
        title="Cluster health"
        description={<>{purpose}{loadedAt !== null && <> <UpdatedAgo at={loadedAt} /></>}</>}
        actions={<>
          {clusters.length > 0 && (
            <FormControl size="small" sx={{ minWidth: { xs: 160, sm: 200 } }}>
              <InputLabel id="cluster-select-label">Cluster</InputLabel>
              <Select
                labelId="cluster-select-label"
                value={selectedCluster}
                label="Cluster"
                onChange={handleClusterChange}
              >
                {clusters.map((c) => (
                  <MenuItem key={c.id} value={c.id}>
                    {c.name}{c.is_default ? ' (default)' : ''}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
          <FormControlLabel
            control={
              <Switch
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
              />
            }
            label="Refresh every 30 s"
          />
        </>}
      />

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {/* A refresh keeps the page, so the filter keeps its focus. */}
      {loading && !summary && <LoadingState label="Loading health data..." />}

      {summary && (
        <>
          {/* Summary Cards */}
          <Grid container spacing={2} sx={{ mb: 3 }}>
            <Grid size={{ xs: 6, md: 3 }}>
              <Card sx={{ height: '100%' }}>
                <CardContent>
                  <Typography color="text.secondary" gutterBottom>
                    Nodes ready
                  </Typography>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Typography variant="h5" component="div">
                      {summary.ready_node_count} of {summary.node_count}
                    </Typography>
                    <Chip
                      label={summary.ready_node_count === summary.node_count ? 'Healthy' : 'Degraded'}
                      size="small"
                      color={nodeHealthColor(summary.ready_node_count, summary.node_count)}
                    />
                  </Box>
                </CardContent>
              </Card>
            </Grid>
            <Grid size={{ xs: 6, md: 3 }}>
              <SummaryResourceCard
                title="CPU"
                requested={summary.requested_cpu}
                allocatable={summary.allocatable_cpu}
                capacity={summary.total_cpu}
                format={(v) => `${formatCpuCores(v)} cores`}
              />
            </Grid>
            <Grid size={{ xs: 6, md: 3 }}>
              <SummaryResourceCard
                title="Memory"
                requested={summary.requested_memory}
                allocatable={summary.allocatable_memory}
                capacity={summary.total_memory}
                format={formatMemoryQuantity}
              />
            </Grid>
            <Grid size={{ xs: 6, md: 3 }}>
              <Card sx={{ height: '100%' }}>
                <CardContent>
                  <Typography color="text.secondary" gutterBottom>
                    Stack namespaces
                  </Typography>
                  <Typography variant="h5" component="div">
                    {summary.namespace_count}
                  </Typography>
                  {orphaned && orphaned.size > 0 && (
                    <MuiLink component={Link} to="/admin/orphaned-namespaces" variant="caption">
                      {orphaned.size} orphaned
                    </MuiLink>
                  )}
                </CardContent>
              </Card>
            </Grid>
          </Grid>

          <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
            Nodes
          </Typography>
          {phone ? (
            <Paper sx={{ mb: 3 }}>
              <Box component="ul" aria-label="Nodes" sx={listSx}>
                {nodeRows.map(({ node, word, tone, message }) => (
                  <PhoneItem key={node.name} name={node.name} chip={<Chip label={word} size="small" {...toneChipProps(tone)} />}>
                    {message && <Typography variant="caption" component="div" color="text.secondary">{message}</Typography>}
                    <Typography variant="body2" color="text.secondary">
                      {formatCpuCores(node.capacity.cpu)} cores, {formatMemoryQuantity(node.capacity.memory)}, {node.pod_count} pods
                    </Typography>
                  </PhoneItem>
                ))}
                {nodes.length === 0 && <Box component="li" sx={{ p: 2 }}>No nodes found</Box>}
              </Box>
            </Paper>
          ) : (
            <Paper sx={{ mb: 3 }}>
              <TableScrollBox label="Nodes">
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Name</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>CPU</TableCell>
                      <TableCell>Memory</TableCell>
                      <TableCell align="right">Pods</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {nodeRows.map(({ node, word, tone, message }) => (
                      <TableRow key={node.name}>
                        <TableCell>{node.name}</TableCell>
                        <TableCell>
                          <Chip label={word} size="small" {...toneChipProps(tone)} />
                          {message && <Typography variant="caption" component="div" color="text.secondary">{message}</Typography>}
                        </TableCell>
                        <TableCell>{formatCpuCores(node.capacity.cpu)} cores</TableCell>
                        <TableCell>{formatMemoryQuantity(node.capacity.memory)}</TableCell>
                        <TableCell align="right">{node.pod_count}</TableCell>
                      </TableRow>
                    ))}
                    {nodes.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={5} align="center">
                          No nodes found
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </TableScrollBox>
            </Paper>
          )}

          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap', mb: 1 }}>
            <Typography variant="h6" component="h2">
              Namespaces
            </Typography>
            <TextField
              size="small"
              value={nsFilter}
              onChange={(e) => setNsFilter(e.target.value)}
              placeholder="Filter namespaces"
              slotProps={{ htmlInput: { 'aria-label': 'Filter namespaces' } }}
              sx={{ flex: '0 1 320px' }}
            />
          </Box>
          {(stacks === null || utilization === null || orphaned === null) && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mb: 1 }}>
              {utilization === null && <Note tone="warning">Quota use could not load.</Note>}
              {stacks === null && <Note tone="warning">Stacks could not load.</Note>}
              {orphaned === null && <Note tone="warning">Orphaned namespaces could not load.</Note>}
            </Box>
          )}
          {phone ? (
            <Paper>
              <Box component="ul" aria-label="Namespaces" sx={listSx}>
                {visibleNamespaces.map((row) => (
                  <PhoneItem key={row.name} name={row.name} mono chip={<Chip label={row.phase} size="small" {...toneChipProps(row.phase === 'Active' ? 'ok' : 'neutral')} />}>
                    <Typography variant="body2"><PhoneStack row={row} /></Typography>
                    <Typography variant="body2" color="text.secondary">{usageLine(row.usage)}</Typography>
                  </PhoneItem>
                ))}
                {visibleNamespaces.length === 0 && <Box component="li" sx={{ p: 2 }}>No namespaces found</Box>}
              </Box>
            </Paper>
          ) : (
            <Paper>
              <TableScrollBox label="Namespaces">
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Namespace</TableCell>
                      <TableCell>Stack</TableCell>
                      <TableCell>Phase</TableCell>
                      <TableCell>CPU requests / quota</TableCell>
                      <TableCell>Memory requests / quota</TableCell>
                      <TableCell>Pods / limit</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {visibleNamespaces.map((row) => {
                      const usage = usageCells(row.usage);
                      return (
                        <TableRow key={row.name}>
                          <TableCell sx={{ fontFamily: 'monospace' }}>{row.name}</TableCell>
                          <TableCell><StackCell row={row} /></TableCell>
                          <TableCell><Chip label={row.phase} size="small" {...toneChipProps(row.phase === 'Active' ? 'ok' : 'neutral')} /></TableCell>
                          <TableCell>{usage.cpu}</TableCell>
                          <TableCell>{usage.memory}</TableCell>
                          <TableCell>{usage.pods}</TableCell>
                        </TableRow>
                      );
                    })}
                    {visibleNamespaces.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} align="center">
                          No namespaces found
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </TableScrollBox>
            </Paper>
          )}
        </>
      )}
    </Box>
  );
};

export default ClusterHealth;
