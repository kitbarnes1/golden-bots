import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useParams } from 'react-router';
import type { GameEvent } from '@gb/shared';
import { ActionPanel } from '../components/ActionPanel';
import { BinOrWinBoard } from '../components/BinOrWinBoard';
import { ExitInterviews, finishingOrder, outcome } from '../components/ExitInterviews';
import { Feed } from '../components/Feed';
import { FinalStage } from '../components/FinalStage';
import { ChatBox, FloorBanner } from '../components/OpenFloor';
import { Podium } from '../components/Podium';
import { ReplayTimeline } from '../components/ReplayTimeline';
import { RoundsReview } from '../components/RoundsReview';
import { TableStrip } from '../components/TableStrip';
import { seatTalk, type Talk } from '../components/Talking';
import { VoteTally } from '../components/VoteTally';
import { api, ApiError, errorText, prefs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { buildView, STAGE_LABELS } from '../lib/gameState';
import { useGame } from '../lib/useGame';
import { modelOf } from '../lib/players';
import { useTitle } from '../lib/useTitle';
import { useTurnAlert } from '../lib/useTurnAlert';
import { lineFor, sayingOf } from '../lib/voice/lines';
import { lightsFor, useStudioLights } from '../lib/studio';
import { gpuAvailable, isNatural, speaker, VOICE_MODES, type VoiceMode } from '../lib/voice/speaker';

/** Events that don't change anything on screen, so replays skip straight past them. */
const SILENT = new Set<GameEvent['type']>(['awaiting_input', 'input_received', 'vote_cast', 'trust', 'chat_pass', 'paused', 'resumed']);
/**
 * With voices on, a line waits to be heard before it's shown. If the voices get stuck (get nowhere
 * for this long), it's shown anyway: sooner for a player, as the game is waiting for them.
 */
const MAX_STUCK_MS = 180_000;
const MAX_STUCK_PLAYING_MS = 45_000;
/** A game opened this soon after it began is voiced from its first line. */
const JUST_STARTED_MS = 30_000;
/** Watching with voices, further behind the live game than this and a Catch up button appears. */
const BEHIND_NOTE_MS = 15_000;

/** Things to look at rather than read. A replay holds on them for at least this long, so they don't flash past. */
const BIG_MOMENTS = new Set<GameEvent['type']>(['ball_picked', 'bin_or_win_finished', 'eliminated', 'back_rows_revealed', 'tie_draw', 'final_reveal']);
const BIG_MOMENT_MS = 2500;

/** How long a replay waits before showing `next`: time to read what's on screen (`e`, the last thing shown). */
function replayDelay(e: GameEvent, next: GameEvent, speed: number): number {
  // The same suspense as live: a pause before each vote is read out.
  if (next.type === 'vote_revealed') return (next.index === next.total - 1 ? 3000 : 2000) / speed;
  const text =
    e.type === 'speech' || e.type === 'claim'
      ? e.say
      : e.type === 'host'
        ? e.text
        : e.type === 'thoughts'
          ? (e.thoughts ?? '')
          : e.type === 'interview'
            ? [e.answers.say, e.answers.why, e.answers.differently].join(' ')
            : e.type === 'ball_picked'
              ? (e.say ?? '')
              : '';
  return Math.max(BIG_MOMENTS.has(e.type) ? BIG_MOMENT_MS : 0, Math.min(6000, 700 + text.length * 22)) / speed;
}

export function GamePage() {
  const { id = '' } = useParams();
  const game = useGame(id);
  const auth = useAuth();
  const { detail, events } = game;
  // "Live: Kimi K3, GLM 5.3, ..." so several games open in tabs can be told apart.
  useTitle(detail ? `${game.status === 'running' ? 'Live: ' : ''}${detail.players.map((p) => p.name.replace(/ \(free\)$/, '')).join(', ')}` : 'Game');

  const [showThoughts, setShowThoughts] = useState(() => prefs.get('thoughts', true));
  const [reveal, setReveal] = useState(() => prefs.get('reveal', false));
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tab, setTab] = useState<'stage' | 'rounds' | 'interviews'>('stage');
  const [voiceMode, setVoiceMode] = useState<VoiceMode>(() => prefs.choice('voices', VOICE_MODES, 'off'));
  const voiceStatus = useSyncExternalStore(speaker.subscribe, speaker.getStatus);
  const voicesOn = voiceMode !== 'off';
  // The graphics-card option is only offered where the browser can use it (or it's already chosen).
  const [hasGpu, setHasGpu] = useState(false);
  useEffect(() => {
    void gpuAvailable().then(setHasGpu);
  }, []);
  // Watching live with voices on: lines still waiting to be heard, held back (with everything after them)
  // so each one appears as it's spoken. Players too when playing at their own pace (the game waits for them).
  const [heldBack, setHeldBack] = useState<number[]>([]);

  const shown = useMemo(() => {
    if (cursor !== null) return events.slice(0, cursor);
    if (heldBack.length === 0) return events;
    const first = Math.min(...heldBack);
    const upTo = events.findIndex((e) => e.seq >= first);
    return upTo === -1 ? events : events.slice(0, upTo);
  }, [events, cursor, heldBack]);
  const view = useMemo(() => buildView(shown), [shown]);
  useStudioLights(lightsFor(view));

  // Reading at my own pace: the pause (if any) that's waiting for me to click Continue.
  const readingSeq =
    game.status === 'running' && cursor === null && view.pause?.reason === 'reading' && view.pause.seat === detail?.viewer.seat
      ? view.pause.seq
      : undefined;
  const sentFor = useRef<number | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const readOn = async (seq: number) => {
    if (sentFor.current === seq) return;
    sentFor.current = seq;
    setReadError(null);
    try {
      await api.continueReading(id);
    } catch (err) {
      // 409: it had already moved on (a reply counts as having read it, as does another tab).
      if (err instanceof ApiError && err.status === 409) return;
      sentFor.current = null;
      setReadError(err instanceof Error ? err.message : String(err));
    }
  };
  // Space or Enter carries on too, unless you're typing something or on another control.
  // An empty chat box has nothing to send, so there they carry on as well.
  useEffect(() => {
    if (readingSeq === undefined) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || (e.key !== ' ' && e.key !== 'Enter') || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) {
        if (t.value !== '') return;
      } else if (t instanceof Element && t.closest('select, button, a, [contenteditable]')) return;
      e.preventDefault();
      void readOn(readingSeq);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingSeq]);

  // Voices: the speaker follows the chosen mode, and goes quiet when you leave the game.
  // (Layout effects, so they come before the one below.)
  useLayoutEffect(() => speaker.setMode(voiceMode), [voiceMode]);
  useLayoutEffect(() => () => speaker.stop(), [id]);

  // Live: read out each new line as it comes in (not the ones from before the page opened, or before voices were on).
  // Before the screen is drawn, or a line held back to be heard would flash up first.
  const liveSpoken = useRef<number | null>(null);
  useLayoutEffect(() => {
    const last = events.at(-1)?.seq ?? -1;
    if (game.status !== 'running' || cursor !== null) {
      liveSpoken.current = null;
      return;
    }
    // Opened as the game starts (the usual way: straight after setting it up), it's heard from the
    // first word; opened part way through, from now on.
    if (liveSpoken.current === null && voicesOn && events[0] && Date.now() + game.clockSkewMs - events[0].ts < JUST_STARTED_MS) {
      liveSpoken.current = -1;
    }
    if (liveSpoken.current !== null && voicesOn) {
      // Watching, everything waits for the voices, from the start: while they load, and while the
      // browser won't play sound until the page is tapped (the notice says so). Being a little behind
      // the live game matters less than hearing and seeing it together; Catch up skips ahead.
      // Playing at your own pace, the game waits for you after every line, so it can wait for the
      // voice too. Playing against the clock, text comes straight away so there's time to answer.
      const isPlayer = detail?.viewer.seat !== undefined;
      const holdBack = !isPlayer || detail?.options.readAtMyPace === true;
      for (const e of events) {
        if (e.seq <= liveSpoken.current) continue;
        const line = lineFor(e, view.players, detail?.viewer.seat);
        if (!line) continue;
        if (!holdBack) {
          // Playing: text straight away, and voices that skip what's fallen behind.
          void speaker.say(line, { live: true });
          continue;
        }
        const seq = e.seq;
        const letGo = () => setHeldBack((held) => (held.includes(seq) ? held.filter((s) => s !== seq) : held));
        setHeldBack((held) => [...held, seq]);
        // Only a voice that's stuck lets a line through unheard.
        const patience = isPlayer ? MAX_STUCK_PLAYING_MS : MAX_STUCK_MS;
        let guard: ReturnType<typeof setTimeout>;
        const check = () => {
          const left = patience - speaker.stuckFor();
          if (left <= 0) letGo();
          else guard = setTimeout(check, left);
        };
        guard = setTimeout(check, patience);
        // Not \`live\`: watching, nothing is skipped to catch up (Catch up does that, when asked).
        void speaker.say(line, { onStart: letGo }).then(() => {
          clearTimeout(guard);
          letGo();
        });
      }
    }
    liveSpoken.current = last;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, game.status, cursor, voicesOn]);

  // Replay ticker. With voices on, each line appears as it starts to be heard, and the replay
  // moves on once it has been said: `replayGate` is the line being said (and a breath after it).
  const replayGate = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!playing || cursor === null) return;
    let cancelled = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      if (cancelled) return;
      if (cursor >= events.length) {
        setPlaying(false);
        setCursor(null);
        return;
      }
      let next = cursor;
      while (next < events.length && (SILENT.has(events[next]!.type) || (!showThoughts && events[next]!.type === 'thoughts'))) {
        next++;
      }
      const e = events[next];
      // While the natural voices download, the replay carries on as text rather than wait.
      const downloading = isNatural(voiceMode) && speaker.getStatus().natural === 'loading';
      const line = voicesOn && !downloading ? lineFor(e, view.players, detail?.viewer.seat) : null;
      if (!line) {
        t = setTimeout(() => !cancelled && setCursor(next + 1), e ? replayDelay(events[cursor - 1]!, e, speed) : 0);
        return;
      }
      // Shown when it starts to be heard, or straight away if it can't be (it's skipped, or the replay stops).
      const from = cursor;
      const show = () => setCursor((c) => (c === from ? next + 1 : c));
      replayGate.current = speaker.say(line, { onStart: show }).then(() => {
        show();
        return new Promise((breathe) => setTimeout(breathe, 300 / speed));
      });
      // Make the line after it while this one plays, so it's ready the moment it comes up.
      for (let i = next + 1; i < Math.min(events.length, next + 60); i++) {
        const upcoming = lineFor(events[i], view.players, detail?.viewer.seat);
        if (upcoming) {
          speaker.prefetch(upcoming);
          break;
        }
      }
    };
    const gate = replayGate.current;
    if (gate) void gate.then(step);
    else step();
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, cursor, events, speed, showThoughts, voicesOn]);
  // Pausing or skipping to the end stops the line being read.
  useEffect(() => {
    if (!playing) {
      speaker.stop();
      replayGate.current = null;
    }
  }, [playing]);

  // Who's talking, and to whom: the line being heard, or with voices off, the latest thing said
  // (in a live game or a replay; a finished game at rest has nobody talking).
  const talk = useMemo((): Talk | null => {
    if (voicesOn) {
      const s = voiceStatus.speaking;
      return s?.seat !== undefined && s.seq !== undefined ? { seat: s.seat, to: s.to ?? null, seq: s.seq, audible: true } : null;
    }
    if (game.status !== 'running' && cursor === null) return null;
    for (let i = shown.length - 1; i >= 0; i--) {
      const e = shown[i]!;
      if (SILENT.has(e.type) || e.type === 'thoughts') continue;
      const said = sayingOf(e);
      return said ? { seat: said.seat, to: said.to, seq: e.seq, audible: false } : null;
    }
    return null;
  }, [voicesOn, voiceStatus.speaking, game.status, cursor, shown]);

  // Switch away while it's your move and the tab title flashes "Your turn" (the game waits for you).
  const myTurn =
    game.status === 'running' && cursor === null && view.awaiting && view.awaiting.seat === detail?.viewer.seat
      ? view.awaiting.requestId
      : null;
  useTurnAlert(myTurn);

  /** Move a replay to a moment (null = the end), playing on from there or staying put. */
  const seek = (to: number | null, play: boolean) => {
    speaker.stop();
    replayGate.current = null;
    setCursor(to);
    setPlaying(play);
  };
  const startReplay = () => seek(1, true);
  // One step through a finished game: to the next (or back to the previous) event that shows anything.
  const step = (dir: 1 | -1) => {
    const shows = (i: number) => !SILENT.has(events[i]!.type) && (showThoughts || events[i]!.type !== 'thoughts');
    setPlaying(false);
    setCursor((c) => {
      const at = c ?? events.length;
      if (dir === 1) {
        let n = at;
        while (n < events.length && !shows(n)) n++;
        return n + 1 >= events.length ? null : n + 1;
      }
      let n = at - 1;
      while (n > 1 && !shows(n - 1)) n--;
      return Math.max(1, n);
    });
  };
  // Replays: Space plays and pauses, and the arrow keys step (not while typing or on another control).
  useEffect(() => {
    if (game.status === 'running' || !detail) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const t = e.target;
      // (The timeline is an input too, but there the keys mean the same thing.)
      if (t instanceof Element && t.closest('input:not([type="range"]), textarea, select, button, a, [contenteditable]')) return;
      if (e.key === ' ') {
        e.preventDefault();
        if (cursor === null) startReplay();
        else setPlaying((p) => !p);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        step(e.key === 'ArrowRight' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.status, detail, cursor, events, showThoughts]);

  // A link to a moment (?at=<event>) opens the replay there, paused. ?watch=1 plays it from the
  // start, before the result has been on screen to give it away (so: before the first paint).
  const openedAt = useRef(false);
  useLayoutEffect(() => {
    if (openedAt.current || !detail || events.length === 0) return;
    openedAt.current = true;
    if (game.status === 'running') return; // Followed live, it doesn't turn into a replay when it ends.
    const query = new URLSearchParams(window.location.search);
    if (query.get('watch') === '1') {
      startReplay();
      return;
    }
    const at = Number(query.get('at'));
    if (!Number.isFinite(at) || at <= 0) return;
    const upTo = events.findIndex((e) => e.seq > at);
    if (upTo !== -1) setCursor(Math.max(1, upTo));
  }, [detail, game.status, events]);
  const [copied, setCopied] = useState(false);
  const copyMoment = async () => {
    const last = shown.at(-1);
    if (!last) return;
    const url = `${window.location.origin}${window.location.pathname}?at=${last.seq}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt('Copy this link:', url);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const [feedBox, setFeedBox] = useState<HTMLElement | null>(null);
  useFillScreen(feedBox);

  if (game.error) {
    return (
      <div className="page">
        <p className="error">Couldn't load this game: {game.error}</p>
        <Link to="/">Back to the studio</Link>
      </div>
    );
  }
  if (!detail) return <div className="page loading">Loading…</div>;

  const viewer = detail.viewer;
  const live = game.status === 'running';
  const interviewCount = shown.filter((e) => e.type === 'interview').length;
  // The Interviews tab goes away if there's nothing in it (say, a replay starting again).
  const activeTab = tab === 'interviews' && interviewCount === 0 ? 'stage' : tab;
  const replaying = cursor !== null;
  const mySeat = viewer.seat;
  // While lines are held back to be heard, the game is further on than the screen shows: who's thinking is about later moves.
  const holding = heldBack.length > 0 && !replaying;
  const awaitingMe = !replaying && view.awaiting && view.awaiting.seat === mySeat ? view.awaiting : undefined;
  // Playing at your own pace, your move opens once the host has finished introducing it.
  const hostFirst = awaitingMe !== undefined && voicesOn && detail.options.readAtMyPace && voiceStatus.speaking?.seat === 'host';
  const myAwaiting = hostFirst ? undefined : awaitingMe;
  // Waiting on the voices, and nothing else to press: say so under the transcript, with a way to skip on.
  const nothingYet = !shown.some((e) => e.type === 'host');
  // The chat clock stands still while the game is paused. At your own pace that includes while you're
  // still hearing what was last said: the pause after it has begun, but isn't on screen yet.
  const clockStopped = view.pause?.since ?? (holding && detail.options.readAtMyPace ? shown.at(-1)?.ts : undefined);
  const listening = live && readingSeq === undefined && (hostFirst || (holding && (mySeat !== undefined || nothingYet)));
  const speakingSeat = voiceStatus.speaking?.seat;
  const speakingName = speakingSeat === 'host' ? 'the host' : speakingSeat !== undefined ? view.players[speakingSeat]?.name : undefined;
  // How far the screen (and the voices) are behind the live game, while lines wait to be heard.
  const behindMs = holding && events.length > 0 ? (events.at(-1)!.ts - (shown.at(-1)?.ts ?? events[0]!.ts)) : 0;
  const thinking = live && !replaying && !holding ? game.waitingOn : [];
  const talkOf = (seat: number) => seatTalk(talk, seat, view.players, mySeat);
  const votingOpen = view.seats.some((s) => s.voted) && !view.votes;
  const cost = events.reduce((sum, e) => sum + (e.type === 'thoughts' ? (e.usage?.costUsd ?? 0) : 0), 0);

  const submit = async (response: unknown) => {
    if (!myAwaiting) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.act(id, myAwaiting.requestId, response);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!confirm('Stop this game? It will be marked as abandoned.')) return;
    try {
      await api.abort(id);
    } catch (err) {
      alert(err instanceof ApiError && err.status === 401 ? 'Your login has expired. Log in again to stop games.' : errorText(err));
    }
  };

  return (
    <div className="page game">
      <div className="game__bar">
        <div className="game__title">
          <span className={`pill pill--${game.status}`}>{live ? 'Live' : game.status}</span>
          <h1>{STAGE_LABELS[view.stage]}</h1>
          {!detail.ranked && <span className="tag">practice</span>}
        </div>
        <div className="game__controls">
          <label className="toggle">
            <input
              type="checkbox"
              checked={showThoughts}
              onChange={(e) => {
                setShowThoughts(e.target.checked);
                prefs.set('thoughts', e.target.checked);
              }}
            />
            Show thoughts
          </label>
          <label className="toggle" title={viewer.omniscient ? '' : 'Hidden while a human is playing'}>
            <input
              type="checkbox"
              checked={reveal && viewer.omniscient}
              disabled={!viewer.omniscient}
              onChange={(e) => {
                setReveal(e.target.checked);
                prefs.set('reveal', e.target.checked);
              }}
            />
            Reveal hidden balls
          </label>
          <label className="toggle" title="Read the host and the contestants out loud. Natural voices run in your browser.">
            Voices
            <select
              aria-label="Voices"
              value={voiceMode}
              onChange={(e) => {
                const mode = e.target.value as VoiceMode;
                setVoiceMode(mode);
                prefs.setChoice('voices', mode);
                // This change is a click, which is when browsers let a page start playing sound.
                speaker.setMode(mode);
                speaker.unlock();
              }}
            >
              <option value="off">Off</option>
              <option value="natural">Natural</option>
              {(hasGpu || voiceMode === 'gpu') && <option value="gpu">Natural, on the graphics card</option>}
              <option value="basic">Basic</option>
            </select>
          </label>
          {!live && (
            <span className="replay">
              {replaying ? (
                <>
                  <button className="btn btn--small" title="Space to play or pause, ← and → to step" onClick={() => setPlaying((p) => !p)}>
                    {playing ? 'Pause' : 'Play'}
                  </button>
                  <button className="btn btn--small btn--ghost" title="Step back (←)" aria-label="Step back" onClick={() => step(-1)}>
                    ←
                  </button>
                  <button className="btn btn--small btn--ghost" title="Step forward (→)" aria-label="Step forward" onClick={() => step(1)}>
                    →
                  </button>
                  <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Replay speed">
                    {[0.5, 1, 2, 4].map((s) => (
                      <option key={s} value={s}>
                        {s}×
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn btn--small"
                    onClick={() => {
                      setPlaying(false);
                      setCursor(null);
                    }}
                  >
                    Skip to end
                  </button>
                  <button className="btn btn--small btn--ghost" title="A link that opens this replay at this moment" onClick={() => void copyMoment()}>
                    {copied ? 'Link copied' : 'Link to here'}
                  </button>
                </>
              ) : (
                <button className="btn btn--small" title="Space to start" onClick={startReplay}>
                  ▶ Replay
                </button>
              )}
            </span>
          )}
          {live && auth.canAdmin && (
            <button className="btn btn--small btn--ghost" onClick={stop}>
              Stop game
            </button>
          )}
        </div>
      </div>

      {!live && <ReplayTimeline events={events} cursor={cursor} onSeek={(to) => seek(to, false)} onJump={(to) => seek(to, true)} />}

      {!viewer.omniscient && (
        <p className="notice">
          A human is playing, so hidden balls and the AIs' private thoughts stay secret until the game ends.
          {mySeat !== undefined && ' You can see your own back row.'}
        </p>
      )}
      {live && viewer.omniscient && mySeat !== undefined && view.seats[mySeat]?.eliminatedStage && (
        <p className="notice">You're out, so now you can see everyone's hidden balls and private thoughts.</p>
      )}
      {live && !replaying && view.pause && view.pause.seat !== mySeat && (
        <p className="notice">
          {view.pause.reason === 'reading'
            ? `${view.players[view.pause.seat]?.name ?? 'The player'} is reading at their own pace. The game carries on when they click Continue.`
            : `Paused: waiting for ${view.players[view.pause.seat]?.name ?? 'the player'} to come back.`}
        </p>
      )}
      {live && !game.connected && <p className="notice">Reconnecting to the live game…</p>}
      {live && holding && ((mySeat === undefined && behindMs > BEHIND_NOTE_MS) || voiceStatus.needsTap) && (
        <p className="notice notice--row" role="status">
          <span>
            {voiceStatus.needsTap
              ? 'Tap or click anywhere to start the voices. The game waits on screen until then, so you hear it from the start.'
              : voiceStatus.natural === 'loading'
                ? 'Getting the voices ready. The game waits on screen, so you hear it from the start.'
              : `The voices are ${Math.round(behindMs / 1000)} seconds behind the live game, so you hear and see it together.`}
          </span>
          <button type="button" className="btn btn--small" onClick={() => speaker.stop()}>
            Catch up
          </button>
        </p>
      )}
      {/* (While the game is held for the voices, the note above asks for the tap.) */}
      <VoiceNotice mode={voiceMode} status={voiceStatus} tapAsked={live && holding} />

      <div className="game__layout">
        <div className="game__stage">
          <div className="tabs" role="tablist" aria-label="Game view">
            <button type="button" role="tab" className="tabs__tab" aria-selected={activeTab === 'stage'} onClick={() => setTab('stage')}>
              {live ? 'Live' : 'Stage'}
            </button>
            <button type="button" role="tab" className="tabs__tab" aria-selected={activeTab === 'rounds'} onClick={() => setTab('rounds')}>
              Rounds
            </button>
            {interviewCount > 0 && (
              <button type="button" role="tab" className="tabs__tab" aria-selected={activeTab === 'interviews'} onClick={() => setTab('interviews')}>
                Interviews <span className="tabs__count">{interviewCount}</span>
              </button>
            )}
          </div>
          {view.floor && (
            <FloorBanner
              floor={view.floor}
              skewMs={game.clockSkewMs}
              live={live && !replaying}
              {...(clockStopped !== undefined ? { stoppedAt: clockStopped } : {})}
            />
          )}
          {activeTab === 'rounds' && (
            <RoundsReview
              events={shown}
              players={view.players}
              showHidden={viewer.omniscient && (reveal || !live)}
              {...(mySeat !== undefined ? { viewerSeat: mySeat } : {})}
            />
          )}
          {activeTab === 'stage' && (view.stage === 'r1' || view.stage === 'r2') && view.voteReading && (
            <VoteTally reading={view.voteReading} seats={view.seats} />
          )}
          {activeTab === 'stage' && (view.stage === 'intro' || view.stage === 'r1' || view.stage === 'r2') && (
            <div className="podiums">
              {view.seats.map((s) => (
                <Podium
                  key={s.info.seat}
                  seat={s}
                  reveal={reveal && viewer.omniscient}
                  isYou={s.info.seat === mySeat}
                  thinking={thinking.includes(s.info.seat)}
                  votingOpen={votingOpen}
                  talk={talkOf(s.info.seat)}
                />
              ))}
            </div>
          )}

          {activeTab === 'stage' && view.stage === 'bow' && view.board && (
            <BinOrWinBoard
              board={view.board}
              seats={view.seats}
              {...(myAwaiting?.request.kind === 'pick'
                ? {
                    picking: {
                      action: myAwaiting.request.action,
                      onPick: (index: number) => void submit({ index }),
                      busy,
                    },
                  }
                : {})}
            />
          )}

          {activeTab === 'stage' && (view.stage === 'final' || view.stage === 'over') && view.final && (
            <FinalStage
              final={view.final}
              seats={view.seats}
              thinking={thinking}
              talkOf={talkOf}
              {...(myAwaiting?.request.kind === 'final_choice'
                ? { choosing: { onChoose: (choice: 'split' | 'steal') => void submit({ choice }), busy } }
                : {})}
            />
          )}

          {activeTab === 'interviews' && <ExitInterviews view={view} events={shown} showThoughts={showThoughts} />}
          {activeTab === 'stage' && view.stage === 'over' && <Summary view={view} rematch={auth.canAdmin ? id : null} interviews={interviewCount} onInterviews={() => setTab('interviews')} />}
          {view.error && <p className="error">The game stopped: {view.error}</p>}

          {/* Ball picks and the final choice are made on the stage, which says so: a panel would only cover it. */}
          {myAwaiting && (actionError || activeTab !== 'stage' || (myAwaiting.request.kind !== 'pick' && myAwaiting.request.kind !== 'final_choice')) && (
            <ActionPanel
              request={myAwaiting.request}
              players={view.players}
              myBack={mySeat !== undefined ? (view.seats[mySeat]?.back ?? null) : null}
              busy={busy}
              error={actionError}
              onSubmit={(r) => void submit(r)}
            />
          )}

          {live && !replaying && view.floor && mySeat !== undefined && view.floor.participants.includes(mySeat) && (
            <ChatBox
              gameId={id}
              floor={view.floor}
              mySeat={mySeat}
              players={view.players}
              skewMs={game.clockSkewMs}
              {...(clockStopped !== undefined ? { stoppedAt: clockStopped } : {})}
            />
          )}

          <div className="game__meta">
            {viewer.omniscient && detail.players.some((p) => p.kind === 'ai') && (
              <span>
                API cost{live ? ' so far' : ''}: ${cost.toFixed(4)}
              </span>
            )}
            <span>Seed {detail.options.seed}</span>
            <span>{new Date(detail.createdAt).toLocaleString('en-GB')}</span>
          </div>
        </div>

        <aside className="game__feed" ref={setFeedBox}>
          <TableStrip
            view={view}
            reveal={reveal && viewer.omniscient}
            thinking={thinking}
            talkOf={talkOf}
            {...(mySeat !== undefined ? { mySeat } : {})}
          />
          <Feed
            events={shown}
            players={view.players}
            showThoughts={showThoughts}
            reveal={reveal && viewer.omniscient}
            {...(mySeat !== undefined ? { viewerSeat: mySeat } : {})}
            talk={talk}
            moods={viewer.omniscient}
            {...(live && !replaying && !holding ? { activity: { seats: game.waitingOn, action: game.waitingAction } } : {})}
            {...(readingSeq !== undefined
              ? {
                  footer: (
                    <>
                      <span className="muted small">{readError ?? 'Take your time. Nothing happens until you carry on.'}</span>
                      <button type="button" className="btn btn--gold btn--small" onClick={() => void readOn(readingSeq)}>
                        Continue <kbd>Space</kbd>
                      </button>
                    </>
                  ),
                }
              : listening
                ? {
                    footer: (
                      <>
                        <span className="muted small">{speakingName ? `Listening to ${speakingName}.` : nothingYet ? 'Getting the voices ready…' : 'Getting the next line ready…'}</span>
                        <button type="button" className="btn btn--small" title="Stop the voices here and show everything they were about to say" onClick={() => speaker.stop()}>
                          Skip ahead
                        </button>
                      </>
                    ),
                  }
                : {})}
          />
        </aside>
      </div>
    </div>
  );
}

/** How the voices are getting on: downloading, not possible here, or waiting for a tap before the browser allows sound. */
function VoiceNotice({ mode, status, tapAsked }: { mode: VoiceMode; status: ReturnType<typeof speaker.getStatus>; tapAsked: boolean }) {
  if (mode === 'off') return null;
  const mb = (n: number) => Math.round(n / 1_000_000);
  if (isNatural(mode) && status.natural === 'loading') {
    // All here (usually from the browser's own copy): the last few seconds go on starting the model up.
    if (status.total >= 1_000_000 && status.loaded >= status.total) {
      return (
        <p className="notice" role="status">
          Getting the voices ready…
        </p>
      );
    }
    return (
      <p className="notice" role="status">
        {/* The small settings files report first; sizes mean something once the model's own size is known. */}
        Downloading the natural voices{mode === 'gpu' ? ' for your graphics card' : ''}
        {status.total >= 1_000_000 ? `: ${mb(status.loaded)} of ${mb(status.total)} MB` : '…'}. This happens once: after that they load from your
        browser.
      </p>
    );
  }
  if (isNatural(mode) && status.natural === 'failed') {
    return (
      <p className="notice">
        {mode === 'gpu'
          ? "Natural voices can't run on this graphics card, so your browser's basic voices are reading instead. Try Natural, which runs on the processor."
          : "Natural voices can't run on this device, so your browser's basic voices are reading instead."}
      </p>
    );
  }
  if (status.needsTap && !tapAsked) return <p className="notice">Tap or click anywhere on the page to let the voices speak.</p>;
  return null;
}

function Summary({
  view,
  rematch,
  interviews,
  onInterviews,
}: {
  view: ReturnType<typeof buildView>;
  /** This game's id, for someone who can start another with the same contestants. */
  rematch: string | null;
  interviews: number;
  onInterviews: () => void;
}) {
  return (
    <section className="summary">
      <h2>Results</h2>
      <ol>
        {finishingOrder(view.seats).map((s) => (
          <li key={s.info.seat}>
            <strong>{s.info.name}</strong>
            {modelOf(s.info) && <span className="muted"> ({modelOf(s.info)})</span>} {outcome(s)}
          </li>
        ))}
      </ol>
      <div className="summary__actions">
        {rematch && (
          <Link className="btn btn--gold" to={`/?again=${rematch}`} title="Set up another game with the same contestants and options">
            Rematch
          </Link>
        )}
        <Link className={rematch ? 'btn' : 'btn btn--gold'} to="/">
          {rematch ? 'New game' : 'Play again'}
        </Link>
        {/* Games from before the interviews started have none. */}
        {interviews > 0 && (
          <button type="button" className="btn" onClick={onInterviews}>
            Read the exit interviews
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * Keeps `--fill-top` on a sticky panel set to where it starts on screen, so CSS can make it
 * reach just to the bottom of the screen however far down the notices above have pushed it.
 * As the page scrolls it rises until it sticks under the header, growing to fill the space.
 */
function useFillScreen(el: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!el) return;
    let frame = 0;
    const fit = () => {
      frame = 0;
      const style = getComputedStyle(el);
      if (style.position !== 'sticky') return; // narrow screens lay it out another way
      const top = Math.max(el.getBoundingClientRect().top, parseFloat(style.top) || 0);
      el.style.setProperty('--fill-top', `${Math.round(top)}px`);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    fit();
    const observer = new ResizeObserver(later);
    observer.observe(el.closest('.page') ?? document.body);
    window.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('scroll', later);
      window.removeEventListener('resize', later);
    };
  }, [el]);
}
