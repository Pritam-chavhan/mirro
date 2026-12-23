import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { canComment, canEdit, canManage, type BoardEvent, type Role } from '@mirro/shared';
import { api, ApiError, session } from '../lib/api';
import { BoardProvider } from '../sync/provider';
import { Scene } from '../canvas/scene';
import { CanvasController } from '../canvas/controller';
import { colorFor } from '../lib/colors';
import { Toolbar } from '../ui/Toolbar';
import { SelectionBar } from '../ui/SelectionBar';
import { TextEditor } from '../ui/TextEditor';
import { Presence } from '../ui/Presence';
import { StatusPill } from '../ui/StatusPill';
import { SidePanel, type PanelTab } from '../ui/SidePanel';
import { ShareDialog } from '../ui/ShareDialog';
import { ExportMenu } from '../ui/ExportMenu';
import { Notifications } from '../ui/Notifications';
import { CommentPins } from '../ui/CommentPins';
import { Toasts, toast } from '../ui/Toasts';
import { Logo } from '../ui/Logo';
import { useComments } from '../ui/useComments';
import { SessionBar } from '../ui/SessionBar';
import { FollowBanner } from '../ui/FollowBanner';
import { markTourSeen, Tour, TourOffer, tourSeen } from '../ui/Tour';
import { Shortcuts } from '../ui/Shortcuts';

interface BoardInfo { id: string; title: string; role: Role }

export function BoardPage() {
  const { boardId } = useParams() as { boardId: string };
  const user = session.user!;
  const [info, setInfo] = useState<BoardInfo | null>(null);
  const [error, setError] = useState('');
  // Start syncing right away instead of after the board info request returns.
  // The two used to run one after the other, which added a full round trip to
  // every board open. The server still checks access on the socket itself.
  const provider = useMemo(() => new BoardProvider(boardId, user.id), [boardId, user.id]);
  const scene = useMemo(() => new Scene(provider.doc), [provider]);
  useEffect(() => () => { scene.destroy(); provider.destroy(); }, [provider, scene]);

  const infoKey = `mirro.board.${boardId}.${user.id}`;
  useEffect(() => {
    setInfo(null);
    api<{ board: BoardInfo }>('GET', `/boards/${boardId}`)
      .then((r) => {
        setInfo(r.board);
        localStorage.setItem(infoKey, JSON.stringify(r.board));
      })
      .catch((e) => {
        // No network isn't "no access". If we've opened this board before, open the copy
        // saved in IndexedDB; edits made now are merged when the connection returns.
        const saved = localStorage.getItem(infoKey);
        if (!(e instanceof ApiError && e.status < 500) && saved) return setInfo(JSON.parse(saved));
        localStorage.removeItem(infoKey);
        provider.destroy();
        setError(e instanceof ApiError ? e.message : "Can't reach the server, and this board isn't saved on this device yet.");
      });
  }, [boardId, provider]);

  if (error) return <div className="center-page"><p className="error">{error}</p><Link to="/">Back to boards</Link></div>;
  if (!info) return <div className="center-page"><p className="muted">Opening board…</p></div>;
  return <BoardView key={boardId} info={info} provider={provider} scene={scene} />;
}

