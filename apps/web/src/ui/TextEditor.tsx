import { useEffect, useLayoutEffect, useRef } from 'react';
import { objectsOf, patchObject } from '@mirro/shared';
import type { CanvasController } from '../canvas/controller';
import type { Scene } from '../canvas/scene';
import type { BoardProvider } from '../sync/provider';

/**
 * A textarea laid exactly over the object being edited. Every keystroke is
 * written to the doc, so others watch the text appear as it's typed.
 */
export function TextEditor({ ctl, provider, scene, id, onDone }: {
  ctl: CanvasController; provider: BoardProvider; scene: Scene; id: string; onDone: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const obj = scene.get(id);

  useLayoutEffect(() => {
    ctl.editingId = id;
    ctl.invalidate();
    const ta = ref.current!;
    ta.value = obj?.text ?? '';
    ta.focus();
    ta.select();
    provider.undo.stopCapturing();
    let raf = 0;
    const follow = () => {
      const r = ctl.screenRect(id);
      if (r) {
        const o = scene.get(id)!;
        const pad = (o.type === 'sticky' ? 14 : o.type === 'text' ? 0 : 10) * ctl.cam.zoom;
        const size = (o.type === 'text' ? 22 : o.type === 'sticky' ? 16 : 15) * ctl.cam.zoom;
        Object.assign(ta.style, {
          left: `${r.x + pad}px`, top: `${r.y + pad}px`,
          width: `${Math.max(60, r.w - pad * 2)}px`, height: `${Math.max(size * 1.6, r.h - pad * 2)}px`,
          fontSize: `${size}px`,
          textAlign: o.type === 'rect' || o.type === 'ellipse' || o.type === 'connector' ? 'center' : 'left',
          fontWeight: o.type === 'text' || o.type === 'frame' ? '600' : '450',
        });
      }
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      cancelAnimationFrame(raf);
      ctl.editingId = null;
      ctl.invalidate();
    };
  }, [ctl, id]);

  // if someone deletes the object while I'm typing in it, close the editor
  useEffect(() => scene.subscribe(() => { if (!scene.get(id)) onDone(); }), [scene, id, onDone]);

  function finish() {
    const o = scene.get(id);
    provider.edit(() => {
      // an empty text box is just clutter
      if (o && o.type === 'text' && !o.text.trim()) objectsOf(provider.doc).delete(id);
    });
    provider.undo.stopCapturing();
    onDone();
  }

  if (!obj) return null;
  return (
    <textarea
      ref={ref}
      className={`text-editor type-${obj.type}`}
      spellCheck
      onChange={(e) => provider.edit(() => patchObject(provider.doc, id, { text: e.target.value }))}
      onBlur={finish}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          ref.current?.blur();
        }
      }}
    />
  );
}
