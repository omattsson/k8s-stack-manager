import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { notificationService } from '../api/client';
import { useWebSocket } from '../hooks/useWebSocket';

const POLL_INTERVAL_MS = 30_000;

interface UnreadCountContextType {
  unreadCount: number;
  /** True when the backend stopped counting: more than `unreadCount` are unread. */
  unreadCapped: boolean;
  refresh: () => Promise<void>;
  setUnread: (count: number, capped?: boolean) => void;
}

const UnreadCountContext = createContext<UnreadCountContextType | undefined>(undefined);

/** One unread count for the bell, the rail badge and the Notifications page (#823). */
export const UnreadCountProvider = ({ children }: { children: ReactNode }) => {
  const [state, setState] = useState({ count: 0, capped: false });

  const setUnread = useCallback((count: number, capped = false) => {
    setState({ count: Math.max(0, count), capped });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await notificationService.countUnread();
      setUnread(data.unread_count, data.unread_count_capped === true);
    } catch {
      // Keep the last count; the next poll tries again.
    }
  }, [setUnread]);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [refresh]);

  useWebSocket(
    useCallback((msg) => {
      if (msg.type === 'notification.new') {
        setState((prev) => ({ ...prev, count: prev.count + 1 }));
      }
    }, []),
  );

  const value = useMemo(
    () => ({ unreadCount: state.count, unreadCapped: state.capped, refresh, setUnread }),
    [state, refresh, setUnread],
  );

  return <UnreadCountContext.Provider value={value}>{children}</UnreadCountContext.Provider>;
};

export const useUnreadCount = (): UnreadCountContextType => {
  const context = useContext(UnreadCountContext);
  if (context === undefined) {
    throw new Error('useUnreadCount must be used within an UnreadCountProvider');
  }
  return context;
};
