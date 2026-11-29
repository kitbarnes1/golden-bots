import type { CSSProperties } from 'react';
import type { PlayerInfo } from '@gb/shared';
import { SEAT_COLORS } from '../lib/gameState';

/** Who's talking (a seat, or the host), to whom (a seat, or null for everyone), and in which event. */
export interface Talk {
  seat: number | 'host';
  to: number | null;
  seq: number;
  /** Being heard right now (voices on), rather than just the latest thing said (voices off). */
  audible: boolean;
}

/** One seat's part in it: talking (to someone, or everyone), or being talked to. */
export interface SeatTalk {
  /** This seat is talking: "everyone", a name, or "you". */
  to?: string;
  /** This seat is being talked to, by this player, in their colour. */
  from?: { name: string; color: string };
  audible: boolean;
}

export function seatTalk(talk: Talk | null, seat: number, players: PlayerInfo[], viewerSeat?: number): SeatTalk | undefined {
  if (!talk || talk.seat === 'host') return undefined;
  if (talk.seat === seat) {
    const to = talk.to === null ? 'everyone' : talk.to === viewerSeat ? 'you' : (players[talk.to]?.name ?? 'someone');
    return { to, audible: talk.audible };
  }
  if (talk.to === seat) {
    return {
      from: { name: players[talk.seat]?.name ?? 'someone', color: SEAT_COLORS[talk.seat % SEAT_COLORS.length]! },
      audible: talk.audible,
    };
  }
  return undefined;
}

/** Class modifiers for a seat's card: `${base}--talking` or `${base}--addressed`. */
export function talkClass(talk: SeatTalk | undefined, base: string): string {
  if (talk?.to !== undefined) return ` ${base}--talking`;
  if (talk?.from) return ` ${base}--addressed`;
  return '';
}

/** The talker's colour, for the ring round whoever they're talking to. */
export function talkStyle(talk: SeatTalk | undefined): CSSProperties {
  return talk?.from ? ({ '--talker': talk.from.color } as CSSProperties) : {};
}

/** Bars that bounce while someone's voice is heard, in place of their name's dot. Still when voices are off. */
export function VoiceBars({ still = false }: { still?: boolean }) {
  return (
    <span className={`voicebars${still ? ' voicebars--still' : ''}`} aria-hidden>
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

/** By the name: who the talker is talking to ("to everyone", "to Ava"), or who's talking to this seat ("from Cleo"). */
export function TalkTag({ talk }: { talk: SeatTalk }) {
  if (talk.to !== undefined) return <span className="talk-tag">to {talk.to}</span>;
  if (!talk.from) return null;
  return <span className="talk-tag talk-tag--from">from {talk.from.name}</span>;
}
