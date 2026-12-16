import { lazy, Suspense, useEffect, useRef } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import AuthPage from './components/Auth/AuthPage';
import MainLayout from './components/Layout/MainLayout';
import DesktopCompanion from './components/Desktop/DesktopCompanion';
import { ScheduledPromptsProvider } from './contexts/ScheduledPromptsContext';
const VoicePage = lazy(() => import('./components/Voice/VoicePage'));

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen" style={{ background: 'var(--bg-primary)' }}>
        <div className="flex flex-col items-center gap-4">
          <div className="w-10 h-10 border-4 rounded-full animate-spin" style={{ borderColor: 'var(--hud-cyan-dim)', borderTopColor: 'transparent' }} />
          <span className="text-xs tracking-[0.3em] uppercase" style={{ color: 'var(--hud-cyan-soft)' }}>Initializing MIRA…</span>
        </div>
      </div>
    );
  }

  if (user) return children;
  const next = `${location.pathname}${location.search}${location.hash}`;
  return <Navigate to={`/auth?next=${encodeURIComponent(next)}`} replace />;
}

export default function App() {
  const { user } = useAuth();
  const companion = typeof window !== 'undefined'
    && Boolean(window.miraDesktop)
    && new URLSearchParams(window.location.search).get('desktopCompanion') === '1';

  const lastOwner = useRef(null);
  useEffect(() => {
    if (!companion && lastOwner.current && lastOwner.current !== user?.uid && window.miraDesktop?.capabilities?.includes('computer.control')) {
      void window.miraDesktop.invokeTool({ name: 'computer.control', arguments: { operation: 'cancel' } }).catch(() => {});
    }
    lastOwner.current = user?.uid || null;
  }, [companion, user?.uid]);

  if (companion) return <DesktopCompanion />;

  return (
    <ScheduledPromptsProvider key={user?.uid || 'guest'} uid={user?.uid}>
    <Routes>
      <Route path="/auth" element={<AuthPage />} />
      <Route path="/voice" element={<ProtectedRoute><Suspense fallback={<div role="status">Loading MIRA voice…</div>}><VoicePage /></Suspense></ProtectedRoute>} />
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <MainLayout />
          </ProtectedRoute>
        }
      />
    </Routes>
    </ScheduledPromptsProvider>
  );
}
