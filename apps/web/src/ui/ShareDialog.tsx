import { useEffect, useState } from 'react';
import { api, session } from '../lib/api';
import { initials, colorFor } from '../lib/colors';
import { Icon } from './Icon';
import { toast } from './Toasts';

interface Link { token: string; role: string; created_at: string }
interface Member { id: string; name: string; email: string | null; role: string; direct: boolean }

export function ShareDialog({ boardId, onClose }: { boardId: string; onClose: () => void }) {
  const [links, setLinks] = useState<Link[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [role, setRole] = useState('editor');

  const load = () => {
    api<{ links: Link[] }>('GET', `/boards/${boardId}/share-links`).then((r) => setLinks(r.links));
    api<{ members: Member[] }>('GET', `/boards/${boardId}/members`).then((r) => setMembers(r.members));
  };
  useEffect(load, [boardId]);

  const url = (token: string) => `${location.origin}/join/${token}`;

  async function create() {
    const link = await api<Link>('POST', `/boards/${boardId}/share-links`, { role });
    load();
    // clipboard can hang on a permission prompt, so don't wait on it
    navigator.clipboard?.writeText(url(link.token)).then(
      () => toast(`Link copied. Anyone who opens it joins as ${role}.`),
      () => toast('Link created, copy it from the list below'),
    );
  }

  async function changeRole(m: Member, next: string) {
    await api('PUT', `/boards/${boardId}/members/${m.id}`, { role: next }).catch((e) => toast(e.message));
    load();
  }

  async function remove(m: Member) {
    await api('DELETE', `/boards/${boardId}/members/${m.id}`).catch((e) => toast(e.message));
    load();
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Share board">
        <header className="row between">
          <h3>Share this board</h3>
          <button className="icon" onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button>
        </header>

        <div className="row gap-s">
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="editor">Can edit</option>
            <option value="commenter">Can comment</option>
            <option value="viewer">Can view</option>
          </select>
          <button className="primary" onClick={create}><Icon name="link" size={16} /> Create link</button>
        </div>

        {links.length > 0 && (
          <ul className="links">
            {links.map((l) => (
              <li key={l.token}>
                <code>{url(l.token).replace(/^https?:\/\//, '').slice(0, 34)}…</code>
                <span className={`role role-${l.role}`}>{l.role}</span>
                <button className="link" onClick={() => navigator.clipboard.writeText(url(l.token)).then(() => toast('Copied'))}>Copy</button>
                <button className="link danger" onClick={() => api('DELETE', `/boards/${boardId}/share-links/${l.token}`).then(load)}>Revoke</button>
              </li>
            ))}
          </ul>
        )}

        <h4>People</h4>
        <ul className="members">
          {members.map((m) => (
            <li key={m.id}>
              <span className="avatar" style={{ background: colorFor(m.id) }}>{initials(m.name)}</span>
              <span>{m.name}{m.id === session.user?.id && <span className="muted"> (you)</span>}</span>
              <select value={m.role} onChange={(e) => changeRole(m, e.target.value)}>
                <option value="owner">Owner</option>
                <option value="editor">Editor</option>
                <option value="commenter">Commenter</option>
                <option value="viewer">Viewer</option>
              </select>
              {m.direct && m.id !== session.user?.id
                ? <button className="icon" onClick={() => remove(m)} aria-label={`Remove ${m.name}`} title="Remove from this board"><Icon name="close" size={14} /></button>
                : <span className="muted small">{m.direct ? '' : 'workspace'}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
