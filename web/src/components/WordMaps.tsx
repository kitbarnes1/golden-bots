import { useMemo } from 'react';
import { groupKey, TRUST_HUMANS_KEY, type GroupBy, type LeaderboardRow, type WordCount } from '@gb/shared';

interface Props {
  words: WordCount[];
  /** Every leaderboard row, to find each model's group. */
  rows: LeaderboardRow[];
  /** The rows (or groups) on show, in their order. */
  shown: LeaderboardRow[];
  groupBy: GroupBy;
  highlight: string | null;
  onSelect: (key: string) => void;
}

/** Words per tile, at most. */
const TOP = 14;

/**
 * How the others summed each model up in one word in their exit interviews: a little
 * word map each, the words sized by how often they were used.
 */
export function WordMaps({ words, rows, shown, groupBy, highlight, onSelect }: Props) {
  const grouped = groupBy !== 'model';
  const maps = useMemo(() => {
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const bucket = (key: string) =>
      groupKey(key === TRUST_HUMANS_KEY ? { key, kind: 'human' } : (byKey.get(key) ?? { key, kind: 'ai' }), groupBy);
    const counts = new Map<string, Map<string, number>>();
    for (const w of words) {
      const to = bucket(w.about);
      const tile = counts.get(to) ?? new Map<string, number>();
      tile.set(w.word, (tile.get(w.word) ?? 0) + w.count);
      counts.set(to, tile);
    }
    const labels = new Map(shown.map((r) => [r.key, r.label]));
    if (!grouped) labels.set(TRUST_HUMANS_KEY, 'Human players');
    // In leaderboard order, then the human players.
    const order = [...shown.map((r) => r.key), TRUST_HUMANS_KEY].filter((k, i, all) => counts.has(k) && all.indexOf(k) === i);
    return order.map((key) => {
      const sorted = [...counts.get(key)!].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
      const total = sorted.reduce((s, [, n]) => s + n, 0);
      return { key, label: labels.get(key) ?? key, total, words: sorted.slice(0, TOP) };
    });
  }, [words, rows, shown, groupBy, grouped]);

  if (maps.length === 0) return null;
  return (
    <div className="words">
      {maps.map((m) => {
        const top = m.words[0]?.[1] ?? 1;
        return (
          <button
            key={m.key}
            type="button"
            className="words__tile"
            aria-pressed={highlight === m.key}
            onClick={() => onSelect(m.key)}
            title={`${m.total} word${m.total === 1 ? '' : 's'} from the others' exit interviews`}
          >
            <span className="words__who">{m.label}</span>
            <span className="words__cloud">
              {m.words.map(([word, n]) => (
                <span
                  key={word}
                  className={`words__word${n === top ? ' words__word--top' : ''}`}
                  // Sized by how often it was said, from the smallest to twice that.
                  style={{ fontSize: `${0.8 + 0.8 * (n / top)}rem` }}
                  title={`${word}: said ${n} time${n === 1 ? '' : 's'}`}
                >
                  {word}
                </span>
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}
