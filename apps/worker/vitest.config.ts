import { defineConfig } from 'vitest/config';

// Many tests run the real ffmpeg, and on the CI machine, shared by several runners, a one-second encode has taken over the default 5 s.
export default defineConfig({ test: { testTimeout: 30_000, experimental: { diagnostics: false } } });
