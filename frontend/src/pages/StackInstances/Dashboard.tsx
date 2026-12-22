import { useEffect, useState, useCallback, useMemo, useRef, useId } from 'react';
import { timeAgo } from '../../utils/timeAgo';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { useWebSocket } from '../../hooks/useWebSocket';
import { visuallyHidden } from '../../utils/visuallyHidden';
import { diffHealth, summarizeHealthChanges, type HealthChange } from './healthSummary';
import { summaryLists } from './summary';
import type { WsMessage, DeploymentStatusPayload } from '../../hooks/useWebSocket';
import {
  Box,
  Typography,
  Grid,
  Card,
  CardContent,
  Button,
  Alert,
  TextField,
  InputAdornment,
  Chip,
  Paper,
  Link,
  Checkbox,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  List,
  ListItem,
  ListItemText,
  CircularProgress,
  LinearProgress,
  Tooltip,
  ToggleButton,
  ToggleButtonGroup,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import AddIcon from '@mui/icons-material/Add';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StopIcon from '@mui/icons-material/Stop';
import CleaningServicesIcon from '@mui/icons-material/CleaningServices';
import DeleteIcon from '@mui/icons-material/Delete';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import StatusChip from '../../components/StatusChip';
import FavoriteButton from '../../components/FavoriteButton';
import ExpiryChip from './ExpiryChip';
import PodHealthIcon from './PodHealthIcon';
import InstanceQuickActions from './InstanceQuickActions';
import InstanceTable from './InstanceTable';
import ConfirmDialog from '../../components/ConfirmDialog';
import DeployPreviewDialog from '../../components/DeployPreviewDialog';
import DashboardWidgets from './widgets/DashboardWidgets';
import { instanceService, clusterService, favoriteService, templateService, teamService } from '../../api/client';
import type { InstanceListFilter } from '../../api/client';
import type { StackInstance, Cluster, StackTemplate, NamespaceStatus, UserFavorite, BulkOperationResponse, Team } from '../../types';
import LoadingState from '../../components/LoadingState';
import EmptyState from '../../components/EmptyState';
import SetupWizard from '../../components/SetupWizard';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { canModifyInstance, hasAtLeastRole } from '../../utils/roles';
import { isSetupWizardDismissed, dismissSetupWizard } from '../../utils/setupWizard';
import { describeApiError } from '../../utils/apiError';
import { DELETE_BLOCKED_STATUSES, CLEANUP_FIRST_STATUSES } from '../../utils/instanceState';
import TeamBadge from '../../components/TeamBadge';


// Delay before the list reloads for an instance that is not in it yet.
const NEW_INSTANCE_RELOAD_DELAY_MS = 500;

const STATUSES = ['All', 'draft', 'queued', 'deploying', 'stabilizing', 'running', 'partial', 'stopping', 'stopped', 'cleaning', 'error'];

/** The list filters by ID; each lists only the values of the loaded scope (#754). */
const ID_FILTERS = [
  {
    key: 'cluster', label: 'Cluster', all: 'All clusters',
    id: (i: StackInstance) => i.cluster_id ?? '',
    name: (i: StackInstance, clusterNames: Map<string, string>) => i.cluster_name ?? clusterNames.get(i.cluster_id ?? '') ?? i.cluster_id ?? '',
  },
  {
    key: 'definition', label: 'Definition', all: 'All definitions',
    id: (i: StackInstance) => i.stack_definition_id,
    name: (i: StackInstance) => i.definition_name ?? i.stack_definition_id,
  },
  {
    key: 'owner', label: 'Owner', all: 'All owners',
    id: (i: StackInstance) => i.owner_id,
    name: (i: StackInstance) => i.owner_username ?? i.owner_id,
  },
] as const;
type IdFilterKey = (typeof ID_FILTERS)[number]['key'];

type Scope = 'all' | 'mine' | 'team' | 'following' | 'favorites';

const SCOPES: { value: Scope; label: string; filter?: InstanceListFilter }[] = [
  { value: 'all', label: 'All' },
  { value: 'mine', label: 'Mine', filter: { owner: 'me' } },
  { value: 'team', label: 'My team', filter: { team: 'mine' } },
  { value: 'following', label: 'Following', filter: { following: 'me' } },
  // Favorites loads All and filters in the browser.
  { value: 'favorites', label: 'Favorites' },
];

const SCOPE_STORAGE_KEY = 'stackListScope';

const isScope = (value: string | null): value is Scope => SCOPES.some((s) => s.value === value);

const scopeFilter = (scope: Scope) => SCOPES.find((s) => s.value === scope)?.filter;

const readStoredScope = (): Scope | null => {
  try {
    const value = localStorage.getItem(SCOPE_STORAGE_KEY);
    return isScope(value) ? value : null;
  } catch {
    return null;
  }
};

const storeScope = (scope: Scope) => {
  try {
    localStorage.setItem(SCOPE_STORAGE_KEY, scope);
  } catch {
    // The choice then lasts only for this page.
  }
};

type View = 'cards' | 'table';
const VIEW_STORAGE_KEY = 'stackListView';

const readStoredView = (): View => {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'table' ? 'table' : 'cards';
  } catch {
    return 'cards';
  }
};

type BulkAction = 'deploy' | 'stop' | 'clean' | 'delete';

const BULK_ACTION_LABELS: Record<BulkAction, string> = {
  deploy: 'Deploy',
  stop: 'Stop',
  clean: 'Clean',
  delete: 'Delete',
};

const stacks = (n: number) => `${n} ${n === 1 ? 'stack' : 'stacks'}`;

/** Splits a bulk delete selection the way the API treats each stack (#755). */
const planBulkDelete = (selected: StackInstance[]) => {
  const drafts: StackInstance[] = [];
  const cleanup: StackInstance[] = [];
  const skipped: StackInstance[] = [];
  for (const inst of selected) {
    if (DELETE_BLOCKED_STATUSES.has(inst.status)) skipped.push(inst);
    else if (CLEANUP_FIRST_STATUSES.has(inst.status)) cleanup.push(inst);
    else drafts.push(inst);
  }
  return { drafts, cleanup, skipped, ids: [...drafts, ...cleanup].map((inst) => inst.id) };
};

const skippedMessage = (skipped: StackInstance[]) => {
  const pronoun = skipped.length === 1 ? 'it' : 'them';
  // Only a deploy can be stopped; the other blocked statuses must finish.
  const canStop = skipped.every((inst) => inst.status === 'deploying' || inst.status === 'stabilizing');
  return `Skipped: ${skipped.map((inst) => `${inst.name} is ${inst.status}`).join(', ')}. `
    + `Wait for ${pronoun} to finish${canStop ? `, or stop ${pronoun}` : ''}, then delete ${pronoun}.`;
};

