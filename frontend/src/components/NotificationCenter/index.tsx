import { useState, useCallback } from 'react';
import {
  Badge,
  Box,
  Button,
  Divider,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Popover,
  Tooltip,
  Typography,
  CircularProgress,
} from '@mui/material';
import NotificationsIcon from '@mui/icons-material/Notifications';
import DoneAllIcon from '@mui/icons-material/DoneAll';
import { useNavigate } from 'react-router-dom';
import { notificationService } from '../../api/client';
import { useWebSocket } from '../../hooks/useWebSocket';
import { useNotification } from '../../context/NotificationContext';
import { useAuth } from '../../context/AuthContext';
import { useUnreadCount } from '../../context/UnreadCountContext';
import { notificationIcon, entityPath } from '../../utils/notificationHelpers';
import type { Notification } from '../../types';
import NotificationMeta from './NotificationMeta';
import NotificationTitle from './NotificationTitle';

const POPOVER_LIMIT = 10;
const MAX_BADGE = 99;

const NotificationCenter = () => {
  const navigate = useNavigate();
  const { showInfo } = useNotification();
  const { user } = useAuth();
  const { unreadCount, refresh, setUnread } = useUnreadCount();

  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const data = await notificationService.list(false, POPOVER_LIMIT, 0);
      setNotifications(data.notifications || []);
      setUnread(data.unread_count, data.unread_count_capped === true);
    } catch {
      // Error is non-blocking for the popover
    } finally {
      setLoading(false);
    }
  }, [setUnread]);

  // UnreadCountProvider counts the message; this adds it to the list and shows a toast.
  useWebSocket(useCallback((msg) => {
    if (msg.type === 'notification.new') {
      const notification = msg.payload as unknown as Notification;
      setNotifications((prev) => [notification, ...prev].slice(0, POPOVER_LIMIT));
      showInfo(notification.title);
    }
  }, [showInfo]));

  const handleOpen = (event: React.MouseEvent<HTMLButtonElement>) => {
    setAnchorEl(event.currentTarget);
    fetchNotifications();
  };

  const handleClose = () => {
    setAnchorEl(null);
  };

  const handleClickNotification = async (notification: Notification) => {
    if (!notification.is_read) {
      try {
        await notificationService.markAsRead(notification.id);
        setNotifications((prev) =>
          prev.map((n) => (n.id === notification.id ? { ...n, is_read: true } : n)),
        );
        // Ask the server: a decrement here could lose a notification.new that came during the request.
        refresh();
      } catch {
        // Non-blocking
      }
    }

    const path = entityPath(notification.entity_type, notification.entity_id, user?.role);
    if (path) {
      handleClose();
      navigate(path);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await notificationService.markAllAsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnread(0);
    } catch {
      // Non-blocking
    }
  };

  const handleViewAll = () => {
    handleClose();
    navigate('/notifications');
  };

  const open = Boolean(anchorEl);

  let notificationListContent;
  if (loading) {
    notificationListContent = (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
        <CircularProgress size={28} />
      </Box>
    );
  } else if (notifications.length === 0) {
    notificationListContent = (
      <Box sx={{ py: 4, textAlign: 'center' }}>
        <Typography color="text.secondary" variant="body2">
          No notifications yet
        </Typography>
      </Box>
    );
  } else {
    notificationListContent = (
      <List disablePadding sx={{ overflow: 'auto', maxHeight: 340 }}>
        {notifications.map((notification) => (
          <ListItem key={notification.id} disablePadding>
            <ListItemButton
              onClick={() => handleClickNotification(notification)}
              sx={{
                bgcolor: notification.is_read ? 'transparent' : 'action.hover',
                // The resting tint of an unread row is the hover colour: use another step (action.focus).
                '&:hover': notification.is_read ? undefined : { bgcolor: 'action.focus' },
                py: 1.5,
                px: 2,
              }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}>
                {notificationIcon(notification.type)}
              </ListItemIcon>
              <ListItemText
                primary={<NotificationTitle notification={notification} />}
                secondary={
                  <Box component="span" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      component="span"
                      sx={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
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
                    variant: 'body2',
                    noWrap: true,
                    sx: { fontWeight: notification.is_read ? 400 : 600 },
                  },
                }}
              />
            </ListItemButton>
          </ListItem>
        ))}
      </List>
    );
  }

  return (
    <>
      <Tooltip title="Notifications">
        <IconButton
          color="inherit"
          onClick={handleOpen}
          // The name holds the number in the badge, so that it matches what is on screen.
          aria-label={`Open notifications, ${unreadCount > MAX_BADGE ? `${MAX_BADGE}+` : unreadCount} unread`}
          size="small"
        >
          <Badge badgeContent={unreadCount} color="error" max={MAX_BADGE}>
            <NotificationsIcon />
          </Badge>
        </IconButton>
      </Tooltip>

      <Popover
        open={open}
        anchorEl={anchorEl}
        onClose={handleClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{
          paper: {
            sx: { width: 380, maxHeight: 480 },
          },
        }}
      >
        {/* Header */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            px: 2,
            py: 1.5,
          }}
        >
          <Typography variant="h6" component="h2">
            Notifications
          </Typography>
          {unreadCount > 0 && (
            <Button
              size="small"
              startIcon={<DoneAllIcon />}
              onClick={handleMarkAllRead}
            >
              Mark all read
            </Button>
          )}
        </Box>
        <Divider />

        {/* Notification list */}
        {notificationListContent}

        {/* Footer */}
        <Divider />
        <Box sx={{ p: 1, textAlign: 'center' }}>
          <Button size="small" onClick={handleViewAll}>
            View all notifications
          </Button>
        </Box>
      </Popover>
    </>
  );
};

export default NotificationCenter;
