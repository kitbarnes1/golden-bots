import { randomBytes, randomUUID } from 'node:crypto';
import {
  DEFAULT_OPTIONS,
  SHOW_NAMES,
  canSee,
  castVoices,
  type CreateGameRequest,
  type CreateGameResponse,
  type GameEvent,
  type GameOptions,
  type GameStatus,
  type LiveStatus,
  type PlayerInfo,
  type SeatSpec,
  type Viewer,
} from '@gb/shared';
import { HumanAgent, type SubmitResult } from '../agents/human.js';
import { LlmAgent } from '../agents/llm.js';
import { MOCK_STRATEGIES, MockAgent } from '../agents/mock.js';
import type { Agent } from '../agents/types.js';
import type { Config } from '../config.js';
import { UNNAMED_HUMAN_KEY, type Db } from '../db.js';
import { GameAbortedError, GameEngine, GameFatalError } from '../engine/engine.js';
import { mulberry32, randomSeed, shuffle } from '../engine/rng.js';
import type { OpenRouterClient } from '../llm/openrouter.js';
import type { ModelCatalog } from '../models.js';

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export type StreamMessage =
  | { kind: 'event'; event: GameEvent }
  | { kind: 'status'; status: LiveStatus }
  | { kind: 'end'; status: GameStatus };

export interface Subscriber {
  viewer: Viewer;
  send: (msg: StreamMessage) => void;
}

interface RunningGame {
  id: string;
  engine: GameEngine;
  humans: Map<number, HumanAgent>;
  subscribers: Set<Subscriber>;
  abort: AbortController;
  hasHuman: boolean;
  autoplay: boolean;
  lastStatus?: LiveStatus;
  done: Promise<void>;
  /** The human's seat, and their pages that are following the game. */
  humanSeat?: number;
  playerStreams: Set<Subscriber>;
  pauseTimer?: NodeJS.Timeout;
  /** Runs out when the game has stayed paused for the limit. */
  giveUpTimer?: NodeJS.Timeout;
  /** Why the server stopped the game itself, to show in place of the usual "stopped" message. */
  stopReason?: string;
}

/** A reload or a blip shouldn't pause the game: wait this long after the player's page goes. */
const PAUSE_GRACE_MS = 5_000;
/** A brand-new game gives the player a little longer to open the page. */
const FIRST_JOIN_GRACE_MS = 15_000;

/** OpenRouter ids look like "org/model", optionally with a ":variant" such as ":free". */
const MODEL_ID = /^[\w.-]+\/[\w.:-]+$/;

export interface Logger {
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
}

export class GameManager {
  private readonly running = new Map<string, RunningGame>();

  constructor(
    private readonly db: Db,
    private readonly cfg: Config,
    /** The client for the current OpenRouter key (null without one). Each game keeps the one it started with. */
    private readonly openRouter: () => OpenRouterClient | null,
    private readonly catalog: ModelCatalog,
    private readonly log: Logger,
  ) {}

