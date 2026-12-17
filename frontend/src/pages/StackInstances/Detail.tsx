import { useEffect, useState, useCallback, useRef, useMemo, useId } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useWebSocket } from '../../hooks/useWebSocket';
import type { WsMessage, DeploymentStatusPayload } from '../../hooks/useWebSocket';
import { useDeployHistory, useRollbackTargets } from '../../hooks/useDeployHistory';
import {
  Box,
  Typography,
  Button,
  Paper,
  Alert,
  Tabs,
  Tab,
  Divider,
  Stepper,
  Step,
  StepLabel,
  Grid,
  Chip,
  CircularProgress,
  Tooltip,
  Menu,
  MenuItem,
  ListItemText,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
} from '@mui/material';
import AccessTimeIcon from '@mui/icons-material/AccessTime';
import CloseIcon from '@mui/icons-material/Close';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import StatusChip from '../../components/StatusChip';
import BranchSelector from '../../components/BranchSelector';
import ConfirmDialog from '../../components/ConfirmDialog';
import DeployPreviewDialog from '../../components/DeployPreviewDialog';
import DeploymentHistory from '../../components/DeploymentHistory';
import PodStatusDisplay from '../../components/PodStatusDisplay';
import AccessUrls from '../../components/AccessUrls';
import { mergeWatcherStatus, execPodSetChanged } from './mergeWatcherStatus';
import FavoriteButton from '../../components/FavoriteButton';
import FollowButton from '../../components/FollowButton';
import InstanceQuotaSection from '../../components/InstanceQuota';
import ActionRunHistory from '../../components/ActionRunHistory';
import { instanceService, definitionService, branchOverrideService, clusterService } from '../../api/client';
import type { RollbackResponse, StackInstance, ChartConfig, ValueOverride, ChartBranchOverride, DeploymentLog, NamespaceStatus } from '../../types';
import YamlEditor from '../../components/YamlEditor';
import TtlSelector from '../../components/TtlSelector';
import BottomBar from '../../components/BottomBar';
import useCountdown from '../../hooks/useCountdown';
import { useNotification } from '../../context/NotificationContext';
import LoadingState from '../../components/LoadingState';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import { useAuth } from '../../context/AuthContext';
import { AuditHistorySection } from '../../components/AuditHistory';
import { canModifyInstance, hasAtLeastRole } from '../../utils/roles';
import { describeApiError, getApiErrorInfo } from '../../utils/apiError';
import { downloadBlob } from '../../utils/download';
import ExtendTtlMenu from '../../components/ExtendTtlMenu';
import { useBranding } from '../../context/BrandingContext';
import { formatStopTime, hasFixedStopTime, stopTimeBounds, stopTimeError } from '../../utils/stopTime';
import { formatDurationShort } from '../../utils/expiry';
import { useInstanceActions, actionSecondaryText, ActionsIncompleteItem } from '../../components/InstanceActionsMenu';
import { successfulDeploys, currentDeployLogId, defaultRollbackTarget } from '../../utils/deployHistory';
import { mergeInstanceUpdate, DELETE_BLOCKED_STATUSES } from '../../utils/instanceState';
import CloneDialog from './CloneDialog';
import RollbackDialog from './RollbackDialog';
import TeamBadge from '../../components/TeamBadge';
import EntityLink from '../../components/EntityLink';
import { PageBreadcrumbs } from '../../components/PageHeader';

/** Statuses in which releases run, so a deploy is a redeploy and a rollback is possible. */
const DEPLOYED_STATUSES = new Set(['running', 'partial', 'error']);

const metaValueSx = { color: 'text.primary', fontWeight: 600 } as const;

