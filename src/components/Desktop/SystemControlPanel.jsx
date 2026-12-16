import { useEffect, useRef, useState } from 'react';
import { Mic, Monitor, X } from 'lucide-react';
import { runComputerTask } from '../../services/computerTask.js';
import { getDesktopPermissionStatus, isDesktopPermissionGranted, requestDesktopPermission } from '../../services/desktopBridge.js';
import { getDesktopPermissionSequence } from '../../services/desktopPermissions.js';
import './SystemControlPanel.css';
import { startMiraConversationRecognition } from '../../services/desktopConversationRecognition.js';
import { desktopWake } from '../../services/desktopWakeController.js';
import WakeWordSettings from '../Voice/WakeWordSettings';

export default function SystemControlPanel({ onClose, target, shortcutReady }) {
  const bridge = window.miraDesktop;
  const dialog = useRef(null);
  const running = useRef(null);
  const dictation = useRef(null);
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState('');
  const [usedTicket, setUsedTicket] = useState(false);
  const windowsCommands = Boolean(bridge.onSystemControlShortcut);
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
      if (locked) { running.current?.abort(); dictation.current?.abort(); }
    });
    return () => {
      mounted = false;
      running.current?.abort();
      dictation.current?.abort();
      stopOnLock?.();
      window.removeEventListener('focus', refresh);
      modal.close();
    };
  }, [bridge]);

  async function dictate() {
    if (dictation.current) { dictation.current.abort(); return; }
    const controller = new AbortController();
    const releaseMic = desktopWake.holdMicrophone();
    dictation.current = controller;
    setListening(true); setPartial(''); setFeedback('Listening for your task…');
    controller.signal.addEventListener('abort', () => {
      releaseMic(); dictation.current = null; setListening(false); setPartial('');
    }, { once: true });
    const fail = error => {
      if (controller.signal.aborted) return;
      controller.abort(); setFeedback(error.message || 'Voice input stopped.');
    };
    try {
      await startMiraConversationRecognition({
        signal: controller.signal, onError: fail,
        onPartial: text => { if (!controller.signal.aborted) setPartial(text); },
        onResult: ({ text }) => {
          if (controller.signal.aborted) return;
          setGoal(last => [last.trim(), text.trim()].filter(Boolean).join(' ').slice(0, 3000));
          controller.abort(); setFeedback('Review your task and select Run task.');
        },
      });
    } catch (error) { fail(error); }
  }

  async function start(event) {
    event.preventDefault();
    if (!goal.trim() || dictation.current || target?.unavailable || usedTicket || running.current || !supported) return;
    const controller = new AbortController();
    running.current = controller;
    setWorking(true);
    if (target?.ticket) setUsedTicket(true);
    setFeedback('Checking desktop access…');
    try {
      const result = await runComputerTask({
        goal: goal.trim(), signal: controller.signal, targetTicket: target?.ticket,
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
      if (target?.ticket && document.hidden && !controller.signal.aborted) {
        void bridge.notify?.({ title: 'MIRA system control', body: 'Open MIRA to see the result.' }).catch(() => {});
      }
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
      {windowsCommands && <p className="system-note">{target?.ticket
        ? 'Selected window: ' + target.app + '. MIRA returns to this window when you run the task.'
        : target?.unavailable ? 'This window is unavailable for computer control. Switch to another app and press Ctrl+Alt+Space.'
        : target?.stopped ? 'The previous computer task was stopped.'
        : shortcutReady ? 'In the app you want to control, press Ctrl+Alt+Space to bring its window into this task.'
        : 'The global shortcut is unavailable. You can still request a task here.'}</p>}
      <form onSubmit={start}>
        <label htmlFor="computer-goal">What should MIRA do on this computer?</label>
        <textarea id="computer-goal" value={goal} maxLength={3000} disabled={working || !supported}
          onChange={e => setGoal(e.target.value)} placeholder="Open Calculator" rows={2}/>
        <div className="system-actions">
          {working ? <button type="button" onClick={() => running.current?.abort()}>Stop task</button>
            : <button className="system-primary" disabled={!supported || !goal.trim() || listening || usedTicket || target?.unavailable}>Run task</button>}
          {windowsCommands && <button type="button" disabled={working || usedTicket} onClick={() => {
            if (listening) setFeedback('');
            void dictate();
          }}><Mic size={16}/>{listening ? 'Stop dictation' : 'Dictate task'}</button>}
          {!windowsCommands && bridge.openVoiceConversation && <button type="button" disabled={working} onClick={() => { onClose(); void bridge.openVoiceConversation(); }}><Mic size={16}/> Talk to MIRA</button>}
        </div>
      </form>
      <p className="system-note">{supported ? 'For visual tasks, MIRA sends a screen capture to its vision provider. To stop control from any app, press ' + shortcut + '.' : 'Computer input is unavailable in this desktop runtime.'}</p>
      {(partial || feedback) && <p role="status" className="system-feedback">{partial || feedback}</p>}
      {usedTicket && !working && <p className="system-note">For another task in this window, switch to it and press Ctrl+Alt+Space again.</p>}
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
