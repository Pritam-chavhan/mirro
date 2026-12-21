import type { CanvasController, Tool } from '../canvas/controller';
import { Icon, type IconName } from './Icon';

const TOOLS: { tool: Tool; label: string; key: string; icon: IconName }[] = [
  { tool: 'select', label: 'Select', key: 'V', icon: 'cursor' },
  { tool: 'hand', label: 'Pan', key: 'H', icon: 'hand' },
  { tool: 'sticky', label: 'Sticky note', key: 'S', icon: 'sticky' },
  { tool: 'rect', label: 'Rectangle', key: 'R', icon: 'rect' },
  { tool: 'ellipse', label: 'Ellipse', key: 'O', icon: 'ellipse' },
  { tool: 'text', label: 'Text', key: 'T', icon: 'text' },
  { tool: 'connector', label: 'Connector (drag between shapes)', key: 'C', icon: 'arrow' },
  { tool: 'frame', label: 'Frame', key: 'F', icon: 'frame' },
];

export function Toolbar({ ctl, readOnly }: { ctl: CanvasController; readOnly: boolean }) {
  const tools = readOnly ? TOOLS.slice(0, 2) : TOOLS;
  return (
    <nav className="toolbar" aria-label="Tools">
      {tools.map((t) => (
        <button
          key={t.tool}
          className={ctl.tool === t.tool ? 'on' : ''}
          onClick={() => ctl.setTool(t.tool)}
          title={`${t.label} (${t.key})`}
          aria-label={t.label}
        >
          <Icon name={t.icon} />
        </button>
      ))}
      {!readOnly && (
        <>
          <hr />
          <button onClick={() => ctl.provider.undo.undo()} title="Undo (Ctrl+Z)" aria-label="Undo"><Icon name="undo" /></button>
          <button onClick={() => ctl.provider.undo.redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo"><Icon name="redo" /></button>
        </>
      )}
    </nav>
  );
}
