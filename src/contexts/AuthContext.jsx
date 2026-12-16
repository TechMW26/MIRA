import { createContext, useContext, useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { ref, set } from 'firebase/database';
import { auth, db, firebaseAuthConfigured } from '../config/firebase';
import { isPermanentSessionError, restoreStoredSession } from '../services/authSessionPolicy';
import {
  REMEMBERED_USER_KEY,
  SERVER_SESSION_KEY,
  SERVER_USER_KEY,
  SERVER_VALIDATED_KEY,
  clearRememberedSession,
  readRememberedUser,
  rememberAuthUser,
  saveServerSession,
} from '../services/authSessionStore';
import { serverAuth } from '../services/authTransport';
import { clearWorkplaceMemory } from '../services/workplacePrivacy.js';

const AuthContext = createContext(null);
const SESSION_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => readRememberedUser());
  const [loading, setLoading] = useState(() => !readRememberedUser());
  const [authLoading, setAuthLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (firebaseAuthConfigured && auth) {
      return onAuthStateChanged(auth, (account) => {
        const current = account
          ? rememberAuthUser(account)
          : readRememberedUser();
        setUser(current);
        setLoading(false);
      });
    }
    let active = true;
    let refreshPromise = null;
    let refreshFailures = 0;
    let nextRefreshAllowedAt = 0;
    const cachedUser = readRememberedUser();
    const initialToken = localStorage.getItem(SERVER_SESSION_KEY) || '';
    if (cachedUser) {
      setUser(cachedUser);
      setLoading(false);
    } else if (!initialToken) {
      setLoading(false);
    }

    const refreshSession = async ({ force = false } = {}) => {
      if (!force && Date.now() < nextRefreshAllowedAt) return null;
      const token = localStorage.getItem(SERVER_SESSION_KEY) || '';
      if (!token) {
        if (active) {
          setUser(readRememberedUser());
          setLoading(false);
        }
        return null;
      }
      const lastValidatedAt = Number(localStorage.getItem(SERVER_VALIDATED_KEY) || 0);
      if (!force && readRememberedUser() && Date.now() - lastValidatedAt < 60_000) return null;
      if (refreshPromise) return refreshPromise;
      refreshPromise = restoreStoredSession(token)
        .then(() => {
          refreshFailures = 0;
          nextRefreshAllowedAt = 0;
          const restoredUser = readRememberedUser();
          if (active) setUser(restoredUser);
          return restoredUser;
        })
        .catch((sessionError) => {
          if (isPermanentSessionError(sessionError)) {
            if (active) setUser(readRememberedUser());
          } else {
            refreshFailures += 1;
            nextRefreshAllowedAt = Date.now() + Math.min(
              5 * 60_000,
              15_000 * (2 ** Math.min(4, refreshFailures - 1)),
            );
            // A temporary API, network, or Firebase outage must never turn into
            // a local logout. Keep the last verified identity and retry later.
            const retainedUser = readRememberedUser();
            if (active && retainedUser) setUser(retainedUser);
          }
          return null;
        })
        .finally(() => {
          refreshPromise = null;
          if (active) setLoading(false);
        });
      return refreshPromise;
    };

    refreshSession({ force: true });
    const refreshOnResume = () => refreshSession();
    const refreshOnVisibility = () => {
      if (document.visibilityState === 'visible') refreshSession();
    };
    const syncAcrossTabs = (event) => {
      if ((event.key === REMEMBERED_USER_KEY || event.key === SERVER_USER_KEY) && event.newValue) {
        const syncedUser = readRememberedUser();
        if (active && syncedUser) setUser(syncedUser);
        return;
      }
      if (event.key === REMEMBERED_USER_KEY && !event.newValue) {
        if (active) setUser(null);
      }
    };
    const interval = window.setInterval(() => refreshSession(), SESSION_REFRESH_INTERVAL_MS);
    window.addEventListener('focus', refreshOnResume);
    window.addEventListener('online', refreshOnResume);
    window.addEventListener('storage', syncAcrossTabs);
    document.addEventListener('visibilitychange', refreshOnVisibility);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshOnResume);
      window.removeEventListener('online', refreshOnResume);
      window.removeEventListener('storage', syncAcrossTabs);
      document.removeEventListener('visibilitychange', refreshOnVisibility);
    };
  }, []);

  function friendlyError(authError) {
    const code = authError?.code || '';
    if (/invalid-credential|user-not-found|wrong-password/.test(code)) return 'Invalid email or password.';
    if (code.includes('email-already-in-use')) return 'An account with this email already exists.';
    if (code.includes('weak-password')) return 'Password must be at least 8 characters.';
    if (code.includes('operation-not-allowed')) return 'Email/password sign-in is not enabled for this Firebase project.';
    return authError?.message || 'Something went wrong. Please try again.';
  }

  async function login(email, password) {
    setError(null);
    setAuthLoading(true);
    try {
      if (firebaseAuthConfigured && auth) {
        const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
        const current = rememberAuthUser(credential.user);
        setUser(current);
        return current;
      }
      const result = await serverAuth('login', { email: email.trim(), password });
      const current = saveServerSession(result);
      setUser(current);
      return current;
    } catch (authError) {
      setError(friendlyError(authError));
      return null;
    } finally {
      setAuthLoading(false);
    }
  }

  async function register(email, password, displayName) {
    setError(null);
    setAuthLoading(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      if (password.length < 8) throw new Error('Password must be at least 8 characters.');
      if (firebaseAuthConfigured && auth) {
        const credential = await createUserWithEmailAndPassword(auth, normalizedEmail, password);
        await updateProfile(credential.user, { displayName: String(displayName || '').trim() });
        const current = rememberAuthUser(credential.user);
        await set(ref(db, `users/${current.uid}`), { ...current, createdAt: Date.now() });
        setUser(current);
        return current;
      }
      const result = await serverAuth('register', { email: normalizedEmail, password, displayName });
      const current = saveServerSession(result);
      setUser(current);
      return current;
    } catch (authError) {
      setError(friendlyError(authError));
      return null;
    } finally {
      setAuthLoading(false);
    }
  }

  async function logout() {
    clearWorkplaceMemory();
    if (firebaseAuthConfigured && auth) await signOut(auth);
    clearRememberedSession();
    localStorage.removeItem('mira_legacy_session');
    localStorage.removeItem('mira_token');
    localStorage.removeItem('mira_user');
    setUser(null);
  }

  const value = {
    user,
    loading,
    authLoading,
    error,
    login,
    register,
    logout,
    secureAuth: true,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
