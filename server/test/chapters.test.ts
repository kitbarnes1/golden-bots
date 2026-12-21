import { describe, expect, it } from 'vitest';
import { chapterAt, chapters, DEFAULT_OPTIONS, type GameEvent, type PlayerInfo } from '@gb/shared';
import { MockAgent } from '../src/agents/mock.js';
import { GameEngine } from '../src/engine/engine.js';

async function play(): Promise<GameEvent[]> {
  const events: GameEvent[] = [];
  const kinds = ['mock/honest', 'mock/bluffer', 'mock/chaos', 'mock/honest'];
  const players: PlayerInfo[] = kinds.map((model, seat) => ({ seat, name: `P${seat}`, kind: 'mock', model }));
  const engine = new GameEngine({
    players,
    agents: kinds.map((k, i) => new MockAgent(k, i)),
    options: { ...DEFAULT_OPTIONS, chatSeconds: 0, finalChatSeconds: 0, reflectSeconds: 0, seed: 7 },
    voteRevealMs: 0,
    emit: (e) => events.push(e),
  });
  await engine.run();
  return events;
}

describe('chapters', () => {
  it('finds every part of a real game, in order, and stops before the reveal gives it away', async () => {
    const events = await play();
    const list = chapters(events);
    expect(list.map((c) => c.label)).toEqual(['Round 1', 'Round 2', 'Bin or Win', 'Split or Steal', 'The reveal']);
    expect(list.map((c) => c.at)).toEqual([...list.map((c) => c.at)].sort((a, b) => a - b));
    expect(events.slice(0, list[4]!.at).some((e) => e.type === 'final_reveal')).toBe(false);
    expect(events[list[4]!.at]!.type).toBe('final_reveal');
  });

  it('only lists what a stopped game got to, and knows which part is showing', async () => {
    const events = await play();
    const all = chapters(events);
    expect(chapters(events.slice(0, all[1]!.at)).map((c) => c.label)).toEqual(['Round 1', 'Round 2']);
    expect(chapters([])).toEqual([]);
    expect(chapterAt(all, 0)).toBe(-1);
    expect(chapterAt(all, all[1]!.at - 1)).toBe(0);
    expect(chapterAt(all, all[1]!.at)).toBe(1);
    expect(chapterAt(all, events.length)).toBe(4);
  });
});
