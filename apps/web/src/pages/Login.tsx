import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, session } from '../lib/api';
import { Logo } from '../ui/Logo';
import { Icon } from '../ui/Icon';
import { VIDEO_LENGTH } from '../ui/IntroVideo';

type Mode = 'guest' | 'login' | 'register';

export function LoginPage() {
  const [mode, setMode] = useState<Mode>('guest');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const [params] = useSearchParams();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const path = mode === 'guest' ? '/auth/guest' : mode === 'login' ? '/auth/login' : '/auth/register';
      const body = mode === 'guest' ? { name } : mode === 'login' ? { email, password } : { email, password, name: name || undefined };
      const res = await api<{ token: string; user: any }>('POST', path, body);
      session.save(res.token, res.user);
      navigate(params.get('next') ?? '/', { replace: true });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="auth-art" aria-hidden>
        <div className="note n1">ship the retro board</div>
        <div className="note n2">who owns onboarding?</div>
        <div className="note n3">cache the feed</div>
        <div className="note n4">fewer meetings 🙏</div>
      </div>
      <form className="auth-card" onSubmit={submit}>
        <Logo />
        <h1>Think out loud, together.</h1>
        <p className="muted">A shared canvas for retros, brainstorms and system design, with an AI facilitator that tidies up after you.</p>

        <Link to="/watch" className="watch-link">
          <img src="/video/poster.jpg" alt="" />
          <span className="watch-play"><Icon name="play" size={14} /></span>
          <span><strong>See what it does</strong><span className="muted small">Every feature in {VIDEO_LENGTH}</span></span>
        </Link>

        <div className="segmented">
          {(['guest', 'login', 'register'] as Mode[]).map((m) => (
            <button type="button" key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
              {m === 'guest' ? 'Quick start' : m === 'login' ? 'Sign in' : 'Create account'}
            </button>
          ))}
        </div>

        {mode !== 'login' && (
          <label>
            Your name <span className="muted">(shown on your cursor)</span>
            <input value={name} onChange={(e) => setName(e.target.value)} required={mode === 'guest'} maxLength={40} placeholder="Asha" autoFocus />
          </label>
        )}
        {mode !== 'guest' && (
          <>
            <label>
              Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
            </label>
            <label>
              Password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
            </label>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <button className="primary big" disabled={busy}>
          {busy ? 'One sec…' : mode === 'guest' ? 'Start a board' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
        {mode === 'guest' && <p className="muted small">No sign-up needed. Your boards stay available in this browser. To open them on other devices, create an account instead.</p>}
      </form>
    </div>
  );
}
