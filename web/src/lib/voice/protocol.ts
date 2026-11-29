/** Messages between the page and the voice worker. */

export type ToWorker =
  | { type: 'load' }
  | { type: 'speak'; id: number; text: string; voice: string }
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
