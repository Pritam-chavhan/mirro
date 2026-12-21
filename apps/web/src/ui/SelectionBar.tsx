import { useEffect, useReducer } from 'react';
import { canComment, canEdit, type Role } from '@mirro/shared';
import type { CanvasController } from '../canvas/controller';
import type { Scene } from '../canvas/scene';
import { boundsOf } from '../canvas/geometry';
import { SWATCHES } from '../lib/colors';
import { Icon } from './Icon';

/** Floating toolbar above the selection. Follows the camera every frame. */
export function SelectionBar({ ctl, scene, role, onComment, onAi }: {
  ctl: CanvasController; scene: Scene; role: Role; onComment: (id: string | null) => void; onAi: () => void;
}) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let raf = 0;
    const loop = () => { tick(); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const objects = [...ctl.selected].map((id) => scene.get(id)).filter(Boolean);
  if (!objects.length || ctl.editingId) return null;
  const rects = objects.map((o) => ctl.screenRect(o!.id)).filter(Boolean) as { x: number; y: number; w: number; h: number }[];
  const b = boundsOf(rects);
  if (!b) return null;

  const stickies = objects.filter((o) => o!.type === 'sticky').length;
  const single = objects.length === 1 ? objects[0]! : null;
  const editable = canEdit(role);

  return (
    <div className="selection-bar" style={{ left: b.x + b.w / 2, top: Math.max(8, b.y - 56) }}>
      {editable && SWATCHES.map((c) => (
        <button key={c} className="swatch" style={{ background: c }} onClick={() => ctl.setColor(c)} aria-label={`Colour ${c}`} />
      ))}
      {editable && <span className="sep" />}
      {editable && stickies >= 2 && (
        <button className="ai-chip" onClick={onAi} title="Group these notes into themes">
          <Icon name="sparkle" size={16} /> Cluster {stickies}
        </button>
      )}
      {canComment(role) && single && (
        <button onClick={() => onComment(single.id)} title="Comment" aria-label="Comment"><Icon name="comment" size={18} /></button>
      )}
      {editable && <button onClick={() => ctl.bringToFront()} title="Bring to front" aria-label="Bring to front"><Icon name="front" size={18} /></button>}
      {editable && <button onClick={() => ctl.deleteSelected()} title="Delete (Del)" aria-label="Delete"><Icon name="trash" size={18} /></button>}
      {single?.aiJob && <span className="ai-tag" title="Made or moved by the AI facilitator">AI</span>}
    </div>
  );
}
