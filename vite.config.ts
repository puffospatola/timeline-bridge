/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  // Percorsi relativi: la build funziona anche aperta da una cartella qualsiasi.
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  worker: { format: 'es' },
  optimizeDeps: {
    // xmllint-wasm carica il proprio .wasm a runtime: non va pre-impacchettato.
    exclude: ['xmllint-wasm'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
  },
});
