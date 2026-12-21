import { useEffect, useState } from 'react';
import type { BoardProvider } from '../sync/provider';
import { initials } from '../lib/colors';

interface Person { clientId: number; id: string; name: string; color: string; cursor?: { x: number; y: number } }

export function Presence({ provider, onJump }: { provider: BoardProvider; onJump: (p: { x: number; y: number }) => void }) {
  const [people, setPeople] = useState<Person[]>([]);

  useEffect(() => {
    const update = () => {
      const seen = new Set<string>();
      const list: Person[] = [];
      provider.awareness.getStates().forEach((s, clientId) => {
        // one avatar per person, even with the board open in two tabs
        if (!s.user || seen.has(s.user.id)) return;
        seen.add(s.user.id);
        list.push({ clientId, ...s.user, cursor: s.cursor ?? undefined });
      });
      setPeople(list);
    };
    update();
    provider.awareness.on('change', update);
    return () => provider.awareness.off('change', update);
  }, [provider]);

  const shown = people.slice(0, 5);
  return (
    <div className="presence" aria-label={`${people.length} people here`}>
      {shown.map((p) => (
        <button
          key={p.clientId}
          className="avatar"
          style={{ background: p.color }}
          title={p.clientId === provider.doc.clientID ? `${p.name} (you)` : `${p.name}, click to jump to their cursor`}
          onClick={() => p.cursor && onJump(p.cursor)}
        >
          {initials(p.name)}
        </button>
      ))}
      {people.length > 5 && <span className="avatar more">+{people.length - 5}</span>}
    </div>
  );
}
