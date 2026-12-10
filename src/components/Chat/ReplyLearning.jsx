import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { eligibleLearningPair, learningRequest } from '../../services/conversationLearning.js';

const LearningContext = createContext(null);
const labels = {
  pending: 'Queued for daily review',
  indexed: 'Available for learning',
  excluded: 'Skipped by daily review',
  revoked: 'Excluded from learning',
};
const descriptions = {
  pending: 'MIRA will review this exchange before using it in your private chats.',
  indexed: 'MIRA can use this exchange when answering relevant questions in your private chats.',
  excluded: 'This exchange did not pass the learning checks.',
  revoked: 'You excluded this exchange from learning.',
};

export function ReplyLearningProvider({ uid, conversationId, children }) {
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [personalChat, setPersonalChat] = useState(false);
  const [saving, setSaving] = useState(false);
  const active = useRef(null);
  const refresh = useCallback(async () => {
    const scope = active.current;
    if (!scope || scope.writing) return;
    const version = ++scope.version;
    setLoadError('');
    try {
      const result = await learningRequest(uid, 'list', { conversationId }, scope.signal);
      if (scope.signal.aborted || scope.version !== version) return;
      if (!Array.isArray(result.items)) throw new Error('Learning settings could not be loaded.');
      setPersonalChat(result.canApprove !== false);
      setItems(result.items);
    } catch (error) {
      if (!scope.signal.aborted && scope.version === version) setLoadError(error);
    }
  }, [uid, conversationId]);

  useEffect(() => {
    if (!conversationId || !uid) return undefined;
    const controller = new AbortController();
    active.current = { signal: controller.signal, version: 0, writing: false };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      active.current = null;
      window.removeEventListener('focus', refresh);
    };
  }, [conversationId, uid, refresh]);

  async function update(action, questionId, answerId) {
    const scope = active.current;
    if (!scope || scope.writing) return;
    scope.writing = true;
    ++scope.version;
    setSaving(true);
    try {
      const { status } = await learningRequest(uid, action, { conversationId, questionId, answerId }, scope.signal);
      if (scope.signal.aborted) return;
      if (!Object.hasOwn(labels, status)) throw new Error('Learning status could not be confirmed.');
      setItems(previous => {
        const next = (previous || []).filter(item => item.answerId !== answerId || item.questionId !== questionId);
        next.push({ questionId, answerId, status });
        return next;
      });
    } catch (error) {
      if (!scope.signal.aborted) {
        scope.writing = false;
        refresh();
        throw error;
      }
    } finally {
      scope.writing = false;
      if (!scope.signal.aborted) setSaving(false);
    }
  }

  return <LearningContext.Provider value={{ items, loadError, refresh, saving, update, personalChat }}>{children}</LearningContext.Provider>;
}

export function ReplyLearningControl({ question, answer, uid }) {
  const learning = useContext(LearningContext);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const disclosureId = useId();
  const eligible = useMemo(() => eligibleLearningPair(question, answer, uid), [question, answer, uid]);
  if (!learning) return null;
  const { items, loadError, refresh, saving, update, personalChat } = learning;
  const answerId = answer.id;
  const previous = items?.find(item => item.answerId === answerId);
  const automatic = question?.automaticLearning === true && eligible;
  if (!previous && (!automatic || (items && !personalChat))) return null;
  if ((!items && !loadError) || [401, 403, 404].includes(loadError?.status)) return null;
  const questionId = previous?.questionId || question?.id;
  const status = previous?.status;
  const excludedByUser = status === 'revoked';
  const paused = !personalChat && (status === 'pending' || status === 'indexed');
  const label = paused ? 'Learning paused' : labels[status] || 'Automatic learning';
  const description = paused ? 'Learning is paused for this exchange.' : descriptions[status];
  const canChange = status !== 'excluded' && (!excludedByUser || (eligible && personalChat));

  async function change() {
    setError('');
    try {
      await update(excludedByUser ? 'approve' : 'revoke', questionId, answerId);
    } catch (failure) {
      setError(failure.message || 'The change could not be confirmed.');
    }
  }

  return (
    <div className="mt-1 ml-1 text-xs" style={{ color: 'var(--hud-cyan-soft)' }}>
      <button type="button" aria-expanded={open} aria-controls={disclosureId}
        onClick={() => { setOpen(!open); setError(''); }}
        className="inline-flex items-center gap-1.5 rounded px-1.5 py-1 hover:underline">
        <BookOpen size={13} aria-hidden="true" />{label}
      </button>
      {open && (
        <div id={disclosureId} role="group" aria-label="Learning preferences for this reply"
          className="mt-1 max-w-sm rounded-lg border p-3" style={{ borderColor: 'var(--hud-cyan-dim)', color: 'var(--text-primary)' }}>
          <p role="status">
            {loadError?.message || description || 'MIRA automatically reviews eligible exchanges for use in your future private chats.'}
          </p>
          {error && <p role="alert" className="mt-1.5">{error}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {loadError ? (
              <button type="button" onClick={refresh} className="underline">Check status again</button>
            ) : canChange && (
              <button type="button" disabled={!items || saving} onClick={change}
                className="rounded px-2 py-1 disabled:opacity-50" style={{ color: 'var(--hud-cyan-bright)', border: '1px solid var(--hud-cyan-dim)' }}>
                {excludedByUser ? 'Include in daily review' : 'Exclude this exchange'}
              </button>
            )}
            <button type="button" onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
