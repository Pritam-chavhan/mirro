import { createRoot } from 'react-dom/client';
import type { ReactElement } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import '@fontsource-variable/inter';
import '@fontsource-variable/bricolage-grotesque';
import './styles.css';
import { session } from './lib/api';
import { LoginPage } from './pages/Login';
import { DashboardPage } from './pages/Dashboard';
import { BoardPage } from './pages/Board';
import { InvitePage, JoinPage } from './pages/Join';
import { WatchPage } from './pages/Watch';

function RequireAuth({ children }: { children: ReactElement }) {
  const location = useLocation();
  if (!session.token) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  return children;
}

/**
 * `?token=<jwt>` in any URL signs that user in. The eval hooks hand out tokens, not
 * passwords, so this is how an automated test opens a board in a real browser as
 * the owner, editor, commenter or viewer: <app>/b/<board_id>?token=<editor_token>.
 * The token is removed from the address bar straight away.
 */
async function adoptTokenFromUrl() {
  const url = new URL(location.href);
  const token = url.searchParams.get('token') ?? new URLSearchParams(url.hash.slice(1)).get('token');
  if (!token) return;
  url.searchParams.delete('token');
  url.hash = '';
  history.replaceState(null, '', url.pathname + url.search);
  try {
    const res = await fetch(`${import.meta.env.VITE_API_URL ?? ''}/api/auth/me`, { headers: { authorization: `Bearer ${token}` } });
    if (res.ok) {
      session.save(token, (await res.json()).user);
      sessionStorage.setItem('mirro.viaToken', '1'); // a script or a demo link: offer the tour, don't start it
    }
  } catch {
    // network trouble: fall through to the normal sign-in screen
  }
}

// Keeps the app itself (not board data) available offline, so a board can be reopened
// with no connection at all. See public/sw.js.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        // files loaded before the worker existed (the very first visit) aren't cached yet
        const loaded = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => u.startsWith(`${location.origin}/assets/`));
        reg.active?.postMessage({ type: 'cache', urls: ['/', ...loaded] });
      })
      .catch(() => {});
  });
}

await adoptTokenFromUrl();

createRoot(document.getElementById('root')!).render(
  // No StrictMode: its double-mounted effects would open and close every board socket twice in dev.
  <BrowserRouter>
    <Routes>
      <Route path="/watch" element={<WatchPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/" element={<RequireAuth><DashboardPage /></RequireAuth>} />
      <Route path="/b/:boardId" element={<RequireAuth><BoardPage /></RequireAuth>} />
      <Route path="/boards/:boardId" element={<RequireAuth><BoardPage /></RequireAuth>} />
      <Route path="/board/:boardId" element={<RequireAuth><BoardPage /></RequireAuth>} />
      <Route path="/join/:token" element={<RequireAuth><JoinPage /></RequireAuth>} />
      <Route path="/invite/:token" element={<RequireAuth><InvitePage /></RequireAuth>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </BrowserRouter>,
);
