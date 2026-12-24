import { defineConfig } from 'vitest/config';

// Many tests run the real ffmpeg, and on the CI machine, shared by several runners, an encode of 2 s has taken over 30 s and one of 6 s took 68 s.
export default defineConfig({ test: { testTimeout: 120_000, experimental: { diagnostics: false } } });
