import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Icon } from './Icon';

export const VIDEO_LENGTH = '3:39';

/** Where each part of the film starts, in seconds. */
export const CHAPTERS: { at: number; title: string }[] = [
  { at: 0, title: 'What Mirro is' },
  { at: 16.2, title: 'Templates' },
  { at: 25.2, title: 'Live together' },
  { at: 41.8, title: 'The canvas' },
  { at: 67.4, title: 'AI: notes into themes' },
  { at: 81.6, title: 'AI: words into diagrams' },
  { at: 95.3, title: 'Voice to notes' },
  { at: 101.6, title: 'Mermaid import' },
  { at: 109.6, title: 'Run the meeting' },
  { at: 133.2, title: 'Works offline' },
  { at: 143.3, title: 'Version history' },
  { at: 150.5, title: 'Comments and mentions' },
  { at: 158.8, title: 'Roles and share links' },
  { at: 168.5, title: 'Export' },
  { at: 175.4, title: '2,000 objects' },
  { at: 182.8, title: 'Under the hood' },
];

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export interface VideoHandle { playFrom(seconds: number): void }

/** Nothing but the poster is downloaded until someone presses play (the film is 22 MB). */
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