/** Marks a field with an unsaved change, next to the save bar summary (#755). */
// The space keeps "<label> Edited" as the accessible name; a flex row drops it.
const EditedTag = () => (<>{' '}
  <Box
    component="span"
    sx={{
      display: 'inline-block', ml: 0.5, px: 0.75, border: 1, borderRadius: 1,
      borderColor: 'tokens.warnLine', color: 'tokens.warnInk',
      fontSize: 11, fontWeight: 600, lineHeight: 1.6, verticalAlign: 'middle', textTransform: 'none',
    }}
  >
    Edited
  </Box>
</>);
// The tag beside a field, level with the input.
const FieldEditedTag = () => <Box component="span" sx={{ mt: 1.25 }}><EditedTag /></Box>;
const editedRowSx = { display: 'flex', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap' } as const;
// A changed outlined field: a 2 px warn border on a warn wash.
const editedFieldSx = {
  '& .MuiOutlinedInput-root': { bgcolor: 'tokens.warnWash' },
  // Focus and error keep their own outline.
  '& .MuiOutlinedInput-notchedOutline, & .MuiOutlinedInput-root:hover:not(.Mui-focused):not(.Mui-error) .MuiOutlinedInput-notchedOutline': { borderColor: 'tokens.warnLine', borderWidth: 2 },
} as const;

const Detail = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const userId = user?.id;
  const userRole = user?.role;

  const [instance, setInstance] = useState<StackInstance | null>(null);
  const [charts, setCharts] = useState<ChartConfig[]>([]);
  const [, setOverrides] = useState<ValueOverride[]>([]);
  const [branch, setBranch] = useState('');
  const [branchOverrides, setBranchOverrides] = useState<Record<string, string>>({});
  const [searchParams, setSearchParams] = useSearchParams();
  // Set on a click, so the second of two charts with one name stays reachable; else ?chart=<name> (#755).
  const [pickedTab, setPickedTab] = useState<number | null>(null);
  const [editedOverrides, setEditedOverrides] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Stop time in the TTL field: undefined (a preset), null (incomplete
  // input) or the ISO time. It starts with the saved fixed stop time.
  const [stopDraft, setStopDraft] = useState<string | null | undefined>(undefined);
  // TTL preset picked in the TTL field and not yet saved.
  const [ttlDraft, setTtlDraft] = useState<number | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  /** Set when an instance.deleted message for this instance arrives. */
  const [deletedRemotely, setDeletedRemotely] = useState(false);
  const { showSuccess, showError: showErrorToast } = useNotification();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteBlockedId = useId();
  const [exportMenuAnchor, setExportMenuAnchor] = useState<HTMLElement | null>(null);
  /** Anchor of the header "Actions" menu (custom actions, export, clone, clean, delete). */
  const [actionsMenuAnchor, setActionsMenuAnchor] = useState<HTMLElement | null>(null);
  const [actionRunsVersion, setActionRunsVersion] = useState(0);
  const instanceActions = useInstanceActions(id, { onRunChanged: () => setActionRunsVersion((v) => v + 1) });
  const [deployPreviewOpen, setDeployPreviewOpen] = useState(false);
  const [unsavedDeployOpen, setUnsavedDeployOpen] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [cleanDialogOpen, setCleanDialogOpen] = useState(false);
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const history = useDeployHistory(id);
  const rollbackTargets = useRollbackTargets(id);
  const { refresh: refreshHistory, addRunning } = history;
  const { refresh: refreshRollbackTargets } = rollbackTargets;
  /** Reload the history list and the rollback targets. Errors stay in the history state. */
  const refreshDeployLogs = useCallback(() => {
    refreshHistory();
    refreshRollbackTargets();
  }, [refreshHistory, refreshRollbackTargets]);
  const [streamingLines, setStreamingLines] = useState<Record<string, string[]>>({});
  const streamingBufferRef = useRef<Record<string, string[]>>({});
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Takes the focus when the save bar goes away, so it does not fall to the body.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [k8sStatus, setK8sStatus] = useState<NamespaceStatus | null>(null);
  // Mirror of k8sStatus for the WebSocket handler, which compares the old and the new pod set.
  const k8sStatusRef = useRef<NamespaceStatus | null>(null);
  useEffect(() => { k8sStatusRef.current = k8sStatus; }, [k8sStatus]);
  // True once a getPods() response of this instance had exec_hints. The watcher status
  // never has them, so the merge then keeps "hints on, no lists" instead of the
  // fallback of older servers (one exec line per chart).
  const serverSendsExecHintsRef = useRef(false);
  const execRefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentIdRef = useRef(id);
  // Reset the per-instance exec state when the instance changes or the page closes.
  useEffect(() => {
    currentIdRef.current = id;
    serverSendsExecHintsRef.current = false;
    return () => {
      currentIdRef.current = undefined;
      if (execRefetchTimerRef.current) {
        clearTimeout(execRefetchTimerRef.current);
        execRefetchTimerRef.current = null;
      }
    };
  }, [id]);
  /** Store a getPods() response and remember whether the server sends exec hints. */
  const applyPodsStatus = useCallback((status: NamespaceStatus) => {
    if (status?.exec_hints === true) serverSendsExecHintsRef.current = true;
    k8sStatusRef.current = status;
    setK8sStatus(status);
  }, []);
  /** Fetch the pods again after 2 s without another call (trailing debounce), to refresh the exec hints. */
  const scheduleExecRefetch = useCallback(() => {
    if (!id) return;
    if (execRefetchTimerRef.current) clearTimeout(execRefetchTimerRef.current);
    execRefetchTimerRef.current = setTimeout(() => {
      execRefetchTimerRef.current = null;
      instanceService.getPods(id, { execHints: true }).then((status) => {
        if (currentIdRef.current !== id) return;
        // Keep the events of the status on the page when the new one has none.
        const prev = k8sStatusRef.current;
        applyPodsStatus(!status?.events?.length && prev?.events?.length ? { ...status, events: prev.events } : status);
      }).catch(() => {});
    }, 2000);
  }, [id, applyPodsStatus]);
  const [statusLoading, setStatusLoading] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [rollbackTargetId, setRollbackTargetId] = useState<string | undefined>(undefined);
  // The deploy picked in the history. "Show more" can load deploys that are
  // not in the loaded rollback targets.
  const [rollbackPick, setRollbackPick] = useState<DeploymentLog | undefined>(undefined);
  const [rollingBack, setRollingBack] = useState(false);
  const [savedPendingRedeploy, setSavedPendingRedeploy] = useState(false);
  // Counts deployment.status WebSocket messages. A fetched instance whose request
  // started before a newer WebSocket status must not overwrite that status.
  const wsStatusSeqRef = useRef(0);
  // The action the user started last. The backend reports a rollback with the
  // status "deploying", so the placeholder log uses this to name the action.
  const pendingActionRef = useRef<DeploymentLog['action'] | null>(null);
  const initialOverridesRef = useRef<Record<string, string>>({});
  const initialBranchRef = useRef('');
  const initialBranchOverridesRef = useRef<Record<string, string>>({});
  // Show the saved fixed stop time in the TTL field after a load or a save.
  const savedStopTime = hasFixedStopTime(instance) ? instance?.expires_at : undefined;
  useEffect(() => {
    setStopDraft(savedStopTime);
  }, [savedStopTime]);

  const { maxTtlDays, portForwardEnabled, execEnabled, streamApiKeysAllowed } = useBranding();
  const stopDraftChanged = stopDraft !== undefined && stopDraft !== savedStopTime;
  const stopDraftError = stopDraftChanged ? stopTimeError(stopDraft, stopTimeBounds(maxTtlDays)) : null;
  // A preset restarts the expiry from the save; a stop time or No expiry does not.
  const expiryDirty = stopDraftChanged || (stopDraft === undefined && ttlDraft !== undefined
    && (hasFixedStopTime(instance) || ttlDraft !== (instance?.ttl_minutes ?? 0)));

  // Changes after each save, so isDirty compares with the saved state again.
  const [saveCount, setSaveCount] = useState(0);
  // What is unsaved. A cleared editor equals no override, as handleSave sends it.
  const dirty = useMemo(() => {
    const overrideOf = (values: string | undefined) => (values?.trim() ? values : '');
    return {
      branch: branch !== initialBranchRef.current,
      overrides: new Set(charts.filter((c) => (
        overrideOf(editedOverrides[c.id]) !== overrideOf(initialOverridesRef.current[c.id])
      )).map((c) => c.id)),
      chartBranches: new Set(charts.filter((c) => (
        (branchOverrides[c.id] ?? '') !== (initialBranchOverridesRef.current[c.id] ?? '')
      )).map((c) => c.id)),
    };
    // saveCount: the saved state is in refs; a save changes them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [charts, branch, editedOverrides, branchOverrides, saveCount]);
  // The same, in the words of the save bar.
  const dirtyParts = [
    ...(dirty.branch ? ['branch'] : []),
    ...(expiryDirty ? [stopDraftChanged ? 'stop time' : 'TTL'] : []),
    ...charts.flatMap((c) => [
      ...(dirty.overrides.has(c.id) ? [`${c.chart_name} overrides`] : []),
      ...(dirty.chartBranches.has(c.id) ? [`${c.chart_name} branch`] : []),
    ]),
  ];
  const isDirty = dirtyParts.length > 0;
  useEffect(() => {
    if (!isDirty) setSaveError(null);
  }, [isDirty]);

  useUnsavedChanges(isDirty);

  // Errors that the YAML editors report, per chart. A stored invalid value also
  // reports one, but it blocks a save only after an edit: an unchanged value is
  // not sent, so it must not stop other changes, and the user must be able to fix it.
  const [overrideErrors, setOverrideErrors] = useState<Record<string, string>>({});
  const handleOverrideValidation = useCallback((chartId: string, message: string | null) => {
    setOverrideErrors((prev) => {
      if ((prev[chartId] ?? null) === message) return prev;
      const next = { ...prev };
      if (message) next[chartId] = message;
      else delete next[chartId];
      return next;
    });
  }, []);
  const invalidOverrideMessage = useMemo(() => {
    const names = charts
      .filter((c) => overrideErrors[c.id] && (editedOverrides[c.id] ?? '') !== (initialOverridesRef.current[c.id] ?? ''))
      .map((c) => `"${c.chart_name}"`);
    if (names.length === 0) return null;
    return names.length === 1
      ? `Invalid YAML in chart ${names[0]}. Fix it before you save.`
      : `Invalid YAML in charts ${names.join(', ')}. Fix them before you save.`;
    // saveCount: the saved state is in a ref; a save changes it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [charts, overrideErrors, editedOverrides, saveCount]);
  // "Save and deploy" was refused. The top message ends when the value is fixed.
  const [saveRefused, setSaveRefused] = useState(false);
  useEffect(() => {
    if (!invalidOverrideMessage) setSaveRefused(false);
  }, [invalidOverrideMessage]);

  useEffect(() => {
    if (!id) return;
    // Ignore a stale response: React StrictMode (development) runs this
    // effect twice, and the route can change before a request returns. A
    // late response would overwrite the edits of the user (#596).
    let stale = false;
    const fetchData = async () => {
      // Reset the state of the previous instance (a route change): its
      // pod request can be stale and never reset statusLoading. The
      // history hooks reset and load on the ID change.
      setK8sStatus(null);
      setStatusLoading(false);
      setError(null);
      setLoading(true);
      try {
        const inst = await instanceService.get(id);
        if (stale) return;
        setInstance(inst);
        setBranch(inst.branch);

        // Value and branch overrides are only readable by users who may modify
        // the instance (owner, admin, devops). Skip them for viewers to avoid 403s.
        const mayModify = userId !== undefined && userRole !== undefined
          && canModifyInstance({ id: userId, role: userRole }, inst);
        const [defData, overrideData, branchOverrideData] = await Promise.all([
          definitionService.get(inst.stack_definition_id),
          mayModify ? instanceService.getOverrides(id) : Promise.resolve([] as ValueOverride[]),
          mayModify ? branchOverrideService.list(id) : Promise.resolve([] as ChartBranchOverride[]),
        ]);
        if (stale) return;
        setCharts(defData.charts || []);
        setOverrides(overrideData || []);

        // Pre-populate branch overrides map (chartConfigId → branch)
        const boMap: Record<string, string> = {};
        (branchOverrideData || []).forEach((bo) => {
          boMap[bo.chart_config_id] = bo.branch;
        });
        setBranchOverrides(boMap);
        initialBranchOverridesRef.current = { ...boMap };

        // Pre-populate edited overrides with existing values
        const overrideMap: Record<string, string> = {};
        (overrideData || []).forEach((o: ValueOverride) => {
          overrideMap[o.chart_config_id] = o.values;
        });
        setEditedOverrides(overrideMap);
        initialOverridesRef.current = { ...overrideMap };
        initialBranchRef.current = inst.branch;

        // Fetch pod health for active instances (includes container states + events).
        if (inst.status === 'running' || inst.status === 'partial' || inst.status === 'deploying' || inst.status === 'stabilizing' || inst.status === 'error' || inst.status === 'stopping' || inst.status === 'cleaning') {
          try {
            setStatusLoading(true);
            const status = await instanceService.getPods(id, { execHints: true });
            if (stale) return;
            applyPodsStatus(status);
          } catch { /* ignore */ }
          finally { if (!stale) setStatusLoading(false); }
        }
      } catch {
        if (!stale) setError('Failed to load instance details');
      } finally {
        if (!stale) setLoading(false);
      }
    };
    fetchData();
    return () => {
      stale = true;
    };
  }, [id, userId, userRole, applyPodsStatus]);

  /**
   * Fetch the instance and store it. When a WebSocket status arrived while the
   * request ran, keep that newer status and its error message.
   * @param instanceId - Instance ID
   * @param adjust - Optional change to the fetched instance before it is stored
   */
  const refreshInstance = useCallback(async (
    instanceId: string,
    adjust?: (inst: StackInstance) => StackInstance,
  ) => {
    const seq = wsStatusSeqRef.current;
    const fetched = await instanceService.get(instanceId);
    const inst = adjust ? adjust(fetched) : fetched;
    setInstance((prev) => (prev && wsStatusSeqRef.current !== seq
      ? { ...inst, status: prev.status, error_message: prev.error_message, delete_after_clean: prev.delete_after_clean }
      : inst));
  }, []);

  // Live-update instance status and deploy logs via WebSocket.
  const handleWsMessage = useCallback((msg: WsMessage) => {
    if (!id) return;
    const payload = msg.payload as DeploymentStatusPayload;
    if (payload.instance_id !== id) return;

    // The instance row is gone (for example a delete from another tab or by
    // a cleanup policy). Stop showing the stale page.
    if (msg.type === 'instance.deleted') {
      setDeletedRemotely(true);
      return;
    }

    if (msg.type === 'deployment.status') {
      // Refresh instance data and K8s status when deployment status changes.
      const newStatus = payload.status as string;
      wsStatusSeqRef.current += 1;
      // The status message carries the error message of the instance (empty
      // when the operation clears it).
      setInstance((prev) => prev
        ? { ...prev, status: newStatus, error_message: payload.error_message || undefined, delete_after_clean: payload.delete_after_clean === true }
        : prev);

      // Clear stale K8s status at the start of any operation or when resources are gone.
      // The watcher will push fresh status via instance.status messages as pods come up.
      if (newStatus === 'deploying' || newStatus === 'stopping' || newStatus === 'cleaning' || newStatus === 'stopped' || newStatus === 'draft') {
        k8sStatusRef.current = null;
        setK8sStatus(null);
      }

      // Fetch current K8s status for terminal states where resources may exist.
      if (newStatus === 'running' || newStatus === 'partial' || newStatus === 'stabilizing' || newStatus === 'error') {
        instanceService.getPods(id, { execHints: true }).then((s) => { if (currentIdRef.current === id) applyPodsStatus(s); }).catch(() => {});
      }

      // On active states, insert a placeholder log entry so streaming lines
      // have an accordion to attach to before the REST refresh completes.
      const logId = payload.log_id;
      if ((newStatus === 'deploying' || newStatus === 'stabilizing' || newStatus === 'stopping' || newStatus === 'cleaning') && logId) {
        const actionMap: Record<string, DeploymentLog['action']> = {
          deploying: 'deploy', stopping: 'stop', cleaning: 'clean',
        };
        // A rollback also reports "deploying". Use the action from the message;
        // older servers omit it, then use the action the user started here.
        const action: DeploymentLog['action'] = payload.action
          ?? (newStatus === 'deploying' && pendingActionRef.current === 'rollback'
            ? 'rollback'
            : actionMap[newStatus] || 'deploy');
        addRunning({
          id: logId,
          stack_instance_id: id,
          action,
          status: 'running',
          started_at: new Date().toISOString(),
        });
      }

      // Refresh deploy logs on terminal states and clear streaming lines.
      if (newStatus === 'running' || newStatus === 'partial' || newStatus === 'stopped' || newStatus === 'error' || newStatus === 'draft') {
        // Refetch the whole instance: fields such as values_drift change when
        // a rollback or a deploy finishes.
        refreshInstance(id).catch(() => {});
        refreshDeployLogs();
        pendingActionRef.current = null;
        setStreamingLines({});
        streamingBufferRef.current = {};
        if (flushTimerRef.current) {
          clearTimeout(flushTimerRef.current);
          flushTimerRef.current = null;
        }
        setDeploying(false);
        setStopping(false);
        setCleaning(false);
        setRollingBack(false);
      }
    }

    // Real-time log line streaming from active deployments.
    // Lines are buffered and flushed in batches (50ms) to reduce GC pressure
    // and React re-renders during high-throughput output (e.g. helm --debug).
    if (msg.type === 'deployment.log') {
      const logPayload = msg.payload as { log_id?: string; line?: string };
      if (logPayload.log_id && logPayload.line !== undefined) {
        const buf = streamingBufferRef.current;
        if (!buf[logPayload.log_id!]) buf[logPayload.log_id!] = [];
        buf[logPayload.log_id!].push(logPayload.line!);

        if (!flushTimerRef.current) {
          flushTimerRef.current = setTimeout(() => {
            flushTimerRef.current = null;
            const pending = { ...streamingBufferRef.current };
            streamingBufferRef.current = {};
            setStreamingLines((prev) => {
              const MAX_STREAMING_LINES = 5000;
              const next = { ...prev };
              for (const [logId, newLines] of Object.entries(pending)) {
                const existing = next[logId] || [];
                const merged = [...existing, ...newLines];
                next[logId] = merged.length > MAX_STREAMING_LINES
                  ? merged.slice(merged.length - MAX_STREAMING_LINES)
                  : merged;
              }
              return next;
            });
          }, 50);
        }
      }
    }

    // Live K8s status updates from the watcher (pod state changes, etc.).
    // Merge with existing status to preserve events (watcher doesn't include them).
    if (msg.type === 'instance.status') {
      const nsPayload = msg.payload as { instance_id?: string; namespace_status?: NamespaceStatus };
      if (nsPayload.namespace_status) {
        // The broadcast has no events and no exec fields: keep them from the last getPods() call.
        const incoming = nsPayload.namespace_status;
        const prev = k8sStatusRef.current;
        const hintsSupported = serverSendsExecHintsRef.current;
        const next = mergeWatcherStatus(prev, incoming, { execHintsSupported: hintsSupported });
        k8sStatusRef.current = next;
        setK8sStatus(next);
        // A new or restarted pod can change what exec accepts: fetch the hints again.
        if (hintsSupported && execPodSetChanged(prev, incoming)) scheduleExecRefetch();
      }
    }

  }, [id, refreshInstance, addRunning, refreshDeployLogs, applyPodsStatus, scheduleExecRefetch]);

  const { subscribeInstance } = useWebSocket(handleWsMessage);

  // The hook sends the subscription when the socket opens and again after
  // each reconnect, so log lines also arrive after a page load.
  useEffect(() => {
    if (!id) return;
    return subscribeInstance(id);
  }, [id, subscribeInstance]);

  const activeTab = pickedTab ?? Math.max(0, charts.findIndex((c) => c.chart_name === searchParams.get('chart')));
  const handleTabChange = (index: number) => {
    setPickedTab(index);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('chart', charts[index].chart_name);
      return next;
    }, { replace: true });
  };

  /**
   * Set the branch override of a chart in the page state. Save in the save bar stores
   * it. An empty branch or the instance branch removes the override.
   */
  const handleChartBranchChange = (chartId: string, newBranch: string) => {
    setBranchOverrides((prev) => {
      const next = { ...prev };
      if (!newBranch || newBranch === branch) {
        delete next[chartId];
      } else {
        next[chartId] = newBranch;
      }
      return next;
    });
  };

  /**
   * Save the branch, the value overrides and the branch overrides.
   * @returns True when all changes are saved
   */
  const handleSave = async (): Promise<boolean> => {
    if (!id || !instance) return false;
    // "Save and deploy" also comes here, while the Save button is disabled.
    if (invalidOverrideMessage) {
      setError(null);
      setSaveError(null);
      setSaveRefused(true);
      return false;
    }
    // The bar shows the reason.
    if (stopDraftError) return false;
    setSaving(true);
    setError(null);
    setSaveError(null);
    // The expiry is not part of the deployed values; dirtyParts has at most one expiry item.
    const hadChanges = dirtyParts.length > (expiryDirty ? 1 : 0);
    // The chart of the override request that runs, for the error message.
    let savingChartId: string | undefined;
    try {
      // One update for the branch and the expiry. ttl_minutes > 0 restarts
      // the expiry from now and 0 clears it; expires_at sets a fixed stop time.
      const submittedTtl = ttlDraft;
      const changes: Partial<StackInstance> = {};
      if (branch !== instance.branch) changes.branch = branch;
      if (stopDraftChanged && stopDraft) changes.expires_at = stopDraft;
      else if (expiryDirty && submittedTtl !== undefined) changes.ttl_minutes = submittedTtl;
      if (Object.keys(changes).length > 0) {
        const updated = await instanceService.update(id, changes);
        setInstance((prev) => mergeInstanceUpdate(prev, updated));
      }
      initialBranchRef.current = branch;
      setTtlDraft((prev) => (prev === submittedTtl ? undefined : prev));

      // Save changed overrides. A cleared editor deletes an existing
      // override instead of storing an empty one. The saved state is
      // updated per chart, so a retry after a partial failure only sends
      // what is still unsaved.
      const submitted = editedOverrides;
      const saved: Record<string, string> = { ...initialOverridesRef.current };
      for (const [chartConfigId, values] of Object.entries(submitted)) {
        const initial = saved[chartConfigId];
        if (values.trim() === '') {
          if (initial !== undefined) {
            try {
              await instanceService.deleteOverride(id, chartConfigId);
            } catch (err) {
              // 404: the override is already gone, which is the goal.
              if ((err as { response?: { status?: number } } | null)?.response?.status !== 404) throw err;
            }
            delete saved[chartConfigId];
            initialOverridesRef.current = { ...saved };
          }
          continue;
        }
        if (values !== initial) {
          savingChartId = chartConfigId;
          await instanceService.setOverride(id, chartConfigId, { values });
          savingChartId = undefined;
          saved[chartConfigId] = values;
          initialOverridesRef.current = { ...saved };
        }
      }

      // Save changed branch overrides. An override equal to the instance
      // branch is removed, because the chart then uses the instance branch.
      const submittedBranches = branchOverrides;
      const savedBranches: Record<string, string> = { ...initialBranchOverridesRef.current };
      const branchChartIds = new Set([...Object.keys(savedBranches), ...Object.keys(submittedBranches)]);
      for (const chartConfigId of branchChartIds) {
        const wanted = submittedBranches[chartConfigId] && submittedBranches[chartConfigId] !== branch
          ? submittedBranches[chartConfigId]
          : undefined;
        if (wanted === savedBranches[chartConfigId]) continue;
        if (wanted) {
          await branchOverrideService.set(id, chartConfigId, wanted);
          savedBranches[chartConfigId] = wanted;
        } else {
          try {
            await branchOverrideService.delete(id, chartConfigId);
          } catch (err) {
            // 404: the override is already gone, which is the goal.
            if ((err as { response?: { status?: number } } | null)?.response?.status !== 404) throw err;
          }
          delete savedBranches[chartConfigId];
        }
        initialBranchOverridesRef.current = { ...savedBranches };
      }
      // Keep a branch change made while the save request ran.
      setBranchOverrides((prev) => (prev === submittedBranches ? { ...savedBranches } : prev));

      // Normalize the saved charts (drop cleared editors), but keep any
      // edit typed while the save request ran.
      setEditedOverrides((prev) => {
        const next = { ...prev };
        for (const [chartConfigId, values] of Object.entries(submitted)) {
          if (prev[chartConfigId] !== values) continue;
          if (chartConfigId in saved) {
            next[chartConfigId] = saved[chartConfigId];
          } else {
            delete next[chartConfigId];
          }
        }
        return next;
      });
      showSuccess('Changes saved successfully');
      // Only from the bar or from nothing (a disabled Save can drop the focus): an edit made while the request ran keeps its focus.
      const active = document.activeElement;
      if (!active || active === document.body || active.closest('[role="region"][aria-label="Page actions"]')) headingRef.current?.focus();
      if (hadChanges && DEPLOYED_STATUSES.has(instance.status)) setSavedPendingRedeploy(true);
      return true;
    } catch (err) {
      // A 400 of an override is about its values (the API is the authority on
      // the YAML), so name the chart: the editor can be on another tab.
      const refusedChart = getApiErrorInfo(err).status === 400
        ? charts.find((c) => c.id === savingChartId)
        : undefined;
      // The save bar stays while changes are unsaved, so the message shows there, next to Save.
      setSaveError(await describeApiError(err, refusedChart
        ? `Failed to save the overrides of chart "${refusedChart.chart_name}"`
        : 'Failed to save changes'));
      return false;
    } finally {
      setSaving(false);
      setSaveCount((n) => n + 1);
    }
  };

  const handleDiscard = () => {
    setBranch(initialBranchRef.current);
    setStopDraft(savedStopTime);
    setTtlDraft(undefined);
    setEditedOverrides({ ...initialOverridesRef.current });
    setBranchOverrides({ ...initialBranchOverridesRef.current });
    setSaveRefused(false);
    setError(null);
    setSaveError(null);
    headingRef.current?.focus();
  };

  /**
   * Start a deploy: open the deploy preview. With unsaved changes, first ask
   * whether to save them, because the deploy uses the stored values.
   */
  const requestDeploy = () => {
    if (isDirty) {
      setUnsavedDeployOpen(true);
    } else {
      setDeployPreviewOpen(true);
    }
  };

  const handleSaveAndDeploy = async () => {
    setUnsavedDeployOpen(false);
    if (await handleSave()) setDeployPreviewOpen(true);
  };

  const handleCloned = (cloned: StackInstance) => {
    setCloneOpen(false);
    navigate(`/stack-instances/${cloned.id}`);
  };

  const handleDelete = async () => {
    if (!id) return;
    try {
      const cleanupStarted = await instanceService.delete(id);
      if (cleanupStarted) showSuccess('Cleanup started. The stack is removed when it finishes.');
      navigate('/');
    } catch (err) {
      setError(await describeApiError(err, 'Failed to delete instance'));
    }
    setDeleteOpen(false);
  };

  const handleExport = async (chart?: ChartConfig) => {
    setExportMenuAnchor(null);
    if (!id) return;
    const instanceName = instance?.name || id;
    try {
      const file = chart
        ? await instanceService.exportChartValues(id, chart.id, `${instanceName}-${chart.chart_name}-values.yaml`)
        : await instanceService.exportValues(id, instanceName);
      downloadBlob(file.blob, file.filename);
    } catch (err) {
      setError(await describeApiError(err, 'Failed to export values'));
    }
  };

  const handleDeploy = async () => {
    if (!id) return;
    pendingActionRef.current = 'deploy';
    setDeploying(true);
    setError(null);
    setSavedPendingRedeploy(false);
    try {
      await instanceService.deploy(id);
      showSuccess('Deployment started');
    } catch (err) {
      setError(await describeApiError(err, 'Failed to start deployment'));
      return;
    } finally {
      setDeploying(false);
    }
    // Best-effort refresh — don't surface errors to the user
    try {
      await refreshInstance(id);
    } catch (e) { console.error('Failed to refresh instance after deploy', e); }
    refreshDeployLogs();
  };

  const handleStop = async () => {
    if (!id) return;
    pendingActionRef.current = 'stop';
    setStopping(true);
    setError(null);
    try {
      await instanceService.stop(id);
      showSuccess('Stop initiated');
    } catch (err) {
      setError(await describeApiError(err, 'Failed to stop instance'));
      setStopping(false);
      return;
    }
    // Best-effort refresh — don't surface errors to the user
    try {
      await refreshInstance(id);
    } catch (e) { console.error('Failed to refresh instance after stop', e); }
    refreshDeployLogs();
  };

  const handleClean = async () => {
    if (!id) return;
    pendingActionRef.current = 'clean';
    setCleaning(true);
    setError(null);
    try {
      await instanceService.clean(id);
      showSuccess('Namespace cleanup initiated');
    } catch (err) {
      setError(await describeApiError(err, 'Failed to clean namespace'));
      setCleaning(false);
      return;
    }
    // Best-effort refresh — don't surface errors to the user
    try {
      await refreshInstance(id);
    } catch (e) { console.error('Failed to refresh instance after clean', e); }
    refreshDeployLogs();
  };

  const countdown = useCountdown(instance?.expires_at);

  const isExpiredByTtl = instance?.status === 'stopped' && (
    (instance?.expires_at != null && new Date(instance.expires_at) <= new Date()) ||
    instance?.error_message?.includes('Expired (TTL)')
  );

  /** Open the rollback dialog, optionally with a deploy from the history selected. */
  const openRollback = (target?: DeploymentLog) => {
    setRollbackTargetId(target?.id);
    setRollbackPick(target);
    setRollbackOpen(true);
  };

  const handleRollback = async (targetLogId: string) => {
    if (!id) return;
    setRollbackOpen(false);
    setRollingBack(true);
    setError(null);
    pendingActionRef.current = 'rollback';
    let rollbackResult: RollbackResponse | undefined;
    try {
      // The API accepts the rollback (202). A hook gate rejection shows in the
      // deployment log, not as an HTTP error.
      const result = await instanceService.rollback(id, targetLogId);
      rollbackResult = result;
      const started = 'Rollback started. Follow the deployment log.';
      showSuccess(result?.warning ? `${started} ${result.warning}` : started);
      if (result?.values_drift !== undefined) {
        setInstance((prev) => prev ? { ...prev, values_drift: result.values_drift } : prev);
      }
    } catch (err) {
      pendingActionRef.current = null;
      setError(await describeApiError(err, 'Failed to start rollback'));
      setRollingBack(false);
      return;
    }
    // Refetch once, in case the WebSocket misses the status change. While the
    // rollback runs, the API can still return the old values_drift, so keep
    // the value from the rollback response. The terminal WebSocket status
    // refetches the instance again.
    const responseDrift = rollbackResult?.values_drift;
    try {
      await refreshInstance(id, (inst) => (
        responseDrift !== undefined && inst.values_drift !== responseDrift
          ? { ...inst, values_drift: responseDrift }
          : inst
      ));
    } catch (e) { console.error('Failed to refresh instance after rollback', e); }
    refreshDeployLogs();
  };

  // Source repository of the first chart that has one. The first chart can
  // be a chart without a source repository (for example an OCI chart).
  const getRepoUrl = (): string => charts.find((c) => c.source_repo_url)?.source_repo_url ?? '';

  // The instance branch applies to all charts, so the instance-level picker
  // lists the branches of all chart source repositories.
  const allRepoUrls = useMemo(() => charts.map((c) => c.source_repo_url ?? ''), [charts]);

  const canModify = canModifyInstance(user, instance);

  // The stackctl hints need a cluster that allows port-forward or exec (GET /clusters is open to every
  // authenticated user). An empty cluster_id means the default cluster. Errors hide the hints.
  const [clusterAllowsPortForward, setClusterAllowsPortForward] = useState(false);
  const [clusterAllowsExec, setClusterAllowsExec] = useState(false);
  const instanceClusterId = instance?.cluster_id ?? '';
  const needPortForwardFlag = portForwardEnabled && canModify;
  const needExecFlag = execEnabled && canModify;
  const needClusterFlag = needPortForwardFlag || needExecFlag;
  useEffect(() => {
    if (!needClusterFlag) {
      setClusterAllowsPortForward(false);
      setClusterAllowsExec(false);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const cluster = instanceClusterId
          ? await clusterService.get(instanceClusterId)
          : (await clusterService.list()).find((c) => c.is_default);
        if (!cancelled) {
          setClusterAllowsPortForward(cluster?.allow_port_forward === true);
          setClusterAllowsExec(cluster?.allow_exec === true);
        }
      } catch {
        if (!cancelled) {
          setClusterAllowsPortForward(false);
          setClusterAllowsExec(false);
        }
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [needClusterFlag, instanceClusterId]);

  const canDeploy = instance?.status === 'draft' || instance?.status === 'stopped';
  const canRedeploy = DEPLOYED_STATUSES.has(instance?.status ?? '');

  // ?deploy=1 comes from "Create and deploy". Remove it at once, so a reload does not open the preview again.
  useEffect(() => {
    if (!instance || searchParams.get('deploy') !== '1') return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('deploy');
      return next;
    }, { replace: true });
    if (canDeploy && canModify) setDeployPreviewOpen(true);
  }, [instance, searchParams, setSearchParams, canDeploy, canModify]);
  const deploys = rollbackTargets.deploys;
  // An older server sends no highlights: then find the current deploy in the loaded rows.
  const currentLogId = useMemo(
    () => (history.highlights ? history.highlights.current?.id : currentDeployLogId(history.rows)),
    [history.highlights, history.rows],
  );
  // The dialog also lists a deploy picked in the history that the targets do not have.
  const dialogDeploys = useMemo(
    () => (rollbackPick && !deploys.some((d) => d.id === rollbackPick.id)
      ? successfulDeploys([...deploys, rollbackPick])
      : deploys),
    [deploys, rollbackPick],
  );
  // A rollback needs a successful deploy other than the current one. A
  // partial current deploy is not a target, so one other deploy is enough.
  const canRollback = canRedeploy && (currentLogId
    ? deploys.some((d) => d.id !== currentLogId)
    : deploys.length >= 2);
  const canStop = instance?.status === 'running' || instance?.status === 'partial' || instance?.status === 'deploying' || instance?.status === 'stabilizing';
  const canClean = instance?.status === 'running' || instance?.status === 'partial' || instance?.status === 'stopped' || instance?.status === 'error';
  const deleteBlocked = !!instance && DELETE_BLOCKED_STATUSES.has(instance.status);
  // A status update can start an operation while the dialog is open; its text and name check would be wrong.
  useEffect(() => { if (deleteBlocked) setDeleteOpen(false); }, [deleteBlocked]);

  const renderStatusActions = (status: string) => (
    <>
      {(canDeploy || canRedeploy) && (
        <Button variant="contained" color="success" onClick={requestDeploy} disabled={deploying}>
          {deploying ? 'Deploying...' : canRedeploy ? 'Redeploy' : 'Deploy'}
        </Button>
      )}
      {canRollback && (
        <Button variant="outlined" color="warning" onClick={() => openRollback()} disabled={rollingBack}>
          {rollingBack ? 'Rolling back...' : 'Rollback'}
        </Button>
      )}
      {status === 'stopping' && (
        <Button variant="contained" color="warning" disabled>Stopping...</Button>
      )}
      {status === 'cleaning' && (
        <Button variant="outlined" color="error" disabled>{instance?.delete_after_clean ? 'Deleting...' : 'Cleaning...'}</Button>
      )}
      {canStop && (
        <Button variant="contained" color="warning" onClick={() => setStopDialogOpen(true)} disabled={stopping}>
          {stopping ? 'Stopping...' : 'Stop'}
        </Button>
      )}
    </>
  );

  /** Close the header "Actions" menu, then run the item action (for example open a dialog). */
  const fromActionsMenu = (run: () => void) => () => {
    setActionsMenuAnchor(null);
    run();
  };

  /**
   * Items of the header "Actions" menu, in groups with a divider between
   * them: the custom actions of the server; export values and clone; for a
   * user who can modify the instance, clean namespace and delete.
   */
  const renderActionsMenuItems = () => {
    const items: ReactNode[] = instanceActions.actions.map((a) => (
      <MenuItem
        key={`action-${a.name}`}
        disabled={!a.can_invoke}
        onClick={fromActionsMenu(() => instanceActions.openAction(a))}
      >
        <ListItemText primary={a.label} secondary={actionSecondaryText(a)} />
      </MenuItem>
    ));
    if (instanceActions.scopeIncomplete) items.push(<ActionsIncompleteItem key="actions-incomplete" />);
    if (items.length > 0) items.push(<Divider key="divider-custom" />);
    items.push(
      <MenuItem
        key="export"
        aria-haspopup="menu"
        onClick={() => {
          // Open the export menu at the place of the Actions button.
          const anchor = actionsMenuAnchor;
          setActionsMenuAnchor(null);
          setExportMenuAnchor(anchor);
        }}
      >
        Export values…
      </MenuItem>,
      <MenuItem key="clone" onClick={fromActionsMenu(() => setCloneOpen(true))}>Clone</MenuItem>,
    );
    if (canModify) {
      items.push(<Divider key="divider-danger" />);
      if (canClean) {
        items.push(
          <MenuItem
            key="clean"
            disabled={cleaning}
            onClick={fromActionsMenu(() => setCleanDialogOpen(true))}
            sx={{ color: 'error.main' }}
          >
            Clean namespace
          </MenuItem>,
        );
      }
      // The API refuses a delete during an operation (409). The item stays focusable, so the reason is read.
      items.push(deleteBlocked ? (
        <MenuItem key="delete" aria-disabled="true" aria-describedby={deleteBlockedId} sx={{ cursor: 'not-allowed' }}>
          <ListItemText
            primary="Delete"
            secondary={`Unavailable while ${instance?.status}. ${canStop ? 'Wait for it to finish, or stop the stack.' : 'Wait for it to finish.'}`}
            slotProps={{ primary: { color: 'text.disabled' }, secondary: { id: deleteBlockedId, sx: { whiteSpace: 'normal' } } }}
          />
        </MenuItem>
      ) : (
        <MenuItem key="delete" onClick={fromActionsMenu(() => setDeleteOpen(true))} sx={{ color: 'error.main' }}>
          Delete
        </MenuItem>
      ));
    }
    return items;
  };

  const LIFECYCLE_STEPS = ['draft', 'deploying', 'stabilizing', 'running'];

  /**
   * Render the status lifecycle, or null for draft and running: the status
   * chip covers those (#755). For an error or a partial deploy the alert also
   * shows the error message of the instance (for example the reason of a
   * pre-deploy hook that denied the deploy).
   */
  const renderLifecycle = (status: string, errorMessage?: string) => {
    if (status === 'draft' || status === 'running') return null;
    const activeStep = status === 'partial' ? LIFECYCLE_STEPS.indexOf('running') : LIFECYCLE_STEPS.indexOf(status);
    const isInProgress = status === 'queued' || status === 'stopping' || status === 'cleaning';
    const isProblem = status === 'error' || status === 'partial';
    const showError = isProblem && !!errorMessage;

    return (
      <Box sx={{ mb: 2 }}>
        <Typography variant="subtitle2" component="h2" gutterBottom>Status Lifecycle</Typography>
        {status === 'stopped' ? (
          // A normal state that the user chose or the TTL caused, not a problem.
          <Typography variant="body2" color="text.secondary" data-testid="instance-stopped-note">
            Instance is stopped
          </Typography>
        ) : isProblem || isInProgress ? (
          <Alert
            severity={status === 'error' ? 'error' : isInProgress ? 'info' : 'warning'}
            icon={isInProgress ? <CircularProgress size={20} color="inherit" aria-hidden="true" /> : undefined}
            sx={{ py: 0.5 }}
          >
            Instance is {status === 'cleaning' && instance?.delete_after_clean ? 'deleting' : status}
            {showError && (
              <Typography
                variant="body2"
                data-testid="instance-error-message"
                sx={{ mt: 0.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
              >
                {errorMessage}
              </Typography>
            )}
          </Alert>
        ) : (
          <Stepper activeStep={activeStep} alternativeLabel>
            {LIFECYCLE_STEPS.map((label) => (
              <Step key={label} completed={activeStep > LIFECYCLE_STEPS.indexOf(label)}>
                <StepLabel>{label}</StepLabel>
              </Step>
            ))}
          </Stepper>
        )}
      </Box>
    );
  };

  if (deletedRemotely) {
    return (
      <Alert
        severity="info"
        data-testid="instance-deleted"
        action={<Button color="inherit" size="small" onClick={() => navigate('/')}>Back to Dashboard</Button>}
      >
        This stack was deleted.
      </Alert>
    );
  }

  if (loading) {
    return <LoadingState label="Loading instance..." />;
  }

  if (error && !instance) {
    return <Alert severity="error">{error}</Alert>;
  }

  if (!instance) return null;

  // The label stays "Save" while saving: BottomBar keys its buttons by label, and a new key would drop the focus.
  const saveAction = { label: 'Save', onClick: handleSave, disabled: saving || invalidOverrideMessage !== null || stopDraftError !== null };
  // A draft or stopped stack gets its expiry from the deploy, not from the save.
  const restartWarning = expiryDirty && !stopDraftChanged && ttlDraft && DEPLOYED_STATUSES.has(instance.status)
    ? `Saving restarts the expiry: the stack will stop ${formatDurationShort(ttlDraft)} from the save${countdown ? `, not in ${countdown.remaining}` : ''}.`
    : undefined;
  const discardAction = { label: 'Discard', onClick: handleDiscard, disabled: saving };
  const canDeployNow = canDeploy || canRedeploy;

  const lifecycle = renderLifecycle(instance.status, instance.error_message);

  return (
    <Box>
      <PageBreadcrumbs items={[{ label: 'Stacks', to: '/' }, { label: instance.name }]} />
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {saveRefused && invalidOverrideMessage && (
        <Alert severity="error" sx={{ mb: 2 }} data-testid="save-refused-message">{invalidOverrideMessage}</Alert>
      )}

      <Paper sx={{ p: 3, mb: 3 }}>
        {/* Title block and buttons wrap instead of shrinking: with many
            buttons the labels broke onto two lines and stretched the row. */}
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 2 }}>
          <Box sx={{ minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 1 }}>
              <Typography variant="h4" component="h1" ref={headingRef} tabIndex={-1} sx={{ '&:focus': { outline: 'none' } }}>
                {instance.name}
              </Typography>
              <FavoriteButton entityType="instance" entityId={instance.id} size="medium" />
              <FollowButton
                instanceId={instance.id}
                following={instance.following}
                followerCount={instance.follower_count}
                onChange={(state) => setInstance((prev) => prev
                  ? { ...prev, following: state.following, follower_count: state.follower_count }
                  : prev)}
                onError={showErrorToast}
              />
              <Box component="span" aria-live="polite">
                <StatusChip status={instance.status} deleting={instance.delete_after_clean} />
              </Box>
              {isExpiredByTtl && (
                <Chip label="Expired" color="error" size="small" />
              )}
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', columnGap: 2.5, rowGap: 0.5, flexWrap: 'wrap', typography: 'body2', color: 'text.secondary' }}>
              {instance.cluster_name && (
                <span>Cluster <Box component="strong" sx={metaValueSx}>{instance.cluster_name}</Box></span>
              )}
              {/* The API omits the name when the definition is gone: no link to a deleted page. */}
              {instance.definition_name && (
                <span>Definition <EntityLink entityType="stack_definition" entityId={instance.stack_definition_id} entityName={instance.definition_name} /></span>
              )}
              <span>Namespace <Box component="code" sx={{ fontFamily: (t) => t.typography.fontFamilyMono, color: 'text.primary' }}>{instance.namespace}</Box></span>
              <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
                <span>Owner <Box component="strong" sx={metaValueSx}>{instance.owner_username || instance.owner_id}</Box></span>
                <TeamBadge teamName={instance.team_name} />
              </Box>
              {countdown && !countdown.isExpired && (
                (instance.status === 'running' || instance.status === 'partial') ||
                (hasFixedStopTime(instance) && instance.status !== 'stopped')
              ) && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Chip
                    label={hasFixedStopTime(instance)
                      ? `Stops at ${formatStopTime(instance.expires_at)}`
                      : `Expires in ${countdown.remaining}`}
                    size="small"
                    color={countdown.isCritical ? 'error' : countdown.isWarning ? 'warning' : 'success'}
                    icon={<AccessTimeIcon />}
                  />
                  {canModify && (
                    <ExtendTtlMenu
                      instanceId={instance.id}
                      expiresAt={instance.expires_at}
                      onExtended={(updated) => setInstance((prev) => mergeInstanceUpdate(prev, updated))}
                      onError={setError}
                    />
                  )}
                </Box>
              )}
            </Box>
          </Box>
          <Box
            sx={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'flex-end',
              alignItems: 'center',
              gap: 1,
              '& .MuiButton-root': { whiteSpace: 'nowrap', flexShrink: 0 },
            }}
          >
            {canModify && renderStatusActions(instance.status)}
            <Button
              variant="outlined"
              id="instance-actions-button"
              aria-controls={actionsMenuAnchor ? 'instance-actions-menu' : undefined}
              aria-haspopup="menu"
              aria-expanded={actionsMenuAnchor ? 'true' : undefined}
              endIcon={<ArrowDropDownIcon />}
              onClick={(e) => setActionsMenuAnchor(e.currentTarget)}
            >
              Actions
            </Button>
            <Menu
              id="instance-actions-menu"
              anchorEl={actionsMenuAnchor}
              open={Boolean(actionsMenuAnchor)}
              onClose={() => setActionsMenuAnchor(null)}
              // An unavailable item says why, so the keyboard must reach it.
              slotProps={{ list: { 'aria-labelledby': 'instance-actions-button', disabledItemsFocusable: true } }}
            >
              {renderActionsMenuItems()}
            </Menu>
            <Menu
              id="export-values-menu"
              anchorEl={exportMenuAnchor}
              open={Boolean(exportMenuAnchor)}
              onClose={() => setExportMenuAnchor(null)}
              slotProps={{ list: { 'aria-label': 'Export values' } }}
            >
              <MenuItem onClick={() => handleExport()}>All charts (ZIP)</MenuItem>
              {charts.map((chart) => (
                <MenuItem key={chart.id} onClick={() => handleExport(chart)}>
                  {chart.chart_name} (YAML)
                </MenuItem>
              ))}
            </Menu>
          </Box>
        </Box>

        {!canModify && (
          <Alert severity="info" sx={{ mt: 2 }}>
            Read-only: you are not the owner of this stack.
          </Alert>
        )}

        {instance.values_drift && (
          <Alert severity="warning" sx={{ mt: 2 }}>
            The running values differ from the stored overrides (after a rollback). The next deploy applies the stored overrides.
          </Alert>
        )}

        {canModify && savedPendingRedeploy && canRedeploy && (
          <Alert
            severity="info"
            sx={{ mt: 2 }}
            onClose={() => setSavedPendingRedeploy(false)}
            action={(
              <Button color="inherit" size="small" onClick={requestDeploy} disabled={deploying}>
                Redeploy
              </Button>
            )}
          >
            Saved. Redeploy to apply.
          </Alert>
        )}

        {lifecycle && <><Divider sx={{ my: 2 }} />{lifecycle}</>}
      </Paper>

      {/* Access URLs first: users mostly open this page to reach the stack, and one pod card per chart pushes it down (#718). */}
      {k8sStatus && (instance.status === 'running' || instance.status === 'partial') && (
        <AccessUrls
          status={k8sStatus}
          showPortForward={hasAtLeastRole(user?.role, 'devops')}
          portForwardEnabled={needPortForwardFlag && clusterAllowsPortForward}
          execEnabled={needExecFlag && clusterAllowsExec}
          instanceName={instance.name}
          streamApiKeysAllowed={streamApiKeysAllowed}
        />
      )}

      <Paper component="section" aria-labelledby="instance-settings-heading" sx={{ p: 3, mb: 3 }}>
        <Typography variant="h6" component="h2" id="instance-settings-heading" sx={{ mb: 2 }}>Settings</Typography>
        {/* The fields have their own labels ("Branch", "TTL (Time to Live)"). */}
        <Box sx={{ ...editedRowSx, columnGap: 4 }}>
          <Box sx={{ ...editedRowSx, flex: '1 1 300px' }}>
            <Box sx={{ maxWidth: 400, flex: '1 1 240px', minWidth: 0, ...(dirty.branch && editedFieldSx) }}>
              <BranchSelector
                repoUrl={allRepoUrls}
                value={branch}
                onChange={setBranch}
                disabled={!canModify}
              />
            </Box>
            {dirty.branch && <FieldEditedTag />}
          </Box>
          <Box sx={editedRowSx}>
            <Box sx={expiryDirty ? editedFieldSx : undefined}>
              <TtlSelector
                value={ttlDraft ?? instance.ttl_minutes ?? 0}
                onChange={setTtlDraft}
                stopTime={stopDraft}
                onStopTimeChange={setStopDraft}
                acceptStopTime={savedStopTime}
                disabled={saving || !canModify}
              />
            </Box>
            {expiryDirty && <FieldEditedTag />}
          </Box>
        </Box>
      </Paper>

      {charts.length > 0 && (
        <Paper sx={{ mb: 3 }}>
          <Tabs value={activeTab} onChange={(_e, v: number) => handleTabChange(v)} variant="scrollable">
            {charts.map((chart) => (
              <Tab
                key={chart.id}
                label={dirty.overrides.has(chart.id) || dirty.chartBranches.has(chart.id)
                  ? <span>{chart.chart_name}<EditedTag /></span>
                  : chart.chart_name}
              />
            ))}
          </Tabs>
          <Box sx={{ p: 3 }}>
            {charts.map((chart, index) => (
              <Box key={chart.id} sx={{ display: activeTab === index ? 'block' : 'none' }}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                  {chart.repository_url && `Repo: ${chart.repository_url}`}
                  {chart.chart_path && ` | Path: ${chart.chart_path}`}
                  {chart.chart_version && ` | Version: ${chart.chart_version}`}
                </Typography>

                {/* On a phone the chip goes below the field, so the helper text keeps its width. */}
                <Box sx={{ mb: 2, display: 'flex', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap' }}>
                  <Box sx={{ maxWidth: 300, flex: '1 1 240px', minWidth: 0, ...(dirty.chartBranches.has(chart.id) && editedFieldSx) }}>
                    <BranchSelector
                      repoUrl={chart.source_repo_url || getRepoUrl()}
                      value={branchOverrides[chart.id] || branch}
                      onChange={(newBranch) => handleChartBranchChange(chart.id, newBranch)}
                      label="Chart Branch"
                      disabled={!canModify}
                    />
                  </Box>
                  {dirty.chartBranches.has(chart.id) && <FieldEditedTag />}
                  {branchOverrides[chart.id] ? (
                    <Chip
                      label={`Override: ${branchOverrides[chart.id]}`}
                      color="warning"
                      size="small"
                      sx={{ mt: 1 }}
                      onDelete={canModify ? () => handleChartBranchChange(chart.id, '') : undefined}
                      deleteIcon={canModify ? (
                        <Tooltip title="Reset to instance branch">
                          <CloseIcon />
                        </Tooltip>
                      ) : undefined}
                    />
                  ) : (
                    <Chip label="Using instance branch" size="small" variant="outlined" sx={{ mt: 1 }} />
                  )}
                </Box>

                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, md: 6 }}>
                    <YamlEditor
                      label="Default Values"
                      value={chart.default_values || ''}
                      onChange={() => {}}
                      readOnly={true}
                      height="300px"
                    />
                  </Grid>
                  <Grid size={{ xs: 12, md: 6 }}>
                    {canModify ? (
                      <YamlEditor
                        label="Your Overrides"
                        labelEnd={dirty.overrides.has(chart.id) ? <EditedTag /> : undefined}
                        value={editedOverrides[chart.id] || ''}
                        onChange={(val) => setEditedOverrides({ ...editedOverrides, [chart.id]: val })}
                        onValidationChange={(message) => handleOverrideValidation(chart.id, message)}
                        height="300px"
                      />
                    ) : (
                      <Alert severity="info">
                        Overrides are visible to the owner, admins and devops users.
                      </Alert>
                    )}
                  </Grid>
                </Grid>
              </Box>
            ))}
          </Box>
        </Paper>
      )}

      <InstanceQuotaSection key={`quota-${instance.id}`} instanceId={instance.id} />

      {(instance.status === 'running' || instance.status === 'partial' || instance.status === 'deploying' || instance.status === 'stabilizing' || instance.status === 'error' || instance.status === 'stopping' || instance.status === 'cleaning') && (
        <Paper component="section" aria-labelledby="cluster-resources-heading" sx={{ p: 3, mb: 3 }}>
          <Typography variant="h6" component="h2" id="cluster-resources-heading" gutterBottom>Cluster Resources</Typography>
          <PodStatusDisplay status={k8sStatus} loading={statusLoading} />
        </Paper>
      )}

      <DeploymentHistory
        key={id ?? instance.id}
        instanceId={id ?? instance.id}
        history={history}
        streamingLines={streamingLines}
        currentDeployLogId={currentLogId}
        onRollbackTo={canModify && canRollback ? (log) => openRollback(log) : undefined}
      />

      <ActionRunHistory
        key={`action-runs-${id ?? instance.id}`}
        instanceId={id ?? instance.id}
        refreshKey={actionRunsVersion}
        hideWhenEmpty={instanceActions.actions.length === 0}
        actions={instanceActions.actions}
      />

      <AuditHistorySection entityId={id ?? instance.id} />

      {canModify && invalidOverrideMessage && (
        <Alert severity="error" sx={{ mb: 2 }} data-testid="invalid-override-message">
          {invalidOverrideMessage}
        </Alert>
      )}

      {canModify && isDirty && (
        <BottomBar
          label="Page actions"
          summary={`Unsaved changes: ${dirtyParts.join(', ')}`}
          warning={stopDraftError ?? invalidOverrideMessage ?? saveError ?? restartWarning}
          actions={canDeployNow ? [discardAction, saveAction] : [discardAction]}
          mainAction={canDeployNow
            ? { label: 'Save and deploy', onClick: handleSaveAndDeploy, disabled: saving || deploying || rollingBack }
            : saveAction}
        />
      )}

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete ${instance.name}?`}
        message={canClean ? (
          <>
            This uninstalls {charts.length === 0 ? 'the Helm releases' : `${charts.length} Helm ${charts.length === 1 ? 'release' : 'releases'}`} and deletes the namespace <code>{instance.namespace}</code>
            {instance.cluster_name && <> on <strong>{instance.cluster_name}</strong></>}. It runs in the background and can’t be undone.
          </>
        ) : 'This draft has nothing on the cluster. Only the stack record and its overrides are deleted.'}
        onConfirm={handleDelete}
        onCancel={() => setDeleteOpen(false)}
        confirmText={canClean ? 'Delete stack and namespace' : 'Delete'}
        requireText={canClean ? instance.name : undefined}
      />

      <ConfirmDialog
        open={stopDialogOpen}
        title="Stop Instance?"
        message="This uninstalls all Helm releases of the instance. The namespace stays. You can deploy the instance again later."
        onConfirm={() => { setStopDialogOpen(false); handleStop(); }}
        onCancel={() => setStopDialogOpen(false)}
        confirmText="Stop"
      />

      <ConfirmDialog
        open={cleanDialogOpen}
        title="Clean Namespace?"
        message="This will uninstall all Helm releases and delete the Kubernetes namespace. The instance will return to draft status. This action cannot be undone."
        onConfirm={() => { setCleanDialogOpen(false); handleClean(); }}
        onCancel={() => setCleanDialogOpen(false)}
        confirmText="Clean"
      />

      <Dialog
        open={unsavedDeployOpen}
        onClose={() => setUnsavedDeployOpen(false)}
        aria-labelledby="unsaved-deploy-title"
        aria-describedby="unsaved-deploy-text"
      >
        <DialogTitle id="unsaved-deploy-title">Unsaved changes</DialogTitle>
        <DialogContent>
          <DialogContentText id="unsaved-deploy-text">
            You have unsaved changes. Save them before the deploy?
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setUnsavedDeployOpen(false)}>Cancel</Button>
          <Button
            onClick={() => { setUnsavedDeployOpen(false); setDeployPreviewOpen(true); }}
          >
            Deploy without saving
          </Button>
          <Button variant="contained" onClick={handleSaveAndDeploy} disabled={saving}>
            Save and deploy
          </Button>
        </DialogActions>
      </Dialog>

      <DeployPreviewDialog
        open={deployPreviewOpen}
        instanceId={instance.id}
        instanceName={instance.name}
        onConfirm={() => { setDeployPreviewOpen(false); handleDeploy(); }}
        onClose={() => setDeployPreviewOpen(false)}
      />

      {instanceActions.dialog}
      <CloneDialog
        open={cloneOpen}
        source={instance}
        onClose={() => setCloneOpen(false)}
        onCloned={handleCloned}
      />

      {canModify && canRollback && (
        <RollbackDialog
          open={rollbackOpen}
          instanceName={instance.name}
          deploys={dialogDeploys}
          currentLogId={currentLogId}
          initialTargetId={rollbackTargetId ?? defaultRollbackTarget(dialogDeploys, currentLogId)?.id}
          onConfirm={handleRollback}
          onClose={() => setRollbackOpen(false)}
        />
      )}

    </Box>
  );
};

export default Detail;
