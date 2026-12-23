import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, session } from '../lib/api';
import { Logo } from '../ui/Logo';
import { timeAgo } from '../lib/time';
import { colorFor, initials } from '../lib/colors';
import { Welcome } from '../ui/Welcome';
import { Toasts, toast } from '../ui/Toasts';

interface Board { id: string; title: string; role: string; updated_at: string; workspace_name: string; workspace_id: string }
interface Workspace { id: string; name: string; role: string }
interface Member { id: string; name: string; role: string }

const TEMPLATES = [
  { id: 'blank', name: 'Blank', blurb: 'An empty canvas' },
  { id: 'retro', name: 'Retro', blurb: 'Went well, could be better, actions' },
  { id: 'journey', name: 'User journey', blurb: 'Five stages, doing, feeling, drop-off' },
  { id: 'design', name: 'System design', blurb: 'A frame to sketch architecture in' },
] as const;

const WELCOME_HIDDEN = 'mirro.welcome.hidden';

export function DashboardPage() {
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [creating, setCreating] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const [welcome, setWelcome] = useState(() => !localStorage.getItem(WELCOME_HIDDEN));
  const navigate = useNavigate();
  const user = session.user;

  useEffect(() => {
    api<{ boards: Board[] }>('GET', '/boards').then((r) => setBoards(r.boards)).catch((e) => { setBoards([]); toast(e.message); });
    api<{ workspaces: Workspace[] }>('GET', '/workspaces').then((r) => setWorkspaces(r.workspaces)).catch(() => {});
  }, []);

  // no workspace picked = every board I can open, including ones shared with me directly
  const current = workspaces.find((w) => w.id === params.get('workspace')) ?? null;
  const shown = boards && (current ? boards.filter((b) => b.workspace_id === current.id) : boards);

  async function addWorkspace() {
    const name = prompt('Name the workspace, for example your team')?.trim();
    if (!name) return;
    try {
      const ws = await api<Workspace>('POST', '/workspaces', { name });
      setWorkspaces((all) => [...all, ws]);
      setParams({ workspace: ws.id });
    } catch (e) {
      toast((e as Error).message);
    }
  }

  function showWelcome(on: boolean) {
    setWelcome(on);
    if (on) localStorage.removeItem(WELCOME_HIDDEN);
    else localStorage.setItem(WELCOME_HIDDEN, '1');
  }

  async function create(template: string) {
    setCreating(template);
    const name = template === 'tour' ? 'Practice board' : TEMPLATES.find((t) => t.id === template)!.name;
    try {
      // a quick click can beat the workspace list; ask for it instead of ignoring the click
      const list = workspaces.length ? workspaces : (await api<{ workspaces: Workspace[] }>('GET', '/workspaces')).workspaces;
      const ws = list.find((w) => w.id === params.get('workspace')) ?? list.find((w) => w.role === 'owner') ?? list[0];
      const res = await api<{ id: string }>('POST', '/boards', { workspaceId: ws.id, title: template === 'blank' ? 'Untitled board' : name, template });
      navigate(template === 'tour' ? `/b/${res.id}?tour=1` : `/b/${res.id}`);
    } catch (e) {
      toast((e as Error).message);
      setCreating(null);
    }
  }

  return (
    <div className="dash">
      <header className="dash-top">
        <Logo />
        <div className="row gap">
          {!welcome && <button className="ghost" onClick={() => showWelcome(true)}>How Mirro works</button>}
          <span className="muted">{user?.name}</span>
          <button className="ghost" onClick={() => { session.clear(); navigate('/login'); }}>Sign out</button>
        </div>
      </header>

      {welcome && <Welcome name={user?.name} starting={creating === 'tour'} onTour={() => create('tour')} onClose={() => showWelcome(false)} />}

      <nav className="workspaces" aria-label="Workspaces">
        <button className={current ? '' : 'on'} onClick={() => setParams({})}>All boards</button>
        {workspaces.map((w) => (
          <button key={w.id} className={current?.id === w.id ? 'on' : ''} onClick={() => setParams({ workspace: w.id })}>{w.name}</button>
        ))}
        <button className="add" onClick={addWorkspace}>+ New workspace</button>
      </nav>
      {current && <WorkspacePeople key={current.id} workspace={current} />}

      <section>
        <h2>{current ? `Start something in ${current.name}` : 'Start something'}</h2>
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
        <h2>{current ? 'Boards in this workspace' : 'Your boards'}</h2>
        {shown === null ? (
          <p className="muted">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="muted">Nothing here yet. Pick a template above, or open a share link someone sent you.</p>
        ) : (
          <ul className="board-list">
            {shown.map((b) => (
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
      <Toasts />
    </div>
  );
}

/** Who is in the workspace, and the invite link (owners only; the server checks that too). */
function WorkspacePeople({ workspace }: { workspace: Workspace }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [link, setLink] = useState('');
  const owner = workspace.role === 'owner';
  const load = () => void api<{ members: Member[] }>('GET', `/workspaces/${workspace.id}/members`).then((r) => setMembers(r.members)).catch(() => {});
  useEffect(load, [workspace.id]);

  async function invite() {
    try {
      const { token } = await api<{ token: string }>('POST', `/workspaces/${workspace.id}/invites`);
      const url = `${location.origin}/invite/${token}`;
      setLink(url);
      navigator.clipboard?.writeText(url).then(() => toast('Invite link copied'), () => {});
    } catch (e) {
      toast((e as Error).message);
    }
  }

  async function remove(m: Member) {
    if (!confirm(`Remove ${m.name} from ${workspace.name}? The current invite link stops working too.`)) return;
    await api('DELETE', `/workspaces/${workspace.id}/members/${m.id}`).catch((e) => toast(e.message));
    setLink('');
    load();
  }

  return (
    <div className="ws-people">
      <ul>
        {members.map((m) => (
          <li key={m.id}>
            <span className="avatar" style={{ background: colorFor(m.id) }}>{initials(m.name)}</span>
            {m.name} <span className="muted small">{m.role}</span>
            {owner && m.role === 'member' && <button className="link danger" onClick={() => remove(m)}>Remove</button>}
          </li>
        ))}
      </ul>
      {owner && <button className="secondary" onClick={invite}>Invite people</button>}
      {link && <p className="small">Anyone with this link joins and can edit every board here: <code>{link}</code></p>}
    </div>
  );
}