  get runningCount(): number {
    return this.running.size;
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  hasRunningAutoplay(): boolean {
    return [...this.running.values()].some((g) => g.autoplay);
  }

  createGame(req: CreateGameRequest, opts: { autoplay?: boolean } = {}): CreateGameResponse {
    if (this.running.size >= this.cfg.maxConcurrentGames) {
      throw new HttpError(429, `There are already ${this.running.size} games in progress. Try again shortly.`);
    }
    const client = this.openRouter();
    const seats = this.validateSeats(req.seats, client !== null);
    const options = this.validateOptions(req.options);
    const rng = mulberry32(options.seed ^ 0x5eed);

    // Random seating, so nobody always speaks first.
    const order = shuffle(seats.map((_, i) => i), rng);
    const seated = order.map((i) => seats[i]!);
    const players = this.namePlayers(seated, rng);

    const id = randomUUID();
    const abort = new AbortController();
    const humans = new Map<number, HumanAgent>();
    let playerToken: string | undefined;
    let humanSeat: number | undefined;

    const agents: Agent[] = seated.map((spec, seat) => {
      const agentSeed = (options.seed + seat * 7919) >>> 0;
      if (spec.kind === 'human') {
        const human = new HumanAgent(new MockAgent('mock/honest', agentSeed), this.cfg.humanTimeoutMs);
        humans.set(seat, human);
        playerToken = randomBytes(24).toString('hex');
        humanSeat = seat;
        return human;
      }
      if (spec.kind === 'mock') return new MockAgent(spec.model!, agentSeed, this.cfg.mockDelayMs);
      return new LlmAgent(client!, spec.model!, {
        reasoningEffort: options.reasoningEffort,
        maxTokens: this.cfg.llmMaxTokens,
        repairAttempts: 1,
      });
    });

    this.db.createGame({
      id,
      createdAt: Date.now(),
      options,
      ranked: !seated.some((s) => s.kind === 'mock'),
      players: players.map((p) => ({
        ...p,
        // Players who gave no name share one leaderboard entry, whatever the show called them.
        playerKey: p.kind !== 'human' ? p.model! : seated[p.seat]!.name ? `human:${p.name.toLowerCase()}` : UNNAMED_HUMAN_KEY,
        ...(p.seat === humanSeat ? { playerToken } : {}),
      })),
    });

    const game: RunningGame = {
      id,
      humans,
      subscribers: new Set(),
      abort,
      hasHuman: humans.size > 0,
      autoplay: opts.autoplay ?? false,
      engine: null as unknown as GameEngine,
      done: Promise.resolve(),
      ...(humanSeat !== undefined ? { humanSeat } : {}),
      playerStreams: new Set(),
    };
    game.engine = new GameEngine({
      players,
      agents,
      options,
      signal: abort.signal,
      voteRevealMs: this.cfg.voteRevealMs,
      warn: (message, detail) => this.log.warn({ gameId: id, ...detail }, message),
      emit: (event) => this.onEvent(game, event),
      onStatus: (status) => {
        game.lastStatus = status;
        this.broadcast(game, { kind: 'status', status });
      },
    });
    this.running.set(id, game);
    // run() records how the game ended; if even that fails (a full disk, say), log it rather than crash.
    game.done = this.run(game).catch((err: unknown) => this.log.error({ err, gameId: id }, 'Could not record how the game ended'));
    if (game.humanSeat !== undefined) this.schedulePause(game, FIRST_JOIN_GRACE_MS);
    this.log.info({ gameId: id, players: players.map((p) => p.model ?? p.name) }, 'Game started');

    return { id, ...(playerToken ? { playerToken, seat: humanSeat } : {}) };
  }

  private async run(game: RunningGame): Promise<void> {
    let status: GameStatus = 'finished';
    try {
      const result = await game.engine.run();
      this.db.finishGame(game.id, 'finished', { jackpot: result.jackpot, stats: result.stats });
    } catch (err) {
      const aborted = err instanceof GameAbortedError || game.abort.signal.aborted;
      status = aborted ? 'abandoned' : 'error';
      const message = aborted ? (game.stopReason ?? 'The game was stopped.') : err instanceof Error ? err.message : String(err);
      if (err instanceof GameFatalError) this.log.warn({ gameId: game.id, reason: err.message }, 'Game stopped');
      else if (!aborted) this.log.error({ err, gameId: game.id }, 'Game crashed');
      try {
        game.engine.fail(message);
      } catch (persistErr) {
        this.log.error({ err: persistErr }, 'Could not record game error');
      }
      this.db.finishGame(game.id, status, { jackpot: null, stats: game.engine.stats, error: message });
    } finally {
      clearTimeout(game.pauseTimer);
      clearTimeout(game.giveUpTimer);
      this.broadcast(game, { kind: 'end', status });
      this.running.delete(game.id);
    }
  }

  /** Pause after `ms` unless the player is back by then. */
  private schedulePause(game: RunningGame, ms: number): void {
    clearTimeout(game.pauseTimer);
    game.pauseTimer = setTimeout(() => {
      // Once autopilot has taken over for them, the game plays out without waiting.
      const absent = game.humanSeat !== undefined && game.humans.get(game.humanSeat)?.absent;
      if (game.playerStreams.size === 0 && game.humanSeat !== undefined && !absent && this.humanStillIn(game) && this.running.has(game.id)) {
        game.engine.pause(game.humanSeat);
      }
    }, ms);
  }

  private onEvent(game: RunningGame, event: GameEvent): void {
    this.db.appendEvent(game.id, event);
    this.broadcast(game, { kind: 'event', event });
    if (event.type === 'paused') this.startPauseLimit(game);
    else if (event.type === 'resumed') clearTimeout(game.giveUpTimer);
  }

  /** A game left paused for a long time is stopped, so one nobody comes back to doesn't hold a slot for ever. */
  private startPauseLimit(game: RunningGame): void {
    clearTimeout(game.giveUpTimer);
    const limit = this.cfg.pauseLimitMs;
    if (limit <= 0) return;
    game.giveUpTimer = setTimeout(() => {
      const minutes = Math.max(1, Math.round(limit / 60_000));
      game.stopReason = `It waited ${minutes} minute${minutes === 1 ? '' : 's'} for its player, who didn't come back to it.`;
      this.log.info({ gameId: game.id }, 'Stopping a game left paused too long');
      game.abort.abort();
    }, limit);
  }

  private broadcast(game: RunningGame, msg: StreamMessage): void {
    for (const sub of game.subscribers) {
      if (msg.kind === 'event' && !canSee(msg.event, sub.viewer)) continue;
      try {
        sub.send(msg);
      } catch (err) {
        this.log.warn({ err }, 'Dropping stream subscriber');
        this.unsubscribe(game, sub);
      }
    }
  }

  /**
   * Who is looking? While a game with a human is live, nobody gets to see
   * hidden balls or private thoughts (the human could just open another tab).
   * Otherwise, everyone sees everything.
   */
  viewerFor(gameId: string, token: string | undefined): Viewer {
    const seat = token ? this.db.seatForToken(gameId, token) : undefined;
    const live = this.running.get(gameId);
    const omniscient = !(live && this.humanStillIn(live));
    return seat !== undefined ? { seat, omniscient } : { omniscient };
  }

  /** Once the human is knocked out they can't affect the game, so nothing needs hiding (or pausing for them). */
  private humanStillIn(game: RunningGame): boolean {
    return game.humanSeat !== undefined && !game.engine.events.some((e) => e.type === 'eliminated' && e.seat === game.humanSeat);
  }

  /** Stream a running game: backlog after `afterSeq`, then live messages. Returns an unsubscribe fn, or null if not running. */
  subscribe(gameId: string, afterSeq: number, sub: Subscriber): (() => void) | null {
    const game = this.running.get(gameId);
    if (!game) return null;
    for (const event of game.engine.events) {
      if (event.seq > afterSeq && canSee(event, sub.viewer)) sub.send({ kind: 'event', event });
    }
    if (game.lastStatus) sub.send({ kind: 'status', status: game.lastStatus });
    game.subscribers.add(sub);

    // The game only goes on while the human player has it open.
    if (game.humanSeat !== undefined && sub.viewer.seat === game.humanSeat) {
      game.playerStreams.add(sub);
      clearTimeout(game.pauseTimer);
      game.engine.resume('away');
    }
    return () => this.unsubscribe(game, sub);
  }

  private unsubscribe(game: RunningGame, sub: Subscriber): void {
    game.subscribers.delete(sub);
    if (game.playerStreams.delete(sub) && game.playerStreams.size === 0) this.schedulePause(game, PAUSE_GRACE_MS);
  }

  submitHumanAction(gameId: string, token: string, requestId: string, response: unknown): SubmitResult {
    const game = this.running.get(gameId);
    if (!game) return { ok: false, status: 409, error: 'This game is not running.' };
    const seat = this.db.seatForToken(gameId, token);
    const human = seat !== undefined ? game.humans.get(seat) : undefined;
    if (!human) return { ok: false, status: 400, error: 'You are not playing in this game.' };
    return human.submit(requestId, response);
  }

  /** A human contestant says something in the open floor. */
  postChat(gameId: string, token: string, text: unknown, to: unknown): SubmitResult {
    const found = this.humanSeat(gameId, token);
    if (!found.ok) return found;
    const res = found.game.engine.postChat(found.seat, typeof text === 'string' ? text : '', typeof to === 'number' ? to : null);
    return res.ok ? res : { ok: false, status: 409, error: res.error };
  }

  /** The human has read what an AI just said ("read at my own pace"): carry on. */
  continueReading(gameId: string, token: string): SubmitResult {
    const found = this.humanSeat(gameId, token);
    if (!found.ok) return found;
    return found.game.engine.resume('reading') ? { ok: true } : { ok: false, status: 409, error: 'The game is not waiting for you to read.' };
  }

  /** A human contestant has nothing more to say in this chat. */
  doneTalking(gameId: string, token: string): SubmitResult {
    const found = this.humanSeat(gameId, token);
    if (!found.ok) return found;
    const res = found.game.engine.doneTalking(found.seat);
    return res.ok ? res : { ok: false, status: 409, error: res.error };
  }

  private humanSeat(
    gameId: string,
    token: string,
  ): { ok: true; game: RunningGame; seat: number } | { ok: false; status: 400 | 409; error: string } {
    const game = this.running.get(gameId);
    if (!game) return { ok: false, status: 409, error: 'This game is not running.' };
    const seat = this.db.seatForToken(gameId, token);
    if (seat === undefined || !game.humans.has(seat)) return { ok: false, status: 400, error: 'You are not playing in this game.' };
    return { ok: true, game, seat };
  }

  abort(gameId: string): boolean {
    const game = this.running.get(gameId);
    if (!game) return false;
    game.abort.abort();
    return true;
  }

  async shutdown(): Promise<void> {
    const games = [...this.running.values()];
    for (const g of games) g.abort.abort();
    await Promise.allSettled(games.map((g) => g.done));
  }

  // ------------------------------------------------------------ validation

  private validateSeats(seats: unknown, hasKey: boolean): SeatSpec[] {
    if (!Array.isArray(seats) || seats.length !== 4) throw new HttpError(400, 'Choose exactly four contestants.');
    const specs = seats.map((raw): SeatSpec => {
      const s = (raw ?? {}) as Partial<SeatSpec>;
      if (s.kind === 'human') return { kind: 'human', name: cleanName(s.name) };
      if (s.kind === 'mock') {
        if (!MOCK_STRATEGIES.some((m) => m.id === s.model)) throw new HttpError(400, `Unknown mock player ${String(s.model)}.`);
        return { kind: 'mock', model: s.model! };
      }
      if (s.kind === 'ai') {
        if (typeof s.model !== 'string' || !MODEL_ID.test(s.model)) {
          throw new HttpError(400, `"${String(s.model)}" is not a valid OpenRouter model id.`);
        }
        if (!hasKey) throw new HttpError(400, 'No OpenRouter API key is set: add one on the Settings page (or set OPENROUTER_API_KEY).');
        return { kind: 'ai', model: s.model };
      }
      throw new HttpError(400, 'Each seat must be ai, human or mock.');
    });
    if (specs.filter((s) => s.kind === 'human').length > 1) {
      throw new HttpError(400, 'Only one human player per game.');
    }
    return specs;
  }

  private validateOptions(raw: Partial<GameOptions> | undefined): GameOptions {
    const o = raw ?? {};
    const clamp = (v: unknown, min: number, max: number, fallback: number) =>
      typeof v === 'number' && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : fallback;
    const effort = ['none', 'low', 'medium', 'high'].includes(o.reasoningEffort as string)
      ? (o.reasoningEffort as GameOptions['reasoningEffort'])
      : DEFAULT_OPTIONS.reasoningEffort;
    return {
      chatSeconds: clamp(o.chatSeconds, 0, 300, DEFAULT_OPTIONS.chatSeconds),
      finalChatSeconds: clamp(o.finalChatSeconds, 0, 300, DEFAULT_OPTIONS.finalChatSeconds),
      reflectSeconds: clamp(o.reflectSeconds, 0, 300, DEFAULT_OPTIONS.reflectSeconds),
      chatMaxMessages: clamp(o.chatMaxMessages, 2, 40, DEFAULT_OPTIONS.chatMaxMessages),
      revealModelNames: typeof o.revealModelNames === 'boolean' ? o.revealModelNames : DEFAULT_OPTIONS.revealModelNames,
      readAtMyPace: typeof o.readAtMyPace === 'boolean' ? o.readAtMyPace : DEFAULT_OPTIONS.readAtMyPace,
      reasoningEffort: effort,
      seed: clamp(o.seed, 0, 2 ** 31 - 1, randomSeed()),
    };
  }

  private namePlayers(seats: SeatSpec[], rng: () => number): PlayerInfo[] {
    const taken = new Set<string>();
    const unique = (base: string) => {
      let name = base;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} (${n})`;
      taken.add(name.toLowerCase());
      return name;
    };
    // Humans pick first so they keep the name they asked for.
    const names: string[] = [];
    seats.forEach((s, i) => {
      if (s.kind === 'human' && s.name) names[i] = unique(s.name);
    });
    // Everyone else plays under a show-style first name (a human who gave none too); the model is shown underneath.
    const cast = shuffle(
      SHOW_NAMES.filter((n) => !taken.has(n.name.toLowerCase())),
      rng,
    );
    const castAs = seats.map((s) => (s.kind === 'human' && s.name ? undefined : cast.shift()!));
    castAs.forEach((c, i) => {
      if (c) names[i] = unique(c.name);
    });
    // A voice for each AI and mock, matching their name. Humans speak for themselves, so get none.
    const speakers = seats.flatMap((s, i) => (s.kind === 'human' ? [] : [i]));
    const voices = castVoices(
      speakers.map((i) => castAs[i]!.gender),
      rng,
    );
    return seats.map((s, seat): PlayerInfo => {
      if (s.kind === 'human') return { seat, name: names[seat]!, kind: 'human' };
      const label =
        s.kind === 'mock'
          ? MOCK_STRATEGIES.find((m) => m.id === s.model)!.name
          : this.catalog.label(s.model!);
      return {
        seat,
        name: names[seat]!,
        kind: s.kind,
        model: s.model!,
        modelLabel: label,
        gender: castAs[seat]!.gender,
        voice: voices[speakers.indexOf(seat)]!,
      };
    });
  }
}

/** A human's chosen name, tidied. Empty if they didn't give one. */
function cleanName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.replace(/[^\p{L}\p{N} '\-]/gu, '').replace(/\s+/g, ' ').trim() : '';
  return name.slice(0, 20);
}
