import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The ONNX runtime the voices run on. Its WebAssembly is served from this site (not a CDN), and the
// WebAssembly-only build is used: on-device CPU is all the voices need, and its file is half the size.
const ortDist = path.dirname(createRequire(import.meta.url).resolve('onnxruntime-web'));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/wasm' },
      { find: /^ort-wasm-url(?=\?|$)/, replacement: path.join(ortDist, 'ort-wasm-simd-threaded.wasm') },
      // The runtime loads this small loader script for its WebAssembly when it starts.
      { find: /^ort-mjs-url(?=\?|$)/, replacement: path.join(ortDist, 'ort-wasm-simd-threaded.mjs') },
      // kokoro-js reads voices from disk under Node; in the browser it downloads them instead.
      { find: /^(fs\/promises|path)$/, replacement: path.resolve(import.meta.dirname, 'src/lib/voice/empty.ts') },
    ],
  },
  // The voice worker loads parts of the runtime as it needs them, which takes ES modules.
  worker: { format: 'es' },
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
