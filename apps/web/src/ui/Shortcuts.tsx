import { useEffect, useState } from 'react';
import { Icon } from './Icon';

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

const GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: 'Tools',
    keys: [['V', 'Select'], ['H or hold Space', 'Pan'], ['S', 'Sticky note'], ['R', 'Rectangle'], ['O', 'Ellipse'], ['T', 'Text'], ['C', 'Connector'], ['F', 'Frame']],
  },
  {
    title: 'Editing',
    keys: [['Double-click', 'Edit text / new sticky'], ['Enter', 'Edit selected'], [`${mod} Z`, 'Undo'], [`${mod} Shift Z`, 'Redo'], [`${mod} C / V`, 'Copy / paste'], [`${mod} D`, 'Duplicate'], ['Delete', 'Delete'], ['Arrows', 'Nudge (Shift for 20px)'], ['Alt while dragging', 'Move without snapping']],
  },
  {
    title: 'View',
    keys: [['Scroll', 'Pan'], [`${mod} scroll or pinch`, 'Zoom'], [`${mod} + / −`, 'Zoom in / out'], ['Shift 1', 'Zoom to fit'], ['Esc', 'Deselect, stop following']],
  },
  {
    title: 'Facilitation',
    keys: [['Click a note while voting', 'Add a dot'], ['Shift click', 'Take a dot back'], ['Click an avatar', 'Follow their view'], ['Paste Mermaid code', 'Import a diagram']],
  },
];

/** "?" opens a cheat sheet. Kept outside the canvas controller since it's pure UI. */
export function Shortcuts({ onTour }: { onTour: () => void }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      if (e.key === '?') setOpen((o) => !o);
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <button className="help-button" onClick={() => setOpen(true)} title="Help and shortcuts (?)" aria-label="Help and shortcuts">?</button>
      {open && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="modal shortcuts" role="dialog" aria-label="Keyboard shortcuts">
            <header className="row between">
              <h3>Shortcuts</h3>
              <button className="icon" onClick={() => setOpen(false)} aria-label="Close"><Icon name="close" size={16} /></button>
            </header>
            <div className="row gap">
              <button className="secondary" onClick={() => { setOpen(false); onTour(); }}>Take the tour</button>
              <a className="secondary" href="/watch" target="_blank" rel="noreferrer">Watch the film</a>
            </div>
            <div className="shortcut-grid">
              {GROUPS.map((g) => (
                <section key={g.title}>
                  <h4>{g.title}</h4>
                  <dl>
                    {g.keys.map(([k, what]) => (
                      <div key={k}><dt><kbd>{k}</kbd></dt><dd>{what}</dd></div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
