// The show's cast: the first names AI (and mock) contestants play under, and the voices they speak in.

export type Gender = 'female' | 'male';

/**
 * Show-style first names, tagged so each voice can match its name. None is part
 * of another (models name who they mean, and "Ben" inside "Benji" would be ambiguous).
 */
export const SHOW_NAMES: readonly { name: string; gender: Gender }[] = [
  ...['Ava', 'Cleo', 'Fran', 'Hana', 'Jade', 'Lena', 'Maya', 'Nora', 'Priya', 'Rosa', 'Tess', 'Zara'].map((name) => ({
    name,
    gender: 'female' as const,
  })),
  ...['Ben', 'Dev', 'Ezra', 'Gus', 'Hugo', 'Ivo', 'Kofi', 'Leon', 'Milo', 'Omar', 'Raj', 'Theo'].map((name) => ({
    name,
    gender: 'male' as const,
  })),
];

export interface Voice {
  /** Kokoro voice id, e.g. "bf_emma". */
  id: string;
  gender: Gender;
  accent: 'british' | 'american';
}

/** Kokoro's clearest English voices, for the players. Enough of each gender for a full table. */
export const PLAYER_VOICES: readonly Voice[] = [
  { id: 'bf_emma', gender: 'female', accent: 'british' },
  { id: 'bf_isabella', gender: 'female', accent: 'british' },
  { id: 'af_heart', gender: 'female', accent: 'american' },
  { id: 'af_bella', gender: 'female', accent: 'american' },
  { id: 'af_nicole', gender: 'female', accent: 'american' },
  { id: 'bm_fable', gender: 'male', accent: 'british' },
  { id: 'am_michael', gender: 'male', accent: 'american' },
  { id: 'am_fenrir', gender: 'male', accent: 'american' },
  { id: 'am_puck', gender: 'male', accent: 'american' },
];

/** The host has a voice of their own, never given to a player. */
export const HOST_VOICE: Voice = { id: 'bm_george', gender: 'male', accent: 'british' };

export const ALL_VOICES: readonly Voice[] = [HOST_VOICE, ...PLAYER_VOICES];

/**
 * A different voice for each speaking seat, matching its gender where it has one.
 * `rng` makes it repeatable from the game's seed. Seats without a gender get whatever is left.
 */
export function castVoices(genders: readonly (Gender | null)[], rng: () => number): string[] {
  const pool = shuffleCopy(PLAYER_VOICES, rng);
  const taken = new Set<string>();
  const take = (want: Gender | null) => {
    const voice = pool.find((v) => !taken.has(v.id) && (want === null || v.gender === want)) ?? pool.find((v) => !taken.has(v.id))!;
    taken.add(voice.id);
    return voice.id;
  };
  // The gendered seats choose first, so the ungendered ones can't use up a gender's voices.
  const out: string[] = new Array(genders.length);
  genders.forEach((g, i) => {
    if (g) out[i] = take(g);
  });
  genders.forEach((g, i) => {
    if (!g) out[i] = take(null);
  });
  return out;
}

export function voiceById(id: string | undefined): Voice | undefined {
  return ALL_VOICES.find((v) => v.id === id);
}

function shuffleCopy<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
