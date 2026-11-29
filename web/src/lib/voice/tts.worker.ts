/// <reference lib="webworker" />
// Natural voices: the open Kokoro model, run by kokoro-js on this device's CPU (WebAssembly, the
// q8 model of about 90 MB) or its graphics card (WebGPU, the fp32 model of about 330 MB). The model
// downloads from Hugging Face the first time and is cached by the browser after that.
//
// This file is built twice (see vite.config.ts): as is, on the WebAssembly-only runtime, for the
// CPU (quicker there); and as tts-gpu.worker.ts, on the WebGPU runtime, for the graphics card.
import { env, KokoroTTS, TextSplitterStream } from 'kokoro-js';
import ortMjs from 'ort-mjs-url?url';
import ortWasm from 'ort-wasm-url?url';
import type { FromWorker, ToWorker } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
/** The server only hands out voices from the cast list, all of which Kokoro has. */
type KokoroVoice = NonNullable<NonNullable<Parameters<KokoroTTS['stream']>[1]>['voice']>;

// The runtime's WebAssembly, and the script that loads it, come from this site, not a CDN.
// (In the graphics card's build, these are the WebGPU runtime's.)
env.wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href };

let loading: Promise<KokoroTTS | null> | null = null;
const cancelled = new Set<number>();
let queue: Promise<void> = Promise.resolve();

const post = (msg: FromWorker, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

function load(device: 'wasm' | 'webgpu'): Promise<KokoroTTS | null> {
  loading ??= (async () => {
    // Each file reports its own progress; add them up for one bar.
    const files = new Map<string, { loaded: number; total: number }>();
    try {
      const tts = await KokoroTTS.from_pretrained(MODEL, {
        // On the graphics card the full-precision model is the one to use (quantised ones can sound
        // wrong there); on the CPU the quantised one is a quarter of the size and quick enough.
        dtype: device === 'webgpu' ? 'fp32' : 'q8',
        device,
        progress_callback: (p) => {
          if (p.status !== 'progress' || !('file' in p)) return;
          files.set(p.file, { loaded: p.loaded, total: p.total });
          let loaded = 0;
          let total = 0;
          for (const f of files.values()) {
            loaded += f.loaded;
            total += f.total;
          }
          post({ type: 'progress', loaded, total });
        },
      });
      // The first thing made is slow (the runtime sets itself up; on a graphics card it compiles its
      // shaders, about 6 s). Do that now, on a word nobody hears, so the game's first line is quick.
      try {
        await tts.generate('Hello.', { voice: 'af_heart' });
      } catch {
        // A real line will show the problem, if there is one.
      }
      post({ type: 'ready' });
      return tts;
    } catch (err) {
      post({ type: 'failed', message: err instanceof Error ? err.message : String(err) });
      return null;
    }
  })();
  return loading;
}

async function speak(id: number, text: string, voice: string, speed: number): Promise<void> {
  // The page asks to load first, naming the device; a line can only follow that.
  const tts = await (loading ?? Promise.resolve(null));
  if (!tts) return post({ type: 'done', id, error: 'Natural voices are not available.' });
  try {
    // A sentence at a time, so the first one plays while the rest are still being made. Given a plain
    // string, kokoro-js 1.2.1 never closes its sentence splitter and waits for ever after the
    // second-to-last sentence, so hand it a splitter that's already been closed.
    const sentences = new TextSplitterStream();
    sentences.push(text);
    sentences.close();
    for await (const { audio } of tts.stream(sentences, { voice: voice as KokoroVoice, speed })) {
      if (cancelled.has(id)) break;
      // A copy to hand over: the model's own buffers must stay usable for the next sentence.
      const samples = new Float32Array(audio.audio as Float32Array);
      post({ type: 'audio', id, samples, sampleRate: audio.sampling_rate }, [samples.buffer]);
    }
    post({ type: 'done', id });
  } catch (err) {
    post({ type: 'done', id, error: err instanceof Error ? err.message : String(err) });
  } finally {
    cancelled.delete(id);
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  if (msg.type === 'load') void load(msg.device);
  else if (msg.type === 'cancel') cancelled.add(msg.id);
  // One line at a time, in order.
  else if (msg.type === 'speak') queue = queue.then(() => (cancelled.has(msg.id) ? post({ type: 'done', id: msg.id }) : speak(msg.id, msg.text, msg.voice, msg.speed)));
};
