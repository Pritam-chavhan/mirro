import { useEffect, useState } from 'react';
import { canEdit, type BoardEvent, type Role } from '@mirro/shared';
import { api } from '../lib/api';
import type { BoardProvider } from '../sync/provider';
import { timeAgo } from '../lib/time';
import { toast } from './Toasts';

interface Version { id: string; label: string; object_count: number; created_at: string; created_by: string | null }

export function HistoryPanel({ boardId, provider, role }: { boardId: string; provider: BoardProvider; role: Role }) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const editable = canEdit(role);

  const load = () => api<{ versions: Version[] }>('GET', `/boards/${boardId}/versions`).then((r) => setVersions(r.versions));
  useEffect(() => { void load(); }, [boardId]);
  useEffect(() => provider.onEvent((e: BoardEvent) => { if (e.kind === 'restored') void load(); }), [provider]);

  async function save() {
    setBusy('save');
    await api('POST', `/boards/${boardId}/versions`, { label: label.trim() || 'Saved version' }).catch((e) => toast(e.message));
    setLabel('');
    setBusy(null);
    void load();
  }

  async function restore(v: Version) {
    if (!confirm(`Restore "${v.label}" from ${timeAgo(v.created_at)}? The current board is saved first, so you can come back.`)) return;
    setBusy(v.id);
    await api('POST', `/boards/${boardId}/versions/${v.id}/restore`).catch((e) => toast(e.message));
    setBusy(null);
  }

  return (
    <div className="history-panel">
      {editable && (
        <div className="row gap-s">
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name this version" maxLength={80} />
          <button className="primary small" onClick={save} disabled={busy === 'save'}>Save</button>
        </div>
      )}
      <p className="muted small">Autosaved every 10 minutes while people edit, and before every restore.</p>
      <ul className="versions">
        {versions.map((v) => (
          <li key={v.id}>
            <div>
              <strong>{v.label}</strong>
              <span className="muted small">{timeAgo(v.created_at)}{v.created_by ? ` · ${v.created_by}` : ''} · {v.object_count} objects</span>
            </div>
            {editable && <button className="secondary small" onClick={() => restore(v)} disabled={!!busy}>{busy === v.id ? '…' : 'Restore'}</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
