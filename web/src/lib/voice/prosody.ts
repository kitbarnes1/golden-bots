import type { Mood } from '@gb/shared';

/**
 * How a mood changes a voice. Kokoro has no setting for feelings, so a line's mood
 * comes through in how fast, how high and how loud it's said. Speed 1, pitch 0
 * (semitones) and gain 1 are the voice as cast. The changes are kept small, since
 * anything more stops sounding like the same person.
 */
export interface Prosody {
  speed: number;
  pitch: number;
  gain: number;
}

const NEUTRAL: Prosody = { speed: 1, pitch: 0, gain: 1 };

const PROSODY: Record<Mood, Prosody> = {
  calm: NEUTRAL,
  confident: { speed: 1.02, pitch: -0.5, gain: 1.05 },
  cheerful: { speed: 1.06, pitch: 1, gain: 1.05 },
  excited: { speed: 1.12, pitch: 1.5, gain: 1.15 },
  nervous: { speed: 1.1, pitch: 1, gain: 0.85 },
  annoyed: { speed: 1.07, pitch: -0.5, gain: 1.15 },
  angry: { speed: 1.12, pitch: 0.5, gain: 1.25 },
  sad: { speed: 0.88, pitch: -1.5, gain: 0.8 },
  shocked: { speed: 1.04, pitch: 2, gain: 1.15 },
};

export const prosodyOf = (mood: Mood | undefined): Prosody => (mood ? PROSODY[mood] : NEUTRAL);

/** Playback rate for a pitch shift: up a semitone plays about 6% faster. */
export const rateFor = (semitones: number): number => 2 ** (semitones / 12);

/**
 * The text as it should be voiced. Strong feelings end their sentences with an exclamation
 * mark, which the natural voices say with more force (a full stop at the end of a
 * sentence, not in "£1.5" or an ellipsis).
 */
export function inMood(text: string, mood: Mood | undefined): string {
  if (mood !== 'angry' && mood !== 'excited' && mood !== 'shocked') return text;
  return text.replace(/(?<!\.)\.(?=\s|$)/g, '!');
}
