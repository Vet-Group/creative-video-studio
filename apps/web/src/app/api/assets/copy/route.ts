import { readJson } from '@/lib/assets';
import { copyResult } from '@/lib/in-process';
import { guard } from '@/lib/session';

/**
 * Copies a finished result (`{ assetId }`, the output of a job) into a new input asset of the caller's on the server: an output is not an input, so a job cannot name it.
 * Which results, kinds and sizes, and the hourly limit: lib/in-process.ts copyResult. The asset and its job are in the active workspace either way.
 */
export async function POST(request: Request) {
  const g = await guard(request, 'member');
  if (g.error) return g.error;
  const body = (await readJson(request)) as { assetId?: unknown } | null;
  if (typeof body?.assetId !== 'string') return Response.json({ error: 'send the clip\'s asset id in "assetId"' }, { status: 400 });
  const copied = await copyResult(g.session.user.id, g.workspaceId, body.assetId);
  if (copied.error) return copied.error;
  return Response.json({ assets: [copied.asset] }, { status: 201 });
}
