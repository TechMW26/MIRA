import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useChatContext } from '../../contexts/ChatContext';
import useChat from '../../hooks/useChat';
import useUserProfile from '../../hooks/useUserProfile';
import useVoiceConversation from '../../hooks/useVoiceConversation';
import { desktopWake } from '../../services/desktopWakeController';
import {
  enqueueConversationPrompt,
  removeConversationPrompt,
  subscribeConversationQueue,
  subscribeConversationRun,
  updateConversationPrompt,
  updateUserProfile,
} from '../../services/database';
import {
  createQueuedPrompt,
  enqueuePrompt,
  MAX_PROMPT_QUEUE,
  removeQueuedPrompt,
  takeNextQueuedPrompt,
  updateQueuedPrompt,
} from '../../utils/promptQueue';
import MessageBubble from './MessageBubble';
import { ReplyLearningProvider } from './ReplyLearning';
import { isWorkplaceChat } from '../../services/workplacePrivacy.js';
import { buildChatDisplayMessages } from '../../services/chatDisplayMessages.js';
import { readBrowserChatRoute, sameChatRoute } from '../../services/chatRoutes.js';
import WelcomeScreen from './WelcomeScreen';
import MiraBloub from './MiraBloub';
import ChatInput from './ChatInput';
import { ToolTooltipLayer } from './ToolButton';
import CanvasPanel from './CanvasPanel';
import TaskRunner from './TaskRunner';
import ToolsPanel from './ToolsPanel';
import PromptLibrary from './PromptLibrary';
import ShareModal from './ShareModal';
import VoiceModeOverlay from './VoiceModeOverlay';
import {
  NEW_VOICE_CONVERSATION,
  resolveVoiceConversationBinding,
  resolveVoiceTurnAnswer,
  sanitizeVoiceOutput,
  detectVoiceLanguage,
} from '../../services/voiceConversation';
import { MIRA_VOICE_IDS, stripMiraAudioTags } from '../../config/miraPersonality.js';
import {
  expressionForDeliveryCue,
  resolveMiraActivity,
  resolveMiraExpression,
  shouldShowMiraWelcome,
} from '../../services/miraIdentity';

const AUTOMATIC_DETAIL_MEDIA = '(min-width: 1100px) and (hover: hover) and (pointer: fine)';
const FONT_SIZE_MAP = { small: '13px', medium: '14px', large: '16px' };
function getStoredFontSize() {
  try { return FONT_SIZE_MAP[JSON.parse(localStorage.getItem('mira_preferences') || '{}').fontSize] || '14px'; }
  catch { return '14px'; }
}

