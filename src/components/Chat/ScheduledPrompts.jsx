import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useChatContext } from '../../contexts/ChatContext';
import { useScheduledPrompts } from '../../contexts/ScheduledPromptsContext';
import { addConversationToProject, createConversation } from '../../services/database.js';
import { getSelectedModel } from '../../services/modelPreference.js';
import { readRememberedUser } from '../../services/authSessionStore.js';
import { isWorkplaceChat } from '../../services/workplacePrivacy.js';
import { scheduleTiming } from '../../services/scheduledPrompts.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export default function ScheduledPrompts({ draft }) {
  const { user } = useAuth();
  const { currentConversationId, activeProjectId, setCurrentConversationId, isStartingChat } = useChatContext();
  const { schedules, change, refresh, error: serviceError } = useScheduledPrompts();
  const [prompt, setPrompt] = useState(draft?.prompt || ''), [frequency, setFrequency] = useState(draft?.frequency || 'daily');
  const [localTime, setTime] = useState(draft?.localTime || '09:00'), [dateTime, setDateTime] = useState(draft?.dateTime || '');
  const [weekday, setWeekday] = useState(draft?.weekday ?? new Date().getDay());
  const [cronExpression, setCron] = useState(draft?.cronExpression || '0 9 * * 1-5');
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const request = useRef({}), gate = useRef(false), route = useRef({});
  route.current = { currentConversationId, activeProjectId };
  const [zone, setZone] = useState(draft?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  useEffect(() => { refresh(); }, [refresh]);
  async function perform(action) {
    if (gate.current) return;
    gate.current = true; setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (cause) { setError(cause.message); }
    finally { gate.current = false; setBusy(false); }
  }

  function startEdit(item) {
    setEditing(item); setError(''); setNotice(''); setPrompt(item.prompt);
    setFrequency(item.frequency); setCron(item.cronExpression || '0 9 * * 1-5'); setTime(item.localTime || '09:00');
    setWeekday(item.weekday ?? new Date().getDay()); setZone(item.timeZone);
    if (item.runAt) {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: item.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(item.runAt).map(({ type, value }) => [type, value]));
      setDateTime(parts.year + '-' + parts.month + '-' + parts.day + 'T' + parts.hour + ':' + parts.minute);
    }
  }
  async function save() {
    const text = prompt.trim();
    if (!text) throw new Error('Enter a prompt for MIRA.');
    const timing = scheduleTiming({ frequency, dateTime, localTime, weekday, timeZone: zone, cronExpression });
    if (editing) {
      await change('update', { id: editing.id, prompt: text, ...timing, ...(editing.frequency === 'once' && editing.lastRunAt ? { enabled: true } : {}) });
      setEditing(null); setPrompt(''); setNotice('Schedule updated.');
      return;
    }
    let conversationId = currentConversationId;
    if (isWorkplaceChat(conversationId)) throw new Error('Open a personal chat to schedule a prompt.');
    const uid = user.uid;
    if (!conversationId) {
      const conversation = await createConversation(uid, text.slice(0, 70));
      conversationId = conversation.id;
      if (activeProjectId) await addConversationToProject(uid, activeProjectId, conversationId);
      if (readRememberedUser()?.uid !== uid || route.current.currentConversationId || route.current.activeProjectId !== activeProjectId) {
        throw new Error('The active chat changed. Reopen the intended chat to schedule this prompt.');
      }
      setCurrentConversationId(conversationId);
    }
    const fields = { conversationId, projectId: activeProjectId || undefined, prompt: text, model: getSelectedModel(), ...timing };
    const signature = JSON.stringify(fields);
    if (request.current.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
    await change('create', { ...fields, requestId: request.current.id });
    request.current = {};
    setPrompt(''); setNotice('Prompt scheduled. Replies will appear in this chat.');
  }
  return <section aria-label="Scheduled prompts">
    <form onSubmit={event => { event.preventDefault(); perform(save); }}>
      <label>Prompt<textarea aria-label="Prompt" required maxLength={32000} rows="3" value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="What should MIRA do at the scheduled time?" /></label>
      <label>Frequency<select aria-label="Frequency" value={frequency} onChange={event => setFrequency(event.target.value)}>
        <option value="once">Once</option><option value="hourly">Hourly</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="cron">Custom cron</option>
      </select></label>
      {frequency === 'weekly' && <label>Day<select aria-label="Day" value={weekday} onChange={event => setWeekday(Number(event.target.value))}>{DAYS.map((day, i) => <option key={day} value={i}>{day}</option>)}</select></label>}
      {frequency === 'cron' ? <label>Cron expression<input required value={cronExpression} onChange={event => setCron(event.target.value)} aria-describedby="mira-cron-format" /><small id="mira-cron-format">Minute, hour, day of month, month, day of week. For weekdays at 9 AM, use 0 9 * * 1-5.</small></label>
        : frequency === 'once' ? <label>Date and time<input type="datetime-local" required value={dateTime} onChange={event => setDateTime(event.target.value)} /></label>
        : frequency === 'hourly' ? <label>Minute of each hour<input type="number" min="0" max="59" required value={Number(localTime.slice(3))} onChange={event => setTime('00:' + event.target.value.padStart(2, '0'))} /></label>
        : <label>Time<input type="time" required value={localTime} onChange={event => setTime(event.target.value)} /></label>}
      <label>Time zone<input required value={zone} onChange={event => setZone(event.target.value)} placeholder="Asia/Kolkata" /></label>
      <p className="mira-activity-note">{editing ? 'Replies will continue in the original chat.' : currentConversationId ? 'MIRA will run this prompt in the current chat, even when you’re offline.' : 'MIRA will create a chat for this prompt and deliver each reply there.'}</p>
      <button disabled={busy || isStartingChat} type="submit" className="mira-activity-primary">{editing ? 'Save changes' : 'Schedule prompt'}</button>
      {editing && <button type="button" disabled={busy} onClick={() => { setEditing(null); setPrompt(''); setError(''); }}>Cancel edit</button>}
    </form>
    {(error || serviceError) && <p role="alert" className="mira-activity-error">{error || serviceError} <button type="button" onClick={refresh}>Refresh</button></p>}
    {notice && <p role="status" className="mira-activity-note">{notice}</p>}
    <div className="mira-activity-items">{schedules.map(item => <article key={item.id}>
      <strong>{item.prompt}</strong>
      <time>{item.frequency[0].toUpperCase() + item.frequency.slice(1)} · {item.enabled && item.nextRunAt ? 'Next run ' + new Date(item.nextRunAt).toLocaleString(undefined, { timeZone: item.timeZone }) + ' ' + item.timeZone : item.frequency === 'once' && item.lastRunAt ? 'Finished' : 'Paused'}</time>
      <div><button type="button" disabled={busy} onClick={() => startEdit(item)}>Edit schedule</button>{(item.frequency !== 'once' || item.runAt > Date.now()) && <button type="button" disabled={busy} onClick={() => perform(() => change('update', { id: item.id, enabled: !item.enabled }))}>{item.enabled ? 'Pause' : 'Resume'}</button>}
      <button type="button" disabled={busy} onClick={() => perform(async () => { await change('delete', { id: item.id }); if (editing?.id === item.id) { setEditing(null); setPrompt(''); } })}>Delete schedule</button></div>
    </article>)}</div>
  </section>;
}
