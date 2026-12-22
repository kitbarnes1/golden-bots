import { speakable, voiceById, type Mood, type Voice } from '@gb/shared';
import { inMood, prosodyOf, rateFor } from './prosody';
import type { FromWorker, ToWorker } from './protocol';

/** Off, Kokoro's natural voices (run in this browser), or the browser's own basic ones. */
export type VoiceMode = 'off' | 'natural' | 'gpu' | 'basic';
export const VOICE_MODES: readonly VoiceMode[] = ['off', 'natural', 'gpu', 'basic'];
/** Natural voices, run on the CPU ('natural') or the graphics card ('gpu'). */
export const isNatural = (mode: VoiceMode): boolean => mode === 'natural' || mode === 'gpu';
const deviceFor = (mode: VoiceMode) => (mode === 'gpu' ? 'webgpu' : 'wasm');

/** Can this browser run the natural voices on the graphics card (WebGPU)? */
export async function gpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

export interface Line {
  text: string;
  /** Kokoro voice id; basic voices are tuned to match it. */
  voice: string;
  /** Table talk, which can be skipped if speech falls behind a live game. Claims, picks and the host never are. */
  chatter: boolean;
  /** Who is talking (a seat, or the host) and to whom (a seat, or null for everyone): shown on screen while it's heard. */
  seat?: number | 'host';
  to?: number | null;
  /** The game event the line comes from. */
  seq?: number;
  /** How it's said: the voice's speed, pitch and loudness follow it. */
  mood?: Mood;
}

export interface VoiceStatus {
  mode: VoiceMode;
  /** Natural voices: downloading (with bytes so far and in all), ready, or not possible on this device. */
  natural: 'idle' | 'loading' | 'ready' | 'failed';
  loaded: number;
  total: number;
  /** The browser wants a tap or a key press before it will play sound. */
  needsTap: boolean;
  /** The line being heard right now. */
  speaking: Line | null;
}

interface Job {
  line: Line;
  done: () => void;
  /** Called when the line starts to be heard (not if it's dropped or skipped). */
  onStart?: () => void;
  /** Live lines only: when it was queued, so one left waiting too long can be dropped. */
  liveSince?: number;
}

/** A line the worker is turning into audio (or has), whether or not it has started playing. */
interface Render {
  id: number;
  key: string;
  /** Sentences made but not yet scheduled to play. */
  chunks: AudioBuffer[];
  finished: boolean;
  onChange: (() => void) | null;
  /** Characters in the line, and seconds of it made so far (at the voice's own speed). */
  chars: number;
  made: number;
  /** The length of each sentence in characters, and how many of them have been made. */
  sentences: number[];
  parts: number;
}

/** Lengths of a line's sentences, split about where the voice model splits them. */
const sentenceLengths = (text: string) => (text.match(/[^.!?]+[.!?]*/g) ?? [text]).map((p) => p.trim().length).filter((n) => n > 0);

/**
 * Kokoro leaves about a quarter of a second of silence before each sentence and half a second
 * after it. Trimmed to this much (seconds), sentences follow on with a natural pause.
 */
const KEEP_BEFORE = 0.03;
const KEEP_AFTER = 0.15;
/** Quieter than this counts as silence. */
const SILENT = 0.01;

/** Samples with the silence at either end trimmed down to a short pause. */
function trimmed(samples: Float32Array, sampleRate: number): Float32Array {
  let start = 0;
  while (start < samples.length && Math.abs(samples[start]!) < SILENT) start++;
  if (start === samples.length) return samples;
  let end = samples.length - 1;
  while (end > start && Math.abs(samples[end]!) < SILENT) end--;
  return samples.subarray(Math.max(0, start - Math.round(KEEP_BEFORE * sampleRate)), Math.min(samples.length, end + 1 + Math.round(KEEP_AFTER * sampleRate)));
}

/** A little over this much spare, in seconds, before a line starts, in case a sentence is slower to make than expected. */
const SPARE_S = 0.5;

/**
 * A live game can say things faster than they can be voiced, so keeping up beats saying everything:
 * at most this many lines wait (table talk is dropped first, then the oldest)...
 */
const MAX_BEHIND = 2;
/**
 * ...and a line that has waited this long is dropped: the game has moved on. Table talk goes sooner;
 * the host, claims and picks (eliminations, the reveal) are worth a longer wait.
 */
