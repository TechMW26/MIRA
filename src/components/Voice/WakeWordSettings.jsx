import { useSyncExternalStore } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { desktopWake } from '../../services/desktopWakeController';

const labels = { off: 'Off', loading: 'Preparing local recognition…', listening: 'Listening for “Hey MIRA”', paused: 'Paused', error: 'Microphone unavailable' };

export default function WakeWordSettings() {
  const { user } = useAuth();
  const state = useSyncExternalStore(desktopWake.subscribe, desktopWake.getSnapshot);
  if (!window.miraDesktop || !user?.uid || state.owner !== user.uid) return null;
  return <div className="glass-subtle rounded-2xl p-5 space-y-2">
    <h3 className="text-sm font-semibold">Hey MIRA</h3>
    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Say “Hey MIRA” on its own to open a voice conversation, even when MIRA is minimized. Wake listening uses a 39 MB model on this device. After activation, your next words are sent to MIRA’s voice service.</p>
    <p className="text-xs" role="status">{state.error || labels[state.status]}</p>
    <div className="flex gap-3">
      <button type="button" aria-pressed={state.enabled} className="px-3 py-2 rounded-xl text-xs border" onClick={() => desktopWake.enable(!state.enabled)}>{state.enabled ? 'Turn off wake listening' : 'Enable wake listening'}</button>
      {state.status === 'error' && <button type="button" className="text-xs underline" onClick={() => desktopWake.start()}>Try again</button>}
    </div>
  </div>;
}
