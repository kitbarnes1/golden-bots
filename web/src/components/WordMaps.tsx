import { Fragment, useMemo } from 'react';
import { groupKey, TRUST_HUMANS_KEY, type GroupBy, type LeaderboardRow, type MoodCount, type WordCount } from '@gb/shared';

interface Props {
  words: WordCount[];
  moods: MoodCount[];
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
export function WordMaps({ words, moods, rows, shown, groupBy, highlight, onSelect }: Props) {
  const grouped = groupBy !== 'model';
  const maps = useMemo(() => {
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const bucket = (key: string) =>
      groupKey(key === TRUST_HUMANS_KEY ? { key, kind: 'human' } : (byKey.get(key) ?? { key, kind: 'ai' }), groupBy);
    // Per tile: each word (or mood) and how often.
    const tally = (list: { about: string; what: string; count: number }[]) => {
      const out = new Map<string, Map<string, number>>();
      for (const x of list) {
        const to = bucket(x.about);
        const tile = out.get(to) ?? new Map<string, number>();
        tile.set(x.what, (tile.get(x.what) ?? 0) + x.count);
        out.set(to, tile);
      }
      return out;
    };
    const counts = tally(words.map((w) => ({ about: w.about, what: w.word, count: w.count })));
    const tones = tally(moods.map((m) => ({ about: m.about, what: m.mood, count: m.count })));
    const sorted = (m: Map<string, number> | undefined) => [...(m ?? [])].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
    const labels = new Map(shown.map((r) => [r.key, r.label]));
    if (!grouped) labels.set(TRUST_HUMANS_KEY, 'Human players');
    // In leaderboard order, then the human players.
    const order = [...shown.map((r) => r.key), TRUST_HUMANS_KEY].filter(
      (k, i, all) => (counts.has(k) || tones.has(k)) && all.indexOf(k) === i,
    );
    return order.map((key) => {
      const ws = sorted(counts.get(key));
      const ms = sorted(tones.get(key));
      const lines = ms.reduce((s, [, n]) => s + n, 0);
      return {
        key,
        label: labels.get(key) ?? key,
        total: ws.reduce((s, [, n]) => s + n, 0),
        words: ws.slice(0, TOP),
        // The three moods it speaks in most, as shares of everything it said.
        sounds: ms.slice(0, 3).map(([mood, n]) => ({ mood, pct: Math.round((n / lines) * 100) })),
        lines,
      };
    });
  }, [words, moods, rows, shown, groupBy, grouped]);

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
            {m.words.length === 0 && <span className="muted small">No words for it yet.</span>}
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
            {m.sounds.length > 0 && (
              <span className="words__sounds" title={`From ${m.lines} thing${m.lines === 1 ? '' : 's'} it said out loud`}>
                Sounds{' '}
                {m.sounds.map((s, i) => (
                  <Fragment key={s.mood}>
                    {i > 0 && ' · '}
                    {/* A mood and its share stay together; the line can break between them. */}
                    <span className="words__sound">
                      <span className={`mood mood--${s.mood}`}>{s.mood}</span> {s.pct}%
                    </span>
                  </Fragment>
                ))}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
