import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bell, X } from 'lucide-react';
import { acknowledgedReplies, acknowledgedStorageKey, rememberAcknowledgedReplies, scheduleRequest } from '../services/scheduledPrompts.js';
import { buildChatPath } from '../services/chatRoutes.js';

const ScheduledPrompts = createContext(null);
export const useScheduledPrompts = () => useContext(ScheduledPrompts);

export function ScheduledPromptsProvider({ uid, children }) {
  const [schedules, setSchedules] = useState([]), [notifications, setNotifications] = useState([]);
  const [error, setError] = useState(''), [acknowledging, setAcknowledging] = useState(false);
  const lifetime = useRef(null), revision = useRef(0);
  const navigate = useNavigate(), location = useLocation();
  const refresh = useCallback(async () => {
    const controller = lifetime.current;
    if (!uid || !controller || controller.signal.aborted || navigator.onLine === false) return;
    const version = ++revision.current;
    try {
      const data = await scheduleRequest(uid, 'list', {}, controller.signal);
      if (version !== revision.current || controller.signal.aborted) return;
      setSchedules(data.schedules || []);
      const seen = new Set(acknowledgedReplies(uid));
      const updates = (data.notifications || []).filter(n => !seen.has(n.id));
      setNotifications(updates);
      if (updates.length) window.dispatchEvent(new CustomEvent('mira:scheduled-replies', { detail: { uid, updates } }));
      setError('');
    } catch (cause) {
      if (version === revision.current && !controller.signal.aborted) setError(cause.message);
    }
  }, [uid]);

  useEffect(() => {
    if (!uid) return;
    const controller = new AbortController();
    lifetime.current = controller;
    const wake = () => { if (document.visibilityState !== 'hidden') refresh(); };
    wake();
    const interval = setInterval(wake, 60_000);
    const onStorage = event => {
      if (event.key !== acknowledgedStorageKey(uid)) return;
      const seen = new Set(acknowledgedReplies(uid));
      if (seen.size) setNotifications(previous => previous.filter(n => !seen.has(n.id)));
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      controller.abort(); clearInterval(interval);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('online', wake); window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [uid, refresh]);

  const change = useCallback(async (action, fields) => {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) throw new Error('Reopen Activity to continue.');
    ++revision.current;
    const result = await scheduleRequest(uid, action, fields, signal);
    signal.throwIfAborted();
    if (action === 'ack') {
      rememberAcknowledgedReplies(uid, fields.ids);
      setNotifications(previous => previous.filter(n => !fields.ids.includes(n.id)));
    }
    await refresh();
    return result;
  }, [uid, refresh]);
  const unread = notifications.filter(n => !n.readAt);
  const latest = unread[0];
  const acknowledge = async (open) => {
    if (!latest || acknowledging) return;
    setAcknowledging(true);
    if (open) navigate(buildChatPath(latest));
    try { await change('ack', { ids: [latest.id] }); }
    catch (cause) { if (!lifetime.current?.signal.aborted) setError(cause.message); }
    finally { setAcknowledging(false); }
  };
  return <ScheduledPrompts.Provider value={{ schedules, notifications, error, refresh, change }}>
    {children}
    {uid && latest && location.pathname !== '/auth' && <aside className="mira-schedule-toast" aria-label="Scheduled prompt update" role="status">
      <Bell size={17} aria-hidden="true" />
      <div><strong>{latest.status === 'failed' ? 'Scheduled prompt needs attention' : 'Your scheduled reply is ready'}</strong>
        <p>{latest.projectId ? 'View the update in your project chat.' : latest.summary || latest.title || 'MIRA updated your chat.'}</p>
        {latest.chatAvailable !== false && <button type="button" disabled={acknowledging} onClick={() => acknowledge(true)}>Open chat</button>}
        {unread.length > 1 && <small>{unread.length - 1} more</small>}
        {error && <p role="alert">{error}</p>}
      </div>
      <button type="button" disabled={acknowledging} className="mira-schedule-dismiss" aria-label="Dismiss scheduled update" onClick={() => acknowledge(false)}><X size={15}/></button>
    </aside>}
  </ScheduledPrompts.Provider>;
}