function RightPanel({ id, defaultWidth, minWidth = 280, maxWidth = 900, workspaceMode = false, onClose, children }) {
  const storageKey = `mira_panel_w_${id}`;
  const [width, setWidth] = useState(() => {
    const stored = Number(localStorage.getItem(storageKey));
    return stored && stored >= minWidth && stored <= maxWidth ? stored : defaultWidth;
  });
  const [resizing, setResizing] = useState(false);
  useEffect(() => {
    localStorage.setItem(storageKey, String(width));
  }, [storageKey, width]);

  useEffect(() => {
    if (!onClose) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('.mira-activity-panel, .mira-sidebar.open')) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  function onHandleMouseDown(e) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    setResizing(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev) => {
      const dx = startX - ev.clientX;
      const next = Math.max(minWidth, Math.min(maxWidth, startW + dx));
      setWidth(next);
    };
    const onUp = () => {
      setResizing(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  if (workspaceMode) {
    return (
      <div
        id="mira-chat-detail" role="complementary" aria-label={id}
        className="absolute z-[60] flex animate-fade-in desktop-right-panel desktop-right-panel-pip"
        style={{ width: `min(calc(100% - 28px), ${width + 14}px)` }}
      >
        <div
          onMouseDown={onHandleMouseDown}
          className="desktop-right-panel-resizer rounded-full cursor-col-resize flex-shrink-0 transition-all"
          style={{
            background: resizing ? 'var(--accent)' : 'var(--border)',
            opacity: resizing ? 1 : 0.5,
          }}
          title="Drag to resize"
        />
        <div className="flex-1 min-w-0 h-full overflow-hidden glass-strong desktop-right-panel-surface">
          {children}
        </div>
      </div>
    );
  }

  return (
    <aside id="mira-chat-detail" aria-label={id} className="mira-chat-detail"
      style={{ '--panel-width': `${width + 14}px` }}>
      <div
        onMouseDown={onHandleMouseDown}
        className="mira-detail-resizer w-1 mr-2 my-2 rounded-full cursor-col-resize flex-shrink-0 transition-all"
        style={{
          background: resizing ? 'var(--accent)' : 'var(--border)',
          opacity: resizing ? 1 : 0.5,
        }}
        title="Drag to resize"
      />
      <div className="mira-detail-content flex-1 min-w-0 min-h-0 overflow-hidden" style={{ borderLeft: '1px solid var(--hud-cyan-dim)' }}>
        {children}
      </div>
    </aside>
  );
}

export default function ChatWindow({ onMiraExpressionChange, compact = false }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const renewSession = useCallback(() => {
    navigate('/auth?reauth=1&next=' + encodeURIComponent(pathname + search));
  }, [navigate, pathname, search]);
  const {
    currentConversationId,
    isGenerating,
    isStartingChat,
    isSearching,
    activeProjectId,
    showWorkspace,
  } = useChatContext();
  const {
    messages,
    streamingContent,
    thinkingContent,
    taskWorkflow,
    clearTaskWorkflow,
    sendMessage,
    stopGenerating,
    retryMessage,
    editMessage,
    loadReferenceMedia,
  } = useChat();
  const userProfile = useUserProfile();
  const voiceLanguageRef = useRef(userProfile.preferences?.voiceLanguage || 'en');
  useEffect(() => { if (['en', 'hi'].includes(userProfile.preferences?.voiceLanguage)) voiceLanguageRef.current = userProfile.preferences.voiceLanguage; }, [userProfile.preferences?.voiceLanguage]);

  const [webSearch, setWebSearch] = useState(false);
  const [selection, setPanel] = useState(null);
  const [autoShowDetails, setAutoShowDetails] = useState(() => window.matchMedia(AUTOMATIC_DETAIL_MEDIA).matches);
  const panel = selection === 'automatic-tasks' ? (autoShowDetails && !showWorkspace && !compact ? 'tasks' : null) : selection;
  const panelTriggerRef = useRef(null);
  const layoutRef = useRef(null);
  const [workspacePip, setWorkspacePip] = useState(false);
  useEffect(() => {
    const layout = layoutRef.current;
    if (!showWorkspace || !autoShowDetails || !layout) {
      setWorkspacePip(false);
      return;
    }
    const measure = () => setWorkspacePip(layout.clientWidth >= 680 && layout.clientHeight >= 520);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    return () => observer.disconnect();
  }, [showWorkspace, autoShowDetails]);
  useEffect(() => {
    const media = window.matchMedia(AUTOMATIC_DETAIL_MEDIA);
    const sync = () => {
      setAutoShowDetails(media.matches);
      if (!media.matches) setPanel(current => current === 'automatic-tasks' ? null : current);
    };
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  useEffect(() => {
    if (selection && selection !== 'automatic-tasks') {
      document.getElementById('mira-chat-detail')?.querySelector('button[aria-label^="Close"]')?.focus({ preventScroll: true });
    }
  }, [selection]);
  const [showShare, setShowShare] = useState(false);
  const [chatFontSize, setChatFontSize] = useState(getStoredFontSize);
  const [promptQueue, setPromptQueue] = useState([]);
  const [sharedPromptQueue, setSharedPromptQueue] = useState([]);
  const [activeConversationRun, setActiveConversationRun] = useState(null);
  const [voiceScreenOpen, setVoiceScreenOpen] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceResponse, setVoiceResponse] = useState('');
  const [voiceDelivery, setVoiceDelivery] = useState('');
  const scrollAreaRef = useRef(null);
  const messageStackRef = useRef(null);
  const autoScrollRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const queueDrainRef = useRef(false);
  const previousConversationRef = useRef(currentConversationId);
  const autoOpenedWorkflowRef = useRef(null);
  const voiceRef = useRef(null);
  const voiceConversationRef = useRef('');

  const displayMessages = useMemo(() => {
    return buildChatDisplayMessages({
      messages,
      isGenerating,
      streamingContent,
      thinkingContent,
    });
  }, [messages, streamingContent, thinkingContent, isGenerating]);
  const learningConversationId = !activeProjectId && !showWorkspace && !isWorkplaceChat(currentConversationId)
    && !messages.some(message => message.privateTalio || message.talioSealed || message.workspaceHistory)
    ? currentConversationId : null;
  const latestUserMessage = useMemo(
    () => [...displayMessages].reverse().find((message) => message.role === 'user') || null,
    [displayMessages],
  );

  const handleScroll = useCallback(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) autoScrollRef.current = true;
    else if (el.scrollTop < lastScrollTopRef.current) autoScrollRef.current = false;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  useLayoutEffect(() => {
    const scroller = scrollAreaRef.current;
    const stack = messageStackRef.current;
    if (!scroller || !stack) return;
    autoScrollRef.current = true;
    function followLatest() {
      if (!autoScrollRef.current) return;
      scroller.scrollTop = scroller.scrollHeight;
      lastScrollTopRef.current = scroller.scrollTop;
    }
    followLatest();
    // Media, workflow progress, font changes and the software keyboard can
    // change the visible transcript without changing a message's text.
    const observer = new ResizeObserver(followLatest);
    observer.observe(scroller);
    observer.observe(stack);
    return () => observer.disconnect();
  }, [currentConversationId]);

  const handleComposerHeightChange = useCallback((height) => {
    if (!compact) document.documentElement.style.setProperty('--mira-composer-height', `${height}px`);
  }, [compact]);

  useEffect(() => () => {
    if (!compact) document.documentElement.style.removeProperty('--mira-composer-height');
  }, [compact]);

  useEffect(() => {
    const handler = () => setChatFontSize(getStoredFontSize());
    window.addEventListener('mira-preferences-changed', handler);
    return () => window.removeEventListener('mira-preferences-changed', handler);
  }, []);

  const sendToChat = useCallback((content, attachments, ws, options = {}) => {
    autoScrollRef.current = true;
    return sendMessage(content, attachments, ws, options);
  }, [sendMessage]);

  const handleVoiceTranscript = useCallback(async (text, { language, signal, interruptExisting = false } = {}) => {
    language = detectVoiceLanguage(text, language || voiceLanguageRef.current);
    if (language !== voiceLanguageRef.current) {
      voiceLanguageRef.current = language;
      if (userProfile.uid) updateUserProfile(userProfile.uid, { 'preferences/voiceLanguage': language }).catch(() => {});
    }
    setVoiceTranscript(text);
    setVoiceResponse('');
    setVoiceDelivery('');
    voiceRef.current?.beginSpeech(language);
    let streamedAnswer = '';
    let shouldClose = false;
    const result = await sendToChat(text, [], false, {
      voice: true,
      interruptExisting,
      onResponseChunk: (answer, { final = false } = {}) => {
        if (signal?.aborted) return;
        shouldClose ||= String(answer).includes('[MIRA_END_CONVERSATION]');
        const delivery = expressionForDeliveryCue(answer);
        if (delivery) setVoiceDelivery(delivery);
        const visibleAnswer = sanitizeVoiceOutput(answer);
        if (!visibleAnswer) return;
        streamedAnswer = visibleAnswer;
        setVoiceResponse(stripMiraAudioTags(visibleAnswer));
        voiceRef.current?.queueSpeech(visibleAnswer, language, final);
      },
    });
    signal?.throwIfAborted();
    const visibleAnswer = resolveVoiceTurnAnswer(result?.answer, streamedAnswer);
    shouldClose ||= String(result?.answer || '').includes('[MIRA_END_CONVERSATION]');
    if (!visibleAnswer) {
      throw new Error('Mira returned an empty voice response.');
    }
    setVoiceResponse(stripMiraAudioTags(visibleAnswer));
    if (voiceRef.current?.active) {
      await voiceRef.current.finishSpeech(visibleAnswer, language);
    }
    if (shouldClose) {
      voiceRef.current?.shutdown();
      voiceConversationRef.current = '';
      setVoiceScreenOpen(false);
    }
  }, [sendToChat, userProfile.uid]);

  const voice = useVoiceConversation({
    onTranscript: handleVoiceTranscript,
    onPartial: setVoiceTranscript,
    onInterrupt: stopGenerating,
    voiceId: MIRA_VOICE_IDS.includes(userProfile.preferences?.voiceId) ? userProfile.preferences.voiceId : undefined,
  });
  voiceRef.current = voice;

  const startVoiceMode = useCallback(() => {
    if (voiceConversationRef.current || desktopLocked.current) return;
    desktopWake.suspend(true);
    setVoiceTranscript('');
    setVoiceResponse('');
    setVoiceScreenOpen(true);
    voiceConversationRef.current = currentConversationId || NEW_VOICE_CONVERSATION;
    voiceRef.current?.start();
  }, [currentConversationId]);

  const closeVoiceMode = useCallback(() => {
    voiceRef.current?.shutdown();
    voiceConversationRef.current = '';
    setVoiceScreenOpen(false);
  }, []);

  const retryVoiceMode = useCallback(() => {
    if (desktopLocked.current) return;
    voiceRef.current?.shutdown();
    setVoiceTranscript('');
    setVoiceResponse('');
    voiceRef.current?.start();
  }, []);

  useEffect(() => {
    if (!voiceScreenOpen) return;
    const resolution = resolveVoiceConversationBinding(
      voiceConversationRef.current,
      currentConversationId,
    );
    if (resolution.action === 'bind') {
      voiceConversationRef.current = resolution.conversationId;
      return;
    }
    if (resolution.action !== 'close') return;
    voiceRef.current?.shutdown();
    voiceConversationRef.current = '';
    setVoiceScreenOpen(false);
    // A voice turn belongs to the conversation where it was started.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentConversationId, voiceScreenOpen]);

  useEffect(() => {
    if (!activeProjectId || !currentConversationId) {
      setSharedPromptQueue([]);
      setActiveConversationRun(null);
      return undefined;
    }
    const unsubscribeQueue = subscribeConversationQueue(currentConversationId, setSharedPromptQueue);
    const unsubscribeRun = subscribeConversationRun(currentConversationId, setActiveConversationRun);
    return () => {
      unsubscribeQueue();
      unsubscribeRun();
    };
  }, [activeProjectId, currentConversationId]);

  const usingSharedQueue = Boolean(activeProjectId && currentConversationId);
  const visiblePromptQueue = usingSharedQueue ? sharedPromptQueue : promptQueue;
  const remoteRun = activeConversationRun?.author?.uid !== userProfile.uid ? activeConversationRun : null;

  const desktopLocked = useRef(Boolean(window.miraDesktop?.onDesktopLockChange));
  const voiceBusy = Boolean(voiceScreenOpen || isGenerating || isStartingChat || remoteRun);
  const voiceBusyRef = useRef(voiceBusy);
  voiceBusyRef.current = voiceBusy;
  const openVoiceRef = useRef(startVoiceMode);
  openVoiceRef.current = startVoiceMode;

  useEffect(() => {
    const desktop = window.miraDesktop;
    if (compact || !userProfile.uid || !desktop?.onDesktopLockChange || !desktop?.onOpenVoiceConversation) return;
    desktopLocked.current = true;
    const detach = desktopWake.attach(userProfile.uid, () => {
      void desktop.openVoiceConversation().catch(() => desktopWake.suspend(desktopLocked.current || voiceBusyRef.current));
    }, true);
    const lock = desktop.onDesktopLockChange(locked => {
      desktopLocked.current = locked;
      if (locked) closeVoiceMode();
      desktopWake.suspend(locked || voiceBusyRef.current);
    });
    const voiceRequest = desktop.onOpenVoiceConversation(() => {
      if (!desktopLocked.current && !voiceBusyRef.current) openVoiceRef.current();
    });
    const stopVoiceForPanel = desktop.onSystemControlShortcut?.(() => {
      if (voiceConversationRef.current) closeVoiceMode();
    });
    return () => { stopVoiceForPanel?.(); voiceRequest(); lock(); detach(); };
  }, [compact, userProfile.uid, closeVoiceMode]);

  useEffect(() => {
    if (!compact && window.miraDesktop?.onDesktopLockChange) desktopWake.suspend(desktopLocked.current || voiceBusy);
  }, [compact, voiceBusy]);

  const queuePrompt = useCallback((content, attachments, ws) => {
    if (!sameChatRoute(readBrowserChatRoute(), { managed: true, projectId: activeProjectId, conversationId: currentConversationId })) {
      return sendToChat(content, attachments, ws);
    }
    const queued = createQueuedPrompt({
      content,
      attachments,
      webSearch: ws,
      conversationId: currentConversationId,
    });
    if (activeProjectId && currentConversationId) {
      return enqueueConversationPrompt(currentConversationId, queued, userProfile);
    }
    setPromptQueue((current) => enqueuePrompt(current, queued));
    return undefined;
  }, [activeProjectId, currentConversationId, sendToChat, userProfile]);

  const steerPrompt = useCallback((content, attachments, ws) => (
    sendToChat(content, attachments, ws, { interruptExisting: true, steering: true })
  ), [sendToChat]);

  const removePromptFromQueue = useCallback((promptId) => {
    if (usingSharedQueue) return removeConversationPrompt(currentConversationId, promptId, userProfile.uid);
    setPromptQueue((current) => removeQueuedPrompt(current, promptId));
    return undefined;
  }, [currentConversationId, userProfile.uid, usingSharedQueue]);

  const editPromptInQueue = useCallback((promptId, content) => {
    if (usingSharedQueue) return updateConversationPrompt(currentConversationId, promptId, userProfile.uid, { content });
    setPromptQueue((current) => updateQueuedPrompt(current, promptId, { content }));
    return undefined;
  }, [currentConversationId, userProfile.uid, usingSharedQueue]);

  const sendQueuedPromptNow = useCallback((promptId) => {
    const queued = visiblePromptQueue.find((prompt) => prompt.id === promptId);
    if (!queued) return;
    if (queued.author?.uid && queued.author.uid !== userProfile.uid) return;
    if (usingSharedQueue && activeConversationRun) return;
    if (usingSharedQueue) {
      queueDrainRef.current = true;
      return Promise.resolve(sendToChat(queued.content, queued.attachments, queued.webSearch, {
        expectedConversationId: currentConversationId,
        queueOnBusy: false,
        author: queued.author || userProfile,
        taskRequested: queued.taskRequested === true,
      })).then((result) => {
        if (!result?.queued && !result?.cancelled && !result?.retryInput) return removeConversationPrompt(currentConversationId, promptId, userProfile.uid);
        return undefined;
      }).finally(() => {
        queueDrainRef.current = false;
      });
    }
    setPromptQueue((current) => removeQueuedPrompt(current, promptId));
    if (queued.conversationId && queued.conversationId !== currentConversationId) return;
    return sendToChat(queued.content, queued.attachments, queued.webSearch, {
      expectedConversationId: currentConversationId,
      interruptExisting: isGenerating,
      steering: isGenerating,
    });
  }, [activeConversationRun, currentConversationId, isGenerating, sendToChat, userProfile, usingSharedQueue, visiblePromptQueue]);

  useEffect(() => {
    if (usingSharedQueue) return;
    if (isGenerating || queueDrainRef.current || promptQueue.length === 0) return;
    const { next, remaining } = takeNextQueuedPrompt(promptQueue);
    if (!next) return;

    setPromptQueue(remaining);
    if (next.conversationId && next.conversationId !== currentConversationId) return;

    queueDrainRef.current = true;
    Promise.resolve(sendToChat(next.content, next.attachments, next.webSearch, { expectedConversationId: currentConversationId }))
      .finally(() => {
        queueDrainRef.current = false;
      });
  }, [currentConversationId, isGenerating, promptQueue, sendToChat, usingSharedQueue]);

  useEffect(() => {
    if (!usingSharedQueue || isGenerating || activeConversationRun || queueDrainRef.current) return;
    const next = sharedPromptQueue[0];
    if (!next) return;
    queueDrainRef.current = true;
    Promise.resolve(sendToChat(next.content, next.attachments || [], next.webSearch, {
      expectedConversationId: currentConversationId,
      queueOnBusy: false,
      author: next.author || userProfile,
      taskRequested: next.taskRequested === true,
    })).then((result) => {
      if (!result?.queued && !result?.cancelled && !result?.retryInput) return removeConversationPrompt(currentConversationId, next.id, next.author?.uid || userProfile.uid);
      return undefined;
    }).finally(() => {
      queueDrainRef.current = false;
    });
  }, [activeConversationRun, currentConversationId, isGenerating, sendToChat, sharedPromptQueue, userProfile, usingSharedQueue]);

  useEffect(() => {
    const previousConversationId = previousConversationRef.current;
    if (previousConversationId && previousConversationId !== currentConversationId) {
      setPromptQueue([]);
      setPanel(null);
      panelTriggerRef.current = null;
      queueDrainRef.current = false;
    }
    previousConversationRef.current = currentConversationId;
  }, [currentConversationId]);

  const requestCanvas = useCallback((prompt) => {
    if (!prompt?.trim()) return;
    sendToChat(prompt, [], false);
  }, [sendToChat]);

  const togglePanel = (name, trigger) => {
    panelTriggerRef.current = trigger;
    setPanel(panel === name ? null : name);
  };
  const closePanel = useCallback(() => {
    setPanel(null);
    panelTriggerRef.current?.focus({ preventScroll: true });
    panelTriggerRef.current = null;
  }, []);

  useEffect(() => {
    if (!taskWorkflow?.id || taskWorkflow.status !== 'running') return;
    if (autoOpenedWorkflowRef.current === taskWorkflow.id) return;
    autoOpenedWorkflowRef.current = taskWorkflow.id;
    if (autoShowDetails && !showWorkspace && !compact) setPanel(current => current || 'automatic-tasks');
  }, [taskWorkflow?.id, taskWorkflow?.status, autoShowDetails, showWorkspace, compact]);

  // A realtime subscription briefly clears the message array while a routed
  // conversation hydrates. Keep the identity in chat mode for that session so
  // the home-to-chat transition runs exactly once.
  const showingWelcome = shouldShowMiraWelcome(currentConversationId, messages);
  const miraExpression = voice.status === 'speaking' && voiceDelivery ? voiceDelivery : resolveMiraExpression({
    isWelcome: showingWelcome,
    isGenerating,
    isSearching,
    voiceStatus: voice.status,
    taskWorkflow,
    lastMessage: displayMessages[displayMessages.length - 1],
    latestUserMessage,
  });
  const miraActivity = resolveMiraActivity({
    isWelcome: showingWelcome,
    isGenerating,
    isSearching,
    voiceStatus: voice.status,
    taskWorkflow,
    thinkingContent,
    streamingContent,
  });

  useEffect(() => {
    onMiraExpressionChange?.(miraExpression);
  }, [miraExpression, onMiraExpressionChange]);

  return (
    <div ref={layoutRef} className={`mira-chat-layout flex-1 flex min-w-0 min-h-0 relative ${compact ? 'desktop-companion-chat' : ''}`}>
      <ToolTooltipLayer scopeRef={layoutRef} />
      {showShare && <ShareModal messages={messages} title={messages[0]?.content?.slice(0, 50)} onClose={() => setShowShare(false)} />}

      {voiceScreenOpen && (
        <VoiceModeOverlay
          status={voice.status}
          statusLabel={voice.statusLabel}
          transcript={voiceTranscript}
          response={voiceResponse}
          deliveryExpression={voiceDelivery}
          onClose={closeVoiceMode}
          onRetry={retryVoiceMode}
        />
      )}

      <div className="mira-chat-column flex flex-col flex-1 min-w-0 min-h-0 relative">
        <div className="mira-chat-history relative flex min-h-0 flex-1">
          {!showWorkspace && !compact && (
            <MiraBloub
              expression={miraExpression}
              activity={miraActivity}
              expanded={!showingWelcome}
              variant="ambient"
            />
          )}
          <div ref={scrollAreaRef} onScroll={handleScroll} className="z-10 min-h-0 flex-1 overflow-y-auto overflow-x-hidden hud-scroll-area" style={{ fontSize: chatFontSize }}>
            <div ref={messageStackRef}
              className={`mira-message-stack max-w-4xl mx-auto flex flex-col pb-4 ${compact ? 'desktop-companion-message-stack' : ''} ${showingWelcome ? 'justify-center pt-24' : 'justify-end pt-44'} min-h-full gap-6 px-4 w-full min-w-0`}
            >
              {showingWelcome && compact ? (
                <div className="desktop-companion-empty">
                  <strong>Mini chat</strong>
                  <span>Ask MIRA anything, or open the full app for your workspace.</span>
                </div>
              ) : showingWelcome && showWorkspace ? (
                <div className="desktop-workspace-chat-empty">
                  <strong>Workspace assistant</strong>
                  <span>Open a folder, then ask MIRA to inspect, edit, or test the project.</span>
                </div>
              ) : showingWelcome ? (
                <WelcomeScreen
                  onSend={(p, atts = []) => sendToChat(p, atts, webSearch)}
                />
              ) : (
                <ReplyLearningProvider key={JSON.stringify([userProfile.uid, learningConversationId])}
                  uid={userProfile.uid} conversationId={learningConversationId}>
                  {displayMessages.map((msg, i) => (
                    <MessageBubble
                      key={msg.id || i}
                      message={msg}
                      learningEnabled={Boolean(learningConversationId && userProfile.uid)}
                      precedingMessage={displayMessages[i - 1]}
                      isLast={i === displayMessages.length - 1}
                      onRetry={retryMessage}
                      onRenewSession={renewSession}
                      onEdit={editMessage}
                      onLoadReferenceMedia={loadReferenceMedia}
                      webSearch={webSearch}
                      isGenerating={isGenerating}
                      isSearching={isSearching}
                      taskWorkflow={isGenerating && i === displayMessages.length - 1 ? taskWorkflow : null}
                      userProfile={userProfile}
                    />
                  ))}
                </ReplyLearningProvider>
              )}
            </div>
          </div>
        </div>

        <ChatInput
          onSend={(text, attachments, options = {}) => sendToChat(text, attachments, webSearch, options)}
          onQueue={(text, attachments) => queuePrompt(text, attachments, webSearch)}
          onSteer={(text, attachments) => steerPrompt(text, attachments, webSearch)}
          onStop={stopGenerating}
          isGenerating={isGenerating}
          isStartingChat={isStartingChat}
          isConversationBusy={Boolean(remoteRun)}
          busyUser={remoteRun?.author}
          isSearching={isSearching}
          webSearch={webSearch}
          onToggleWebSearch={() => setWebSearch(v => !v)}
          activePanel={panel}
          onTogglePanel={togglePanel}
          onShare={() => setShowShare(true)}
          messages={messages}
          queuedPrompts={visiblePromptQueue}
          queueLimitReached={visiblePromptQueue.length >= MAX_PROMPT_QUEUE}
          currentUserId={userProfile.uid}
          onRemoveQueued={removePromptFromQueue}
          onEditQueued={editPromptInQueue}
          onSendQueuedNow={sendQueuedPromptNow}
          onHeightChange={handleComposerHeightChange}
          voiceActive={voice.active}
          voiceStatus={voice.status}
          voiceStatusLabel={voice.statusLabel}
          onToggleVoice={voiceScreenOpen ? closeVoiceMode : startVoiceMode}
        />
      </div>

      {panel === 'canvas' && (
        <RightPanel id="canvas" defaultWidth={480} minWidth={320} maxWidth={1000} workspaceMode={showWorkspace && workspacePip} onClose={closePanel}>
          <CanvasPanel messages={displayMessages} onClose={closePanel} onRequestCanvas={requestCanvas} />
        </RightPanel>
      )}
      {panel === 'tasks' && (
        <RightPanel id="tasks" defaultWidth={360} minWidth={280} maxWidth={720} workspaceMode={showWorkspace && workspacePip} onClose={closePanel}>
          <TaskRunner
            workflow={taskWorkflow}
            onStop={stopGenerating}
            onClearWorkflow={clearTaskWorkflow}
            busy={isGenerating || isStartingChat || Boolean(remoteRun)}
            onStart={(goal) => sendToChat(goal, [], webSearch, { taskRequested: true })}
            onClose={closePanel}
          />
        </RightPanel>
      )}
      {panel === 'tools' && (
        <RightPanel id="tools" defaultWidth={320} minWidth={260} maxWidth={620} workspaceMode={showWorkspace && workspacePip} onClose={closePanel}>
          <ToolsPanel
            onPublish={(toolName, result) => {
              setPanel(null);
              const prompt = `A ${toolName} tool completed with the result below. Present it clearly as the final answer, preserve exact values and errors, and add only directly useful explanation.\n\n${result}`;
              sendToChat(`${toolName} result:\n${result}`, [], false, {
                promptContent: prompt,
              });
            }}
            onClose={closePanel}
          />
        </RightPanel>
      )}
      {panel === 'prompts' && (
        <RightPanel id="prompts" defaultWidth={340} minWidth={280} maxWidth={680} workspaceMode={showWorkspace && workspacePip} onClose={closePanel}>
          <PromptLibrary onUsePrompt={(p) => { sendToChat(p, [], webSearch); setPanel(null); }} onClose={closePanel} />
        </RightPanel>
      )}
    </div>
  );
}
