import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { session } from '../lib/api';
import { CHAPTERS, clock, IntroVideo, type VideoHandle } from '../ui/IntroVideo';
import { Logo } from '../ui/Logo';

/** Public page with the product film, so it can be shared without an account. */
export function WatchPage() {
  const film = useRef<VideoHandle>(null);
  return (
    <div className="dash watch">
      <header className="dash-top">
        <Link to="/" className="home"><Logo /></Link>
        <Link to="/" className="primary">{session.token ? 'Go to my boards' : 'Try it, no sign-up'}</Link>
      </header>
      <h1>From ten opinions to one plan</h1>
      <div className="watch-body">
        <IntroVideo ref={film} />
        <ol className="chapters" aria-label="Chapters">
          {CHAPTERS.map((c) => (
            <li key={c.at}><button onClick={() => film.current?.playFrom(c.at)}><span className="muted">{clock(c.at)}</span>{c.title}</button></li>
          ))}
        </ol>
      </div>
    </div>
  );
}
