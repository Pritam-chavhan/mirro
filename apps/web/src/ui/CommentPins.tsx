import { useEffect, useRef } from 'react';
import type { CanvasController } from '../canvas/controller';
import type { Comment } from './useComments';

/**
 * Little speech-bubble counters on objects that have open comments. Positioned
 * imperatively every frame (no React render per frame) so they stick to the
 * object while panning.
 */
export function CommentPins({ ctl, comments, onOpen }: { ctl: CanvasController; comments: Comment[]; onOpen: (id: string) => void }) {
  const counts = new Map<string, number>();
  for (const c of comments) if (c.object_id && !c.resolved && !c.parent_id) counts.set(c.object_id, (counts.get(c.object_id) ?? 0) + 1);
  const refs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    let raf = 0;
    const loop = () => {
      for (const [id, el] of refs.current) {
        const r = ctl.screenRect(id);
        if (!r) { el.style.display = 'none'; continue; }
        el.style.display = '';
        el.style.transform = `translate(${r.x + r.w - 10}px, ${r.y - 12}px)`;
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [ctl]);

  return (
    <div className="pins">
      {[...counts].map(([id, n]) => (
        <button
          key={id}
          className="pin"
          ref={(el) => { if (el) refs.current.set(id, el); else refs.current.delete(id); }}
          onClick={() => onOpen(id)}
          title={`${n} comment${n > 1 ? 's' : ''}`}
        >
          {n}
        </button>
      ))}
    </div>
  );
}
