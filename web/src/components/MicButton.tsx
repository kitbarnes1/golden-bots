import { useDictation } from '../lib/useDictation';

interface Props {
  /** The text box's current text; what's heard is added to the end of it. */
  value: string;
  onChange: (text: string) => void;
  /** Called with the full text when the speaker stops, e.g. to send a chat message. */
  onDone?: (text: string) => void;
  disabled?: boolean;
}

/** A microphone button to speak instead of typing. Not shown where the browser can't recognise speech. */
export function MicButton({ value, onChange, onDone, disabled }: Props) {
  const mic = useDictation(value, onChange, onDone);
  if (!mic.supported) return null;
  return (
    <span className="mic">
      <button
        type="button"
        className={`mic__button${mic.listening ? ' mic__button--on' : ''}`}
        aria-pressed={mic.listening}
        aria-label={mic.listening ? 'Stop listening' : 'Speak instead of typing'}
        title={mic.listening ? 'Listening… click to stop' : 'Speak instead of typing'}
        disabled={disabled && !mic.listening}
        onClick={() => (mic.listening ? mic.stop() : mic.start())}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
          <path
            fill="currentColor"
            d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6-3.5a.9.9 0 1 1 1.8 0 7.8 7.8 0 0 1-6.9 7.74V21h2.6a.9.9 0 1 1 0 1.8H8.5a.9.9 0 1 1 0-1.8h2.6v-1.76A7.8 7.8 0 0 1 4.2 11.5a.9.9 0 1 1 1.8 0 6 6 0 0 0 12 0Z"
          />
        </svg>
      </button>
      {mic.listening && <span className="mic__status" role="status">Listening…</span>}
      {mic.problem && !mic.listening && (
        <span className="mic__problem" role="alert">
          {mic.problem}
        </span>
      )}
    </span>
  );
}
