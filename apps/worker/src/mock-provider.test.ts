import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImageProviderJob, ImageSubmitRequest, ProviderJob, SubmitRequest } from '@cvs/core/providers';
import { expect, test } from 'vitest';
import { createMockImageProvider, createMockProvider } from './mock-provider';

test('two jobs of one ratio get their own copy of one sample, and another ratio gets another sample', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cvs-mock-'));
  try {
    for (const [provider, ext] of [[createMockProvider({ runMs: 0, dir }), 'mp4'], [createMockImageProvider({ runMs: 0, dir }), 'png']] as const) {
      const submit = async (ratio: string) => {
        const { providerJobId } = await provider.submit({ prompt: 'p', ratio } as SubmitRequest & ImageSubmitRequest);
        const status = await provider.status({ providerJobId } as ProviderJob & ImageProviderJob);
        return fileURLToPath((status as { outputUrl: string }).outputUrl);
      };
      const [a, b, wide] = await Promise.all([submit('9:16'), submit('9:16'), submit('16:9')]);
      expect(new Set([a, b, wide]).size).toBe(3);
      expect(await readFile(a)).toEqual(await readFile(b));
      expect((await readFile(wide)).equals(await readFile(a))).toBe(false);
      expect((await readdir(dir)).filter((f) => f.startsWith('sample-') && f.endsWith(ext))).toHaveLength(2);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
