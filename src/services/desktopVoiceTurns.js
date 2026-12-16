import { assessVoiceTranscript, detectVoiceLanguage } from './voiceConversation.js';
import { isMiraPlaybackEcho } from './voiceEcho.js';

export function createDesktopVoiceTurns({ signal, onTranscript, onPartial, onInterrupt, onThinking, onListening, onError, now = Date.now }) {
  let turn = null, lastText = '', lastCommit = 0, spoken = '', speaking = false, echoUntil = 0;
  const echo = text => text.trim().split(/\s+/).length >= 3 && (speaking || now() < echoUntil) && isMiraPlaybackEcho(text, spoken);
  function cancel() {
    if (!turn) return;
    turn.abort();
    turn = null;
    onInterrupt();
  }
  signal.addEventListener('abort', cancel, { once: true });
  return {
    setSpeaking(text) {
      if (text) { spoken = `${spoken} ${text}`.slice(-3000); speaking = true; }
      else { speaking = false; echoUntil = now() + 1800; }
    },
    partial(text) { if (!signal.aborted && text && !echo(text)) onPartial(text); },
    async commit(result) {
      const { text, usable } = assessVoiceTranscript(result?.text);
      if (signal.aborted || !usable || text.length > 3000 || echo(text)) return;
      if (lastText === text && (turn || now() - lastCommit < 1500)) return;
      const interruptExisting = Boolean(turn);
      cancel();
      const current = new AbortController();
      turn = current; lastText = text; lastCommit = now();
      onThinking();
      try {
        await onTranscript(text, { language: detectVoiceLanguage(text), signal: AbortSignal.any([signal, current.signal]), interruptExisting });
        if (!signal.aborted && turn === current) onListening();
      } catch (error) { if (!signal.aborted && !current.signal.aborted) onError(error); }
      finally { if (turn === current) turn = null; }
    },
    get busy() { return Boolean(turn); },
  };
}
