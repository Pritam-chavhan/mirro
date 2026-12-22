import { useEffect, useReducer, useRef } from 'react';
import {
  clearVotes, sessionOf, votesOf, votesUsedBy, type TimerState, type VotingState,
} from '@mirro/shared';
import type { BoardProvider } from '../sync/provider';
import type { CanvasController } from '../canvas/controller';
import { serverNow, syncClock } from '../lib/clock';
import { toast } from './Toasts';

const PRESETS = [1, 3, 5, 10];

/**
 * The facilitation strip at the top of the board: a shared countdown and dot voting.
 * Both live in the CRDT (see packages/shared/src/session.ts), so everyone sees the
 * same timer and the same vote state, including people who join halfway through.
 */
export function SessionBar({ provider, ctl, userId, canRun }: {
  provider: BoardProvider; ctl: CanvasController; userId: string; canRun: boolean;
}) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const session = sessionOf(provider.doc);
  const timer = session.get('timer') as TimerState | undefined;
  const voting = session.get('voting') as VotingState | undefined;
  const announced = useRef<number | null>(null);

  useEffect(() => {
    void syncClock();
    const votes = votesOf(provider.doc);
    session.observe(rerender);
    votes.observeDeep(rerender);
    return () => {
      session.unobserve(rerender);
      votes.unobserveDeep(rerender);
    };
  }, [provider]);

  // tick while a countdown is running
  useEffect(() => {
    if (!timer?.endsAt) return;
    const id = window.setInterval(rerender, 250);
    return () => window.clearInterval(id);
  }, [timer?.endsAt]);

  // let the canvas know so clicks on notes become votes
  useEffect(() => {
    ctl.voting = voting?.active ? { perPerson: voting.perPerson } : null;
    ctl.invalidate();
  }, [ctl, voting?.active, voting?.perPerson]);

  const left = timer?.endsAt ? Math.max(0, timer.endsAt - serverNow()) : timer?.pausedLeft ?? null;
  useEffect(() => {
    if (timer?.endsAt && left === 0 && announced.current !== timer.endsAt) {
      announced.current = timer.endsAt;
      chime();
      toast("Time's up");
    }
  }, [left, timer?.endsAt]);

  const setTimer = (t: TimerState | null) => provider.edit(() => (t ? session.set('timer', t) : session.delete('timer')));
  const start = (minutes: number) =>
    setTimer({ endsAt: serverNow() + minutes * 60_000, pausedLeft: null, duration: minutes * 60_000, startedBy: userId });
  const pause = () => timer && left !== null && setTimer({ ...timer, endsAt: null, pausedLeft: left });
  const resume = () => timer?.pausedLeft && setTimer({ ...timer, endsAt: serverNow() + timer.pausedLeft, pausedLeft: null });
  const addMinute = () =>
    timer && setTimer(timer.endsAt ? { ...timer, endsAt: timer.endsAt + 60_000 } : { ...timer, pausedLeft: (timer.pausedLeft ?? 0) + 60_000 });

  const startVoting = () => provider.edit(() => session.set('voting', { active: true, perPerson: 3, startedBy: userId }));
  const endVoting = () => voting && provider.edit(() => session.set('voting', { ...voting, active: false }));
  const resetVoting = () => provider.edit(() => {
    clearVotes(provider.doc);
    session.delete('voting');
  });

  const dotsLeft = voting ? voting.perPerson - votesUsedBy(provider.doc, userId) : 0;
  const running = Boolean(timer?.endsAt) && left !== 0;

  return (
    <div className="session-bar" role="toolbar" aria-label="Facilitation">
      <div className="session-group">
        {timer && left !== null ? (
          <>
            <span className={`clock ${left === 0 ? 'done' : left < 30_000 && running ? 'soon' : ''}`}>{fmt(left)}</span>
            {canRun && (running
              ? <button onClick={pause}>Pause</button>
              : left > 0 && <button onClick={resume}>Resume</button>)}
            {canRun && <button onClick={addMinute}>+1 min</button>}
            {canRun && <button onClick={() => setTimer(null)} aria-label="Stop timer">✕</button>}
          </>
        ) : canRun ? (
          <>
            <span className="label">Timer</span>
            {PRESETS.map((m) => <button key={m} onClick={() => start(m)}>{m}m</button>)}
          </>
        ) : null}
      </div>

      {canRun && (
        <div className="session-group">
          <button className={ctl.spotlight ? 'on' : ''} onClick={() => ctl.setSpotlight(!ctl.spotlight)}
            title="Everyone's screen follows yours until you stop">
            {ctl.spotlight ? 'Stop presenting' : 'Present'}
          </button>
        </div>
      )}

      <div className="session-group">
        {voting?.active ? (
          <>
            <span className="label vote-live">Voting · {dotsLeft} of {voting.perPerson} dots left</span>
            <span className="hint">Shift+click undoes a dot</span>
            {canRun && <button onClick={endVoting}>Reveal results</button>}
          </>
        ) : voting ? (
          <>
            <span className="label">Results shown</span>
            {canRun && <button onClick={startVoting}>Vote again</button>}
            {canRun && <button onClick={resetVoting}>Clear</button>}
          </>
        ) : canRun ? (
          <button onClick={startVoting}>Start dot voting</button>
        ) : null}
      </div>
    </div>
  );
}

function fmt(ms: number) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A short two-note chime, made with WebAudio so there's no sound file to ship. */
function chime() {
  try {
    const ctx = new AudioContext();
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + i * 0.18 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.18);
      osc.stop(ctx.currentTime + i * 0.18 + 0.4);
    });
  } catch {
    // no audio, the toast still shows
  }
}
