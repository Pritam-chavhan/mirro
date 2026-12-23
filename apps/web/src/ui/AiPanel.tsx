import { useEffect, useState } from 'react';
import { canEdit, type AiJobStatus, type BoardEvent, type Role } from '@mirro/shared';
import { api, session } from '../lib/api';
import type { CanvasController } from '../canvas/controller';
import type { Scene } from '../canvas/scene';
import type { BoardProvider } from '../sync/provider';
import { timeAgo } from '../lib/time';
import { Icon } from './Icon';
import { VoiceNotes } from './VoiceNotes';
import { toast } from './Toasts';

interface Job {
  id: string;
  kind: string;
  status: AiJobStatus | 'ready' | 'applying';
  progress: number;
  message: string | null;
  created_at: string;
  requested_by: string;
  requested_by_name: string;
}

const EXAMPLES = [
  'Draw the architecture of a URL shortener',
  'Checkout flow for a food delivery app with payments and order tracking',
  'Mobile app -> API gateway -> Auth service; API gateway -> Feed service -> Redis',
];

const MERMAID_EXAMPLE = `flowchart LR
  user([User]) --> api[API]
  api -->|reads| db[(Postgres)]
  api --> cache[(Redis)]`;

/** Not AI at all, which is the point: instant, offline, and exact. */
function MermaidImport({ ctl }: { ctl: CanvasController }) {
  const [code, setCode] = useState('');
  return (
    <section className="ai-action">
      <h4>Diagram from Mermaid code</h4>
      <p className="muted small">Paste a <code>flowchart</code> from your docs, or just paste it onto the canvas. No AI involved, so it's instant and works offline.</p>
      <textarea value={code} onChange={(e) => setCode(e.target.value)} rows={4} placeholder={MERMAID_EXAMPLE} spellCheck={false} className="mono" />
      <div className="row gap-s">
        <button className="secondary" disabled={!code.trim()} onClick={() => {
          const n = ctl.importMermaid(code);
          if (n) { toast(`Imported ${n} objects. Ctrl+Z to undo.`); setCode(''); } else toast("That doesn't look like a Mermaid flowchart (it should start with flowchart or graph)");
        }}>Import</button>
        <button className="chip" onClick={() => setCode(MERMAID_EXAMPLE)}>Example</button>
      </div>
    </section>
  );
}

const KIND_LABEL: Record<string, string> = { cluster: 'Clustering', diagram: 'Diagram', summary: 'Summary', critique: 'Design review' };

export function AiPanel({ boardId, ctl, scene, provider, role }: {
  boardId: string; ctl: CanvasController; scene: Scene; provider: BoardProvider; role: Role;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [prompt, setPrompt] = useState('');
  const editable = canEdit(role);

  const load = () => api<{ jobs: Job[] }>('GET', `/boards/${boardId}/ai/jobs`).then((r) => setJobs(r.jobs));
  useEffect(() => { void load(); }, [boardId]);
  useEffect(() => provider.onEvent((e: BoardEvent) => {
    if (e.kind !== 'ai_job') return;
    setJobs((js) => {
      const known = js.some((j) => j.id === e.jobId);
      if (!known) void load();
      return js.map((j) => (j.id === e.jobId ? { ...j, status: e.status, progress: e.progress, message: e.message ?? j.message } : j));
    });
  }), [provider]);

  const selectedStickies = [...ctl.selected].filter((id) => scene.get(id)?.type === 'sticky');
  const everySticky = scene.list().filter((o) => o.type === 'sticky' && o.text.trim());
  // nothing selected = the whole board, which is what people usually want after a brainstorm
  const toCluster = selectedStickies.length ? selectedStickies : everySticky.map((o) => o.id).slice(0, 300);

  async function run(body: object) {
    try {
      await api('POST', `/boards/${boardId}/ai`, body);
      void load();
    } catch (err) {
      toast((err as Error).message);
    }
  }

  async function revert(job: Job) {
    try {
      await api('POST', `/boards/${boardId}/ai/jobs/${job.id}/revert`);
    } catch (err) {
      toast((err as Error).message);
    }
  }

  return (
    <div className="ai-panel">
      {!editable && <p className="muted small">You can watch the facilitator here. Editors can run it.</p>}

      <section className="ai-action">
        <h4>Cluster notes into themes</h4>
        <p className="muted small">Select the notes you want, or select nothing to use them all. Notes move into labelled frames.</p>
        <button
          className="primary"
          disabled={!editable || toCluster.length < 2}
          onClick={() => run({ kind: 'cluster', objectIds: toCluster })}
        >
          <Icon name="sparkle" size={16} />
          {toCluster.length < 2 ? (selectedStickies.length ? 'Select one more note' : 'Add 2+ notes first')
            : selectedStickies.length ? `Cluster ${toCluster.length} selected notes` : `Cluster all ${toCluster.length} notes`}
        </button>
      </section>

      <section className="ai-action">
        <h4>Text to diagram</h4>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe a system or flow…"
          rows={3}
          disabled={!editable}
        />
        <div className="examples">
          {EXAMPLES.map((ex) => <button key={ex} className="chip" onClick={() => setPrompt(ex)} disabled={!editable}>{ex.length > 38 ? ex.slice(0, 36) + '…' : ex}</button>)}
        </div>
        <button
          className="primary"
          disabled={!editable || prompt.trim().length < 3}
          onClick={() => { void run({ kind: 'diagram', prompt, at: ctl.viewportCenter() }); setPrompt(''); }}
        >
          <Icon name="sparkle" size={16} /> Draw it
        </button>
      </section>

      <section className="ai-action row-actions">
        <button className="secondary" disabled={!editable} onClick={() => run({ kind: 'summary' })}>Summarize board</button>
        <button className="secondary" disabled={!editable} onClick={() => run({ kind: 'critique', objectIds: [...ctl.selected] })} title="Leaves review comments on your architecture">
          Critique my design
        </button>
      </section>

      {editable && <MermaidImport ctl={ctl} />}
      {editable && <VoiceNotes ctl={ctl} />}

      <section>
        <h4>Recent runs</h4>
        {jobs.length === 0 && <p className="muted small">Nothing yet. Results land on the board for everyone, and the person who ran it can undo with Ctrl+Z.</p>}
        <ul className="jobs">
          {jobs.map((j) => (
            <li key={j.id} className={`job job-${j.status}`}>
              <div className="row between">
                <strong>{KIND_LABEL[j.kind] ?? j.kind}</strong>
                <span className="muted small">{j.requested_by === session.user?.id ? 'you' : j.requested_by_name} · {timeAgo(j.created_at)}</span>
              </div>
              {(j.status === 'queued' || j.status === 'running' || j.status === 'ready' || j.status === 'applying') && (
                <div className="progress"><span style={{ width: `${Math.max(5, j.progress)}%` }} /></div>
              )}
              {j.message && <p className="small">{j.message}</p>}
              {j.status === 'done' && editable && (
                <button className="link" onClick={() => revert(j)}>Revert for everyone</button>
              )}
              {j.status === 'reverted' && <span className="muted small">Reverted</span>}
              {j.status === 'failed' && <span className="error small">Failed</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