const LIVE_STALE_MS = { chatter: 8_000, other: 20_000 };
const isStale = (j: Job, now: number) => j.liveSince !== undefined && now - j.liveSince > LIVE_STALE_MS[j.line.chatter ? 'chatter' : 'other'];
/** Lines made ahead of time for a replay, at most. */
const MAX_PREFETCHED = 2;
/** A line whose audio stops coming for this long is given up on, so a replay never stalls on it. */
const STALL_MS = 45_000;

const keyOf = (line: Line) => `${line.voice}|${line.mood ?? ''}|${line.text}`;

/**
 * Reads lines aloud, one at a time, in the voice each player was cast with.
 * Natural voices come from a worker running the Kokoro model. Each line plays
 * as soon as its first sentence is ready, and the next line is made while the
 * current one plays. If the model can't run here, the browser's speechSynthesis
 * is used instead, varied in pitch and speed.
 */
class Speaker {
  private status: VoiceStatus = { mode: 'off', natural: 'idle', loaded: 0, total: 0, needsTap: false, speaking: null };
  private readonly listeners = new Set<() => void>();
  private queue: Job[] = [];
  /** The line being made (natural) or spoken (basic); the next one waits for it. */
  private current: { stop: () => void } | null = null;
  /** Lines started but not yet finished playing, so stop() can settle them. */
  private readonly playing = new Set<() => void>();
  private held = 0;
  private worker: Worker | null = null;
  /** Where the worker runs the model, and the devices it couldn't run on here. */
  private workerDevice: 'wasm' | 'webgpu' | null = null;
  private readonly failed = new Set<'wasm' | 'webgpu'>();
  private ctx: AudioContext | null = null;
  /** Where on the audio clock the next sentence starts, so lines follow on without overlapping. */
  private playhead = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextId = 0;
  private readonly renders = new Map<string, Render>();
  private readonly byId = new Map<number, Render>();
  private readyWaiters: ((ok: boolean) => void)[] = [];
  /**
   * How fast this device makes speech (seconds of it per second of waiting) and how long a
   * character takes to say, learned as lines are made. A slow device makes speech slower than it's
   * said, so a line only starts once enough is made to play to the end without stopping.
   */
  private makeRate = 0.5;
  /** The rate above is a guess until the first sentence is made: that replaces it, later ones adjust it. */
  private rateMeasured = false;
  private secondsPerChar = 0.065;
  /** When the worker last handed back a sentence, or started on a line after being idle. */
  private workerMark = 0;
  /** When the voices last got anywhere: some of the model arrived, or a sentence was made or said. */
  private progressAt = Date.now();

  // For React's useSyncExternalStore.
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getStatus = () => this.status;

