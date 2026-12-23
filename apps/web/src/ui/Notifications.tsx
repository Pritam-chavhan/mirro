import { useEffect, useRef, useState } from 'react';
import type { BoardEvent } from '@mirro/shared';
import { api } from '../lib/api';
import type { BoardProvider } from '../sync/provider';
import { timeAgo } from '../lib/time';
import { Icon } from './Icon';
import { toast } from './Toasts';

interface Note { id: string; kind: string; board_id: string; board_title: string; body: string | null; object_id: string | null; from_name: string | null; read_at: string | null; created_at: string }

export function Notifications({ boardId, provider, onOpen }: { boardId: string; provider: BoardProvider; onOpen: (objectId: string | null) => void }) {
  const [items, setItems] = useState<Note[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const load = () => api<{ notifications: Note[]; unread: number }>('GET', '/notifications').then((r) => { setItems(r.notifications); setUnread(r.unread); });
  useEffect(() => { void load(); }, []);
  useEffect(() => provider.onEvent((e: BoardEvent) => {
    if (e.kind !== 'notification') return;
    void load().then(() => toast(e.reason === 'reply' ? 'Someone replied to your comment' : 'You were mentioned in a comment', { label: 'Open', run: () => setOpen(true) }));
  }), [provider]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  async function toggle() {
    setOpen(!open);
    if (!open && unread) {
      await api('POST', '/notifications/read');
      setUnread(0);
    }
  }

  return (
    <div className="notif" ref={box}>
      <button className="icon" onClick={toggle} aria-label="Notifications">
        <Icon name="bell" />
        {unread > 0 && <span className="badge">{unread}</span>}
      </button>
      {open && (
        <div className="dropdown notif-list">
          {items.length === 0 && <p className="muted small pad">No notifications. When someone @mentions you, it shows up here.</p>}
          {items.map((n) => (
            <a
              key={n.id}
              className={n.read_at ? '' : 'unread'}
              href={n.board_id === boardId ? undefined : `/b/${n.board_id}`}
              onClick={() => { if (n.board_id === boardId) { onOpen(n.object_id); setOpen(false); } }}
            >
              <strong>{n.from_name}</strong> {n.kind === 'reply' ? 'replied' : 'mentioned you'} on <em>{n.board_title}</em>
              <span className="snippet">{n.body}</span>
              <span className="muted small">{timeAgo(n.created_at)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
