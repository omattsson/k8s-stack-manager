import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Box,
  Typography,
  Button,
  ButtonGroup,
  Alert,
  Chip,
  Link as MuiLink,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TablePagination,
  Tooltip,
  useMediaQuery,
  useTheme,
  type TablePaginationActionsProps,
} from '@mui/material';
import { Link } from 'react-router-dom';
import { notificationService } from '../../api/client';
import LoadingState from '../../components/LoadingState';
import PageHeader from '../../components/PageHeader';
import EmptyState from '../../components/EmptyState';
import RowAction from '../../components/RowAction';
import TableScrollBox from '../../components/TableScrollBox';
import NotificationTitle from '../../components/NotificationCenter/NotificationTitle';
import { useAuth } from '../../context/AuthContext';
import { useUnreadCount } from '../../context/UnreadCountContext';
import { entityPath, formatTrigger, groupByDay, timeAgo } from '../../utils/notificationHelpers';
import { visuallyHidden } from '../../utils/visuallyHidden';
import type { Notification } from '../../types';

const PAGE_SIZE_OPTIONS = [10, 25, 50];

/** Previous and Next in words, in place of the arrow icons of TablePagination. */
const PagerActions = ({ count, page, rowsPerPage, onPageChange }: TablePaginationActionsProps) => (
  <Box sx={{ display: 'flex', gap: 1, ml: 2 }}>
    <Button size="small" disabled={page === 0} onClick={(e) => onPageChange(e, page - 1)}>Previous</Button>
    <Button size="small" disabled={(page + 1) * rowsPerPage >= count} onClick={(e) => onPageChange(e, page + 1)}>Next</Button>
  </Box>
);

