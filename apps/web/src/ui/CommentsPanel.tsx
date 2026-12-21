import { useEffect, useMemo, useRef, useState } from 'react';
import { api, session } from '../lib/api';
import type { CanvasController } from '../canvas/controller';
import type { Scene } from '../canvas/scene';
import type { CommentsApi, Comment } from './useComments';
import { timeAgo } from '../lib/time';
import { toast } from './Toasts';

interface Member { id: string; name: string; role: string }

export function CommentsPanel({ boardId, ctl, scene, comments, canComment }: {
  boardId: string; ctl: CanvasController; scene: Scene; comments: CommentsApi; canComment: boolean;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  useEffect(() => {
    api<{ members: Member[] }>('GET', `/boards/${boardId}/members`).then((r) => setMembers(r.members)).catch(() => {});
  }, [boardId]);

  const selected = ctl.selected.size === 1 ? [...ctl.selected][0] : null;
  const roots = comments.list.filter((c) => !c.parent_id && (showResolved || !c.resolved));
  const scoped = selected ? roots.filter((c) => c.object_id === selected) : roots;
  const replies = (id: string) => comments.list.filter((c) => c.parent_id === id);

  return (
    <div className="comments-panel">
      <div className="row between">
        <span className="muted small">{selected ? 'On the selected object' : 'Whole board'}</span>
        <label className="small row gap-s"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Show resolved</label>
      </div>

      {canComment && (
        <Composer boardId={boardId} objectId={selected} parentId={null} members={members} onSent={comments.reload}
          placeholder={selected ? 'Comment on this… use @ to mention' : 'Comment on the board… use @ to mention'} />
      )}

      {scoped.length === 0 && <p className="muted small">No comments {selected ? 'on this yet' : 'yet'}.</p>}
      <ul className="threads">
        {scoped.map((c) => (
          <li key={c.id} className={c.resolved ? 'resolved' : ''}>
            <CommentView c={c} scene={scene} onJump={() => c.object_id && ctl.centerOn(c.object_id)} />
            {replies(c.id).map((r) => <CommentView key={r.id} c={r} scene={scene} reply />)}
            <div className="thread-actions">
              {canComment && <ReplyBox boardId={boardId} parent={c} members={members} onSent={comments.reload} />}
              {canComment && (
                <button className="link" onClick={() => api('PATCH', `/boards/${boardId}/comments/${c.id}`, { resolved: !c.resolved }).then(comments.reload).catch((e) => toast(e.message))}>
                  {c.resolved ? 'Reopen' : 'Resolve'}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CommentView({ c, scene, reply, onJump }: { c: Comment; scene: Scene; reply?: boolean; onJump?: () => void }) {
  const target = c.object_id ? scene.get(c.object_id) : null;
  return (
    <div className={`comment ${reply ? 'reply' : ''} ${c.author_id === 'mirro-ai' ? 'from-ai' : ''}`}>
      <div className="row between">
        <strong>{c.author_id === session.user?.id ? 'You' : c.author_name}</strong>
        <span className="muted small">{timeAgo(c.created_at)}</span>
      </div>
      <p>{highlight(c.body)}</p>
      {!reply && target && (
        <button className="link small" onClick={onJump}>on “{(target.text || target.type).slice(0, 30)}”</button>
      )}
    </div>
  );
}

const highlight = (text: string) =>
  text.split(/(@[\w.-]+(?: [\w.-]+)?)/g).map((part, i) => (part.startsWith('@') ? <mark key={i}>{part}</mark> : part));

function ReplyBox(props: { boardId: string; parent: Comment; members: Member[]; onSent: () => void }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button className="link" onClick={() => setOpen(true)}>Reply</button>;
  return <Composer boardId={props.boardId} objectId={props.parent.object_id} parentId={props.parent.id} members={props.members}
    onSent={() => { setOpen(false); props.onSent(); }} placeholder="Reply…" autoFocus />;
}

/** Textarea with an @mention picker. Mentions are sent as user ids, the server re-checks them. */
function Composer({ boardId, objectId, parentId, members, onSent, placeholder, autoFocus }: {
  boardId: string; objectId: string | null; parentId: string | null; members: Member[]; onSent: () => void; placeholder: string; autoFocus?: boolean;
}) {
  const [text, setText] = useState('');
  const [mentioned, setMentioned] = useState<Member[]>([]);
  const [query, setQuery] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  const matches = useMemo(() => {
    if (query === null) return [];
    return members.filter((m) => m.id !== session.user?.id && m.name.toLowerCase().includes(query.toLowerCase())).slice(0, 5);
  }, [query, members]);

  function onChange(value: string) {
    setText(value);
    const caret = ref.current?.selectionStart ?? value.length;
    const m = value.slice(0, caret).match(/@([\w.-]*)$/);
    setQuery(m ? m[1] : null);
  }

  function pick(m: Member) {
    const caret = ref.current?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([\w.-]*)$/, `@${m.name} `);
    setText(before + text.slice(caret));
    setMentioned((xs) => (xs.some((x) => x.id === m.id) ? xs : [...xs, m]));
    setQuery(null);
    ref.current?.focus();
  }

  async function send() {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const mentions = mentioned.filter((m) => text.includes(`@${m.name}`)).map((m) => m.id);
      await api('POST', `/boards/${boardId}/comments`, { body: text, objectId, parentId, mentions });
      setText('');
      setMentioned([]);
      onSent();
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="composer">
      <textarea
        ref={ref}
        value={text}
        rows={parentId ? 2 : 3}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (matches.length && (e.key === 'Enter' || e.key === 'Tab')) {
            e.preventDefault();
            pick(matches[0]);
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
        }}
      />
      {matches.length > 0 && (
        <ul className="mentions">
          {matches.map((m) => <li key={m.id}><button onMouseDown={(e) => { e.preventDefault(); pick(m); }}>{m.name} <span className="muted small">{m.role}</span></button></li>)}
        </ul>
      )}
      <button className="primary small" onClick={send} disabled={busy || !text.trim()}>{parentId ? 'Reply' : 'Comment'}</button>
    </div>
  );
}
