import { defineConfig } from 'vitest/config';

// The size-limit tests build answers of 85 MB, and on the CI machine, shared by several runners, one took 7.4 s against the default 5 s.
export default defineConfig({ test: { testTimeout: 30_000, experimental: { diagnostics: false } } });
