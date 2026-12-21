import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { GAME_ENDINGS, type GameEnding, type GameSummary } from '@gb/shared';
import { GameList } from '../components/GameList';
import { api, errorText } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTitle } from '../lib/useTitle';

const PAGE = 30;
const ENDING_LABELS: Record<GameEnding, string> = { shared: 'Shared', stolen: 'Stolen', both_stole: 'Both stole' };

export function GamesPage() {
  const auth = useAuth();
  // What's being looked for lives in the address, so a search can be linked to and Back returns to it.
  const [query, setQuery] = useSearchParams();
  const who = query.get('who') ?? '';
  const ending = GAME_ENDINGS.find((e) => e === query.get('ending'));
  const [typed, setTyped] = useState(who);
  const [games, setGames] = useState<GameSummary[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useTitle('All games');

  const search = useCallback(
    (key: 'who' | 'ending', value: string) => {
      setOffset(0);
      setQuery(
        (q) => {
          const next = new URLSearchParams(q);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      );
    },
    [setQuery],
  );

  // Search a moment after the typing stops.
  useEffect(() => {
    if (typed.trim() === who) return;
    const t = setTimeout(() => search('who', typed.trim()), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  // The address changed some other way (the Games link, or Back): show what it's looking for now.
  useEffect(() => setTyped((t) => (t.trim() === who ? t : who)), [who]);

  const [version, setVersion] = useState(0);
  useEffect(() => {
    // A slow answer to an earlier search mustn't replace a later one's.
    let stale = false;
    api.games(PAGE, offset, { who, ...(ending ? { ending } : {}) }).then(
      (g) => {
        if (stale) return;
        setGames(g);
        setError(null);
      },
      (e: unknown) => !stale && setError(errorText(e)),
    );
    return () => {
      stale = true;
    };
  }, [offset, who, ending, version]);

  const remove = async (id: string) => {
    if (!confirm('Delete this game? It will also disappear from the leaderboard.')) return;
    try {
      await api.remove(id);
      setVersion((n) => n + 1);
    } catch (err) {
      alert(errorText(err));
    }
  };

  const filtering = who !== '' || ending !== undefined;
  return (
    <div className="page">
      <h1>All games</h1>
      <div className="filters filters--games" role="search">
        <input type="search" value={typed} placeholder="Find a model or player" aria-label="Find a model or player" onChange={(e) => setTyped(e.target.value)} />
        <select value={ending ?? ''} aria-label="How it ended" onChange={(e) => search('ending', e.target.value)}>
          <option value="">Any ending</option>
          {GAME_ENDINGS.map((e) => (
            <option key={e} value={e}>
              {ENDING_LABELS[e]}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="error">{error}</p>}
      <section className="card">
        {games ? (
          <GameList
            games={games}
            {...(filtering ? { empty: 'No games match that.' } : {})}
            {...(auth.canAdmin ? { onDelete: (id: string) => void remove(id) } : {})}
          />
        ) : (
          !error && <p className="muted">Loading…</p>
        )}
        <div className="pager">
          <button className="btn btn--small btn--ghost" disabled={offset === 0} onClick={() => setOffset((o) => Math.max(0, o - PAGE))}>
            Newer
          </button>
          <button className="btn btn--small btn--ghost" disabled={!games || games.length < PAGE} onClick={() => setOffset((o) => o + PAGE)}>
            Older
          </button>
        </div>
      </section>
    </div>
  );
}
