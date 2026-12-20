/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths: the build also works when served from any folder.
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  worker: { format: 'es' },
  optimizeDeps: {
    // xmllint-wasm loads its own .wasm at runtime: it must not be pre-bundled.
    exclude: ['xmllint-wasm'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
  },
});
