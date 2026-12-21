import type { GameEvent } from './events.js';

/** A part of the show a replay can jump to. */
export interface Chapter {
  label: string;
  /** How many events to show: the replay opens with this many already on screen. */
  at: number;
}

/** The parts of a game, in order. Only the ones it got to: a stopped game may have just the first. */
export function chapters(events: GameEvent[]): Chapter[] {
  const out: Chapter[] = [];
  events.forEach((e, i) => {
    if (e.type === 'round_started') out.push({ label: e.stage === 'r1' ? 'Round 1' : 'Round 2', at: i + 1 });
    else if (e.type === 'bin_or_win_started') out.push({ label: 'Bin or Win', at: i + 1 });
    else if (e.type === 'final_started') out.push({ label: 'Split or Steal', at: i + 1 });
    // Stops just short, so the choices are still to come.
    else if (e.type === 'final_reveal') out.push({ label: 'The reveal', at: i });
  });
  return out;
}

/** The chapter being shown with this many events on screen, or -1 before the first. */
export function chapterAt(list: Chapter[], shown: number): number {
  let current = -1;
  for (let i = 0; i < list.length; i++) if (list[i]!.at <= shown) current = i;
  return current;
}
