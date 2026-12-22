import { useEffect, useState } from 'react';
import type { BoardProvider } from '../sync/provider';
import { initials } from '../lib/colors';

interface Person { clientId: number; id: string; name: string; color: string }

export function Presence({ provider, following, onFollow }: {
  provider: BoardProvider; following: number | null; onFollow: (clientId: number | null) => void;
}) {
  const [people, setPeople] = useState<Person[]>([]);

  useEffect(() => {
    const update = () => {
      const seen = new Set<string>();
      const list: Person[] = [];
      provider.awareness.getStates().forEach((s, clientId) => {
        // one avatar per person, even with the board open in two tabs
        if (!s.user || seen.has(s.user.id)) return;
        seen.add(s.user.id);
        list.push({ clientId, ...s.user });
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
          className={`avatar ${following === p.clientId ? 'following' : ''}`}
          style={{ background: p.color, ['--ring' as string]: p.color }}
          title={p.clientId === provider.doc.clientID ? `${p.name} (you)` : following === p.clientId ? `Stop following ${p.name}` : `Follow ${p.name}'s view`}
          onClick={() => p.clientId !== provider.doc.clientID && onFollow(following === p.clientId ? null : p.clientId)}
        >
          {initials(p.name)}
        </button>
      ))}
      {people.length > 5 && <span className="avatar more">+{people.length - 5}</span>}
    </div>
  );
}
