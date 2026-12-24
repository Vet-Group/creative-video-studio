import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { writeChangelogIndex } from './scripts/changelog-index';

writeChangelogIndex();

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // tsconfig says jsx: preserve for Next; the component specs render to static markup and need the JSX compiled.
  oxc: { jsx: { runtime: 'automatic' } },
  // The Playwright specs run with `pnpm e2e`. The CI machine is shared by several runners, where a test that calls every admin route passed the default 5 s.
  test: { testTimeout: 30_000, exclude: [...configDefaults.exclude, 'e2e/**'], setupFiles: ['./vitest.setup.ts'], experimental: { diagnostics: false } },
});
