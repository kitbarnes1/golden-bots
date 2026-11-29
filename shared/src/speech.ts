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
