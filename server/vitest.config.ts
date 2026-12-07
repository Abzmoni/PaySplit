import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // PGlite (WASM Postgres) can crash a forked worker on Windows when several run at once.
    fileParallelism: false,
    pool: 'threads',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    env: { NODE_ENV: 'test', APP_URL: 'http://localhost:5173' },
  },
});
