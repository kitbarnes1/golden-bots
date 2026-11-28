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
  if (!e) return null;
  if (e.type === 'host') return { text: e.text, voice: HOST_VOICE.id, chatter: false };
  const said =
    e.type === 'claim' || e.type === 'ball_picked'
      ? { seat: e.seat, text: e.say, chatter: false }
      : e.type === 'speech'
        ? { seat: e.seat, text: e.say, chatter: true }
        : null;
  if (!said?.text || said.seat === viewerSeat) return null;
  const voice = voiceOf(players[said.seat]);
  return voice ? { text: said.text, voice, chatter: said.chatter } : null;
}
