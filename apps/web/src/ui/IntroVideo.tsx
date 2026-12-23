import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Icon } from './Icon';

export const VIDEO_LENGTH = '2:59';

/** Where each part of the film starts, in seconds. */
export const CHAPTERS: { at: number; title: string }[] = [
  { at: 0, title: 'What Mirro is' },
  { at: 15.7, title: 'First visit' },
  { at: 20.7, title: 'Templates' },
  { at: 26.6, title: 'Live together' },
  { at: 40.4, title: 'The canvas' },
  { at: 58.1, title: 'AI: notes into themes' },
  { at: 71.3, title: 'AI: words into diagrams' },
  { at: 79, title: 'AI: design critique' },
  { at: 84.6, title: 'Voice to notes' },
  { at: 89.5, title: 'Mermaid import' },
  { at: 94.9, title: 'Run the meeting' },
  { at: 108.5, title: 'AI: board into action items' },
  { at: 113.3, title: 'Works offline' },
  { at: 120.8, title: 'Version history' },
  { at: 127.4, title: 'Comments and mentions' },
  { at: 133.5, title: 'Roles and share links' },
  { at: 142.4, title: 'Export' },
  { at: 147.2, title: '2,000 objects' },
  { at: 151, title: 'Under the hood' },
];

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export interface VideoHandle { playFrom(seconds: number): void }

/** Nothing but the poster is downloaded until someone presses play (the film is 25 MB). */
export const IntroVideo = forwardRef<VideoHandle>(function IntroVideo(_, ref) {
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);

  const playFrom = (seconds: number) => {
    const v = video.current!;
    setStarted(true);
    const go = () => {
      v.currentTime = seconds;
      void v.play().catch(() => {}); // blocked autoplay: the controls are right there
    };
    if (v.readyState >= HTMLMediaElement.HAVE_METADATA) go();
    else {
      v.addEventListener('loadedmetadata', go, { once: true });
      v.load();
      v.preload = 'auto';
    }
    v.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  useImperativeHandle(ref, () => ({ playFrom }));

  return (
    <div className="intro-video">
      <video ref={video} src="/video/mirro-tour.mp4" poster="/video/poster.jpg"
        controls={started} playsInline preload="none" aria-label={`Mirro in ${VIDEO_LENGTH}: every feature, with captions`} />
      {!started && (
        <button onClick={() => playFrom(0)} aria-label={`Play the film, ${VIDEO_LENGTH}`}>
          <span><Icon name="play" size={22} /></span>
          <em>{VIDEO_LENGTH}</em>
        </button>
      )}
    </div>
  );
});
