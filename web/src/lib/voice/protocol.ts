/** Messages between the page and the voice worker. */

export type ToWorker =
  /** wasm runs the model on the CPU (the small q8 model); webgpu on the graphics card (the full fp32 one). */
  | { type: 'load'; device: 'wasm' | 'webgpu' }
  /** speed: 1 is the voice's own pace. */
  | { type: 'speak'; id: number; text: string; voice: string; speed: number }
  | { type: 'cancel'; id: number };

export type FromWorker =
  /** Downloading the model and voices: bytes so far, and in all (0 until known). */
  | { type: 'progress'; loaded: number; total: number }
  | { type: 'ready' }
  /** The model couldn't load, so this device can't use natural voices. */
  | { type: 'failed'; message: string }
  /** One sentence of a line, ready to play. */
  | { type: 'audio'; id: number; samples: Float32Array; sampleRate: number }
  | { type: 'done'; id: number; error?: string };
