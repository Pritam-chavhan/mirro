import { useEffect, useRef, useState } from 'react';
import type { CanvasController } from '../canvas/controller';
import { Icon } from './Icon';
import { toast } from './Toasts';

// The Web Speech API is still prefixed in Chrome and missing in Firefox.
type SpeechRecognitionCtor = new () => {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: (e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
  onend: () => void;
  onerror: (e: { error: string }) => void;
  start(): void;
  stop(): void;
};
const Recognition: SpeechRecognitionCtor | undefined =
  (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

/**
 * Bonus: talk, and each sentence becomes a sticky. Runs entirely in the browser,
 * notes are placed in a row from the middle of the screen.
 */
export function VoiceNotes({ ctl }: { ctl: CanvasController }) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const rec = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const placed = useRef(0);

  // leaving the panel must not leave the microphone on
  useEffect(() => () => rec.current?.stop(), []);

  if (!Recognition) {
    return (
      <section className="ai-action">
        <h4>Voice to sticky notes</h4>
        <p className="muted small">This browser has no speech recognition. Chrome, Edge and Safari do.</p>
      </section>
    );
  }

  function start() {
    const r = new Recognition!();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || 'en-IN';
    const origin = ctl.viewportCenter();
    placed.current = 0;
    r.onresult = (e) => {
      let live = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const text = res[0].transcript.trim();
        if (!res.isFinal) {
          live += text + ' ';
          continue;
        }
        if (!text) continue;
        const n = placed.current++;
        ctl.create('sticky', origin.x - 300 + (n % 4) * 200, origin.y - 100 + Math.floor(n / 4) * 160, undefined, undefined, {
          text: capitalise(text),
        });
      }
      setInterim(live);
    };
    r.onend = () => {
      setListening(false);
      setInterim('');
    };
    r.onerror = (e) => {
      setListening(false);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Allow the microphone for this site, then try again');
      else if (e.error === 'network') toast('Speech recognition needs an internet connection');
      else if (e.error === 'audio-capture') toast('No microphone found');
    };
    r.start();
    rec.current = r;
    setListening(true);
  }

  return (
    <section className="ai-action">
      <h4>Voice to sticky notes</h4>
      <button className={listening ? 'danger' : 'secondary'} onClick={() => (listening ? rec.current?.stop() : start())}>
        <Icon name="mic" size={16} /> {listening ? 'Stop listening' : 'Start talking'}
      </button>
      {listening && <p className="muted small">{interim || 'Each sentence you say becomes a note…'}</p>}
    </section>
  );
}

const capitalise = (s: string) => s[0].toUpperCase() + s.slice(1);
