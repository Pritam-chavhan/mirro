import type { CanvasController } from '../canvas/controller';

/** Coloured frame around the canvas plus a label while you're following someone. */
export function FollowBanner({ ctl }: { ctl: CanvasController }) {
  if (ctl.following === null) return null;
  const state = ctl.provider.awareness.getStates().get(ctl.following);
  if (!state?.user) return null;
  const presenting = Boolean(state.spotlight);
  return (
    <div className="follow-frame" style={{ ['--ring' as string]: state.user.color }}>
      <div className="follow-label">
        {presenting ? `${state.user.name} is presenting` : `Following ${state.user.name}`}
        <button onClick={() => ctl.stopFollowing()}>{presenting ? 'Look around on my own' : 'Stop'}</button>
      </div>
    </div>
  );
}
