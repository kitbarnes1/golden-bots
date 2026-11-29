// Turning what's said on the show into text that reads well aloud.

/**
 * Text for a voice to read: money shorthand written out ("£75k" is "£75,000"),
 * shouted words in normal case so they're said, not spelled ("KILLER" is
 * "Killer"), and emoji and markdown stripped. Empty if nothing's left to say.
 */
export function speakable(text: string): string {
  return (
    text
      // £1.5k, £75K, £2m: money in full, which the voices read as words.
      .replace(/£\s?(\d+(?:\.\d+)?)\s?([kKmM])\b/g, (_, n: string, unit: string) => {
        const value = Math.round(Number(n) * (unit.toLowerCase() === 'k' ? 1_000 : 1_000_000));
        return `£${value.toLocaleString('en-GB')}`;
      })
      // Words in capitals (three letters or more, so "AI" and "OK" stay as they are).
      .replace(/\b[A-Z]{3,}(?:'?S)?\b/g, (w) => w.charAt(0) + w.slice(1).toLowerCase())
      // **bold**, *stress*, _stress_ and `code`.
      .replace(/[*_`]+/g, '')
      // Emoji, pictographs, skin tones, and the joiners and variation selectors between them.
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * How a line is said. AI contestants give one with everything they say out loud,
 * and the voices change speed, pitch and loudness to match.
 */
export const MOODS = ['calm', 'confident', 'cheerful', 'excited', 'nervous', 'annoyed', 'angry', 'sad', 'shocked'] as const;
export type Mood = (typeof MOODS)[number];

/** Words models use for the same thing, mapped onto the moods above. */
const MOOD_WORDS: Record<string, Mood> = {
  neutral: 'calm',
  relaxed: 'calm',
  measured: 'calm',
  sincere: 'calm',
  assured: 'confident',
  smug: 'confident',
  determined: 'confident',
  defiant: 'confident',
  happy: 'cheerful',
  friendly: 'cheerful',
  warm: 'cheerful',
  playful: 'cheerful',
  pleased: 'cheerful',
  relieved: 'cheerful',
  thrilled: 'excited',
  elated: 'excited',
  delighted: 'excited',
  triumphant: 'excited',
  anxious: 'nervous',
  worried: 'nervous',
  uneasy: 'nervous',
  defensive: 'nervous',
  pleading: 'nervous',
  frustrated: 'annoyed',
  irritated: 'annoyed',
  suspicious: 'annoyed',
  bitter: 'annoyed',
  indignant: 'annoyed',
  furious: 'angry',
  outraged: 'angry',
  betrayed: 'angry',
  disappointed: 'sad',
  upset: 'sad',
  hurt: 'sad',
  dejected: 'sad',
  resigned: 'sad',
  surprised: 'shocked',
  stunned: 'shocked',
  astonished: 'shocked',
};

/** A mood from a model's reply ("Annoyed", "frustrated"), or undefined if it gave none we know. */
export function parseMood(value: unknown): Mood | undefined {
  if (typeof value !== 'string') return undefined;
  const word = value.trim().toLowerCase();
  return (MOODS as readonly string[]).includes(word) ? (word as Mood) : MOOD_WORDS[word];
}