  private set(patch: Partial<VoiceStatus>) {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) fn();
  }

  /**
   * How long (ms) the voices have been getting nowhere. Not the same as slow: 0 while anything is
   * being said, or while they're hushed for the microphone.
   */
  stuckFor(): number {
    const saying = this.ctx?.state === 'running' && this.playhead > this.ctx.currentTime;
    if (saying || this.held > 0) this.progressAt = Date.now();
    return Date.now() - this.progressAt;
  }

  setMode(mode: VoiceMode): void {
    if (mode === this.status.mode) return;
    this.stop();
    this.set({ mode });
    if (isNatural(mode)) {
      // The CPU and the graphics card each have their own worker and model.
      if (this.worker && this.workerDevice !== deviceFor(mode)) this.closeWorker();
      this.set({ natural: this.failed.has(deviceFor(mode)) ? 'failed' : this.status.natural });
      this.loadNatural();
    }
    if (mode !== 'off') this.watchForTap();
  }

  /** Call from a click or key press: browsers only start sound after one. */
  unlock(): void {
    if (this.status.mode === 'off') return;
    if (isNatural(this.status.mode)) this.ctx ??= new AudioContext();
    if (this.ctx?.state === 'suspended' && this.held === 0) void this.ctx.resume();
    this.set({ needsTap: false });
  }

  /**
   * Say a line. Resolves when it has been said, skipped or dropped.
   * Live games pass `live`, so table talk that's fallen behind is dropped rather than read out late.
   * `onStart` is called the moment the line starts to be heard, so its words can appear on screen with it.
   */
  say(line: Line, { live = false, onStart }: { live?: boolean; onStart?: () => void } = {}): Promise<void> {
    const text = speakable(line.text);
    if (this.status.mode === 'off' || !text) return Promise.resolve();
    return new Promise((done) => {
      const now = Date.now();
      // With nothing else to say, the wait for this line starts now.
      if (!this.current && this.playing.size === 0) this.progressAt = now;
      this.queue.push({ line: { ...line, text }, done, ...(onStart ? { onStart } : {}), ...(live ? { liveSince: now } : {}) });
      if (live) this.catchUp(now);
      this.pump();
    });
  }

  /** Live: drop lines that are too old, then table talk, then the oldest, until few enough are waiting. */
  private catchUp(now: number): void {
    const newest = this.queue.at(-1);
    const drop = (j: Job) => {
      j.done();
      return false;
    };
    this.queue = this.queue.filter((j) => j === newest || !isStale(j, now) || drop(j));
    for (const chatterFirst of [true, false]) {
      while (this.queue.filter((j) => j.liveSince !== undefined).length > MAX_BEHIND) {
        const victim = this.queue.find((j) => j !== newest && j.liveSince !== undefined && (!chatterFirst || j.line.chatter));
        if (!victim) break;
        this.queue.splice(this.queue.indexOf(victim), 1);
        victim.done();
      }
    }
  }

  /** Start making a line that's coming up (in a replay), so it can play the moment it's due. */
  prefetch(line: Line): void {
    const text = speakable(line.text);
    if (!isNatural(this.status.mode) || this.status.natural === 'failed' || !text) return;
    // After the line being said now: pump() is waiting on this same promise, and goes first.
    void this.naturalReady().then((ok) => {
      if (!ok || !isNatural(this.status.mode)) return;
      const waiting = [...this.renders.values()].filter((r) => !r.onChange);
      if (waiting.length >= MAX_PREFETCHED) this.drop(waiting[0]!);
      this.render({ ...line, text });
    });
  }

  /** Stop talking and forget everything queued or made ahead. */
  stop(): void {
    for (const j of this.queue) j.done();
    this.queue = [];
    this.current?.stop();
    this.current = null;
    for (const s of this.sources) s.stop();
    this.sources.clear();
    for (const r of [...this.renders.values()]) this.drop(r);
    for (const settle of [...this.playing]) settle();
    this.playing.clear();
    this.playhead = 0;
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    if (this.status.speaking) this.set({ speaking: null });
  }

  /** Hush while the microphone is listening, so it doesn't hear the AIs. Pairs with release(). */
  hold(): void {
    if (this.held++ > 0) return;
    void this.ctx?.suspend();
    if ('speechSynthesis' in window) speechSynthesis.pause();
  }

  release(): void {
    if (this.held === 0 || --this.held > 0) return;
    void this.ctx?.resume();
    if ('speechSynthesis' in window) speechSynthesis.resume();
  }

  private pump(): void {
    if (this.current) return;
    // A live line that went stale while it waited isn't worth saying now.
    while (this.queue[0] && isStale(this.queue[0], Date.now())) this.queue.shift()!.done();
    if (this.queue.length === 0) return;
    const job = this.queue.shift()!;
    let stopped = false;
    let stopNow = () => {};
    const current = { stop: () => ((stopped = true), stopNow()) };
    this.current = current;
    const next = () => {
      if (this.current === current) this.current = null;
      this.pump();
    };
    // While a line is heard, it's the one speaking (shown on screen), until it ends or the next one starts.
    let began = false;
    let ended = false;
    const begin = () => {
      if (began || ended || stopped) return;
      began = true;
      this.set({ speaking: job.line });
      job.onStart?.();
    };
    const finish = () => {
      ended = true;
      if (this.status.speaking === job.line) this.set({ speaking: null });
      job.done();
    };
    void (async () => {
      const natural = isNatural(this.status.mode) && (await this.naturalReady());
      // A live line can go stale while the natural voices download.
      if (stopped || this.status.mode === 'off' || isStale(job, Date.now())) {
        job.done();
        next();
      } else if (natural) {
        // The next line is made while this one plays: only the making holds up the queue.
        // (stop() settles a line that's playing.)
        const { made, played } = this.playNatural(job.line, begin);
        made.then(next, next);
        played.then(finish, finish);
      } else {
        await this.playBasic(job.line, (fn) => (stopNow = fn), begin).catch(() => {});
        finish();
        next();
      }
    })();
  }

  // ------------------------------------------------------------ natural

  private loadNatural(): void {
    const device = deviceFor(this.status.mode);
    if (this.worker || this.failed.has(device)) return;
    this.set({ natural: 'loading', loaded: 0, total: 0 });
    // Two builds of the same worker, each on the runtime for its device (see vite.config.ts).
    const worker =
      device === 'webgpu'
        ? new Worker(new URL('./tts-gpu.worker.ts', import.meta.url), { type: 'module' })
        : new Worker(new URL('./tts.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    this.workerDevice = device;
    // Messages from a worker that's since been closed (the device changed) are ignored.
    worker.onmessage = (e: MessageEvent<FromWorker>) => worker === this.worker && this.fromWorker(e.data);
    worker.onerror = () => worker === this.worker && this.fromWorker({ type: 'failed', message: 'The voice worker could not start.' });
    this.toWorker({ type: 'load', device });
  }

  /** Done with this device's worker: anything waiting for it carries on without natural voices. */
  private closeWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerDevice = null;
    this.rateMeasured = false;
    this.renders.clear();
    this.byId.clear();
    for (const w of this.readyWaiters) w(false);
    this.readyWaiters = [];
    this.set({ natural: 'idle' });
  }

  private fromWorker(msg: FromWorker): void {
    this.progressAt = Date.now();
    if (msg.type === 'progress') this.set({ loaded: msg.loaded, total: msg.total });
    else if (msg.type === 'ready' || msg.type === 'failed') {
      this.set({ natural: msg.type === 'ready' ? 'ready' : 'failed' });
      if (msg.type === 'failed' && this.workerDevice) this.failed.add(this.workerDevice);
      if (msg.type === 'failed') console.warn('Natural voices are not available here:', msg.message);
      for (const w of this.readyWaiters) w(msg.type === 'ready');
      this.readyWaiters = [];
    } else if (msg.type === 'audio') {
      const r = this.byId.get(msg.id);
      if (!r) return;
      this.ctx ??= new AudioContext();
      const now = performance.now();
      const samples = trimmed(msg.samples, msg.sampleRate);
      const seconds = samples.length / msg.sampleRate;
      if (now > this.workerMark) {
        const rate = Math.min(10, (seconds * 1000) / (now - this.workerMark));
        this.makeRate = this.rateMeasured ? 0.7 * this.makeRate + 0.3 * rate : rate;
        this.rateMeasured = true;
      }
      this.workerMark = now;
      const buffer = this.ctx.createBuffer(1, samples.length, msg.sampleRate);
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
      r.chunks.push(buffer);
      r.made += buffer.duration;
      r.parts++;
      r.onChange?.();
    } else if (msg.type === 'done') {
      const r = this.byId.get(msg.id);
      if (!r) return;
      if (msg.error) console.warn('A line could not be voiced:', msg.error);
      if (!msg.error && r.chars >= 20 && r.made > 0) this.secondsPerChar = 0.7 * this.secondsPerChar + 0.3 * (r.made / r.chars);
      r.finished = true;
      r.onChange?.();
    }
  }

  private toWorker(msg: ToWorker): void {
    this.worker?.postMessage(msg);
  }

  /** Waits for the model while it downloads; false if it can't run here (basic voices stand in). */
  private naturalReady(): Promise<boolean> {
    if (this.status.natural === 'ready') return Promise.resolve(true);
    if (this.status.natural === 'failed') return Promise.resolve(false);
    this.loadNatural();
    return new Promise((resolve) => this.readyWaiters.push(resolve));
  }

  /** The worker's audio for a line: the one already being made for it, or a new one. */
  private render(line: Line): Render {
    const key = keyOf(line);
    const existing = this.renders.get(key);
    if (existing) return existing;
    // The worker makes one line at a time: if it had nothing to do, its clock starts now.
    if (![...this.renders.values()].some((x) => !x.finished)) this.workerMark = performance.now();
    const r: Render = { id: ++this.nextId, key, chunks: [], finished: false, onChange: null, chars: line.text.length, made: 0, sentences: sentenceLengths(line.text), parts: 0 };
    this.renders.set(key, r);
    this.byId.set(r.id, r);
    // A pitch shift comes from playing faster or slower (see playNatural), so the speed asked for here allows for it.
    const { speed, pitch } = prosodyOf(line.mood);
    this.toWorker({ type: 'speak', id: r.id, text: inMood(line.text, line.mood), voice: line.voice, speed: speed / rateFor(pitch) });
    return r;
  }

  private drop(r: Render): void {
    if (!r.finished) this.toWorker({ type: 'cancel', id: r.id });
    this.renders.delete(r.key);
    this.byId.delete(r.id);
  }

  /**
   * Plays a line's sentences one after another, as they're made, straight after
   * whatever is already playing. `made` resolves once the whole line is made, and
   * `played` once its last sentence has finished playing. `onStart` is called when
   * its first sentence starts on the audio clock.
   */
  private playNatural(line: Line, onStart: () => void): { made: Promise<void>; played: Promise<void> } {
    const ctx = (this.ctx ??= new AudioContext());
    const r = this.render(line);
    // The mood: higher or lower (played faster or slower), and louder or quieter.
    const { pitch, gain } = prosodyOf(line.mood);
    const rate = rateFor(pitch);
    const volume = ctx.createGain();
    volume.gain.value = gain;
    volume.connect(ctx.destination);
    let made!: () => void;
    let played!: () => void;
    const madeP = new Promise<void>((res) => (made = res));
    const playedP = new Promise<void>((res) => (played = res));
    let pending = 0;
    let settled = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    // The first sentence is queued to start at a time on the audio clock, which stops while the clock is suspended.
    let startAt: number | null = null;
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    const waitForStart = () => {
      const ms = (startAt! - ctx.currentTime) * 1000;
      if (ms <= 0) return onStart();
      startTimer = setTimeout(waitForStart, Math.max(20, ms));
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      clearTimeout(startTimer);
      this.playing.delete(settle);
      // (Given up on while a sentence still plays: let it finish.)
      if (pending === 0) volume.disconnect();
      made();
      played();
    };
    this.playing.add(settle);
    // If the worker goes quiet (it crashed, say), give up on the line rather than wait for ever.
    const stillWaiting = () => {
      clearTimeout(watchdog);
      if (r.finished) return;
      watchdog = setTimeout(() => {
        if (this.held > 0) return stillWaiting();
        console.warn('Gave up on a line the voice worker never finished.');
        this.drop(r);
        settle();
      }, STALL_MS);
    };
    stillWaiting();
    const check = () => {
      if (r.finished) {
        this.renders.delete(r.key);
        this.byId.delete(r.id);
        made();
        if (pending === 0) settle();
      }
    };
    // Held back until it can play through without stopping between sentences (see readyToPlay).
    let begun = false;
    r.onChange = () => {
      stillWaiting();
      if (!begun && !this.readyToPlay(r)) return;
      begun = true;
      for (const buffer of r.chunks.splice(0)) {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = rate;
        source.connect(volume);
        this.playhead = Math.max(this.playhead, ctx.currentTime + 0.05);
        source.start(this.playhead);
        if (startAt === null) {
          startAt = this.playhead;
          waitForStart();
        }
        this.playhead += buffer.duration / rate;
        this.sources.add(source);
        pending++;
        source.onended = () => {
          this.sources.delete(source);
          pending--;
          check();
        };
      }
      check();
    };
    r.onChange();
    return { made: madeP, played: playedP };
  }

  /**
   * Can this line start without running dry part way? Yes once it's all made, or once every sentence
   * still to come should be made before the ones ahead of it have been said. Speech arrives a whole
   * sentence at a time, so a short sentence before a long one isn't enough to start on, even on a
   * device that makes speech faster than it's said.
   */
  private readyToPlay(r: Render): boolean {
    if (r.finished) return true;
    if (r.made === 0) return false;
    let saying = r.made - SPARE_S;
    let making = 0;
    for (const chars of r.sentences.slice(r.parts)) {
      const seconds = chars * this.secondsPerChar;
      making += seconds / this.makeRate;
      if (making > saying) return false;
      saying += seconds;
    }
    return true;
  }

  // ------------------------------------------------------------ basic

  /** The browser's own voices: one for the accent and gender, set apart by pitch and speed. */
  private playBasic(line: Line, onStop: (fn: () => void) => void, onStart: () => void): Promise<void> {
    if (!('speechSynthesis' in window)) return Promise.resolve();
    const voice = voiceById(line.voice);
    const tone = basicTone(line.voice, voice);
    // The mood, as near as the browser's voices allow: they can't be made louder than full volume.
    const mood = prosodyOf(line.mood);
    return new Promise<void>((resolve) => {
      // A sentence at a time: some browsers stop long utterances part way.
      const parts = line.text.match(/[^.!?]+[.!?]*/g)?.map((p) => p.trim()).filter(Boolean) ?? [line.text];
      let i = 0;
      let stopped = false;
      onStop(() => {
        stopped = true;
        speechSynthesis.cancel();
        resolve();
      });
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const next = () => {
        clearTimeout(watchdog);
        if (stopped) return;
        if (i >= parts.length) return resolve();
        const part = parts[i++]!;
        const u = new SpeechSynthesisUtterance(part);
        // Each sentence moves on once, whether it ended, failed or was given up on.
        let moved = false;
        const moveOn = () => {
          if (moved) return;
          moved = true;
          this.progressAt = Date.now();
          next();
        };
        // Some browsers never say they've finished (or have no voices at all): move on after a generous wait.
        const guard = () => {
          watchdog = setTimeout(() => (this.held > 0 ? guard() : (speechSynthesis.cancel(), moveOn())), 4000 + part.length * 120);
        };
        guard();
        u.lang = voice?.accent === 'american' ? 'en-US' : 'en-GB';
        const pick = browserVoice(u.lang, voice?.gender, line.voice);
        if (pick) u.voice = pick;
        u.pitch = Math.min(2, Math.max(0, tone.pitch + mood.pitch * 0.06));
        u.rate = tone.rate * mood.speed;
        u.volume = Math.min(1, mood.gain);
        u.onend = moveOn;
        u.onerror = moveOn;
        if (i === 1) {
          // Some browsers never say they've started: count it as started soon after asking.
          u.onstart = onStart;
          setTimeout(onStart, 600);
        }
        speechSynthesis.speak(u);
      };
      next();
    });
  }

  /** Browsers start with sound blocked until the page has been touched. */
  private watchForTap(): void {
    if (navigator.userActivation?.hasBeenActive) return this.unlock();
    this.set({ needsTap: true });
    const onTap = () => {
      window.removeEventListener('pointerdown', onTap);
      window.removeEventListener('keydown', onTap);
      this.unlock();
    };
    window.addEventListener('pointerdown', onTap);
    window.addEventListener('keydown', onTap);
  }
}

