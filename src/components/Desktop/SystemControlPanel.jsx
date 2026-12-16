import { useEffect, useRef, useState } from 'react';
import { Mic, Monitor, X } from 'lucide-react';
import { runComputerTask } from '../../services/computerTask.js';
import { getDesktopPermissionStatus, isDesktopPermissionGranted, requestDesktopPermission } from '../../services/desktopBridge.js';
import { getDesktopPermissionSequence } from '../../services/desktopPermissions.js';
import './SystemControlPanel.css';
import WakeWordSettings from '../Voice/WakeWordSettings';

export default function SystemControlPanel({ onClose }) {
  const bridge = window.miraDesktop;
  const dialog = useRef(null);
  const running = useRef(null);
  const [goal, setGoal] = useState('');
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [permissions, setPermissions] = useState({});
  const [requesting, setRequesting] = useState('');
  const supported = bridge.capabilities?.includes('computer.control');
  const shortcut = bridge.platform === 'darwin' ? '⌘ Shift Esc' : 'Ctrl Alt Shift Esc';

  useEffect(() => {
    const modal = dialog.current;
    modal.showModal();
    let mounted = true;
    const refresh = () => getDesktopPermissionStatus().then(result => {
      if (mounted && result) setPermissions(result);
    }).catch(() => {});
    refresh();
    window.addEventListener('focus', refresh);
    const stopOnLock = bridge.onDesktopLockChange?.(locked => {
      if (locked) running.current?.abort();
    });
    return () => {
      mounted = false;
      running.current?.abort();
      stopOnLock?.();
      window.removeEventListener('focus', refresh);
      modal.close();
    };
  }, [bridge]);

  async function start(event) {
    event.preventDefault();
    if (!goal.trim() || running.current || !supported) return;
    const controller = new AbortController();
    running.current = controller;
    setWorking(true);
    setFeedback('Checking desktop access…');
    try {
      const result = await runComputerTask({
        goal: goal.trim(), signal: controller.signal,
        onProgress: progress => {
          if (controller.signal.aborted) return;
          setFeedback(progress.phase === 'activating' ? 'Opening ' + progress.app + '…'
            : progress.phase === 'observing' ? 'Checking the screen…' : 'Carrying out your request…');
        },
      });
      setFeedback(result.replace(/^Verified computer result:\s*/, ''));
    } catch (error) {
      setFeedback(controller.signal.aborted ? 'Stopped.' : error.message);
    } finally {
      running.current = null;
      setWorking(false);
    }
  }

  async function grant(id) {
    setRequesting(id);
    try {
      const next = await requestDesktopPermission(id);
      setPermissions(next);
      setFeedback(next.permissionError || (next.settingsOpened ? 'Return here after changing access in System Settings.' : ''));
    } catch (error) { setFeedback(error.message); }
    finally { setRequesting(''); }
  }

  return (
    <dialog ref={dialog} className="mira-system-control" aria-labelledby="system-control-heading" onCancel={onClose}>
      <header><h2 id="system-control-heading"><Monitor size={20} /> System control</h2>
        <button type="button" aria-label="Close system control" onClick={onClose}><X size={19}/></button></header>
      <form onSubmit={start}>
        <label htmlFor="computer-goal">What should MIRA do on this computer?</label>
        <textarea id="computer-goal" value={goal} maxLength={3000} disabled={working || !supported}
          onChange={e => setGoal(e.target.value)} placeholder="Open Calculator" rows={2}/>
        <div className="system-actions">
          {working ? <button type="button" onClick={() => running.current?.abort()}>Stop task</button>
            : <button className="system-primary" disabled={!supported || !goal.trim()}>Run task</button>}
          {bridge.openVoiceConversation && <button type="button" disabled={working} onClick={() => { onClose(); void bridge.openVoiceConversation(); }}><Mic size={16}/> Talk to MIRA</button>}
        </div>
      </form>
      <p className="system-note">{supported ? 'For visual tasks, MIRA sends a screen capture to its vision provider. To stop control from any app, press ' + shortcut + '.' : 'Computer input is unavailable in this desktop runtime.'}</p>
      {feedback && <p role="status" className="system-feedback">{feedback}</p>}
      <h3>System permissions</h3>
      <ul>{getDesktopPermissionSequence(bridge.platform).map(({ id, title }) => {
        const granted = isDesktopPermissionGranted(id, permissions);
        return <li key={id}><span>{title}</span>{granted ? <span className="system-granted">Allowed</span> :
          <button type="button" disabled={Boolean(requesting) || working} onClick={() => grant(id)}>{requesting === id ? 'Requesting…' : 'Allow'}</button>}</li>;
      })}</ul>
      <WakeWordSettings />
    </dialog>
  );
}
