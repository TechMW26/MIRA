import { useState } from 'react';
import { X, Play, CheckCircle2, Circle, Loader, ChevronDown, ChevronRight, Zap, Square } from 'lucide-react';
const STATUS = { pending: 'pending', running: 'running', retrying: 'retrying', done: 'done', error: 'error', stopped: 'stopped' };

const PHASE_LABELS = {
  'awaiting-input': 'Waiting for your reply',
  planning: 'Planning',
  executing: 'Executing',
  synthesizing: 'Synthesizing',
  responding: 'Writing response',
  completed: 'Completed',
  partial: 'Completed with issues',
  stopped: 'Stopped',
  error: 'Failed',
};

export default function TaskRunner({
  workflow,
  onStop,
  onClearWorkflow,
  onStart,
  busy,
  onClose,
}) {
  const [goal, setGoal] = useState('');
  const [expanded, setExpanded] = useState({});

  const statusIcon = (status) => {
    if (status === STATUS.done) return <CheckCircle2 size={14} style={{ color: '#10b981' }} />;
    if (status === STATUS.running || status === STATUS.retrying) return <Loader size={14} className="animate-spin" style={{ color: 'var(--accent)' }} />;
    if (status === STATUS.error) return <X size={14} style={{ color: '#ef4444' }} />;
    if (status === STATUS.stopped) return <Square size={12} style={{ color: 'var(--text-tertiary)' }} />;
    return <Circle size={14} style={{ color: 'var(--text-tertiary)' }} />;
  };

  if (workflow) {
    const completedSteps = workflow.steps.filter((task) => task.status === STATUS.done).length;
    const failedSteps = workflow.steps.filter((task) => task.status === STATUS.error).length;
    const finishedSteps = completedSteps + failedSteps;
    const totalSteps = workflow.steps.length;
    const progress = workflow.status === 'completed'
      ? 100
      : totalSteps > 0
        ? Math.round((finishedSteps / totalSteps) * 100)
      : (workflow.phase === 'planning' ? 8 : 0);
    const phaseLabel = PHASE_LABELS[workflow.phase] || 'Working';
    const isRunning = workflow.status === 'running';

    return (
      <div className="flex flex-col h-full w-full">
        <div className="flex items-center gap-2 px-3 py-2 flex-shrink-0" style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg-secondary)' }}>
          <Zap size={13} style={{ color: 'var(--accent)' }} />
          <span className="text-xs font-semibold flex-1" style={{ color: 'var(--text-primary)' }}>Task Workflow</span>
          <span className="text-[10px] uppercase tracking-wider" style={{ color: 'var(--text-tertiary)' }}>{phaseLabel}</span>
          <button onClick={onClose} aria-label="Close task workflow" className="p-1 rounded hover:opacity-70"><X size={13} style={{ color: 'var(--text-tertiary)' }} /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="p-3 space-y-3" style={{ borderBottom: '1px solid var(--border)' }}>
            <div>
              <div className="text-[10px] uppercase tracking-wider mb-1" style={{ color: 'var(--text-tertiary)' }}>Goal</div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-primary)' }}>{workflow.goal}</p>
            </div>
            <div>
              <div className="flex items-center justify-between text-[10px] mb-1.5" style={{ color: 'var(--text-tertiary)' }}>
                <span>
                  {totalSteps
                    ? `${completedSteps} of ${totalSteps} steps completed${failedSteps ? ` · ${failedSteps} failed` : ''}`
                    : phaseLabel}
                </span>
                <span>{Math.min(100, progress)}%</span>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--hover-bg)' }}>
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(100, progress)}%`, background: 'var(--accent)' }}
                />
              </div>
            </div>
          </div>

          <div className="p-3 space-y-2" aria-live="polite">
            {workflow.phase === 'planning' && workflow.steps.length === 0 && (
              <div className="rounded-xl p-3 flex items-center gap-2 text-xs" style={{ background: 'var(--hover-bg)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                <Loader size={14} className="animate-spin" style={{ color: 'var(--accent)' }} />
                Building the execution plan…
              </div>
            )}
            {workflow.steps.map((task, index) => (
              <div key={task.id ?? index} className="rounded-xl overflow-hidden" style={{ border: '1px solid var(--border)' }}>
                <button
                  onClick={() => setExpanded(value => ({ ...value, [index]: !value[index] }))}
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-left"
                  style={{ background: task.status === STATUS.running ? 'var(--hover-bg)' : 'var(--glass-bg)' }}
                  aria-expanded={Boolean(expanded[index])}
                >
                  {statusIcon(task.status)}
                  <span className="text-xs font-medium flex-1" style={{ color: 'var(--text-primary)' }}>
                    Step {index + 1}: {task.title}
                    {task.status === STATUS.retrying && (
                      <span className="ml-2 text-[10px] font-normal" style={{ color: 'var(--accent)' }}>
                        Retry {task.attempt || 2}/{task.maxAttempts || 3}
                      </span>
                    )}
                  </span>
                  {(task.result || task.instruction) && (expanded[index] ? <ChevronDown size={11} /> : <ChevronRight size={11} />)}
                </button>
                {expanded[index] && (task.result || task.instruction) && (
                  <div className="px-3 py-2 text-xs whitespace-pre-wrap" style={{ color: 'var(--text-secondary)', background: 'var(--bg-primary)', borderTop: '1px solid var(--border)' }}>
                    {task.result || task.instruction}
                  </div>
                )}
              </div>
            ))}
            {workflow.phase === 'responding' && (
              <div className="rounded-xl p-3 flex items-center gap-2 text-xs" style={{ background: 'var(--hover-bg)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                <Loader size={14} className="animate-spin" style={{ color: 'var(--accent)' }} />
                Preparing the final response in chat…
              </div>
            )}
            {workflow.error && (
              <div className="rounded-xl p-3 text-xs" style={{ border: '1px solid #ef444466', color: '#ef4444' }}>
                {workflow.error}
              </div>
            )}
          </div>
        </div>

        <div className="p-3 flex-shrink-0" style={{ borderTop: '1px solid var(--border)' }}>
          {workflow.status === 'awaiting-input' ? (
            <p role="status" className="text-xs" style={{ color: 'var(--text-primary)' }}>Reply to MIRA’s questions in the chat to continue.</p>
          ) : isRunning ? (
            <button
              onClick={onStop}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-medium transition-all hover:opacity-90"
              style={{ background: 'var(--hover-bg)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}
            >
              <Square size={12} /> Stop workflow
            </button>
          ) : (
            <button
              onClick={onClearWorkflow}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-medium transition-all hover:opacity-90"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              <Play size={12} /> Start another task
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full w-full">
      <div className="flex items-center gap-2 px-3 py-2 flex-shrink-0" style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg-secondary)' }}>
        <Zap size={13} style={{ color: 'var(--accent)' }} />
        <span className="text-xs font-semibold flex-1" style={{ color: 'var(--text-primary)' }}>Task Runner</span>
        <button aria-label="Close task workflow" onClick={onClose} className="p-1 rounded hover:opacity-70"><X size={13} style={{ color: 'var(--text-tertiary)' }} /></button>
      </div>

      <div className="p-3 overflow-y-auto" style={{ borderBottom: '1px solid var(--border)' }}>
        <textarea
          value={goal}
          onChange={event => setGoal(event.target.value)}
          placeholder="Describe a complex goal... e.g. 'Research quantum computing, write a summary, create a presentation'"
          rows={3}
          className="w-full text-xs px-3 py-2 rounded-xl outline-none resize-none"
          style={{ background: 'var(--hover-bg)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}
        />
        <button
          onClick={() => { onStart(goal.trim()); setGoal(''); }}
          disabled={busy || !goal.trim()}
          className="mt-2 w-full flex items-center justify-center gap-2 py-2 rounded-xl text-xs font-medium transition-all hover:opacity-90 disabled:opacity-50"
          style={{ background: 'var(--accent)', color: '#fff' }}
        >
          <Play size={12} /> Run Task
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        <p className="text-xs text-center py-8" style={{ color: 'var(--text-tertiary)' }}>
          Enter a goal to start a task in this conversation.
        </p>
      </div>
    </div>
  );
}
