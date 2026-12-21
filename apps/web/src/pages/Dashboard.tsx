import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, session } from '../lib/api';
import { Logo } from '../ui/Logo';
import { timeAgo } from '../lib/time';

interface Board { id: string; title: string; role: string; updated_at: string; workspace_name: string }
interface Workspace { id: string; name: string; role: string }

const TEMPLATES = [
  { id: 'blank', name: 'Blank', blurb: 'An empty canvas' },
  { id: 'retro', name: 'Retro', blurb: 'Went well, could be better, actions' },
  { id: 'journey', name: 'User journey', blurb: 'Five stages, doing, feeling, drop-off' },
  { id: 'design', name: 'System design', blurb: 'A frame to sketch architecture in' },
] as const;

export function DashboardPage() {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [creating, setCreating] = useState<string | null>(null);
  const navigate = useNavigate();
  const user = session.user;

  useEffect(() => {
    api<{ boards: Board[] }>('GET', '/boards').then((r) => setBoards(r.boards));
    api<{ workspaces: Workspace[] }>('GET', '/workspaces').then((r) => setWorkspaces(r.workspaces));
  }, []);

  async function create(template: string) {
    const ws = workspaces.find((w) => w.role === 'owner') ?? workspaces[0];
    if (!ws) return;
    setCreating(template);
    const name = TEMPLATES.find((t) => t.id === template)!.name;
    const res = await api<{ id: string }>('POST', '/boards', { workspaceId: ws.id, title: template === 'blank' ? 'Untitled board' : name, template });
    navigate(`/b/${res.id}`);
  }

  return (
    <div className="dash">
      <header className="dash-top">
        <Logo />
        <div className="row gap">
          <span className="muted">{user?.name}</span>
          <button className="ghost" onClick={() => { session.clear(); navigate('/login'); }}>Sign out</button>
        </div>
      </header>

      <section>
        <h2>Start something</h2>
        <div className="templates">
          {TEMPLATES.map((t) => (
            <button key={t.id} className={`template t-${t.id}`} onClick={() => create(t.id)} disabled={!!creating}>
              <span className="thumb" aria-hidden />
              <strong>{creating === t.id ? 'Creating…' : t.name}</strong>
              <span className="muted small">{t.blurb}</span>
            </button>
          ))}
        </div>
      </section>

      <section>
        <h2>Your boards</h2>
        {boards === null ? (
          <p className="muted">Loading…</p>
        ) : boards.length === 0 ? (
          <p className="muted">Nothing here yet. Pick a template above, or open a share link someone sent you.</p>
        ) : (
          <ul className="board-list">
            {boards.map((b) => (
              <li key={b.id}>
                <Link to={`/b/${b.id}`}>
                  <strong>{b.title}</strong>
                  <span className="muted small">{b.workspace_name} · edited {timeAgo(b.updated_at)}</span>
                  <span className={`role role-${b.role}`}>{b.role}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
