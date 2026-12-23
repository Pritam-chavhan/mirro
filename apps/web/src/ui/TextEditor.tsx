import { useEffect, useLayoutEffect, useRef } from 'react';
import * as Y from 'yjs';
import { objectsOf, setText, textOf } from '@mirro/shared';
import type { CanvasController } from '../canvas/controller';
import type { Scene } from '../canvas/scene';
import { LOCAL, type BoardProvider } from '../sync/provider';

/**
 * A textarea laid exactly over the object being edited, bound to the object's Y.Text.
 *
 * Typing turns into minimal inserts/deletes on the Y.Text, so someone else typing
 * in the same note at the same time keeps their characters, and they show up here
 * as they're typed.
 *
 * The cursor is kept as a Yjs *relative* position: "just after this character"
 * rather than "at index 7". When the other person's text arrives, index 7 may now
 * be in the middle of their word; "after my last character" is still right. The
 * first version shifted plain indexes, and two people typing at the end of a note
 * got their letters interleaved ("paplanrty"). A browser test caught it.
 */
export function TextEditor({ ctl, provider, scene, id, onDone }: {
  ctl: CanvasController; provider: BoardProvider; scene: Scene; id: string; onDone: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef<Y.Text | null>(null);
  const shown = useRef(''); // what the textarea showed after our last sync with the Y.Text
  const cursor = useRef<{ start: Y.RelativePosition; end: Y.RelativePosition } | null>(null);

  /** Remember the selection relative to the characters around it. */
  const saveCursor = () => {
    const ta = ref.current;
    const ytext = textRef.current;
    if (!ta || !ytext) return;
    cursor.current = {
      // -1: stick to the character on the left, so text typed after us by someone else doesn't drag us along
      start: Y.createRelativePositionFromTypeIndex(ytext, ta.selectionStart, -1),
      end: Y.createRelativePositionFromTypeIndex(ytext, ta.selectionEnd, -1),
    };
  };
  const obj = scene.get(id);

  useLayoutEffect(() => {
    const ymap = objectsOf(provider.doc).get(id);
    if (!ymap) return;
    let ytext!: Y.Text;
    provider.edit(() => (ytext = textOf(ymap)));
    textRef.current = ytext;

    ctl.editingId = id;
    ctl.invalidate();
    const ta = ref.current!;
    ta.value = shown.current = ytext.toString();
    ta.focus();
    ta.select();
    provider.undo.stopCapturing();

    saveCursor();
    const onRemote = (_event: Y.YTextEvent, tr: Y.Transaction) => {
      if (tr.origin === LOCAL) return;
      ta.value = shown.current = ytext.toString();
      const at = (rel: Y.RelativePosition | undefined) =>
        (rel && Y.createAbsolutePositionFromRelativePosition(rel, provider.doc)?.index) ?? ta.value.length;
      ta.setSelectionRange(at(cursor.current?.start), at(cursor.current?.end));
    };
    ytext.observe(onRemote);
    const onSelect = () => document.activeElement === ta && saveCursor();
    document.addEventListener('selectionchange', onSelect);

    let raf = 0;
    const follow = () => {
      const r = ctl.screenRect(id);
      const o = scene.get(id);
      if (r && o) {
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
      ytext.unobserve(onRemote);
      document.removeEventListener('selectionchange', onSelect);
      ctl.editingId = null;
      ctl.invalidate();
    };
  }, [ctl, id]);

  // if someone deletes the object while I'm typing in it, close the editor
  useEffect(() => scene.subscribe(() => { if (!scene.get(id)) onDone(); }), [scene, id, onDone]);

  function onInput() {
    const ytext = textRef.current;
    const ta = ref.current;
    if (!ytext || !ta) return;
    provider.edit(() => setText(ytext, ta.value, ta.selectionStart));
    shown.current = ta.value;
    saveCursor();
  }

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
      onInput={onInput}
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
