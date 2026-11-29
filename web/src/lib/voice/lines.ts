import { HOST_VOICE, type GameEvent, type PlayerInfo } from '@gb/shared';
import type { Line } from './speaker';

/** Games from before voices were cast: a mix by seat, so the four players still sound different. */
const OLD_GAME_VOICES = ['bf_emma', 'bm_fable', 'af_heart', 'am_michael'];

/** The voice a player speaks in, or null if they don't get one (humans speak for themselves). */
export function voiceOf(p: PlayerInfo | undefined): string | null {
  if (!p || p.kind === 'human') return null;
  return p.voice ?? OLD_GAME_VOICES[p.seat % OLD_GAME_VOICES.length]!;
}

/**
 * What to read aloud for an event, if anything: the host, claims, table talk
 * and remarks while picking balls. A viewer never hears their own lines.
 */
export function lineFor(e: GameEvent | undefined, players: PlayerInfo[], viewerSeat?: number): Line | null {
  const said = sayingOf(e);
  if (!e || !said) return null;
  if (said.seat === 'host') return { text: said.text, voice: HOST_VOICE.id, chatter: false, seat: 'host', to: null, seq: e.seq };
  if (said.seat === viewerSeat) return null;
  const voice = voiceOf(players[said.seat]);
  return voice ? { ...said, voice, chatter: e.type === 'speech', seq: e.seq } : null;
}

export interface Saying {
  /** A seat, or the host. */
  seat: number | 'host';
  /** Who it's said to: a seat, or null for everyone. */
  to: number | null;
  text: string;
}

/** Who says what to whom in an event, if anyone does: the host, claims, table talk and remarks while picking balls. */
export function sayingOf(e: GameEvent | undefined): Saying | null {
  if (!e) return null;
  if (e.type === 'host') return e.text ? { seat: 'host', to: null, text: e.text } : null;
  if (e.type === 'claim' || e.type === 'ball_picked') return e.say ? { seat: e.seat, to: null, text: e.say } : null;
  if (e.type === 'speech') return e.say ? { seat: e.seat, to: e.to ?? null, text: e.say } : null;
  return null;
}
