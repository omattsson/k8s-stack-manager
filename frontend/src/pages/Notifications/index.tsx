import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Box,
  Typography,
  Button,
  Alert,
  Paper,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  TablePagination,
  ToggleButtonGroup,
  ToggleButton,
} from '@mui/material';
import DoneAllIcon from '@mui/icons-material/DoneAll';
import { useNavigate } from 'react-router-dom';
import { notificationService } from '../../api/client';
import LoadingState from '../../components/LoadingState';
import NotificationMeta from '../../components/NotificationCenter/NotificationMeta';
import NotificationTitle from '../../components/NotificationCenter/NotificationTitle';
import { useAuth } from '../../context/AuthContext';
import { useUnreadCount } from '../../context/UnreadCountContext';
import { notificationIcon, entityPath } from '../../utils/notificationHelpers';
import type { Notification } from '../../types';

const PAGE_SIZE_OPTIONS = [10, 25, 50];

const Notifications = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { unreadCount, unreadCapped, markAllRead, markOneRead } = useUnreadCount();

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

  const handleFilterChange = (_: React.MouseEvent<HTMLElement>, value: 'all' | 'unread' | null) => {
    if (value !== null) {
      setFilter(value);
      setPage(0);
    }
  };

  const handleClickNotification = async (notification: Notification) => {
    if (!notification.is_read) {
      try {
        await notificationService.markAsRead(notification.id);
        setNotifications((prev) =>
          prev.map((n) => (n.id === notification.id ? { ...n, is_read: true } : n)),
        );
        markOneRead();
      } catch {
        // Non-blocking
      }
    }

    const path = entityPath(notification.entity_type, notification.entity_id, user?.role);
    if (path) {
      navigate(path);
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

  const emptyMessage = filter === 'unread' ? 'No unread notifications' : 'No notifications yet';

  let notificationContent;
  if (loading) {
    notificationContent = <LoadingState label="Loading notifications..." />;
  } else if (notifications.length === 0) {
    notificationContent = (
      <Paper sx={{ p: 4, textAlign: 'center' }}>
        <Typography color="text.secondary">
          {emptyMessage}
        </Typography>
      </Paper>
    );
  } else {
    notificationContent = (
      <Paper>
        <List disablePadding>
          {notifications.map((notification, index) => (
            <ListItem key={notification.id} disablePadding divider={index < notifications.length - 1}>
              <ListItemButton
                onClick={() => handleClickNotification(notification)}
                sx={{
                  bgcolor: notification.is_read ? 'transparent' : 'action.hover',
                  py: 2,
                  px: 2.5,
                }}
              >
                <ListItemIcon sx={{ minWidth: 40 }}>
                  {notificationIcon(notification.type)}
                </ListItemIcon>
                <ListItemText
                  // A long stack name must wrap: it would widen the layout on a phone.
                  sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
                  primary={<NotificationTitle notification={notification} />}
                  secondary={
                    <Box component="span" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                      <Typography variant="body2" color="text.secondary" component="span">
                        {notification.message}
                      </Typography>
                      <NotificationMeta
                        createdAt={notification.created_at}
                        trigger={notification.trigger}
                        currentUserId={user?.id}
                      />
                    </Box>
                  }
                  slotProps={{
                    primary: {
                      sx: { fontWeight: notification.is_read ? 400 : 600 },
                    },
                  }}
                />
              </ListItemButton>
            </ListItem>
          ))}
        </List>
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
          labelDisplayedRows={({ from, to, count }) =>
            `${from}–${to} of ${totalCapped ? `${count}+` : count}`
          }
        />
      </Paper>
    );
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
        <Typography variant="h4" component="h1">
          Notifications
        </Typography>
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
          <ToggleButtonGroup
            value={filter}
            exclusive
            onChange={handleFilterChange}
            size="small"
          >
            <ToggleButton value="all">All</ToggleButton>
            <ToggleButton value="unread">
              Unread{unreadCount > 0 ? ` (${unreadCount}${unreadCapped ? '+' : ''})` : ''}
            </ToggleButton>
          </ToggleButtonGroup>
          {unreadCount > 0 && (
            <Button
              variant="outlined"
              size="small"
              startIcon={<DoneAllIcon />}
              onClick={handleMarkAllRead}
            >
              Mark all read
            </Button>
          )}
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

{notificationContent}
    </Box>
  );
};

export default Notifications;
