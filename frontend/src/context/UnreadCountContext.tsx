import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { notificationService } from '../api/client';
import { useWebSocket } from '../hooks/useWebSocket';

const POLL_INTERVAL_MS = 30_000;

interface UnreadCountContextType {
  unreadCount: number;
  /** True when the backend stopped counting: more than `unreadCount` are unread. */
  unreadCapped: boolean;
  setUnread: (count: number, capped?: boolean) => void;
  /** Lowers the count by 1; a functional update, so a concurrent notification.new is kept. */
  markOneRead: () => void;
}

const UnreadCountContext = createContext<UnreadCountContextType | undefined>(undefined);

/** One unread count for the signed-in shell and the Notifications page (#823). */
export const UnreadCountProvider = ({ children }: { children: ReactNode }) => {
  const [state, setState] = useState({ count: 0, capped: false });
  // Counts local changes, so a poll answer that started before one cannot undo it.
  const changes = useRef(0);

  const setUnread = useCallback((count: number, capped = false) => {
    changes.current += 1;
    setState({ count: Math.max(0, count), capped });
  }, []);

  const refresh = useCallback(async () => {
    const before = changes.current;
    try {
      const data = await notificationService.countUnread();
      if (changes.current === before) {
        setState({ count: Math.max(0, data.unread_count), capped: data.unread_count_capped === true });
      }
    } catch {
      // Keep the last count; the next poll tries again.
    }
  }, []);

  const markOneRead = useCallback(() => {
    changes.current += 1;
    setState((prev) => ({ ...prev, count: Math.max(0, prev.count - 1) }));
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [refresh]);

  useWebSocket(
    useCallback((msg) => {
      // A capped count is already the backend's upper bound.
      if (msg.type === 'notification.new') {
        changes.current += 1;
        setState((prev) => (prev.capped ? prev : { ...prev, count: prev.count + 1 }));
      }
    }, []),
  );

  const value = useMemo(
    () => ({ unreadCount: state.count, unreadCapped: state.capped, setUnread, markOneRead }),
    [state, setUnread, markOneRead],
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
