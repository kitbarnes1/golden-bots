import { HOST_VOICE, type GameEvent, type Mood, type PlayerInfo } from '@gb/shared';
import type { Line } from './speaker';

/** Games from before voices were cast: a mix by seat, so the four players still sound different. */
const OLD_GAME_VOICES = ['bf_emma', 'bm_fable', 'af_heart', 'am_michael'];

/** The voice a player speaks in, or null if they don't get one (humans speak for themselves). */
export function voiceOf(p: PlayerInfo | undefined): string | null {
  if (!p || p.kind === 'human') return null;
  return p.voice ?? OLD_GAME_VOICES[p.seat % OLD_GAME_VOICES.length]!;
}

/**
 * What to read aloud for an event, if anything: the host, claims, table talk, remarks
 * while picking balls and exit interviews. A viewer never hears their own lines.
 */
export function lineFor(e: GameEvent | undefined, players: PlayerInfo[], viewerSeat?: number): Line | null {
  const said = sayingOf(e);
  if (!e || !said) return null;
  if (said.seat === 'host') return { ...said, voice: HOST_VOICE.id, chatter: false, seq: e.seq };
  if (said.seat === viewerSeat) return null;
  const voice = voiceOf(players[said.seat]);
  // Table talk and interviews can be skipped if a live game's voices fall behind.
  return voice ? { ...said, voice, chatter: e.type === 'speech' || e.type === 'interview', seq: e.seq } : null;
}

export interface Saying {
  /** A seat, or the host. */
  seat: number | 'host';
  /** Who it's said to: a seat, or null for everyone. */
  to: number | null;
  text: string;
  /** How it's said, if known. */
  mood?: Mood;
}

/** Who says what to whom in an event, if anyone does: the host, claims, table talk, remarks while picking balls and exit interviews. */
export function sayingOf(e: GameEvent | undefined): Saying | null {
  if (!e) return null;
  const mood = (m: Mood | undefined) => (m ? { mood: m } : {});
  if (e.type === 'host') return e.text ? { seat: 'host', to: null, text: e.text, ...mood(e.mood) } : null;
  if (e.type === 'claim' || e.type === 'ball_picked') return e.say ? { seat: e.seat, to: null, text: e.say, ...mood(e.mood) } : null;
  if (e.type === 'speech') return e.say ? { seat: e.seat, to: e.to ?? null, text: e.say, ...mood(e.mood) } : null;
  if (e.type === 'interview') {
    const { say, mood: given, sawItComing } = e.answers;
    // Voted off (in a game from before moods): put out if they didn't see it coming, down if they did.
    const out: Mood | undefined = e.when === 'eliminated' ? (sawItComing === false ? 'annoyed' : 'sad') : undefined;
    return say ? { seat: e.seat, to: null, text: say, ...mood(given ?? out) } : null;
  }
  return null;
}
