import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useChatContext } from '../../contexts/ChatContext';
import Sidebar from '../Sidebar/Sidebar';
import ChatWindow from '../Chat/ChatWindow';
import HudOverlay from '../Chat/HudOverlay';
import MiraBloub from '../Chat/MiraBloub';
import SettingsModal from '../Profile/ProfilePage';
import DesktopWorkspace from '../Desktop/DesktopWorkspace';
import ProactiveCenter from '../Chat/ProactiveCenter';

const SystemControlPanel = lazy(() => import('../Desktop/SystemControlPanel'));

export default function MainLayout() {
  const {
    showSettings,
    setShowSettings,
    showWorkspace,
    setShowWorkspace,
  } = useChatContext();
  const { user } = useAuth();
  const [showControl, setShowControl] = useState(false);
  const [controlLaunch, setControlLaunch] = useState({ key: 0, target: null });
  const [shortcutReady, setShortcutReady] = useState(false);
  useEffect(() => {
    const bridge = window.miraDesktop;
    if (!user?.uid || !bridge?.onSystemControlShortcut) return;
    let mounted = true;
    const off = bridge.onSystemControlShortcut(target => {
      setControlLaunch(last => ({ key: last.key + 1, target }));
      setShowControl(true);
    });
    bridge.setSystemControlShortcut(true).then(ready => { if (mounted) setShortcutReady(ready); }).catch(() => {});
    return () => {
      mounted = false;
      off();
      void bridge.setSystemControlShortcut(false).catch(() => {});
    };
  }, [user?.uid]);
  useEffect(() => window.miraDesktop?.onOpenVoiceConversation?.(() => setShowControl(false)), []);
  const shellRef = useRef(null);
  const workspaceSplitRef = useRef(null);
  const [workspacePercent, setWorkspacePercent] = useState(() => Number(localStorage.getItem('mira_workspace_width_percent')) || 58);
  const [desktopMiraExpression, setDesktopMiraExpression] = useState('neutral');

  function startWorkspaceResize(event) {
    event.preventDefault();
    const bounds = workspaceSplitRef.current?.getBoundingClientRect();
    if (!bounds?.width) return;
    const onMove = (moveEvent) => {
      const next = Math.max(32, Math.min(76, ((moveEvent.clientX - bounds.left) / bounds.width) * 100));
      setWorkspacePercent(next);
      localStorage.setItem('mira_workspace_width_percent', String(next));
    };
    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function resizeWorkspaceWithKeyboard(event) {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const next = Math.max(32, Math.min(76, workspacePercent + (event.key === 'ArrowRight' ? 2 : -2)));
    setWorkspacePercent(next);
    localStorage.setItem('mira_workspace_width_percent', String(next));
  }

  useEffect(() => {
    const viewport = window.visualViewport;
    const shell = shellRef.current;
    if (!viewport || !shell) return;
    // Some mobile keyboards resize only the visible area. Preserve the normal
    // layout when the user pinches to zoom.
    const fitKeyboard = () => {
      if (Math.abs(viewport.scale - 1) > 0.01) return;
      if (viewport.height > 0 && viewport.height < window.innerHeight - 1) {
        shell.style.setProperty('--mira-visible-height', `${viewport.height}px`);
      } else {
        shell.style.removeProperty('--mira-visible-height');
      }
    };
    fitKeyboard();
    viewport.addEventListener('resize', fitKeyboard);
    window.addEventListener('resize', fitKeyboard);
    return () => {
      viewport.removeEventListener('resize', fitKeyboard);
      window.removeEventListener('resize', fitKeyboard);
    };
  }, []);

  useEffect(() => {
    document.body.classList.add('mira-hud', 'mira-hud-active');
    return () => {
      document.body.classList.remove('mira-hud', 'mira-hud-active');
    };
  }, []);

  return (
    <div ref={shellRef} className="app-shell relative flex overflow-hidden" style={{ background: 'var(--bg-primary)' }}>
      <Sidebar onSystemControl={() => {
        setControlLaunch(last => ({ key: last.key + 1, target: null }));
        setShowControl(true);
      }} />

      <div className="flex-1 flex flex-col min-w-0 relative z-10">
        <header className="mira-chat-toolbar">
          <HudOverlay />
          <ProactiveCenter />
        </header>

        <div ref={workspaceSplitRef} className={`flex-1 min-h-0 flex ${showWorkspace ? 'desktop-workspace-split' : 'flex-col'}`}>
          {showWorkspace && <DesktopWorkspace style={{ flex: `0 0 ${workspacePercent}%` }} onExitWorkspace={() => setShowWorkspace(false)} />}
          {showWorkspace && <div className="desktop-workspace-resizer" onMouseDown={startWorkspaceResize} onKeyDown={resizeWorkspaceWithKeyboard} role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resize workspace and chat" />}
          <div className={`min-h-0 min-w-0 flex flex-col ${showWorkspace ? 'desktop-chat-pane' : 'flex-1'}`} style={showWorkspace ? { flex: '1 1 0' } : undefined}>
            {showWorkspace && (
              <MiraBloub
                expression={desktopMiraExpression}
                expanded
                variant="desktop"
              />
            )}
            <ChatWindow onMiraExpressionChange={showWorkspace ? setDesktopMiraExpression : undefined} />
          </div>
        </div>
      </div>

      {showControl && window.miraDesktop && <Suspense fallback={null}><SystemControlPanel key={controlLaunch.key} target={controlLaunch.target} shortcutReady={shortcutReady} onClose={() => setShowControl(false)} /></Suspense>}
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </div>
  );
}