const getPrimaryUrl = (status: NamespaceStatus): string | null => {
  // The ingress marked as primary (annotation k8s-stack-manager.io/primary-url),
  // else the first ingress URL
  if (status.ingresses?.length) {
    return (status.ingresses.find((ing) => ing.primary) ?? status.ingresses[0]).url;
  }
  // First LoadBalancer external IP
  for (const chart of status.charts || []) {
    for (const svc of chart.services || []) {
      if (svc.type === 'LoadBalancer' && svc.external_ip) {
        const port = (svc.ports || [])[0]?.replace(/\/.*/, '') || '';
        const portSuffix = port ? `:${port}` : '';
        return `http://${svc.external_ip}${portSuffix}`;
      }
    }
  }
  return null;
};

type K8sHealthStatus = NamespaceStatus['status'];

interface InstanceCardProps {
  instance: StackInstance;
  isSelected: boolean;
  /** Show the bulk-selection checkbox (only for instances the user may modify). */
  selectable: boolean;
  isFavorite: boolean;
  clusterName?: string;
  url?: string;
  k8sHealth?: K8sHealthStatus;
  onToggleSelect: (id: string) => void;
  onFavoriteChange: (id: string, favorited: boolean) => void;
  canModify: boolean;
  busy: boolean;
  onDeploy: (instance: StackInstance) => void;
  onStop: (instance: StackInstance) => void;
  onExtended: (id: string, expiresAt: string) => void;
}

