import { describe, expect, it } from 'vitest';
import { castVoices, HOST_VOICE, PLAYER_VOICES, SHOW_NAMES, speakable, voiceById, type Gender } from '@gb/shared';
import { mulberry32 } from '../src/engine/rng.js';

describe('the cast', () => {
  it('has distinct names, none inside another, and a fair split of women and men', () => {
    const names = SHOW_NAMES.map((n) => n.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    for (const a of names) for (const b of names) if (a !== b) expect(b.includes(a), `${a} in ${b}`).toBe(false);
    for (const g of ['female', 'male'] as const) expect(SHOW_NAMES.filter((n) => n.gender === g).length).toBeGreaterThanOrEqual(4);
  });

  it('gives every seat its own voice, matching its gender, and never the host\'s', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rng = mulberry32(seed);
      const genders = Array.from({ length: 4 }, (): Gender | null => (rng() < 0.15 ? null : rng() < 0.5 ? 'female' : 'male'));
      const voices = castVoices(genders, mulberry32(seed));
      expect(new Set(voices).size).toBe(4);
      expect(voices).not.toContain(HOST_VOICE.id);
      genders.forEach((g, i) => {
        if (g) expect(voiceById(voices[i])?.gender, `seed ${seed}`).toBe(g);
      });
    }
  });

  it('has enough voices of each gender for a full table', () => {
    for (const g of ['female', 'male'] as const) expect(PLAYER_VOICES.filter((v) => v.gender === g).length).toBeGreaterThanOrEqual(4);
  });
});

describe('speakable', () => {
  it('writes money out, says shouted words instead of spelling them, and drops emoji and markdown', () => {
    expect(speakable('I have £75k and a KILLER, honestly.')).toBe('I have £75,000 and a Killer, honestly.');
    expect(speakable('£1.5k and £2m, plus £5,000')).toBe('£1,500 and £2,000,000, plus £5,000');
    expect(speakable("Two KILLERS? I'll SPLIT. AI is OK.")).toBe("Two Killers? I'll Split. AI is OK.");
    expect(speakable('**Trust me** 😉 _please_ 🤝🏻')).toBe('Trust me please');
    expect(speakable('  🎉  ')).toBe('');
  });
});
