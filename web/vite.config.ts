import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The ONNX runtime the voices run on. Its WebAssembly is served from this site (not a CDN).
const ortDist = path.dirname(createRequire(import.meta.url).resolve('onnxruntime-web'));

/**
 * The runtime for each build of the voice worker. On the CPU, the WebAssembly-only build: it's
 * quicker there, and its file is half the size. On the graphics card (tts-gpu.worker.ts), the
 * WebGPU build. transformers.js (under kokoro-js) imports the runtime itself, so the choice is made
 * here, per worker: Vite builds each worker on its own, with its own copy of this plugin.
 */
function voiceRuntime(): Plugin {
  let gpu = false;
  const file = (name: 'mjs' | 'wasm') => path.join(ortDist, `ort-wasm-simd-threaded${gpu ? '.jsep' : ''}.${name}`);
  return {
    name: 'voice-runtime',
    enforce: 'pre',
    options(opts) {
      const input = opts.input;
      const entries = typeof input === 'string' ? [input] : Array.isArray(input) ? input : Object.values(input ?? {});
      gpu = entries.some((e) => /tts-gpu\.worker/.test(e));
      return null;
    },
    async resolveId(source, importer, options) {
      const [id, query] = source.split('?');
      const withQuery = (p: string) => (query ? `${p}?${query}` : p);
      if (id === 'onnxruntime-web') {
        return this.resolve(gpu ? 'onnxruntime-web/webgpu' : 'onnxruntime-web/wasm', importer, { ...options, skipSelf: true });
      }
      if (id === 'ort-wasm-url') return withQuery(file('wasm'));
      // The runtime loads this small loader script for its WebAssembly when it starts.
      if (id === 'ort-mjs-url') return withQuery(file('mjs'));
      return null;
    },
  };
}

export default defineConfig({
  plugins: [react(), voiceRuntime()],
  resolve: {
    alias: [
      // kokoro-js reads voices from disk under Node; in the browser it downloads them instead.
      { find: /^(fs\/promises|path)$/, replacement: path.resolve(import.meta.dirname, 'src/lib/voice/empty.ts') },
    ],
  },
  // The voice workers load parts of the runtime as they need them, which takes ES modules.
  worker: { format: 'es', plugins: () => [voiceRuntime()] },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: true },
      '/healthz': 'http://localhost:3000',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