/** A steady pitch and speed for each cast voice, so basic voices still tell the players apart. */
function basicTone(id: string, voice: Voice | undefined): { pitch: number; rate: number } {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const spread = (n: number) => ((h >>> n) % 100) / 100; // 0 to 1
  const base = voice?.gender === 'female' ? 1.15 : voice?.gender === 'male' ? 0.85 : 1;
  return { pitch: base + (spread(3) - 0.5) * 0.3, rate: 0.95 + spread(11) * 0.15 };
}

const FEMALE = /female|woman|zira|hazel|susan|libby|sonia|maisie|kate|serena|stephanie|aria|jenny|michelle|samantha|karen|moira|tessa|fiona|victoria|allison|ava|emma|amy|olivia|natasha|sara/i;
const MALE = /\bmale|\bman\b|george|ryan|thomas|daniel|oliver|arthur|alfie|david|mark|guy|christopher|eric|alex|fred|tom|aaron|james|brian|matthew/i;

/** An English voice from the browser, matching accent and gender where it can; the same one each time for a cast voice. */
function browserVoice(lang: string, gender: 'female' | 'male' | undefined, id: string): SpeechSynthesisVoice | undefined {
  const all = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith('en'));
  const sameLang = all.filter((v) => v.lang.replace('_', '-').toLowerCase() === lang.toLowerCase());
  const pool = sameLang.length ? sameLang : all;
  const fits = gender ? pool.filter((v) => (gender === 'female' ? FEMALE : MALE).test(v.name) && !(gender === 'male' && FEMALE.test(v.name))) : [];
  const choices = fits.length ? fits : pool;
  if (!choices.length) return undefined;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return choices[h % choices.length];
}

export const speaker = new Speaker();
