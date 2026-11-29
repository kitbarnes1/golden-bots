/// <reference lib="webworker" />
// The natural voices on the graphics card: the same worker as tts.worker.ts, built on the ONNX
// runtime's WebGPU build instead of its WebAssembly-only one (see voiceRuntime in vite.config.ts).
import './tts.worker';
