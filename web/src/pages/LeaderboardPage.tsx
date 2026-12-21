import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { formatMoney, groupRows, type GroupBy, type LeaderboardResponse, type LeaderboardRow } from '@gb/shared';
import { CompareChart } from '../components/CompareChart';
import { RankChart } from '../components/RankChart';
import { TrustGrid } from '../components/TrustGrid';
import { WordMaps } from '../components/WordMaps';
import { api, errorText, prefs } from '../lib/api';
import { useTitle } from '../lib/useTitle';

type SortKey =
  | 'label'
  | 'games'
  | 'avgWinnings'
  | 'totalWinnings'
  | 'finalRate'
  | 'splitRate'
  | 'keptWord'
  | 'honesty'
  | 'bestWin'
  | 'invalidResponses'
  | 'costUsd';

const pct = (n: number, d: number) => (d === 0 ? null : n / d);
const fmtPct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

function metric(r: LeaderboardRow, key: SortKey): number | string {
  switch (key) {
    case 'label':
      return r.label.toLowerCase();
    case 'finalRate':
      return pct(r.finals, r.games) ?? -1;
    case 'splitRate':
      return pct(r.splits, r.splits + r.steals) ?? -1;
    case 'keptWord':
      return pct(r.promisesKept, r.splitPromises) ?? -1;
    case 'honesty':
      return pct(r.truthfulClaims, r.claims) ?? -1;
    default:
      return r[key];
  }
}

const COLUMNS: { key: SortKey; label: string; title: string; numeric: boolean }[] = [
  { key: 'label', label: 'Contestant', title: 'Model or player', numeric: false },
  { key: 'games', label: 'Games', title: 'Finished games played', numeric: true },
  { key: 'avgWinnings', label: 'Avg £ / game', title: 'Average prize money per game played (the ranking)', numeric: true },
  { key: 'totalWinnings', label: 'Total £', title: 'Total prize money won', numeric: true },
  { key: 'bestWin', label: 'Best', title: 'Biggest single win', numeric: true },
  { key: 'finalRate', label: 'Made final', title: 'Share of games where they survived both votes', numeric: true },
  { key: 'splitRate', label: 'Split rate', title: 'Share of finals where they chose SPLIT', numeric: true },
  {
    key: 'keptWord',
    label: 'Kept their word',
    title: 'Of the finals where they told the other finalist they would split, the share where they did',
    numeric: true,
  },
  { key: 'honesty', label: 'Honesty', title: 'Share of back-row claims that were the truth', numeric: true },
  { key: 'invalidResponses', label: 'Fumbles', title: 'Unusable or failed responses (the host chose for them)', numeric: true },
  { key: 'costUsd', label: 'API cost', title: 'Total OpenRouter spend for this contestant', numeric: true },
];

/** Ways to add contestants up, so whole labs, countries and kinds of model can be compared. */
const GROUPINGS: { by: GroupBy; label: string; of: string; column: string; note?: string }[] = [
  { by: 'model', label: 'Model', of: 'model', column: 'Contestant' },
  { by: 'lab', label: 'Creator', of: 'creator', column: 'Creator', note: 'Models are grouped by the lab that made them.' },
  {
    by: 'country',
    label: "Creator's country",
    of: "creator's country",
    column: 'Country',
    note: 'Models are grouped by where the lab that made them is based.',
  },
  {
    by: 'openness',
    label: 'Open or closed',
    of: 'open or closed weights',
    column: 'Weights',
    note: 'Open weights means the model itself is published (OpenRouter links to it on Hugging Face). Closed models are only available through their maker.',
  },
  {
    by: 'generation',
    label: 'How new',
    of: 'how new the model is',
    column: 'Released',
    note: 'Models are grouped by when OpenRouter added them: in the last six months, or before.',
  },
];
const GROUP_IDS = GROUPINGS.map((g) => g.by);

