import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { notificationService } from '../api/client';
import { useWebSocket } from '../hooks/useWebSocket';

const POLL_INTERVAL_MS = 30_000;

interface UnreadCountContextType {
  unreadCount: number;
  /** True when the backend stopped counting: more than `unreadCount` are unread. */
  unreadCapped: boolean;
  /** Call after the backend marked all read. */
  markAllRead: () => void;
  /** Call after the backend marked one read; a functional update keeps the cap. */
  markOneRead: () => void;
}

const UnreadCountContext = createContext<UnreadCountContextType | undefined>(undefined);

/** One unread count for the signed-in shell and the Notifications page (#823). */
export const UnreadCountProvider = ({ children }: { children: ReactNode }) => {
  const [state, setState] = useState({ count: 0, capped: false });
  const inFlight = useRef(false);
  const askAgain = useRef(false);
  const changes = useRef(0);

  // One request at a time; a call during it asks once more when it ends.
  // An answer that started before a local change is dropped and asked again.
  const refresh = useCallback(async () => {
    if (inFlight.current) {
      askAgain.current = true;
      return;
    }
    inFlight.current = true;
    try {
      do {
        askAgain.current = false;
        const before = changes.current;
        const data = await notificationService.countUnread();
        if (changes.current === before) {
          setState({ count: Math.max(0, data.unread_count), capped: data.unread_count_capped === true });
        } else {
          askAgain.current = true;
        }
      } while (askAgain.current);
    } catch {
      // Keep the last count; the next poll tries again.
    } finally {
      inFlight.current = false;
    }
  }, []);

  const markAllRead = useCallback(() => {
    changes.current += 1;
    setState({ count: 0, capped: false });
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
      if (msg.type === 'notification.new') refresh();
    }, [refresh]),
  );

  const value = useMemo(
    () => ({ unreadCount: state.count, unreadCapped: state.capped, markAllRead, markOneRead }),
    [state, markAllRead, markOneRead],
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
