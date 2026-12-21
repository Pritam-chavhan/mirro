import type { Role } from '@mirro/shared';
import type { CanvasController } from '../canvas/controller';
import type { Scene } from '../canvas/scene';
import type { BoardProvider } from '../sync/provider';
import type { CommentsApi } from './useComments';
import { AiPanel } from './AiPanel';
import { CommentsPanel } from './CommentsPanel';
import { HistoryPanel } from './HistoryPanel';
import { Icon } from './Icon';

export type PanelTab = 'ai' | 'comments' | 'history';

export function SidePanel(props: {
  tab: PanelTab | null;
  onTab: (t: PanelTab | null) => void;
  boardId: string;
  ctl: CanvasController;
  scene: Scene;
  provider: BoardProvider;
  role: Role;
  comments: CommentsApi;
  canComment: boolean;
}) {
  const { tab, onTab } = props;
  const open = (t: PanelTab) => onTab(tab === t ? null : t);
  const unresolved = props.comments.list.filter((c) => !c.resolved && !c.parent_id).length;

  return (
    <>
      <div className="rail">
        <button className={tab === 'ai' ? 'on' : ''} onClick={() => open('ai')} title="AI facilitator"><Icon name="sparkle" /></button>
        <button className={tab === 'comments' ? 'on' : ''} onClick={() => open('comments')} title="Comments">
          <Icon name="comment" />
          {unresolved > 0 && <span className="badge">{unresolved}</span>}
        </button>
        <button className={tab === 'history' ? 'on' : ''} onClick={() => open('history')} title="Version history"><Icon name="history" /></button>
      </div>
      {tab && (
        <aside className="panel">
          <header>
            <h3>{tab === 'ai' ? 'Facilitator' : tab === 'comments' ? 'Comments' : 'History'}</h3>
            <button className="icon" onClick={() => onTab(null)} aria-label="Close panel"><Icon name="close" size={16} /></button>
          </header>
          {tab === 'ai' && <AiPanel {...props} />}
          {tab === 'comments' && <CommentsPanel {...props} />}
          {tab === 'history' && <HistoryPanel {...props} />}
        </aside>
      )}
    </>
  );
}