const Notifications = () => {
  const { user } = useAuth();
  const { unreadCount, unreadCapped, markAllRead, markOneRead } = useUnreadCount();
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [total, setTotal] = useState(0);
  // True when the backend stopped counting: more than `total` notifications exist.
  const [totalCapped, setTotalCapped] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);

  const latestFetch = useRef(0);
  // A second click before the first answer must not count the row twice.
  const markingRead = useRef(new Set<string>());

  const fetchNotifications = useCallback(async () => {
    // A slower answer for an earlier filter or page must not replace the current one.
    const request = ++latestFetch.current;
    setLoading(true);
    setError(null);
    try {
      const data = await notificationService.list(
        filter === 'unread',
        rowsPerPage,
        page * rowsPerPage,
      );
      if (request !== latestFetch.current) return;
      setNotifications(data.notifications || []);
      setTotal(data.total);
      setTotalCapped(data.total_capped === true);
    } catch {
      if (request === latestFetch.current) setError('Failed to load notifications');
    } finally {
      if (request === latestFetch.current) setLoading(false);
    }
  }, [filter, page, rowsPerPage]);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  const handleFilterChange = (value: 'all' | 'unread') => {
    setFilter(value);
    setPage(0);
  };

  const markRead = async (notification: Notification) => {
    if (notification.is_read || markingRead.current.has(notification.id)) return;
    markingRead.current.add(notification.id);
    // The Mark as read button goes away: keep focus in its row.
    const row = document.activeElement?.closest('tr');
    try {
      await notificationService.markAsRead(notification.id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notification.id ? { ...n, is_read: true } : n)),
      );
      markOneRead();
      if (row && row.contains(document.activeElement)) {
        (row.querySelector('a') ?? row.closest<HTMLElement>('[role=region]'))?.focus();
      }
    } catch {
      setError('Failed to mark the notification as read');
    } finally {
      markingRead.current.delete(notification.id);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await notificationService.markAllAsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      markAllRead();
    } catch {
      setError('Failed to mark all as read');
    }
  };

  const rowActions = (n: Notification) => {
    const path = entityPath(n.entity_type, n.entity_id, user?.role);
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: { md: 'flex-end' }, gap: 1, flexWrap: 'wrap' }}>
        {/* The title already says ", unread" to a screen reader. */}
        {!n.is_read && <Chip label="Unread" size="small" color="primary" variant="outlined" aria-hidden />}
        {!n.is_read && <RowAction label="Mark as read" rowName={n.title} onClick={() => markRead(n)} />}
        {path && <RowAction label="Open" rowName={n.title} to={path} onClick={() => markRead(n)} />}
      </Box>
    );
  };

  const emptyMessage = filter === 'unread' ? 'No unread notifications' : 'No notifications yet';

  let notificationContent;
  if (loading) {
    notificationContent = <LoadingState label="Loading notifications..." />;
  } else if (notifications.length === 0) {
    notificationContent = <EmptyState title={emptyMessage} />;
  } else {
    notificationContent = (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {groupByDay(notifications).map((group) => (
          <Paper key={group.label} variant="outlined" component="section" sx={{ pt: 1.5 }}>
            <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600, px: 2, mb: 1 }}>
              {group.label}
            </Typography>
            <TableScrollBox label={group.label}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Event</TableCell>
                    <TableCell sx={{ width: 120 }}>When</TableCell>
                    {!phone && <TableCell align="right"><Box component="span" sx={visuallyHidden}>Actions</Box></TableCell>}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {group.rows.map((n) => {
                    const byText = formatTrigger(n.trigger, user?.id);
                    return (
                      <TableRow key={n.id}>
                        {/* A long stack name must wrap: it would widen the layout on a phone. */}
                        <TableCell sx={{ verticalAlign: 'top', minWidth: 0, overflowWrap: 'anywhere' }}>
                          <Typography variant="body2" sx={{ position: 'relative', fontWeight: n.is_read ? 400 : 600 }}>
                            <NotificationTitle notification={n} />
                          </Typography>
                          {n.message && <Typography variant="body2" color="text.secondary">{n.message}</Typography>}
                          {byText && <Typography variant="caption" color="text.secondary">{byText}</Typography>}
                          {phone && <Box sx={{ mt: 0.5 }}>{rowActions(n)}</Box>}
                        </TableCell>
                        <TableCell sx={{ verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                          <Tooltip title={new Date(n.created_at).toLocaleString()}>
                            <time dateTime={n.created_at}>{timeAgo(n.created_at)}</time>
                          </Tooltip>
                        </TableCell>
                        {!phone && <TableCell sx={{ verticalAlign: 'top' }}>{rowActions(n)}</TableCell>}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableScrollBox>
          </Paper>
        ))}
        <TablePagination
          component="div"
          count={total}
          page={page}
          onPageChange={(_, newPage) => setPage(newPage)}
          rowsPerPage={rowsPerPage}
          onRowsPerPageChange={(e) => {
            setRowsPerPage(Number.parseInt(e.target.value, 10));
            setPage(0);
          }}
          rowsPerPageOptions={PAGE_SIZE_OPTIONS}
          labelDisplayedRows={({ from, to, count }) => `${from} to ${to} of ${count}${totalCapped ? '+' : ''}`}
          ActionsComponent={PagerActions}
          sx={{ '& .MuiTablePagination-toolbar': { flexWrap: 'wrap', px: 0 } }}
        />
      </Box>
    );
  }

  return (
    <Box>
      <PageHeader
        title="Notifications"
        description="Events on your stacks and the stacks you follow. Choose which ones in your profile."
        actions={unreadCount > 0 && <Button variant="outlined" onClick={handleMarkAllRead}>Mark all as read</Button>}
      />

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 2 }}>
        <ButtonGroup aria-label="Show" sx={{ width: { xs: '100%', sm: 'auto' }, '& .MuiButton-root': { flex: { xs: 1, sm: 'none' } } }}>
          <Button aria-pressed={filter === 'all'} variant={filter === 'all' ? 'contained' : 'outlined'} onClick={() => handleFilterChange('all')}>
            All
          </Button>
          <Button aria-pressed={filter === 'unread'} variant={filter === 'unread' ? 'contained' : 'outlined'} onClick={() => handleFilterChange('unread')}>
            Unread{unreadCount > 0 ? ` (${unreadCount}${unreadCapped ? '+' : ''})` : ''}
          </Button>
        </ButtonGroup>
        <MuiLink component={Link} to="/profile" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, md: 'auto' } }}>
          Notification settings
        </MuiLink>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {notificationContent}
    </Box>
  );
};

export default Notifications;