const InstanceCard = ({ instance, isSelected, selectable, isFavorite, clusterName, url, k8sHealth, onToggleSelect, onFavoriteChange, canModify, busy, onDeploy, onStop, onExtended }: InstanceCardProps) => (
  <Card
    sx={{
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      outline: isSelected ? 2 : 0,
      outlineColor: 'primary.main',
      outlineStyle: 'solid',
    }}
  >
    <CardContent sx={{ flex: 1 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
          {selectable && (
            <Checkbox
              checked={isSelected}
              onChange={() => onToggleSelect(instance.id)}
              onClick={(e) => e.stopPropagation()}
              slotProps={{ input: { 'aria-label': `Select ${instance.name}` } }}
              size="small"
            />
          )}
          <FavoriteButton
            entityType="instance"
            entityId={instance.id}
            size="small"
            initialFavorited={isFavorite}
            onChange={(favorited) => onFavoriteChange(instance.id, favorited)}
          />
          <Typography variant="h6" component="h2" sx={{ minWidth: 0 }}>
            {/* The link clips itself: a clipping h2 would cut its focus ring. */}
            <Link component={RouterLink} to={`/stack-instances/${instance.id}`} color="inherit" underline="hover" noWrap sx={{ display: 'block' }}>
              {instance.name}
            </Link>
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <StatusChip status={instance.status} deleting={instance.delete_after_clean} />
          <PodHealthIcon status={k8sHealth} instanceStatus={instance.status} />
        </Box>
      </Box>
      {instance.status === 'error' && instance.error_message && (
        <Typography
          variant="body2"
          color="error"
          title={instance.error_message}
          sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', mb: 0.5 }}
        >
          {instance.error_message}
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary">Branch: {instance.branch}</Typography>
      {instance.owner_username && (
        <Typography variant="body2" color="text.secondary">Owner: {instance.owner_username}</Typography>
      )}
      <Typography variant="body2" color="text.secondary">Namespace: {instance.namespace}</Typography>
      {instance.definition_name && (
        <Typography variant="body2" color="text.secondary">Definition: {instance.definition_name}</Typography>
      )}
      {clusterName && (
        <Typography variant="body2" color="text.secondary">Cluster: {clusterName}</Typography>
      )}
      {url && (
        <Link
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          variant="body2"
          sx={{ display: 'block', mt: 0.5, fontFamily: 'monospace', fontSize: '0.75rem' }}
          noWrap
        >
          {url}
        </Link>
      )}
      <TeamBadge teamName={instance.team_name} sx={{ mt: 0.5, mr: 0.5 }} />
      <ExpiryChip instance={instance} />
      {instance.last_deployed_at && (
        <Tooltip title={new Date(instance.last_deployed_at).toLocaleString()} arrow>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            Deployed {timeAgo(instance.last_deployed_at)}
          </Typography>
        </Tooltip>
      )}
      <InstanceQuickActions instance={instance} canModify={canModify} sx={{ mt: 1 }} busy={busy} onDeploy={onDeploy} onStop={onStop} onExtended={onExtended} />
    </CardContent>
  </Card>
);

const Dashboard = () => {
  const [instances, setInstances] = useState<StackInstance[]>([]);
  // The expiring list needs the time: a stack enters the 1 h window without a list change.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [clusters, setClusters] = useState<Cluster[]>([]);
  const [templates, setTemplates] = useState<StackTemplate[]>([]);
  const [favorites, setFavorites] = useState<UserFavorite[]>([]);
  const [loading, setLoading] = useState(true);
  const searchRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [wizardDismissed, setWizardDismissed] = useState(() => isSetupWizardDismissed());
  const wizardDismissedRef = useRef(wizardDismissed);
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL wins over the stored choice, so a shared link opens the same view.
  // Neither: the first load picks Mine or All (auto).
  const [initialScope] = useState<Scope | null>(() => {
    const fromUrl = searchParams.get('scope');
    return isScope(fromUrl) ? fromUrl : readStoredScope();
  });
  const [scope, setScope] = useState<Scope | null>(initialScope);
  const [view, setView] = useState<View>(readStoredView);
  const changeView = (next: View | null) => {
    if (!next) return;
    setView(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // The choice then lasts only for this page.
    }
  };
  // My team shows only for a member of a team.
  const [hasTeam, setHasTeam] = useState(false);
  // The resolved scope; null until the first load ends. Never auto.
  const scopeRef = useRef<Scope | null>(null);
  // Every load takes a number; an answer with an old number is dropped.
  const loadSeqRef = useRef(0);
  // A live reload waits for a scope load (the first load or a chip load), so
  // it cannot cancel it or be lost before the scope is known.
  const scopeLoadPendingRef = useRef(true);
  const scopeGroupRef = useRef<HTMLDivElement>(null);
  // A stack-exists answer from before the last list or chip load, or a
  // favorites list requested before the last star change, is dropped.
  const probeSeqRef = useRef(0);
  const favoritesRevRef = useRef(0);
  const reloadAfterScopeLoadRef = useRef(false);
  const [scopeLoading, setScopeLoading] = useState(false);
  const [scopeError, setScopeError] = useState<string | null>(null);
  // Whether any stack exists, for the setup wizard; null is unknown.
  const [anyStackExists, setAnyStackExists] = useState<boolean | null>(null);
  const { user } = useAuth();
  // The search box has its own state: the router applies URL changes in a transition, and an
  // input that reads the URL loses keystrokes. For the same reason the `prev` of setSearchParams
  // can be stale, so URL writes build on the last URL this page wrote (#754).
  const [search, setSearch] = useState(() => searchParams.get('q') ?? '');
  const statusParam = searchParams.get('status');
  const statusFilter = statusParam && STATUSES.includes(statusParam) ? statusParam : 'All';
  const urlRef = useRef(searchParams.toString());
  const pendingUrlsRef = useRef<string[]>([]);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const now = searchParams.toString();
    const own = pendingUrlsRef.current.indexOf(now);
    if (own >= 0) {
      pendingUrlsRef.current.splice(0, own + 1);
      return;
    }
    // A link or Back/Forward changed the URL. Keep text being typed unless q changed.
    const prevQ = new URLSearchParams(urlRef.current).get('q') ?? '';
    const q = searchParams.get('q') ?? '';
    pendingUrlsRef.current = [];
    urlRef.current = now;
    if (q === prevQ) return;
    clearTimeout(searchTimerRef.current);
    setSearch(q);
  }, [searchParams]);
  useEffect(() => () => clearTimeout(searchTimerRef.current), []);
  /** Sets or removes list parameters in the URL; an empty value removes the key. */
  const setFilterParams = useCallback((values: Record<string, string>) => {
    const params = new URLSearchParams(urlRef.current);
    for (const [key, value] of Object.entries(values)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const next = params.toString();
    if (next === urlRef.current) return;
    urlRef.current = next;
    pendingUrlsRef.current.push(next);
    setSearchParams(params, { replace: true });
  }, [setSearchParams]);
  // Safari refuses more than 100 history replacements in 10 s, so typing writes the URL late.
  const changeSearch = useCallback((value: string) => {
    setSearch(value);
    clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => setFilterParams({ q: value }), 300);
  }, [setFilterParams]);
  const statusLabelId = useId();
  const [instanceUrls, setInstanceUrls] = useState<Record<string, string>>({});
  const [instanceHealth, setInstanceHealth] = useState<Record<string, K8sHealthStatus>>({});
  const navigate = useNavigate();
  const { showSuccess, showError } = useNotification();

  // Bulk operation state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkAction, setBulkAction] = useState<BulkAction | null>(null);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkResultOpen, setBulkResultOpen] = useState(false);
  const [bulkResult, setBulkResult] = useState<BulkOperationResponse | null>(null);
  const [bulkDeleteTyped, setBulkDeleteTyped] = useState('');
  const draftsHeadingId = useId();
  const cleanupHeadingId = useId();

  // Show a loaded list. An empty server-filtered scope says nothing about other
  // stacks, so the wizard asks the server once whether any stack exists.
  const applyInstances = useCallback((target: Scope, data: StackInstance[]) => {
    const probe = ++probeSeqRef.current;
    setInstances(data);
    setScopeLoading(false);
    setScopeError(null);
    if (data.length > 0) {
      setAnyStackExists(true);
    } else if (!scopeFilter(target)) {
      setAnyStackExists(false);
    } else if (!wizardDismissedRef.current) {
      instanceService.listPaged({ page: 1, pageSize: 1 })
        .then((res) => { if (probe === probeSeqRef.current) setAnyStackExists(res.total > 0); })
        .catch(() => { if (probe === probeSeqRef.current) setAnyStackExists(true); });
    }
    // A stack can be gone without an instance.deleted message (for example
    // while the socket was down). It must not stay in the bulk selection.
    const existing = new Set(data.map((inst) => inst.id));
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((selectedId) => existing.has(selectedId)));
      return next.size === prev.size ? prev : next;
    });
  }, []);

  // The page searches and filters in the browser, so it loads all instances
  // of the scope (all pages), not only the first page of the API.
  const refreshInstances = useCallback(async () => {
    if (scopeLoadPendingRef.current) {
      reloadAfterScopeLoadRef.current = true;
      return;
    }
    const target = scopeRef.current;
    if (!target) return;
    const seq = ++loadSeqRef.current;
    const favRev = favoritesRevRef.current;
    try {
      // Favorites filters by the favorites list, so it must be current too.
      const [data, favData] = await Promise.all([
        instanceService.listAll(scopeFilter(target)),
        target === 'favorites' ? favoriteService.list() : Promise.resolve(null),
      ]);
      if (seq !== loadSeqRef.current) return;
      if (favData && favRev === favoritesRevRef.current) setFavorites(favData);
      applyInstances(target, data || []);
    } catch {
      // Keep the rows that are already loaded.
      if (seq === loadSeqRef.current) setScopeLoading(false);
    }
  }, [applyInstances]);

  const endScopeLoad = useCallback(() => {
    scopeLoadPendingRef.current = false;
    if (!reloadAfterScopeLoadRef.current) return;
    reloadAfterScopeLoadRef.current = false;
    void refreshInstances();
  }, [refreshInstances]);

  useEffect(() => {
    // null rows: the list of a known scope failed; the scope error offers Retry.
    const teamsLoad = teamService.listMine().catch(() => [] as Team[]);
    const resolveScope = async (): Promise<[Scope, StackInstance[] | null]> => {
      // A team scope without a team falls back to auto.
      const keepInitial = initialScope && (initialScope !== 'team' || (await teamsLoad).length > 0);
      if (keepInitial) return [initialScope, await instanceService.listAll(scopeFilter(initialScope)).catch(() => null)];
      try {
        const mine = await instanceService.listAll({ owner: 'me' });
        if (mine && mine.length > 0) return ['mine', mine];
      } catch {
        // Show All instead.
      }
      return ['all', await instanceService.listAll()];
    };
    // A StrictMode remount bumps the sequence; drop the older answer then.
    const seq = ++loadSeqRef.current;
    const fetchData = async () => {
      try {
        const [[resolved, instData], clsData, tmplData, favData, teams] = await Promise.all([
          resolveScope(),
          clusterService.list().catch(() => [] as Cluster[]),
          templateService.list().catch(() => [] as StackTemplate[]),
          favoriteService.list().catch(() => null),
          teamsLoad,
        ]);
        if (seq !== loadSeqRef.current) return;
        setHasTeam(teams.length > 0);
        scopeRef.current = resolved;
        setScope(resolved);
        if (!instData || (resolved === 'favorites' && !favData)) {
          setInstances([]);
          setScopeError('Failed to load stacks');
        } else {
          applyInstances(resolved, instData);
        }
        setClusters(clsData || []);
        setTemplates(tmplData || []);
        setFavorites(favData || []);
      } catch {
        if (seq === loadSeqRef.current) setError('Failed to load stacks');
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
          endScopeLoad();
        }
      }
    };
    fetchData();
  }, [initialScope, applyInstances, endScopeLoad]);

  const handleScopeChange = useCallback((next: Scope) => {
    if (next === scopeRef.current && !scopeError) return;
    scopeRef.current = next;
    setScope(next);
    storeScope(next);
    setFilterParams({ scope: next });
    setSelectedIds(new Set());
    setScopeError(null);
    setScopeLoading(true);
    scopeLoadPendingRef.current = true;
    const seq = ++loadSeqRef.current;
    const favRev = favoritesRevRef.current;
    probeSeqRef.current += 1;
    void Promise.all([
      instanceService.listAll(scopeFilter(next)),
      // Cards remount on a scope change, so stars set since the last load must count.
      favoriteService.list().catch((err) => {
        if (next === 'favorites') throw err;
        return null;
      }),
    ]).then(([data, favData]) => {
      if (seq !== loadSeqRef.current) return;
      if (favData && favRev === favoritesRevRef.current) setFavorites(favData);
      applyInstances(next, data || []);
      endScopeLoad();
    }).catch(() => {
      if (seq !== loadSeqRef.current) return;
      setInstances([]);
      setScopeLoading(false);
      setScopeError('Failed to load stacks');
      endScopeLoad();
    });
  }, [setFilterParams, applyInstances, endScopeLoad, scopeError]);

  // Back, Forward or a link can change ?scope= while the page stays mounted.
  // React only to a URL change: a chip click sets scopeRef before the router
  // applies its own URL update, so the two differ for a moment.
  // shortcut: a URL change during the first load is ignored; the chips are not shown then.
  const urlScope = searchParams.get('scope');
  const lastUrlScopeRef = useRef(urlScope);
  useEffect(() => {
    if (urlScope === lastUrlScopeRef.current) return;
    lastUrlScopeRef.current = urlScope;
    if (urlScope === 'team' && !hasTeam) return;
    if (isScope(urlScope) && scopeRef.current && urlScope !== scopeRef.current) handleScopeChange(urlScope);
  }, [urlScope, handleScopeChange, hasTeam]);

  const handleFavoriteChange = useCallback((id: string, favorited: boolean) => {
    favoritesRevRef.current += 1;
    setFavorites((prev) => {
      const rest = prev.filter((fav) => !(fav.entity_type === 'instance' && fav.entity_id === id));
      if (!favorited) return rest;
      return [...rest, { id: `local-${id}`, user_id: '', entity_type: 'instance', entity_id: id, created_at: new Date().toISOString() }];
    });
    // The card and its focused star leave Favorites; keep focus on the page.
    if (!favorited && scopeRef.current === 'favorites') {
      scopeGroupRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    }
  }, []);

  // IDs in the list, for the WebSocket handler: an event for an unknown
  // instance (created by another user or in another tab after the page
  // loaded) reloads the list.
  const instanceIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    instanceIdsRef.current = new Set(instances.map((inst) => inst.id));
  }, [instances]);

  // One reload for a burst of events (a deploy sends several status events),
  // and at most one reload per unknown ID, so an instance that stays absent
  // from the list does not reload it on every event.
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reloadedForRef = useRef<Set<string>>(new Set());
  const scheduleReload = useCallback((instanceId: string) => {
    if (reloadedForRef.current.has(instanceId)) return;
    reloadedForRef.current.add(instanceId);
    if (reloadTimerRef.current) return;
    reloadTimerRef.current = setTimeout(() => {
      reloadTimerRef.current = null;
      void refreshInstances();
    }, NEW_INSTANCE_RELOAD_DELAY_MS);
  }, [refreshInstances]);
  // A finished deploy (status running or partial) can change the card: the deploy time
  // and the URL (a chart can add or change the primary Ingress). One list
  // reload for a burst of finished deploys.
  const finishedReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleFinishedReload = useCallback(() => {
    if (finishedReloadTimerRef.current) return;
    finishedReloadTimerRef.current = setTimeout(() => {
      finishedReloadTimerRef.current = null;
      void refreshInstances();
    }, NEW_INSTANCE_RELOAD_DELAY_MS);
  }, [refreshInstances]);
  useEffect(() => () => {
    if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
    if (finishedReloadTimerRef.current) clearTimeout(finishedReloadTimerRef.current);
  }, []);

  // Instance IDs with an answered status request. A URL that comes later arrives by WebSocket.
  const fetchedStatusIdsRef = useRef<Set<string>>(new Set());
  // Track currently in-flight fetches to avoid duplicate requests
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  // Per instance: raised when a deploy finishes, because a request that started before
  // that describes the old deploy. A list reload does not raise it: its answers stay good.
  const statusGenerationRef = useRef<Map<string, number>>(new Map());

  // Phase 2: fetch status/URLs for newly running/deploying instances
  useEffect(() => {
    const running = instances.filter(
      (i) => i.status === 'running' || i.status === 'partial' || i.status === 'deploying' || i.status === 'stabilizing',
    );
    const newRunning = running.filter(
      (i) => !fetchedStatusIdsRef.current.has(i.id) && !inFlightIdsRef.current.has(i.id),
    );
    if (newRunning.length === 0) return;

    // Mark as in-flight to avoid duplicate requests during async window. A new list
    // skips these IDs, so their answers must still be applied when the list changes
    // (they merge by ID), or they stay in-flight and their health never shows.
    for (const inst of newRunning) {
      inFlightIdsRef.current.add(inst.id);
    }
    const generations = newRunning.map((inst) => statusGenerationRef.current.get(inst.id) ?? 0);

    Promise.allSettled(
      newRunning.map(async (inst) => {
        const st: NamespaceStatus = await instanceService.getStatus(inst.id);
        const url = getPrimaryUrl(st);
        return { id: inst.id, url, health: st.status };
      }),
    ).then((settled) => {
      const newUrls: Record<string, string> = {};
      const newHealth: Record<string, K8sHealthStatus> = {};
      settled.forEach((r, idx) => {
        const { id } = newRunning[idx];
        // A deploy finished after this request started, and a newer request took over.
        // Its in-flight mark belongs to that request too.
        if ((statusGenerationRef.current.get(id) ?? 0) !== generations[idx]) return;
        inFlightIdsRef.current.delete(id);
        if (r.status === 'fulfilled') {
          fetchedStatusIdsRef.current.add(id);
          newHealth[id] = r.value.health;
          if (r.value.url) newUrls[id] = r.value.url;
        }
      });
      if (Object.keys(newUrls).length > 0) {
        setInstanceUrls((prev) => ({ ...prev, ...newUrls }));
      }
      if (Object.keys(newHealth).length > 0) {
        setInstanceHealth((prev) => ({ ...prev, ...newHealth }));
      }
    });
  }, [instances]);

  // One announcement for the health and lifecycle changes of a moment. A stack seen for
  // the first time is silent, so a filter or page change announces nothing.
  const [healthAnnouncement, setHealthAnnouncement] = useState('');
  const knownHealthRef = useRef<Record<string, string>>({});
  const knownStatusRef = useRef<Record<string, string>>({});
  const lifecycle = useMemo(() => Object.fromEntries(instances.map((i) => [i.id, i.status])), [instances]);
  const pendingHealthRef = useRef<Map<string, HealthChange>>(new Map());
  const instancesRef = useRef(instances);
  useEffect(() => {
    instancesRef.current = instances;
  }, [instances]);
  // The health before the batch: a stack that ends the batch where it began is not announced.
  const batchStartRef = useRef<Map<string, string>>(new Map());
  const announcedRef = useRef('');
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const names = new Map(instancesRef.current.map((i) => [i.id, i.name]));
    const nameOf = (id: string) => names.get(id);
    const changes = [
      ...diffHealth(knownHealthRef.current, instanceHealth, nameOf, 'health'),
      ...diffHealth(knownStatusRef.current, lifecycle, nameOf, 'status'),
    ];
    for (const change of changes) {
      const key = `${change.kind}:${change.id}`;
      const known = change.kind === 'health' ? knownHealthRef.current : knownStatusRef.current;
      if (!batchStartRef.current.has(key)) batchStartRef.current.set(key, known[change.id]);
      // A later change of the same stack replaces the earlier one in the batch.
      pendingHealthRef.current.set(key, change);
    }
    knownHealthRef.current = { ...instanceHealth };
    knownStatusRef.current = { ...lifecycle };
    // One timer per batch: a steady stream of changes cannot delay the announcement.
    if (changes.length === 0 || announceTimerRef.current) return;
    announceTimerRef.current = setTimeout(() => {
      announceTimerRef.current = null;
      const settled = [...pendingHealthRef.current.values()].filter((c) => batchStartRef.current.get(`${c.kind}:${c.id}`) !== c.status);
      pendingHealthRef.current.clear();
      batchStartRef.current.clear();
      const text = summarizeHealthChanges(settled);
      if (!text) return;
      const announce = () => {
        announcedRef.current = text;
        setHealthAnnouncement(text);
      };
      if (text !== announcedRef.current) {
        announce();
        return;
      }
      // The same text again: clear it first, so that a screen reader reads it again.
      setHealthAnnouncement('');
      repeatTimerRef.current = setTimeout(announce, 100);
    }, 1000);
  }, [instanceHealth, lifecycle]);
  useEffect(() => () => {
    if (announceTimerRef.current) clearTimeout(announceTimerRef.current);
    if (repeatTimerRef.current) clearTimeout(repeatTimerRef.current);
  }, []);

  // Live-update instance statuses via WebSocket.
  const handleWsMessage = useCallback((msg: WsMessage) => {
    if (msg.type === 'instance.created') {
      const payload = msg.payload as { instance_id?: string };
      if (payload.instance_id && !instanceIdsRef.current.has(payload.instance_id)) {
        scheduleReload(payload.instance_id);
      }
      return;
    }
    if (msg.type === 'deployment.status') {
      const payload = msg.payload as DeploymentStatusPayload;
      if (!payload.instance_id || !payload.status) return;
      const id = payload.instance_id;
      // A deploy where only some charts succeed finishes as partial.
      const finished = payload.status === 'running' || payload.status === 'partial';
      if (finished) {
        // Fetch the URL again for the new deploy. A request that is running now
        // describes the old deploy, so it no longer counts. Do this for a stack outside
        // the scope too: its cached URL would come back with All.
        statusGenerationRef.current.set(id, (statusGenerationRef.current.get(id) ?? 0) + 1);
        inFlightIdsRef.current.delete(id);
        fetchedStatusIdsRef.current.delete(id);
      }
      if (!instanceIdsRef.current.has(id)) {
        // A server-filtered scope loads a subset, so an unknown ID there is
        // most likely another user's stack; instance.created covers new ones.
        // Before the first load ends the scope is unknown, so the reload waits for it.
        const target = scopeRef.current;
        if (!target || !scopeFilter(target)) scheduleReload(id);
        return;
      }
      // Reload the list for the new deploy time. The setInstances below runs the
      // status effect, which asks again at once; that does not depend on the reload.
      if (finished) scheduleFinishedReload();
      const withStatus = (prev: StackInstance[]) =>
        prev.map((inst) =>
          inst.id === payload.instance_id
            ? {
              ...inst,
              status: payload.status as string,
              delete_after_clean: payload.delete_after_clean === true,
              // The failing list shows this error and its time; the list reload skips a failure.
              ...(payload.status === 'error' && { error_message: payload.error_message, updated_at: new Date().toISOString() }),
            }
            : inst
        );
      setInstances(withStatus);
    }
    if (msg.type === 'instance.deleted') {
      const payload = msg.payload as { instance_id?: string };
      const deletedId = payload.instance_id;
      if (!deletedId) return;
      const withoutDeleted = (prev: StackInstance[]) => prev.filter((inst) => inst.id !== deletedId);
      setInstances(withoutDeleted);
      setSelectedIds((prev) => {
        if (!prev.has(deletedId)) return prev;
        const next = new Set(prev);
        next.delete(deletedId);
        return next;
      });
      return;
    }
    if (msg.type === 'ws.reconnected') {
      fetchedStatusIdsRef.current.clear();
      // A new array runs the status effect again, also when the reload fails.
      setInstances((prev) => [...prev]);
      void refreshInstances();
      return;
    }
    if (msg.type === 'instance.status') {
      const payload = msg.payload as {
        instance_id?: string;
        status?: string;
        namespace_status?: NamespaceStatus;
      };
      const id = payload.instance_id;
      const nextHealth = payload.namespace_status?.status;
      if (id && nextHealth) {
        setInstanceHealth((prev) => ({ ...prev, [id]: nextHealth }));
      }
      // Never clear a known URL on a payload without one.
      const url = id && payload.namespace_status ? getPrimaryUrl(payload.namespace_status) : null;
      if (id && url) {
        setInstanceUrls((prev) => (prev[id] === url ? prev : { ...prev, [id]: url }));
      }
    }
  }, [scheduleReload, scheduleFinishedReload, refreshInstances]);

  useWebSocket(handleWsMessage);

  // Keyboard shortcuts
  useEffect(() => {
    const isFormOrEditable = (el: HTMLElement | null | undefined) =>
      !!el &&
      (el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable);

    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept when typing in inputs
      const target = e.target as HTMLElement;
      if (isFormOrEditable(target) || isFormOrEditable(document.activeElement as HTMLElement | null)) {
        return;
      }

      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      }

      if (e.key === 'Escape') {
        // Clear selection if any, otherwise clear search
        if (selectedIds.size > 0) {
          setSelectedIds(new Set());
        } else if (search) {
          clearTimeout(searchTimerRef.current);
          setSearch('');
          setFilterParams({ q: '' });
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [selectedIds.size, search, setFilterParams]);

  // Page not found links here (#842). The field is missing while loading, on an error and in the
  // setup wizard: keep the parameter until it shows.
  const focusParam = searchParams.get('focus');
  useEffect(() => {
    if (focusParam !== 'search' || !searchRef.current) return;
    searchRef.current.focus();
    setFilterParams({ focus: '' });
  }, [loading, error, wizardDismissed, anyStackExists, focusParam, setFilterParams]);

  const clusterNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of clusters) {
      map.set(c.id, c.name);
    }
    return map;
  }, [clusters]);

  const favoriteInstanceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const fav of favorites) {
      if (fav.entity_type === 'instance') ids.add(fav.entity_id);
    }
    return ids;
  }, [favorites]);

  const scopedInstances = useMemo(
    () => (scope === 'favorites' ? instances.filter((inst) => favoriteInstanceIds.has(inst.id)) : instances),
    [scope, instances, favoriteInstanceIds],
  );

  const { failing, expiring } = useMemo(() => summaryLists(scopedInstances, now), [scopedInstances, now]);
  const handleExtended = useCallback((id: string, expiresAt: string) => {
    setInstances((prev) => prev.map((inst) => (inst.id === id ? { ...inst, expires_at: expiresAt } : inst)));
  }, []);

  const filterOptions = useMemo(() => {
    const lists = {} as Record<IdFilterKey, { value: string; label: string }[]>;
    for (const f of ID_FILTERS) {
      const seen = new Map<string, string>();
      for (const inst of scopedInstances) {
        const id = f.id(inst);
        if (id && !seen.has(id)) seen.set(id, f.name(inst, clusterNameMap));
      }
      lists[f.key] = [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
    }
    return lists;
  }, [scopedInstances, clusterNameMap]);
  // An ID that is not in the scope counts as no filter.
  const idFilter = (key: IdFilterKey) => {
    const value = searchParams.get(key);
    return value && filterOptions[key].some((o) => o.value === value) ? value : '';
  };

  const activeIdFilters = ID_FILTERS.map((f) => ({ ...f, value: idFilter(f.key) })).filter((f) => f.value);

  const query = search.toLowerCase();
  const filtered = scopedInstances.filter((inst) => {
    if (statusFilter !== 'All' && inst.status !== statusFilter) return false;
    if (activeIdFilters.some((f) => f.id(inst) !== f.value)) return false;
    if (query && ![inst.name, inst.branch, inst.namespace, inst.owner_username, inst.definition_name]
      .some((field) => field?.toLowerCase().includes(query))) return false;
    return true;
  }).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());

  // Bulk operations need the devops role (backend route guard), and each
  // instance must be modifiable by the user (owner, admin or devops).
  const canBulk = hasAtLeastRole(user?.role, 'devops');
  const selectableFiltered = useMemo(
    () => (canBulk ? filtered.filter((inst) => canModifyInstance(user, inst)) : []),
    [canBulk, filtered, user],
  );
  const selectableIds = useMemo(() => new Set(selectableFiltered.map((inst) => inst.id)), [selectableFiltered]);

  // Bulk selection helpers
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

  // The header acts on the visible stacks only. A selection under another
  // filter stays, and the toolbar counts it as "not shown".
  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allVisibleSelected = selectableFiltered.every((inst) => prev.has(inst.id));
      for (const inst of selectableFiltered) {
        if (allVisibleSelected) {
          next.delete(inst.id);
        } else {
          next.add(inst.id);
        }
      }
      return next;
    });
  }, [selectableFiltered]);

  const handleClearFilters = useCallback(() => {
    clearTimeout(searchTimerRef.current);
    setSearch('');
    setFilterParams({ q: '', status: '', cluster: '', definition: '', owner: '' });
  }, [setFilterParams]);

  const selectedInstances = useMemo(() => {
    return instances.filter((inst) => selectedIds.has(inst.id));
  }, [instances, selectedIds]);

  const bulkDeletePlan = useMemo(() => planBulkDelete(selectedInstances), [selectedInstances]);
  // A status update can change what a bulk delete sends; the typed confirmation then no longer covers it.
  const bulkDeleteIdsKey = bulkDeletePlan.ids.join(',');
  useEffect(() => setBulkDeleteTyped(''), [bulkDeleteIdsKey]);

  const handleBulkActionClick = useCallback((action: BulkAction) => {
    setBulkAction(action);
    setBulkDeleteTyped('');
    setBulkConfirmOpen(true);
  }, []);

  const handleBulkConfirm = useCallback(async () => {
    // A bulk delete sends only the stacks the API accepts; the dialog lists the skipped ones.
    const ids = bulkAction === 'delete' ? bulkDeletePlan.ids : Array.from(selectedIds);
    if (!bulkAction || ids.length === 0) return;

    setBulkConfirmOpen(false);
    setBulkLoading(true);

    try {
      let result: BulkOperationResponse;
      switch (bulkAction) {
        case 'deploy':
          result = await instanceService.bulkDeploy(ids);
          break;
        case 'stop':
          result = await instanceService.bulkStop(ids);
          break;
        case 'clean':
          result = await instanceService.bulkClean(ids);
          break;
        case 'delete':
          result = await instanceService.bulkDelete(ids);
          break;
      }

      setBulkResult(result);
      setBulkResultOpen(true);

      if (result.failed === 0) {
        showSuccess(`Bulk ${bulkAction}: ${result.succeeded}/${result.total} succeeded`);
      } else {
        showError(`Bulk ${bulkAction}: ${result.failed}/${result.total} failed`);
      }

      // Refresh instances to reflect new statuses
      await refreshInstances();
    } catch (err) {
      showError(await describeApiError(err, `Bulk ${bulkAction} failed`));
    } finally {
      setBulkLoading(false);
    }
  }, [bulkAction, bulkDeletePlan, selectedIds, showSuccess, showError, refreshInstances]);

  // The target outlives the open flag, so a closing dialog keeps its text.
  const [deployTarget, setDeployTarget] = useState<StackInstance | null>(null);
  const [deployOpen, setDeployOpen] = useState(false);
  const [stopTarget, setStopTarget] = useState<StackInstance | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const openDeploy = useCallback((inst: StackInstance) => { setDeployTarget(inst); setDeployOpen(true); }, []);
  const openStop = useCallback((inst: StackInstance) => { setStopTarget(inst); setStopOpen(true); }, []);
  const runQuickAction = useCallback(async (action: 'deploy' | 'stop', inst: StackInstance) => {
    setBusyIds((prev) => new Set(prev).add(inst.id));
    const done = () => setBusyIds((prev) => { const next = new Set(prev); next.delete(inst.id); return next; });
    try {
      await (action === 'deploy' ? instanceService.deploy(inst.id) : instanceService.stop(inst.id));
      showSuccess(action === 'deploy' ? `Deployment started for ${inst.name}` : `Stop started for ${inst.name}`);
    } catch (err) {
      showError(await describeApiError(err, action === 'deploy' ? `Failed to start deployment of ${inst.name}` : `Failed to stop ${inst.name}`));
      done();
      return;
    }
    // Stay busy until the list shows the new status.
    await refreshInstances();
    done();
  }, [showSuccess, showError, refreshInstances]);

  const handleBulkResultClose = useCallback(() => {
    setBulkResultOpen(false);
    setBulkResult(null);
    setSelectedIds(new Set());
    setBulkAction(null);
  }, []);

  // The action stays until the next click, so the dialog keeps its content while it fades out.
  const handleBulkConfirmCancel = useCallback(() => {
    setBulkConfirmOpen(false);
  }, []);

  const handleDismissWizard = useCallback(() => {
    dismissSetupWizard();
    wizardDismissedRef.current = true;
    setWizardDismissed(true);
  }, []);

  if (loading) {
    return <LoadingState label="Loading stacks..." />;
  }

  if (error) {
    return <Alert severity="error">{error}</Alert>;
  }

  // The setup wizard shows until the first instance exists, or until the user
  // dismisses it. `instances` holds only the scope, so an empty scope does not
  // show the wizard: anyStackExists does.
  if (!wizardDismissed && anyStackExists === false) {
    return (
      <SetupWizard
        hasClusters={clusters.length > 0}
        hasTemplates={templates.length > 0}
        hasInstances={false}
        isAdmin={user?.role === 'admin'}
        isDevOps={user?.role === 'admin' || user?.role === 'devops'}
        onDismiss={handleDismissWizard}
      />
    );
  }

  // The header compares the visible IDs, not the counts: a selection under
  // another filter says nothing about the stacks on the page.
  const visibleSelectedCount = selectableFiltered.filter((inst) => selectedIds.has(inst.id)).length;
  const allFilteredSelected = selectableFiltered.length > 0 && visibleSelectedCount === selectableFiltered.length;
  const someFilteredSelected = visibleSelectedCount > 0 && !allFilteredSelected;
  const visibleIds = new Set(filtered.map((inst) => inst.id));
  const hiddenSelectedCount = [...selectedIds].filter((selectedId) => !visibleIds.has(selectedId)).length;

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
        <Typography variant="h4" component="h1">
          Stacks
        </Typography>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button
            variant="outlined"
            startIcon={<CompareArrowsIcon />}
            onClick={() => navigate('/stack-instances/compare')}
          >
            Compare
          </Button>
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/stack-instances/new')}>
            Create Instance
          </Button>
        </Box>
      </Box>

      <Box sx={{ display: 'flex', gap: 2, mb: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <TextField
          size="small"
          placeholder="Search stacks..."
          value={search}
          onChange={(e) => changeSearch(e.target.value)}
          inputRef={searchRef}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon />
                </InputAdornment>
              ),
            },
          }}
          sx={{ flex: 1, minWidth: 250 }}
        />
        <Typography variant="caption" color="text.secondary" sx={{ display: { xs: 'none', md: 'inline' } }}>
          Press <Box component="kbd" sx={{ fontFamily: 'monospace', px: 0.5, border: '1px solid', borderRadius: 3, fontSize: '0.75rem' }}>/</Box> to search
        </Typography>
        <Box ref={scopeGroupRef} role="group" aria-label="Stack scope" sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {SCOPES.filter((s) => s.value !== 'team' || hasTeam).map((s) => (
            <Chip
              key={s.value}
              label={s.label}
              onClick={() => handleScopeChange(s.value)}
              aria-pressed={scope === s.value}
              color={scope === s.value ? 'primary' : 'default'}
              variant={scope === s.value ? 'filled' : 'outlined'}
            />
          ))}
        </Box>
        <FormControl size="small" sx={{ minWidth: 160 }}>
          <InputLabel id={statusLabelId}>Status</InputLabel>
          <Select
            labelId={statusLabelId}
            value={statusFilter}
            label="Status"
            onChange={(e) => setFilterParams({ status: e.target.value === 'All' ? '' : e.target.value })}
          >
            {STATUSES.map((s) => (
              <MenuItem key={s} value={s}>{s === 'All' ? 'All Statuses' : s}</MenuItem>
            ))}
          </Select>
        </FormControl>
        {/* An active filter keeps its dropdown, so it can be removed. */}
        {ID_FILTERS.filter((f) => filterOptions[f.key].length > 1 || idFilter(f.key)).map((f) => (
          <FormControl key={f.key} size="small" sx={{ minWidth: 140, flex: { xs: '1 1 140px', sm: '0 0 auto' } }}>
            <InputLabel id={`${statusLabelId}-${f.key}`}>{f.label}</InputLabel>
            <Select
              labelId={`${statusLabelId}-${f.key}`}
              value={idFilter(f.key) || 'All'}
              label={f.label}
              onChange={(e) => setFilterParams({ [f.key]: e.target.value === 'All' ? '' : e.target.value })}
            >
              <MenuItem value="All">{f.all}</MenuItem>
              {filterOptions[f.key].map((o) => (
                <MenuItem key={o.value} value={o.value}>{o.label}</MenuItem>
              ))}
            </Select>
          </FormControl>
        ))}
      </Box>

      <DashboardWidgets
        failing={failing}
        expiring={expiring}
        onExtended={handleExtended}
        trailing={(
          <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, next: View | null) => changeView(next)} aria-label="View">
            <ToggleButton value="cards">Cards</ToggleButton>
            <ToggleButton value="table">Table</ToggleButton>
          </ToggleButtonGroup>
        )}
      />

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
            {selectedIds.size} selected{hiddenSelectedCount > 0 && ` (${hiddenSelectedCount} not shown)`}
          </Typography>
          <Button
            size="small"
            variant="contained"
            color="success"
            startIcon={bulkLoading ? <CircularProgress size={16} color="inherit" /> : <PlayArrowIcon />}
            onClick={() => handleBulkActionClick('deploy')}
            disabled={bulkLoading}
          >
            Deploy
          </Button>
          <Button
            size="small"
            variant="contained"
            color="warning"
            startIcon={bulkLoading ? <CircularProgress size={16} color="inherit" /> : <StopIcon />}
            onClick={() => handleBulkActionClick('stop')}
            disabled={bulkLoading}
          >
            Stop
          </Button>
          <Button
            size="small"
            variant="contained"
            color="info"
            startIcon={bulkLoading ? <CircularProgress size={16} color="inherit" /> : <CleaningServicesIcon />}
            onClick={() => handleBulkActionClick('clean')}
            disabled={bulkLoading}
          >
            Clean
          </Button>
          <Button
            size="small"
            variant="contained"
            color="error"
            startIcon={bulkLoading ? <CircularProgress size={16} color="inherit" /> : <DeleteIcon />}
            onClick={() => handleBulkActionClick('delete')}
            disabled={bulkLoading}
          >
            Delete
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

      <Box role="status" sx={visuallyHidden}>{healthAnnouncement}</Box>

      {!scopeLoading && !scopeError && scopedInstances.length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }} aria-live="polite">
          {filtered.length === scopedInstances.length
            ? stacks(scopedInstances.length)
            : `Showing ${filtered.length} of ${scopedInstances.length} stacks`}
        </Typography>
      )}

      {scopeError ? (
        <Alert
          severity="error"
          action={scope && <Button color="inherit" size="small" onClick={() => handleScopeChange(scope)}>Retry</Button>}
        >
          {scopeError}
        </Alert>
      ) : scopeLoading ? (
        <LinearProgress aria-label="Loading stacks" />
      ) : filtered.length === 0 && scopedInstances.length > 0 ? (
        <EmptyState
          title="No stacks match these filters"
          action={
            <Button variant="outlined" onClick={handleClearFilters}>
              Clear filters
            </Button>
          }
        />
      ) : filtered.length === 0 && scope !== 'all' ? (
        <EmptyState
          title="No stacks in this scope."
          action={
            <Button variant="outlined" onClick={() => handleScopeChange('all')}>
              Show all stacks
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No stacks found"
          description="Create a new stack to get started."
          action={
            <Button variant="outlined" onClick={() => navigate('/stack-instances/new')}>
              Create your first stack
            </Button>
          }
        />
      ) : (
        <Box>
          {/* Select All header */}
          {selectableFiltered.length > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 1, ml: 1 }}>
              <Checkbox
                checked={allFilteredSelected}
                indeterminate={someFilteredSelected}
                onChange={toggleSelectAll}
                slotProps={{ input: { 'aria-label': 'Select all stacks' } }}
                size="small"
              />
              <Typography variant="body2" color="text.secondary">
                {allFilteredSelected ? 'Deselect all' : 'Select all'} ({selectableFiltered.length})
              </Typography>
            </Box>
          )}
          {view === 'table' ? (
            <InstanceTable
              instances={filtered}
              selectedIds={selectedIds}
              selectableIds={selectableIds}
              clusterNames={clusterNameMap}
              urls={instanceUrls}
              canModify={(inst) => canModifyInstance(user, inst)}
              busyIds={busyIds}
              favoriteIds={favoriteInstanceIds}
              health={instanceHealth}
              onFavoriteChange={handleFavoriteChange}
              onToggleSelect={toggleSelect}
              onDeploy={openDeploy}
              onStop={openStop}
              onExtended={handleExtended}
            />
          ) : (
            <Grid container spacing={3}>
              {filtered.map((instance) => (
                <Grid key={instance.id} size={{ xs: 12, sm: 6, md: 4 }}>
                  <InstanceCard
                    instance={instance}
                    isSelected={selectedIds.has(instance.id)}
                    selectable={selectableIds.has(instance.id)}
                    isFavorite={favoriteInstanceIds.has(instance.id)}
                    clusterName={instance.cluster_id ? clusterNameMap.get(instance.cluster_id) : undefined}
                    url={instanceUrls[instance.id]}
                    k8sHealth={instanceHealth[instance.id]}
                    onToggleSelect={toggleSelect}
                    onFavoriteChange={handleFavoriteChange}
                    canModify={canModifyInstance(user, instance)}
                    busy={busyIds.has(instance.id)}
                    onDeploy={openDeploy}
                    onStop={openStop}
                    onExtended={handleExtended}
                  />
                </Grid>
              ))}
            </Grid>
          )}
        </Box>
      )}

      <DeployPreviewDialog
        open={deployOpen}
        instanceId={deployTarget?.id ?? ''}
        instanceName={deployTarget?.name ?? ''}
        onConfirm={() => { if (deployTarget) void runQuickAction('deploy', deployTarget); setDeployOpen(false); }}
        onClose={() => setDeployOpen(false)}
      />
      <ConfirmDialog
        open={stopOpen}
        title={`Stop ${stopTarget?.name ?? ''}?`}
        message="This uninstalls all Helm releases of the stack. The namespace stays. You can deploy the stack again later."
        onConfirm={() => { if (stopTarget) void runQuickAction('stop', stopTarget); setStopOpen(false); }}
        onCancel={() => setStopOpen(false)}
        confirmText="Stop"
      />

      {/* Bulk Confirm Dialog */}
      <Dialog open={bulkConfirmOpen} onClose={handleBulkConfirmCancel} maxWidth="sm" fullWidth>
        {bulkAction === 'delete' ? (
          <>
            <DialogTitle>
              {bulkDeletePlan.skipped.length === 0
                ? `Delete ${stacks(bulkDeletePlan.ids.length)}?`
                : `Delete ${bulkDeletePlan.ids.length} of ${stacks(selectedInstances.length)}?`}
            </DialogTitle>
            <DialogContent>
              {bulkDeletePlan.drafts.length > 0 && (
                <>
                  <Typography id={draftsHeadingId} variant="subtitle2" component="h3">Removed at once (draft, nothing deployed)</Typography>
                  <List dense aria-labelledby={draftsHeadingId}>
                    {bulkDeletePlan.drafts.map((inst) => <ListItem key={inst.id}>{inst.name}</ListItem>)}
                  </List>
                </>
              )}
              {bulkDeletePlan.cleanup.length > 0 && (
                <>
                  <Typography id={cleanupHeadingId} variant="subtitle2" component="h3">Uninstalled, then removed</Typography>
                  <Typography variant="body2" color="text.secondary">
                    Helm releases and namespaces are deleted in the background. Each stack disappears when its cleanup finishes.
                  </Typography>
                  <List dense aria-labelledby={cleanupHeadingId}>
                    {bulkDeletePlan.cleanup.map((inst) => (
                      <ListItem key={inst.id}>{inst.name}, namespace <code>{inst.namespace}</code></ListItem>
                    ))}
                  </List>
                </>
              )}
              {bulkDeletePlan.skipped.length > 0 && (
                <Alert severity="warning" sx={{ mb: 2 }}>{skippedMessage(bulkDeletePlan.skipped)}</Alert>
              )}
              <TextField
                label='Type "delete" to confirm'
                value={bulkDeleteTyped}
                onChange={(e) => setBulkDeleteTyped(e.target.value)}
                fullWidth
                size="small"
                autoComplete="off"
              />
            </DialogContent>
            <DialogActions>
              <Button onClick={handleBulkConfirmCancel}>Cancel</Button>
              <Button
                onClick={handleBulkConfirm}
                variant="contained"
                color="error"
                disabled={bulkDeleteTyped !== 'delete' || bulkDeletePlan.ids.length === 0}
              >
                Delete {stacks(bulkDeletePlan.ids.length)}
              </Button>
            </DialogActions>
          </>
        ) : (
          <>
            <DialogTitle>
              Confirm Bulk {bulkAction ? BULK_ACTION_LABELS[bulkAction] : ''}
            </DialogTitle>
            <DialogContent>
              {bulkAction === 'stop' && (
                <Alert severity="warning" sx={{ mb: 2 }}>
                  This uninstalls all Helm releases of the selected stacks. The namespaces stay.
                </Alert>
              )}
              <Typography variant="body1" sx={{ mb: 1 }}>
                {bulkAction ? BULK_ACTION_LABELS[bulkAction] : ''} {stacks(selectedInstances.length)}:
              </Typography>
              <List dense>
                {selectedInstances.map((inst) => (
                  <ListItem key={inst.id}>
                    <ListItemText
                      primary={inst.name}
                      secondary={`Status: ${inst.status}`}
                    />
                  </ListItem>
                ))}
              </List>
            </DialogContent>
            <DialogActions>
              <Button onClick={handleBulkConfirmCancel}>Cancel</Button>
              <Button
                onClick={handleBulkConfirm}
                variant="contained"
                color={bulkAction === 'stop' ? 'warning' : 'primary'}
              >
                {bulkAction ? BULK_ACTION_LABELS[bulkAction] : 'Confirm'}
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>

      {/* Bulk Results Dialog */}
      <Dialog open={bulkResultOpen} onClose={handleBulkResultClose} maxWidth="sm" fullWidth>
        <DialogTitle>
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
                  <ListItem key={item.instance_id}>
                    <ListItemText
                      primary={item.instance_name}
                      secondary={item.status === 'error' ? item.error : 'Success'}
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

export default Dashboard;
