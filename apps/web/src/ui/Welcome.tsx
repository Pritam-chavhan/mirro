import { useRef } from 'react';
import { Icon, type IconName } from './Icon';
import { IntroVideo, VIDEO_LENGTH, type VideoHandle } from './IntroVideo';

const FEATURES: { icon: IconName; title: string; text: string; at: number }[] = [
  { icon: 'cursor', title: 'Work together', text: 'See every cursor live. Two people can even type in one note.', at: 25.2 },
  { icon: 'rect', title: 'Draw anything', text: 'Notes, shapes, text, frames, and arrows that stay attached.', at: 41.8 },
  { icon: 'sparkle', title: 'Ask the AI', text: 'Notes into themes, words into diagrams, boards into action items.', at: 67.4 },
  { icon: 'mic', title: 'Talk or paste', text: 'Say it and it becomes a note. Paste Mermaid and get shapes.', at: 95.3 },
  { icon: 'timer', title: 'Run the meeting', text: 'Shared timer, secret dot votes, and Present.', at: 109.6 },
  { icon: 'wifiOff', title: 'Keep going offline', text: 'Edits wait on your device and merge when you’re back.', at: 133.2 },
  { icon: 'history', title: 'Go back in time', text: 'Restore any version. Even a restore can be undone.', at: 143.3 },
  { icon: 'comment', title: 'Comment and mention', text: 'Pin a comment to anything and @mention a teammate.', at: 150.5 },
  { icon: 'link', title: 'Share and export', text: 'Links for editors, commenters and viewers. PNG, SVG, PDF.', at: 158.8 },
];

/** First thing a new person sees on the home page. Part of the page, not a pop-up, so it never blocks anyone. */
export function Welcome({ name, starting, onTour, onClose }: { name?: string; starting: boolean; onTour: () => void; onClose: () => void }) {
  const film = useRef<VideoHandle>(null);
  return (
    <section className="welcome" aria-label="Welcome to Mirro">
      <button className="icon welcome-close" onClick={onClose} aria-label="Hide the introduction" title="Hide (you can bring it back from the top bar)"><Icon name="close" size={16} /></button>
      <div className="welcome-top">
        <IntroVideo ref={film} />
        <div className="welcome-text">
          <h1>Hi{name ? ` ${name.split(' ')[0]}` : ''}, this is Mirro.</h1>
          <p>One board where your whole team thinks at the same time, and an AI facilitator that turns the mess into a plan.</p>
          <button className="primary big" onClick={onTour} disabled={starting}>{starting ? 'Setting up your practice board…' : 'Show me around'}</button>
          <p className="muted small">A one-minute tour of every button, on a practice board you can’t break. Or watch the film ({VIDEO_LENGTH}).</p>
        </div>
      </div>
      <ul className="features">
        {FEATURES.map((f) => (
          <li key={f.title}>
            <button onClick={() => film.current?.playFrom(f.at)} title="Play this part of the film">
              <span className="feature-icon"><Icon name={f.icon} size={18} /></span>
              <span><strong>{f.title}</strong><span className="muted">{f.text}</span></span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
