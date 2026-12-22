import { useEffect, useState, useCallback } from 'react';
import {
  Box,
  Typography,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  TextField,
  MenuItem,
  Button,
  TablePagination,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  ToggleButton,
  ToggleButtonGroup,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { auditService } from '../../api/client';
import type { AuditLog as AuditLogType } from '../../types';
import AuditEntryRow from '../../components/AuditHistory/AuditEntryRow';
import { useAuth } from '../../context/AuthContext';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import PagerActions from '../../components/PagerActions';
import { scrollBoxFocusSx, visuallyHidden } from '../../utils/visuallyHidden';
import { describeApiError } from '../../utils/apiError';
import { localDateString, localDayBoundary, localDaysAgo } from '../../utils/localDates';

/**
 * Filter options. They mirror KnownAuditEntityTypes and KnownAuditActions in
 * backend/internal/api/middleware/audit.go. Entries written before the audit
 * route table (for example "create" with entity type "deploy") keep their
 * old values.
 */
const ENTITY_TYPES = [
  'All',
  'stack_template', 'stack_definition', 'stack_instance', 'chart_config',
  'value_override', 'branch_override', 'quota_override', 'user', 'api_key',
  'cluster', 'quota', 'shared_values', 'cleanup_policy',
  'notification_channel', 'notification_subscription', 'notification_preference',
  'favorite', 'namespace', 'team',
];
const ACTIONS = [
  'All',
  'create', 'update', 'delete',
  'deploy', 'stop', 'clean', 'rollback', 'extend_ttl', 'clone', 'invoke_action',
  'publish', 'unpublish', 'instantiate', 'quick_deploy', 'import', 'upgrade', 'link_template',
  'test', 'test_connection', 'set_default', 'run',
  'disable', 'enable', 'reset_password', 'change_role', 'follow', 'unfollow', 'add_member', 'remove_member',
  'expired', 'cleanup_policy_executed', 'interrupted',
  'port_forward', 'port_forward_end', 'exec', 'exec_end',
  'login', 'login_failed', 'oidc_login', 'logout', 'logout_all', 'refresh_reuse_revoked',
];

/** A quick range in days, or custom dates. */
type Range = '1' | '7' | '30' | 'custom';

const AuditLog = () => {
  const { user } = useAuth();
  const [logs, setLogs] = useState<AuditLogType[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entityType, setEntityType] = useState('All');
  const [action, setAction] = useState('All');
  const [username, setUsername] = useState('');
  const [entityID, setEntityID] = useState('');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [range, setRange] = useState<Range | ''>('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const filters: Record<string, string | number> = {
        limit: rowsPerPage,
        offset: page * rowsPerPage,
      };
      if (entityType !== 'All') filters.entity_type = entityType;
      if (action !== 'All') filters.action = action;
      if (username.trim()) filters.username = username.trim();
      if (entityID) filters.entity_id = entityID;
      if (startDate) filters.start_date = localDayBoundary(startDate, false);
      if (endDate) filters.end_date = localDayBoundary(endDate, true);

      const response = await auditService.list(filters);
      setLogs(response.data || []);
      setTotal(response.total);
    } catch (err) {
      setError(await describeApiError(err, 'Failed to load audit logs'));
    } finally {
      setLoading(false);
    }
  }, [entityType, action, username, entityID, page, rowsPerPage, startDate, endDate]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const handleExport = async (format: 'csv' | 'json') => {
    try {
      const filters: Record<string, string> = {};
      if (entityType !== 'All') filters.entity_type = entityType;
      if (action !== 'All') filters.action = action;
      if (username.trim()) filters.username = username.trim();
      if (entityID) filters.entity_id = entityID;
      if (startDate) filters.start_date = localDayBoundary(startDate, false);
      if (endDate) filters.end_date = localDayBoundary(endDate, true);
      await auditService.export(filters, format);
    } catch (err) {
      setError(await describeApiError(err, 'Failed to export audit logs'));
    }
  };

  const changeRange = (next: Range | null) => {
    setPage(0);
    if (next === null) {
      setRange('');
      setStartDate('');
      setEndDate('');
      return;
    }
    setRange(next);
    if (next === 'custom') return;
    const now = new Date();
    setStartDate(localDateString(localDaysAgo(Number(next), now)));
    setEndDate(localDateString(now));
  };

  const filterFields = (
    <>
      <TextField
        label="User"
        value={username}
        onChange={(e) => { setUsername(e.target.value); setPage(0); }}
        size="small"
        sx={{ minWidth: 150 }}
      />
      <TextField
        label="Action"
        value={action}
        onChange={(e) => { setAction(e.target.value); setPage(0); }}
        select
        size="small"
        sx={{ minWidth: 150 }}
      >
        {ACTIONS.map((a) => (
          <MenuItem key={a} value={a}>{a === 'All' ? 'All actions' : a}</MenuItem>
        ))}
      </TextField>
      <TextField
        label="Entity type"
        value={entityType}
        onChange={(e) => { setEntityType(e.target.value); setPage(0); }}
        select
        size="small"
        sx={{ minWidth: 180 }}
      >
        {ENTITY_TYPES.map((t) => (
          <MenuItem key={t} value={t}>{t === 'All' ? 'All types' : t}</MenuItem>
        ))}
      </TextField>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={range}
        onChange={(_, next: Range | null) => changeRange(next)}
        aria-label="Range"
        sx={{ '& .MuiToggleButton-root': { minHeight: { xs: 44, md: 'auto' } } }}
      >
        <ToggleButton value="1">24 h</ToggleButton>
        <ToggleButton value="7">7 days</ToggleButton>
        <ToggleButton value="30">30 days</ToggleButton>
        <ToggleButton value="custom">Custom</ToggleButton>
      </ToggleButtonGroup>
      {range === 'custom' && (
        <>
          <TextField
            label="From"
            type="date"
            value={startDate}
            onChange={(e) => { setStartDate(e.target.value); setPage(0); }}
            size="small"
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ minWidth: 150 }}
          />
          <TextField
            label="To"
            type="date"
            value={endDate}
            onChange={(e) => { setEndDate(e.target.value); setPage(0); }}
            size="small"
            slotProps={{ inputLabel: { shrink: true } }}
            sx={{ minWidth: 150 }}
          />
        </>
      )}
    </>
  );

  // The filters that are out of sight in the Filters dialog.
  const dialogFilters = [
    entityID,
    phone && username.trim(),
    phone && action !== 'All',
    phone && entityType !== 'All',
    phone && range,
  ].filter(Boolean).length;

  return (
    <Box>
      <PageHeader
        title="Audit log"
        description="Every change made through the UI, the API and stackctl."
        actions={user?.role === 'admin' && (
          <>
            <Button variant="outlined" onClick={() => handleExport('csv')}>Export CSV</Button>
            <Button variant="outlined" onClick={() => handleExport('json')}>Export JSON</Button>
          </>
        )}
      />

      <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center', mb: 3 }}>
        {!phone && filterFields}
        <Button variant="outlined" aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}>
          {dialogFilters ? `Filters (${dialogFilters})` : 'Filters'}
        </Button>
      </Box>

      <Dialog open={filtersOpen} onClose={() => setFiltersOpen(false)} fullWidth fullScreen={phone} aria-labelledby="audit-filters-title">
        <DialogTitle id="audit-filters-title">Filters</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, pt: 1 }}>
            {phone && filterFields}
            <TextField
              label="Entity ID"
              value={entityID}
              onChange={(e) => { setEntityID(e.target.value.trim()); setPage(0); }}
              size="small"
              fullWidth
            />
          </Box>
        </DialogContent>
        <DialogActions>
          <Button variant="contained" onClick={() => setFiltersOpen(false)}>Done</Button>
        </DialogActions>
      </Dialog>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {loading ? (
        <LoadingState label="Loading audit logs..." />
      ) : (
        <Paper>
          <TableContainer tabIndex={0} role="region" aria-label="Audit log entries" sx={{ maxHeight: 600, scrollPaddingTop: '48px', ...scrollBoxFocusSx }}>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell>When</TableCell>
                  <TableCell>User</TableCell>
                  <TableCell>Action</TableCell>
                  <TableCell>Entity</TableCell>
                  <TableCell><Box component="span" sx={visuallyHidden}>Details</Box></TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {logs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} align="center">
                      <Typography color="text.secondary" sx={{ py: 2 }}>
                        No audit log entries found.
                      </Typography>
                    </TableCell>
                  </TableRow>
                ) : (
                  logs.map((log) => (
                    <AuditEntryRow key={log.id} log={log} showEntity isAdmin={user?.role === 'admin'} />
                  ))
                )}
              </TableBody>
            </Table>
          </TableContainer>
          <TablePagination
            component="div"
            count={total}
            page={page}
            onPageChange={(_e, newPage) => setPage(newPage)}
            rowsPerPage={rowsPerPage}
            onRowsPerPageChange={(e) => {
              setRowsPerPage(Number.parseInt(e.target.value, 10));
              setPage(0);
            }}
            labelDisplayedRows={({ from, to, count }) => `${from} to ${to} of ${count}`}
            ActionsComponent={PagerActions}
            // The toolbar wraps, so the root needs no scroll that clips the focus ring of Next.
            sx={{ overflow: 'visible', '& .MuiTablePagination-toolbar': { flexWrap: 'wrap' } }}
          />
        </Paper>
      )}
    </Box>
  );
};

export default AuditLog;