function BoardView({ info, provider, scene }: { info: BoardInfo; provider: BoardProvider; scene: Scene }) {
  const user = session.user!;
  const [role, setRole] = useState<Role>(info.role);
  const [title, setTitle] = useState(info.title);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const [ctl, setCtl] = useState<CanvasController | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [sharing, setSharing] = useState(false);
  const [params, setParams] = useSearchParams();
  // Starts by itself on the first board someone makes. On a board they were invited to,
  // they came to join in, so they get a small offer instead.
  const [tour, setTour] = useState<'on' | 'offer' | null>(() => {
    if (params.has('tour')) return 'on';
    if (tourSeen()) return null;
    return info.role === 'owner' && !sessionStorage.getItem('mirro.viaToken') ? 'on' : 'offer';
  });
  useEffect(() => { if (params.has('tour')) setParams({}, { replace: true }); }, []);
  const comments = useComments(info.id);

  // wire up the canvas controller once the <canvas> exists
  useEffect(() => {
    const c = new CanvasController(canvasRef.current!, provider, scene, { id: user.id, name: user.name, color: colorFor(user.id) });
    c.onChange = rerender;
    c.onEditRequest = (id) => setEditingId(id || null);
    c.onImported = () => toast('Imported the Mermaid diagram as editable shapes. Ctrl+Z to undo.');
    c.onVoteRejected = () => toast('You have used all your dots. Shift+click one of yours to move it.');
    const ro = new ResizeObserver(([entry]) => {
      c.setSize(entry.contentRect.width, entry.contentRect.height);
      // on a fast connection the board can arrive before the canvas knows its size
      if (provider.synced) c.showBoardOnFirstVisit();
    });
    ro.observe(hostRef.current!);
    setCtl(c);
    return () => {
      ro.disconnect();
      c.destroy();
    };
  }, [provider, scene, user.id, user.name]);

  useEffect(() => provider.subscribe(rerender), [provider]);
  // access removed while the board is open: nothing drawn from here on would be saved, so stop offering it
  useEffect(() => { if (provider.status === 'no-access') setRole('viewer'); }, [provider.status]);
  useEffect(() => { if (provider.synced) ctl?.showBoardOnFirstVisit(); }, [ctl, provider.synced]);
  useEffect(() => {
    if (ctl) {
      ctl.readOnly = !canEdit(role);
      if (ctl.readOnly) ctl.setTool('select');
    }
  }, [ctl, role]);

  useEffect(() => provider.onEvent((e: BoardEvent) => {
    if (e.kind === 'role') {
      setRole(e.role as Role);
      toast(`Your role on this board is now ${e.role}`);
    }
    if (e.kind === 'restored') toast(`${e.by} restored an earlier version`);
    if (e.kind === 'comment') comments.refresh();
    if (e.kind === 'ai_job' && e.requestedBy === user.id && e.status === 'done') {
      ctl?.revealJob(e.jobId);
      toast(e.message ?? 'The facilitator finished', {
        // by job, not Ctrl+Z: if I've kept working since, my last edit isn't the AI's
        label: 'Undo', run: () => void api('POST', `/boards/${info.id}/ai/jobs/${e.jobId}/revert`).catch((err) => toast(err.message)),
      });
    }
    if (e.kind === 'ai_job' && e.requestedBy === user.id && e.status === 'failed') toast(e.message ?? 'The AI job failed');
  }), [provider, comments, user.id, info.id, ctl]);

  const clusterSelection = useCallback(async () => {
    if (!ctl) return;
    setPanel('ai');
    const ids = [...ctl.selected].filter((id) => scene.get(id)?.type === 'sticky');
    await api('POST', `/boards/${info.id}/ai`, { kind: 'cluster', objectIds: ids }).catch((err) => toast(err.message));
  }, [ctl, scene, info.id]);

  const openComments = useCallback((objectId: string | null) => {
    if (objectId) ctl?.select([objectId]);
    setPanel('comments');
  }, [ctl]);

  async function rename(next: string) {
    const t = next.trim();
    if (!t || t === info.title) return;
    setTitle(t);
    await api('PATCH', `/boards/${info.id}`, { title: t }).catch((e) => toast(e.message));
  }

  return (
    <div className="board">
      <header className="topbar">
        <div className="row gap">
          <Link to="/" className="home" title="All boards"><Logo small /></Link>
          <input
            className="title-input"
            defaultValue={title}
            disabled={!canEdit(role)}
            onBlur={(e) => rename(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            aria-label="Board title"
          />
          <span className={`role role-${role}`}>{role}</span>
        </div>
        <div className="row gap">
          <StatusPill provider={provider} />
          <Presence provider={provider} following={ctl?.following ?? null} onFollow={(id) => ctl?.follow(id)} />
          <Notifications boardId={info.id} provider={provider} onOpen={(objectId) => { if (objectId) ctl?.centerOn(objectId); setPanel('comments'); }} />
          {ctl && <ExportMenu scene={scene} title={title} />}
          {canManage(role) && <button className="primary share-button" onClick={() => setSharing(true)}>Share</button>}
        </div>
      </header>

      <div className="board-body">
        <div className="canvas-host" ref={hostRef}>
          <canvas ref={canvasRef} />
          {ctl && (
            <>
              <Toolbar ctl={ctl} readOnly={!canEdit(role)} />
              <SessionBar provider={provider} ctl={ctl} userId={user.id} canRun={canEdit(role)} />
              <FollowBanner ctl={ctl} />
              <Shortcuts onTour={() => setTour('on')} />
              <SelectionBar ctl={ctl} scene={scene} role={role} onComment={openComments} onAi={clusterSelection} />
              <CommentPins ctl={ctl} comments={comments.list} onOpen={openComments} />
              {editingId && canEdit(role) && <TextEditor ctl={ctl} provider={provider} scene={scene} id={editingId} onDone={() => setEditingId(null)} />}
              <div className="zoom-controls">
                <button onClick={() => ctl.zoomBy(1 / 1.2)} aria-label="Zoom out">−</button>
                <button onClick={() => ctl.zoomToFit()} title="Zoom to fit (Shift+1)">{Math.round(ctl.cam.zoom * 100)}%</button>
                <button onClick={() => ctl.zoomBy(1.2)} aria-label="Zoom in">+</button>
              </div>
              {!provider.ready && <div className="loading-veil">Loading board…</div>}
            </>
          )}
        </div>
        {ctl && (
          <SidePanel
            tab={panel}
            onTab={setPanel}
            boardId={info.id}
            ctl={ctl}
            scene={scene}
            provider={provider}
            role={role}
            comments={comments}
            canComment={canComment(role)}
          />
        )}
      </div>

      {ctl && provider.ready && tour === 'on' && <Tour onPanel={setPanel} onClose={() => setTour(null)} />}
      {ctl && provider.ready && tour === 'offer' && <TourOffer onStart={() => setTour('on')} onDismiss={() => { markTourSeen(); setTour(null); }} />}
      {sharing && <ShareDialog boardId={info.id} onClose={() => setSharing(false)} />}
      <Toasts />
    </div>
  );
}
