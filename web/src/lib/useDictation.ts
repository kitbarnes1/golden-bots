import { useEffect, useRef, useState } from 'react';
import { speaker } from './voice/speaker';

// The Web Speech API's recogniser. TypeScript's DOM types don't include it yet.
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionClass = new () => Recognition;

function recogniser(): RecognitionClass | null {
  if (typeof window === 'undefined' || !window.isSecureContext) return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const PROBLEMS: Record<string, string> = {
  'not-allowed': "The microphone is blocked. Allow it in your browser's settings for this site, or type instead.",
  'service-not-allowed': "Your browser won't do speech recognition here. Type instead.",
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs an internet connection.',
};

/**
 * Speak instead of typing, with the browser's own speech recognition (Chrome, Edge
 * and Safari; not Firefox). Words are added to `text` as they're heard, and `onDone`
 * gets the whole thing when the speaker stops. The AI voices are hushed meanwhile,
 * so the microphone doesn't hear them.
 */
export function useDictation(text: string, onText: (text: string) => void, onDone?: (text: string) => void) {
  const Recogniser = recogniser();
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const current = useRef<Recognition | null>(null);
  const latest = useRef({ text, onText, onDone });
  latest.current = { text, onText, onDone };

  useEffect(() => () => current.current?.abort(), []);

  const start = () => {
    if (!Recogniser || current.current) return;
    const before = latest.current.text.trim();
    const join = (heard: string) => [before, heard.trim()].filter(Boolean).join(' ');
    const r = new Recogniser();
    r.lang = 'en-GB';
    r.interimResults = true;
    r.continuous = false;
    let heard = '';
    r.onresult = (e) => {
      heard = Array.from(e.results, (res) => res[0]?.transcript ?? '').join('');
      latest.current.onText(join(heard));
    };
    r.onerror = (e) => {
      // Saying nothing, or stopping it on purpose, isn't a problem to report.
      if (e.error !== 'no-speech' && e.error !== 'aborted') setProblem(PROBLEMS[e.error] ?? "Couldn't make that out. Try again, or type instead.");
    };
    r.onend = () => {
      current.current = null;
      setListening(false);
      speaker.release();
      if (heard.trim()) latest.current.onDone?.(join(heard));
    };
    current.current = r;
    setProblem(null);
    setListening(true);
    speaker.hold();
    try {
      r.start();
    } catch {
      r.onend();
    }
  };

  return { supported: Recogniser !== null, listening, problem, start, stop: () => current.current?.stop() };
}
