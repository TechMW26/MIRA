import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { eligibleLearningPair, learningRequest } from '../../services/conversationLearning.js';

const LearningContext = createContext(null);
const labels = {
  pending: 'Learning pending',
  indexed: 'Learning approved',
  excluded: 'Excluded from learning',
};

export function ReplyLearningProvider({ uid, conversationId, children }) {
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [canApprove, setCanApprove] = useState(false);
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
      setCanApprove(result.canApprove !== false);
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
      if (!Object.hasOwn(labels, status) && status !== 'revoked') throw new Error('Learning status could not be confirmed.');
      setItems(previous => {
        const next = (previous || []).filter(item => item.answerId !== answerId || item.questionId !== questionId);
        if (status !== 'revoked') next.push({ questionId, answerId, status });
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

  return <LearningContext.Provider value={{ items, loadError, refresh, saving, update, canApprove }}>{children}</LearningContext.Provider>;
}

export function ReplyLearningControl({ question, answer, uid }) {
  const learning = useContext(LearningContext);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const disclosureId = useId();
  const eligible = useMemo(() => eligibleLearningPair(question, answer, uid), [question, answer, uid]);
  if (!learning) return null;
  const { items, loadError, refresh, saving, update, canApprove } = learning;
  const answerId = answer.id;
  const previous = items?.find(item => item.answerId === answerId);
  if (((!eligible || (!canApprove && items)) && !previous) || (!items && !loadError) || [401, 403, 404].includes(loadError?.status)) return null;
  const questionId = previous?.questionId || question?.id;
  const status = previous?.status;
  const approved = Object.hasOwn(labels, status);
  const label = labels[status] || 'Use for learning';

  async function change() {
    setError('');
    try {
      await update(approved ? 'revoke' : 'approve', questionId, answerId);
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
          <p>Allow MIRA to use your question and this reply as a reference in your future private chats.</p>
          <p className="mt-1.5" role="status">
            {loadError?.message || (!items ? 'Checking approval…'
              : status === 'indexed' ? 'This exchange is available as a reference. You can revoke approval at any time.'
              : status === 'pending' ? 'Approved. The next daily review will check whether this exchange can be used.'
              : status === 'excluded' ? 'The daily review excluded this exchange. It is unavailable as a reference.'
              : 'Approve this reply only if it is accurate and useful. The daily review checks approved exchanges before use.')}
          </p>
          {error && <p role="alert" className="mt-1.5">{error}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {loadError ? (
              <button type="button" onClick={refresh} className="underline">Check status again</button>
            ) : (
              <button type="button" disabled={!items || saving} onClick={change}
                className="rounded px-2 py-1 disabled:opacity-50" style={{ color: 'var(--hud-cyan-bright)', border: '1px solid var(--hud-cyan-dim)' }}>
                {approved ? 'Revoke approval' : 'Approve for learning'}
              </button>
            )}
            <button type="button" onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