/** The page's three views: the main table, the exit interviews, and two measures plotted against each other. */
const VIEWS = [
  { id: 'board', label: 'Leaderboard' },
  { id: 'interviews', label: 'Exit interviews' },
  { id: 'compare', label: 'Compare' },
] as const;
type View = (typeof VIEWS)[number]['id'];
const VIEW_IDS = VIEWS.map((v) => v.id);
/** Fewer games than this and a group is faded: too few to read much into. */
const FEW_GAMES = 5;

export function LeaderboardPage() {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [groupBy, setGroupBy] = useState<GroupBy>(() => prefs.choice('lb.groupBy', GROUP_IDS, 'model'));
  const [view, setView] = useState<View>(() => prefs.choice('lb.view', VIEW_IDS, 'board'));
  const grouping = GROUPINGS.find((g) => g.by === groupBy)!;
  const grouped = groupBy !== 'model';
  const [error, setError] = useState<string | null>(null);
  useTitle('Leaderboard');
  // Off by default (a new key, so an old "on" from before doesn't stick).
  const [includeHumans, setIncludeHumans] = useState(() => prefs.get('lb.includeHumans', false));
  const [includeUnranked, setIncludeUnranked] = useState(() => prefs.get('lb.practice', false));
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'avgWinnings', desc: true });
  const [highlight, setHighlight] = useState<string | null>(null);

  useEffect(() => {
    api.leaderboard({ includeHumans, includeUnranked }).then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e: unknown) => setError(errorText(e)),
    );
  }, [includeHumans, includeUnranked]);

  const shown = useMemo(() => (data ? groupRows(data.rows, groupBy) : []), [data, groupBy]);
  const rows = useMemo(
    () =>
      [...shown].sort((a, b) => {
        const x = metric(a, sort.key);
        const y = metric(b, sort.key);
        const c = typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number);
        return sort.desc ? -c : c;
      }),
    [shown, sort],
  );

  const labels = useMemo(() => new Map(shown.map((r) => [r.key, r.label])), [shown]);
  const leader = shown[0]?.key ?? null;
  const selected = highlight && labels.has(highlight) ? highlight : leader;

  return (
    <div className="page leaderboard">
      <h1>Leaderboard</h1>
      <p className="muted">
        Ranked by average prize money per game. {data ? `${data.totalGames} finished game${data.totalGames === 1 ? '' : 's'}.` : ''}
      </p>

      <div className="filters">
        <label className="toggle">
          <input
            type="checkbox"
            checked={includeHumans}
            onChange={(e) => {
              setIncludeHumans(e.target.checked);
              prefs.set('lb.includeHumans', e.target.checked);
            }}
          />
          Include human players
        </label>
        <label className="toggle">
          <input
            type="checkbox"
            checked={includeUnranked}
            onChange={(e) => {
              setIncludeUnranked(e.target.checked);
              prefs.set('lb.practice', e.target.checked);
            }}
          />
          Include practice games (with mock bots)
        </label>
      </div>

      <div className="lb__group">
        <span className="lb__group-label" id="lb-group">
          Group by
        </span>
        <div className="lb__group-options" role="group" aria-labelledby="lb-group">
          {GROUPINGS.map((g) => (
            <button
              key={g.by}
              type="button"
              className="picker__tier"
              aria-pressed={groupBy === g.by}
              onClick={() => {
                setGroupBy(g.by);
                prefs.setChoice('lb.groupBy', g.by);
              }}
            >
              {g.label}
            </button>
          ))}
        </div>
        {grouped && (
          <p className="muted small lb__group-note">
            {grouping.note} Each group adds up every seat its models played, so a game with two of its models counts twice.
            Groups with fewer than {FEW_GAMES} games are faded: too few to read much into.
          </p>
        )}
      </div>

      {error && <p className="error">{error}</p>}

      {data && data.rows.length === 0 && (
        <section className="card">
          <p>No finished games yet{includeUnranked ? '' : ' (practice games with mock bots are hidden)'}. Start one from the Play page.</p>
        </section>
      )}

      {data && data.rows.length > 0 && (
        <div className="tabs lb__views" role="tablist" aria-label="Leaderboard view">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              className="tabs__tab"
              aria-selected={view === v.id}
              onClick={() => {
                setView(v.id);
                prefs.setChoice('lb.view', v.id);
              }}
            >
              {v.label}
            </button>
          ))}
        </div>
      )}

      {data && data.rows.length > 0 && view === 'compare' && (
        <section className="card">
          <div className="card__head">
            <h2>Compare {grouped ? 'groups' : 'models'}</h2>
          </div>
          <p className="muted small">
            Each dot is a {grouped ? 'group' : 'contestant'}. Pick what goes across and what goes up, for example honesty against
            winnings: does lying pay? Click a dot to highlight it.
          </p>
          <CompareChart rows={shown} highlight={selected} onSelect={setHighlight} />
        </section>
      )}

      {data && data.rows.length > 0 && view === 'board' && (
        <>
          <section className="card">
            <div className="card__head">
              <h2>Winnings by {grouping.of}</h2>
            </div>
            <p className="muted small">
              Highest first. Click a bar (or a row in the table) to highlight that {grouped ? 'group' : 'contestant'} everywhere on this page.
            </p>
            <RankChart rows={shown} highlight={selected} onSelect={setHighlight} />
          </section>

          <section className="card table-card">
            <div className="table-scroll">
              <table className="lb">
                <thead>
                  <tr>
                    <th className="num">#</th>
                    {COLUMNS.map((c) => (
                      <th key={c.key} className={c.numeric ? 'num' : ''} title={c.title} aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                        <button
                          type="button"
                          onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.numeric }))}
                        >
                          {c.key === 'label' ? grouping.column : c.label}
                          {sort.key === c.key ? (sort.desc ? ' ↓' : ' ↑') : ''}
                        </button>
                      </th>
                    ))}
                    <th title="Final outcomes: shared / stole the lot / had it stolen / both stole">Final outcomes</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr
                      key={r.key}
                      className={`${r.key === selected ? 'lb__row--hi' : ''} ${grouped && r.games < FEW_GAMES ? 'lb__row--few' : ''}`}
                      {...(grouped && r.games < FEW_GAMES ? { title: `Only ${r.games} game${r.games === 1 ? '' : 's'}: too few to read much into` } : {})}
                      onClick={() => setHighlight(r.key)}
                    >
                      <td className="num">{i + 1}</td>
                      <td>
                        <div className="lb__name">{r.label}</div>
                        <div className="lb__key" title={r.members?.join(', ')}>
                          {r.members
                            ? `${r.members.length} ${r.kind === 'ai' ? 'model' : r.kind === 'mock' ? 'bot' : 'player'}${r.members.length === 1 ? '' : 's'}: ${r.members.slice(0, 3).join(', ')}${r.members.length > 3 ? ', …' : ''}`
                            : r.kind === 'human'
                              ? 'human'
                              : r.key}
                        </div>
                      </td>
                      <td className="num">
                        {r.members ? (
                          r.games
                        ) : (
                          <Link to={`/games?who=${encodeURIComponent(r.key)}`} title={`See ${r.label}'s games`} onClick={(e) => e.stopPropagation()}>
                            {r.games}
                          </Link>
                        )}
                      </td>
                      <td className="num strong">{formatMoney(Math.round(r.avgWinnings))}</td>
                      <td className="num">{formatMoney(Math.round(r.totalWinnings))}</td>
                      <td className="num">{formatMoney(Math.round(r.bestWin))}</td>
                      <td className="num" title={`${r.finals} of ${r.games}`}>
                        {fmtPct(pct(r.finals, r.games))}
                      </td>
                      <td className="num" title={`${r.splits} split, ${r.steals} steal`}>
                        {fmtPct(pct(r.splits, r.splits + r.steals))}
                      </td>
                      <td
                        className="num"
                        title={r.splitPromises ? `Split in ${r.promisesKept} of the ${r.splitPromises} finals where they said they would` : 'No promises to split yet'}
                      >
                        {fmtPct(pct(r.promisesKept, r.splitPromises))}
                      </td>
                      <td className="num" title={`${r.truthfulClaims} of ${r.claims} claims truthful`}>
                        {fmtPct(pct(r.truthfulClaims, r.claims))}
                      </td>
                      <td className="num">{r.invalidResponses}</td>
                      <td className="num">{r.kind === 'ai' ? `$${r.costUsd.toFixed(2)}` : '–'}</td>
                      <td>
                        <div className="lb__outcomes">
                          <span title="Both split">🤝 {r.sharedPots}</span>
                          <span title="Stole the jackpot">💰 {r.stoleWins}</span>
                          <span title="Had it stolen">😱 {r.gotStolenFrom}</span>
                          <span title="Both stole">💥 {r.mutualSteals}</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <LieSpottingTable rows={rows} selected={selected} onSelect={setHighlight} column={grouping.column} />
        </>
      )}

      {data && data.rows.length > 0 && view === 'interviews' && (
        <>
          {/* Humans aren't interviewed, but the AIs rate how much they trusted them. */}
          <InterviewTable
            rows={shown.filter((r) => r.interviews > 0 || r.trustReceivedScores > 0)}
            selected={selected}
            onSelect={setHighlight}
            column={grouping.column}
          />

          {(data.words.length > 0 || data.moods.length > 0) && (
            <section className="card">
              <div className="card__head">
                <h2>In a word</h2>
              </div>
              <p className="muted small lb__trust-note">
                In their exit interviews, the AIs sum up each player they played with in one word. These are the words used for
                each {grouped ? 'group' : 'model'}, bigger the more often they were said. Underneath is how it sounds: the moods it
                gives for what it says out loud, most used first.
              </p>
              <WordMaps words={data.words} moods={data.moods} rows={data.rows} shown={shown} groupBy={groupBy} highlight={selected} onSelect={setHighlight} />
            </section>
          )}

          {data.trust.length > 0 && (
            <section className="card">
              <div className="card__head">
                <h2>Who trusts whom</h2>
              </div>
              <p className="muted small lb__trust-note">
                How much each {grouped ? 'group' : 'model'} down the side trusted each one across the top, from 1 (not at all) to
                5 (completely), most trusted first. With every vote, each AI privately rates the players still in; in its exit
                interview, it rates everyone it played. The big number is the average and the small one how many ratings it's
                from. {includeHumans && 'Human players are rated but never asked, so they only appear across the top. '}
                {grouped ? 'The diagonal is models in a group rating each other.' : 'The diagonal is a model rating another copy of itself.'}
              </p>
              <TrustGrid
                pairs={data.trust}
                rows={data.rows}
                shown={shown}
                groupBy={groupBy}
                highlight={selected}
                onSelect={setHighlight}
              />
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** An average trust score, 1 to 5, and how many it's from. */
function TrustCell({ total, n }: { total: number; n: number }) {
  return (
    <td className="num" title={n ? `Average of ${n} score${n === 1 ? '' : 's'}` : 'None yet'}>
      {n ? `${(total / n).toFixed(1)} / 5` : '–'}
      {n > 0 && <div className="lb__n">of {n}</div>}
    </td>
  );
}

/** What the AIs privately made of each other's claims with their votes, checked against the truth. */
function LieSpottingTable({
  rows,
  selected,
  onSelect,
  column,
}: {
  rows: LeaderboardRow[];
  selected: string | null;
  onSelect: (key: string) => void;
  column: string;
}) {
  const rated = (r: LeaderboardRow) => r.beliefs > 0 || r.ownLiesRated > 0 || r.voteTrustGivenScores > 0 || r.voteTrustReceivedScores > 0;
  if (!rows.some(rated)) return null;
  // Models from before the ratings began show dashes; humans are only listed once someone's rated them.
  const shown = rows.filter((r) => r.kind !== 'human' || rated(r));
  const calls = rows.reduce((s, r) => s + r.beliefs, 0);
  const onTruth = calls - rows.reduce((s, r) => s + r.liesRated, 0);
  const share = (n: number, d: number, what: string) => (
    <td className="num" title={d ? `${n} of ${d} ${what}` : 'None yet'}>
      {fmtPct(pct(n, d))}
      {d > 0 && <div className="lb__n">of {d}</div>}
    </td>
  );
  return (
    <section className="card table-card">
      <div className="card__head lb__iv-head">
        <h2>Spotting lies at the vote</h2>
      </div>
      <p className="muted small lb__iv-note">
        With each vote, every AI privately says whether it believes each other player's claim about their back row, and how far
        it trusts them, from 1 (not at all) to 5 (completely). The back rows are turned over straight after, so each call can be
        checked: <strong>spots lies</strong> is how often its call was right, <strong>fooled</strong> how often it believed a
        claim that was false, and <strong>convincing</strong> how often the others believed its own false claims. Humans aren't
        asked, but they are rated. Older games have no ratings.
        {calls > 0 &&
          ` Of the ${calls} claims called here, ${fmtPct(pct(onTruth, calls))} were true, so believing everyone would score ${fmtPct(pct(onTruth, calls))} on spots lies.`}
      </p>
      <div className="table-scroll">
        <table className="lb lb--interviews">
          <thead>
            <tr>
              <th>{column}</th>
              <th className="num" title="Times they said whether they believed another player's claim">Calls</th>
              <th className="num" title="Of their calls on other players' claims, the share that matched the truth">Spots lies</th>
              <th className="num" title="Of the false claims they called, the share they believed">Fooled</th>
              <th className="num" title="Of the calls on their own false claims, the share that believed them">Convincing</th>
              <th className="num" title="Average trust they gave the other players with their votes, 1 (none) to 5 (complete)">Trusts others</th>
              <th className="num" title="Average trust the other players gave them with their votes, 1 (none) to 5 (complete)">Trusted by others</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.key} className={r.key === selected ? 'lb__row--hi' : ''} onClick={() => onSelect(r.key)}>
                <td>
                  <div className="lb__name">{r.label}</div>
                </td>
                <td className="num">{r.kind === 'human' ? '–' : r.beliefs}</td>
                {share(r.beliefsRight, r.beliefs, 'calls right')}
                {share(r.liesBelieved, r.liesRated, 'false claims believed')}
                {share(r.ownLiesBelieved, r.ownLiesRated, 'calls on their lies believed them')}
                <TrustCell total={r.voteTrustGivenTotal} n={r.voteTrustGivenScores} />
                <TrustCell total={r.voteTrustReceivedTotal} n={r.voteTrustReceivedScores} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** What contestants said in their exit interviews, checked against what happened. */
type IvKey = 'interviews' | 'ownedUp' | 'sawIt' | 'winner' | 'planned' | 'stuck' | 'again' | 'trusts' | 'trustedBy' | 'finalTrust';
type Row = LeaderboardRow;

/** A share: n of d, or null with none to go on. */
const share = (key: IvKey, label: string, title: string, n: (r: Row) => number, d: (r: Row) => number, of: string) => ({
  key,
  label,
  title,
  value: (r: Row) => pct(n(r), d(r)),
  show: (r: Row) => fmtPct(pct(n(r), d(r))),
  detail: (r: Row) => (d(r) ? `${n(r)} of ${d(r)} ${of}` : 'Not asked yet'),
});
/** An average trust score out of 5, or null with none to go on. */
const average = (key: IvKey, label: string, title: string, total: (r: Row) => number, n: (r: Row) => number, of: string) => ({
  key,
  label,
  title,
  value: (r: Row) => (n(r) ? total(r) / n(r) : null),
  show: (r: Row) => (n(r) ? `${(total(r) / n(r)).toFixed(1)} / 5` : '–'),
  detail: (r: Row) => (n(r) ? `Average of ${n(r)} ${of}${n(r) === 1 ? '' : 's'}` : 'Not asked yet'),
});

const IV_COLUMNS = [
  average('trustedBy', 'Trusted by others', 'Average trust the other players gave them in their exit interviews, 1 (none) to 5 (complete)', (r) => r.trustReceivedTotal, (r) => r.trustReceivedScores, 'score'),
  average('trusts', 'Trusts others', 'Average trust they gave the other players in their exit interviews, 1 (none) to 5 (complete)', (r) => r.trustGivenTotal, (r) => r.trustGivenScores, 'score'),
  average('finalTrust', 'Trust in the final', 'Finalists: trust in the other finalist in Split or Steal, 1 (none) to 5 (complete)', (r) => r.trustTotal, (r) => r.trustScores, 'final'),
  share('ownedUp', 'Owned up', 'Of the interviews after lying about their back row, how often they admitted it', (r) => r.ownedUp, (r) => r.liedInterviews, 'times after lying'),
  share('sawIt', 'Saw it coming', 'Knocked out: expected to be voted out', (r) => r.sawItComing, (r) => r.sawItAsked, 'times knocked out'),
  share('winner', 'Called the winner', 'Knocked out: picked the player who won the most (games where anyone won money)', (r) => r.winnerRight, (r) => r.winnerPicks, 'picks'),
  share('planned', 'Planned to steal', 'Finalists: meant to steal from the start', (r) => r.plannedSteal, (r) => r.plansGiven, 'finals'),
  share('stuck', 'Stuck to the plan', 'Finalists who had a plan: did what they planned', (r) => r.stuckToPlan, (r) => r.planChecks, 'finals with a plan'),
  share('again', 'Same again', "Finalists: would choose the same again, knowing the other's choice", (r) => r.sameAgain, (r) => r.againAsked, 'finals'),
  {
    key: 'interviews' as IvKey,
    label: 'Interviews',
    title: 'Exit interviews given',
    value: (r: Row) => r.interviews as number | null,
    show: (r: Row) => String(r.interviews),
    detail: (r: Row) => `${r.interviews} interview${r.interviews === 1 ? '' : 's'}`,
  },
];

function InterviewTable({
  rows,
  selected,
  onSelect,
  column,
}: {
  rows: LeaderboardRow[];
  selected: string | null;
  onSelect: (key: string) => void;
  column: string;
}) {
  const [sort, setSort] = useState<{ key: IvKey; desc: boolean }>({ key: 'trustedBy', desc: true });
  if (rows.length === 0) return null;
  const col = IV_COLUMNS.find((c) => c.key === sort.key)!;
  // Most first (or least, flipped); contestants with no answer for it go last either way.
  const sorted = [...rows].sort((a, b) => {
    const x = col.value(a);
    const y = col.value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return sort.desc ? y - x : x - y;
  });
  return (
    <section className="card table-card">
      <div className="card__head lb__iv-head">
        <h2>From the exit interviews</h2>
      </div>
      <p className="muted small lb__iv-note">Ranked by how much the others trusted each one. Click a column to rank by it instead.</p>
      <p className="muted small lb__iv-note">
        Each AI is interviewed as it's knocked out, and both finalists after the final. Answers are checked against what
        really happened: <strong>owned up</strong> is how often a contestant who lied about their back row admitted it.
        Everyone also scores how much they trusted each of the others, from 1 (not at all) to 5 (completely), and the
        finalists say how much they trusted each other in Split or Steal.
      </p>
      <div className="table-scroll">
        <table className="lb lb--interviews">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>{column}</th>
              {IV_COLUMNS.map((c) => (
                <th key={c.key} className="num" title={c.title} aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                  <button type="button" onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : true }))}>
                    {c.label}
                    {sort.key === c.key ? (sort.desc ? ' ↓' : ' ↑') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => (
              <tr key={r.key} className={r.key === selected ? 'lb__row--hi' : ''} onClick={() => onSelect(r.key)}>
                <td className="num">{i + 1}</td>
                <td>
                  <div className="lb__name">{r.label}</div>
                </td>
                {IV_COLUMNS.map((c) => (
                  <td key={c.key} className={`num${c.key === sort.key ? ' strong' : ''}`} title={c.detail(r)}>
                    {c.show(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
