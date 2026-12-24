import { defineConfig } from 'vitest/config';

// The CI machine is shared by several runners, where a test that waits on the database can pass the default 5 s.
export default defineConfig({ test: { testTimeout: 30_000, experimental: { diagnostics: false } } });
