import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { appBySlug } from '@/lib/apps';
import { ApiError } from '@/lib/api';
import { type Board, BoardList, BoardView, boardError, clipLabel, clipsTodayText, confirmVideo, fresher, libraryLink, listCovers, pollPlan, retryModel, RunStep, renderReason, restDue, sheetLayout, STORYBOARD_EXAMPLE, shownTab, StoryboardApp, StoryboardExamples, sendAction } from './StoryboardApp';

const samples = vi.hoisted(() => ({ have: new Set<string>(), pending: false }));
const fetched = vi.hoisted(() => ({ answer: null as unknown }));
const asks = vi.hoisted(() => ({ dialog: [] as unknown[], run: [] as unknown[] }));
vi.mock('./Confirm', async (orig) => ({ ...(await orig<typeof import('./Confirm')>()), confirmDialog: async (o: unknown) => (asks.dialog.push(o), true) }));
vi.mock('@/lib/run-guard', async (orig) => ({ ...(await orig<typeof import('@/lib/run-guard')>()), confirmRun: async (...a: unknown[]) => (asks.run.push(a), true) }));
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<typeof import('@/lib/api')>()), api: async () => fetched.answer }));
vi.mock('@/lib/use-samples', async (orig) => ({ ...(await orig<typeof import('@/lib/use-samples')>()), useSamples: () => samples.have, samplesPending: () => samples.pending }));
beforeEach(() => {
  samples.have = new Set();
  samples.pending = false;
});

const app = appBySlug('storyboard-video')!;
type Scene = Board['scenes'][number];
const job = (status: string, o: object = {}) =>
  ({ id: `j-${status}`, modelId: 'turbo', status, error: null, failureReason: null, resolution: '1K', modelResolution: null, unbilled: false, outputAssetId: status === 'succeeded' ? 'out' : null, gone: false, qc: null, ...o }) as NonNullable<Scene['imageJob']>;
const scene = (i: number, o: object = {}): Scene => ({ key: `k${i}`, vi: `Scene ${i}`, image: `still ${i}`, motion: `push ${i}`, stale: false, submitting: false, waiting: false, redosLeft: 3, imageJob: job('succeeded'), clipJob: null, spentUsd: '0.0000', ...o });
const board = (o: Partial<Board> = {}): Board =>
  ({
    id: 'b1', idea: 'a cosy hoodie', aspect: '9:16', status: 'draft', display: 'draft', writingScene: null, rendered: false, rev: 1, error: null,
    scenes: [scene(1), scene(2), scene(3)],
    modelId: 'turbo', defaultModelId: 'turbo', models: [{ id: 'turbo', label: 'MiniMax Turbo 480p', isMock: false, resolution: '480p', durationSec: 5, estimateUsd: '0.1250', audio: true, noPeople: false }],
    clipUsd: '0.1250', totalUsd: '0.3750', seamlessUsd: null, seamlessJob: null, imageUsd: '0.0420', imageAnchoredUsd: '0.0540', spentUsd: '0.0000', cast: '', imagesLeft: 22, clipsToday: { used: 1, cap: 10 }, joinBlocker: null, outputAssetId: null, ...o,
  }) as Board;
const view = (b: Board) =>
  renderToStaticMarkup(<BoardView board={b} drafts={{}} setDrafts={() => {}} busy={false} isAdmin={false} onSave={() => {}} onAct={() => {}} onRetry={() => {}} onVideo={() => {}} onSeamless={() => {}} />);

describe('the helpers', () => {
  test('polls every 4 s while writing or a still runs, every 10 s while clips run or join, and not on a final state', () => {
    expect(pollPlan(board({ status: 'writing' }))).toEqual({ ms: 4000, tries: 45 });
    expect(pollPlan(board({ scenes: [scene(1, { imageJob: job('running') }), scene(2), scene(3)] }))).toEqual({ ms: 4000, tries: 45 });
    expect(pollPlan(board())).toBeNull();
    expect(pollPlan(board({ status: 'rendering' }))).toEqual({ ms: 10_000, tries: 180 });
    expect(pollPlan(board({ status: 'joining' }))).toEqual({ ms: 10_000, tries: 180 });
    expect(pollPlan(board({ status: 'succeeded' }))).toBeNull();
    expect(pollPlan(null)).toBeNull();
  });

  test('the waiting scenes are asked for once scene 1’s still succeeded, never while it runs, failed or is gone, nor with no scene waiting', () => {
    const rest = [scene(2, { imageJob: null, waiting: true }), scene(3, { imageJob: null, waiting: true })];
    expect(restDue(board({ scenes: [scene(1), ...rest] }))).toBe('b1:j-succeeded');
    expect(restDue(board({ scenes: [scene(1, { imageJob: job('running') }), ...rest] }))).toBeNull();
    expect(restDue(board({ scenes: [scene(1, { imageJob: job('failed') }), ...rest] }))).toBeNull();
    expect(restDue(board({ scenes: [scene(1, { imageJob: job('succeeded', { gone: true }) }), ...rest] }))).toBeNull();
    expect(restDue(board({ scenes: [scene(1), scene(2, { imageJob: null }), scene(3)] }))).toBeNull(); // a scene added later, or a redo of scene 1
    expect(restDue(board({ status: 'rendering', scenes: [scene(1), ...rest] }))).toBeNull();
  });

  test('a refused ask for the waiting scenes is not repeated by a new rev, only by a new scene 1 still', () => {
    const rest = [scene(2, { imageJob: null, waiting: true }), scene(3, { imageJob: null, waiting: true })];
    const asked = restDue(board({ rev: 4, scenes: [scene(1), ...rest] }));
    expect(restDue(board({ rev: 5, scenes: [scene(1), ...rest] }))).toBe(asked);
    expect(restDue(board({ rev: 6, scenes: [scene(1, { imageJob: job('succeeded', { id: 'j-redo' }) }), ...rest] }))).not.toBe(asked);
  });

  test('turns "Làm video" off with the reason: a scene without its still, no price, or too few clips left today', () => {
    expect(renderReason(board())).toBeNull();
    expect(renderReason(board({ scenes: [scene(1, { imageJob: null }), scene(2), scene(3)] }))).toBe('Mọi cảnh cần có ảnh trước khi làm video.');
    expect(renderReason(board({ totalUsd: null }))).toBe('Mô hình video đang tắt. Hãy chọn mô hình khác.');
    expect(renderReason(board({ clipsToday: { used: 8, cap: 10 } }))).toBe('Không đủ lượt clip hôm nay: cần 3, còn 2.');
    expect(clipLabel(null)).toBe('Chưa có clip');
    expect(['queued', 'running', 'succeeded', 'failed', 'timed_out'].map((st) => clipLabel(job(st)))).toEqual(['Đang chờ', 'Đang làm', 'Xong', 'Lỗi', 'Lỗi']);
  });
});

describe('the board view', () => {
  test('while the AI writes: three skeleton cards and a polite live note', () => {
    const html = view(board({ status: 'writing', display: 'writing', scenes: [] }));
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('AI đang viết kịch bản…');
    expect(html.match(/skeleton/g)!.length).toBeGreaterThanOrEqual(3);
  });

  test('a failed write offers Viết lại', () => {
    expect(view(board({ status: 'failed', display: 'failed', scenes: [] }))).toContain('Viết lại');
  });

  test('a draft shows each scene to edit, the redo price with the redos left, and the price line with today’s clips', () => {
    const html = view(board());
    expect(html.match(/<textarea/g)).toHaveLength(9); // the Vietnamese text and the two English prompts of each scene
    expect(html).toContain('Prompt tiếng Anh');
    expect(html).toContain('Tạo lại ảnh – $0.042 (còn 3 lần)');
    expect(html).toContain('3 cảnh × $0.125 = $0.375 · ghép miễn phí · dùng 1/10 lượt hôm nay');
    expect(html).toMatch(/<button type="button" class="primary"[^>]*>Làm video<\/button>/);
    expect(html).toMatch(/disabled=""[^>]*>Xoá cảnh/); // at the minimum of 3
  });

  test('"Làm video" is off with its reason when the day has too few clips left', () => {
    const html = view(board({ clipsToday: { used: 9, cap: 10 } }));
    expect(html).toContain('Không đủ lượt clip hôm nay: cần 3, còn 1.');
    expect(html).toMatch(/disabled=""[^>]*>Làm video/);
  });

  test('a stale still asks for an update, and a scene without one shows its placeholder and the make button', () => {
    const html = view(board({ scenes: [scene(1, { stale: true }), scene(2, { imageJob: null }), scene(3)] }));
    expect(html).toContain('Cần cập nhật prompt');
    expect(html).toContain('Chưa có ảnh');
    expect(html).toContain('Tạo ảnh 1 cảnh – $0.054'); // a later scene goes with scene 1's still as its second image
  });

  test('scenes 2..N are priced with scene 1’s still as their second image, and the rest wait while scene 1’s still is being made', () => {
    const fresh = view(board({ scenes: [scene(1, { imageJob: null }), scene(2, { imageJob: null }), scene(3, { imageJob: null })] }));
    expect(fresh).toContain('Tạo ảnh 3 cảnh – $0.15'); // $0.042 + 2 × $0.054
    expect(view(board())).toContain('Tạo lại ảnh – $0.054 (còn 3 lần)');
    const waiting = view(board({ scenes: [scene(1, { imageJob: job('running') }), scene(2, { imageJob: null, waiting: true }), scene(3, { imageJob: null, waiting: true })] }));
    expect(waiting).toMatch(/disabled=""[^>]*>Tạo ảnh 2 cảnh/);
    const redoing = view(board({ scenes: [scene(1, { imageJob: job('running') }), scene(2), scene(3)] }));
    expect(redoing.match(/disabled=""[^>]*>Tạo lại ảnh – \$0.054/g)).toHaveLength(2); // a redo of a later scene waits for scene 1 too
  });

  test('a failed scene 1 still holds the rest with the reason and the one-input price; with no redo left they go at that price', () => {
    const broken = view(board({ scenes: [scene(1, { imageJob: job('failed') }), scene(2, { imageJob: null }), scene(3)] }));
    expect(broken).toMatch(/disabled=""[^>]*>Tạo ảnh 1 cảnh – \$0.042/);
    expect(broken).toMatch(/disabled=""[^>]*>Tạo lại ảnh – \$0.042 \(còn 3 lần\)/); // scene 3's redo
    expect(broken).toContain('hãy tạo lại ảnh cảnh 1 trước');
    const spent = view(board({ scenes: [scene(1, { imageJob: job('failed'), redosLeft: 0 }), scene(2, { imageJob: null }), scene(3)] }));
    expect(spent).toMatch(/class="primary">Tạo ảnh 1 cảnh – \$0.042/);
    expect(spent).not.toContain('hãy tạo lại ảnh cảnh 1 trước');
  });

  test('the cast line shows read-only under the English prompts when the writer gave one', () => {
    expect(view(board({ cast: 'A woman in her 20s; a snowy street.' }))).toContain('Nhân vật chung: <span lang="en">A woman in her 20s; a snowy street.</span>');
    expect(view(board())).not.toContain('Nhân vật chung');
  });

  test('a render with a failed clip shows the chips and Thử lại cảnh with its price', () => {
    const html = view(board({ status: 'rendering', display: 'partial', rendered: true, scenes: [scene(1, { clipJob: job('succeeded') }), scene(2, { clipJob: job('failed', { resolution: null }) }), scene(3, { clipJob: job('running') })] }));
    expect(html).toContain('Xong');
    expect(html).toContain('Đang làm');
    expect(html).toContain('Không tạo được clip.');
    expect(html.match(/Thử lại cảnh bằng MiniMax Turbo 480p – \$0.125/g)).toHaveLength(1);
    expect(html).toContain('Cần thử lại 1 cảnh trước khi ghép video.');
    expect(html).not.toContain('<textarea');
  });

  test('a failed join is off with the reason while a clip is deleted', () => {
    const html = view(board({ status: 'failed', display: 'failed', rendered: true, joinBlocker: 'Clip cảnh 2 đã bị xoá: thử lại cảnh này' }));
    expect(html).toContain('Clip cảnh 2 đã bị xoá: thử lại cảnh này');
    expect(html).toMatch(/disabled=""[^>]*>Ghép lại/);
  });

  test('a finished board plays its video with no autoplay and offers the download', () => {
    const html = view(board({ status: 'succeeded', display: 'succeeded', rendered: true, outputAssetId: 'final' }));
    expect(html).toContain('src="/api/assets/final/content"');
    expect(html).not.toContain('autoplay');
    expect(html).toContain('href="/api/assets/final/download"');
  });
});

test('the app opens on the write form: the product slot, the idea box and the three shapes', () => {
  const html = renderToStaticMarkup(<StoryboardApp app={appBySlug('storyboard-video')!} />);
  expect(html).toContain('Ảnh sản phẩm');
  expect(html).toContain('Ý tưởng video');
  expect(html.match(/type="radio"/g)).toHaveLength(3);
  expect(html).toContain('Viết kịch bản');
});

describe('the Examples tab', () => {
  const tabs = (html: string) => [...html.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((m) => m[1]);

  test('is absent once the sample list loaded without the example clip', () => {
    samples.have = new Set([STORYBOARD_EXAMPLE.product]);
    expect(tabs(renderToStaticMarkup(<StoryboardApp app={app} />))).toEqual(['Lịch sử', 'Giới thiệu']);
  });

  test('shows from the start while the sample list loads, with a loading state in its panel', () => {
    samples.pending = true;
    expect(tabs(renderToStaticMarkup(<StoryboardApp app={app} />))).toEqual(['Lịch sử', 'Ví dụ', 'Giới thiệu']);
    const html = renderToStaticMarkup(<StoryboardExamples busy={false} onPick={() => {}} />);
    expect(html).toContain('Đang tải ví dụ…');
    expect(html).not.toContain('<video');
  });

  test('sits between History and About once the clip is uploaded', () => {
    samples.have = new Set([STORYBOARD_EXAMPLE.video]);
    expect(tabs(renderToStaticMarkup(<StoryboardApp app={app} />))).toEqual(['Lịch sử', 'Ví dụ', 'Giới thiệu']);
  });

  test('shows the clip with its poster, product photo and idea, and offers to reuse it once the photo is uploaded', () => {
    samples.have = new Set([STORYBOARD_EXAMPLE.video, STORYBOARD_EXAMPLE.poster, STORYBOARD_EXAMPLE.product]);
    const html = renderToStaticMarkup(<StoryboardExamples busy={false} onPick={() => {}} />);
    expect(html).toContain(`src="/api/samples/${STORYBOARD_EXAMPLE.video}"`);
    expect(html).toContain(`poster="/api/samples/${STORYBOARD_EXAMPLE.poster}"`);
    expect(html).toContain(`src="/api/samples/${STORYBOARD_EXAMPLE.product}"`);
    expect(html).toContain(STORYBOARD_EXAMPLE.idea);
    expect(html).toContain('Dùng ví dụ này');
  });

  test('without the photo sample shows the clip alone, with nothing to reuse', () => {
    samples.have = new Set([STORYBOARD_EXAMPLE.video]);
    const html = renderToStaticMarkup(<StoryboardExamples busy={false} onPick={() => {}} />);
    expect(html).toContain(`src="/api/samples/${STORYBOARD_EXAMPLE.video}"`);
    expect(html).not.toContain('poster=');
    expect(html).not.toContain(STORYBOARD_EXAMPLE.product);
    expect(html).not.toContain('Dùng ví dụ này');
  });
});

describe('review fixes', () => {
  test('a 4xx answer shows the route’s Vietnamese reason, the copy limit in Vietnamese, and an English one the fallback', () => {
    expect(boardError(new ApiError(409, 'Clip cảnh 2 đang được gửi đi. Hãy đợi một chút.'), 'fallback')).toBe('Clip cảnh 2 đang được gửi đi. Hãy đợi một chút.');
    expect(boardError(new ApiError(429, 'at most 200 new files an hour; try again later'), 'fallback')).toBe('Bạn đã tạo quá nhiều tệp trong một giờ. Hãy thử lại sau.');
    expect(boardError(new ApiError(400, 'a Run takes at most 4 images'), 'fallback')).toBe('fallback');
    expect(boardError(new ApiError(500, 'Lỗi máy chủ'), 'fallback')).toBe('fallback');
  });

  test('a polled board older than the one shown is ignored; a newer one or another board replaces it', () => {
    const shown = board({ rev: 5 });
    expect(fresher(shown, board({ rev: 4 }))).toBe(shown);
    const newer = board({ rev: 6 });
    expect(fresher(shown, newer)).toBe(newer);
    const other = board({ id: 'b2', rev: 1 });
    expect(fresher(shown, other)).toBe(other);
    expect(fresher(null, other)).toBe(other);
  });

  test('the model picker shows when the board’s model is not among the offered ones, even with one; not for the one offered model', () => {
    expect(view(board())).not.toContain('aria-haspopup="dialog"');
    expect(view(board({ modelId: 'gone' }))).toContain('aria-haspopup="dialog"');
  });

  test('a model that refuses a real person says so in the draft, before the clips are paid for; another model does not', () => {
    const seedance = { id: 'sd', label: 'Seedance 2.0', isMock: false, resolution: '720p', durationSec: 5, estimateUsd: '0.7560', audio: true, noPeople: true };
    const two = board().models.concat(seedance);
    expect(view(board({ models: two, modelId: 'sd' }))).toContain('Mô hình này từ chối ảnh có người thật. Ảnh cảnh có người do AI tạo cũng có thể bị từ chối: hãy chọn mô hình khác nếu kịch bản có người.');
    expect(view(board({ models: [seedance], modelId: 'sd' }))).toContain('từ chối ảnh có người thật'); // no picker for the one offered model, the note still
    expect(view(board({ models: two }))).not.toContain('từ chối ảnh có người thật');
    expect(view(board({ models: two, modelId: 'sd', status: 'rendering', display: 'rendering', rendered: true }))).not.toContain('từ chối ảnh có người thật');
  });

  test('a scene refused for a real person is retried on a model that takes people, chosen and priced before the send; another failure keeps its model', () => {
    const seedance = { id: 'sd', label: 'Seedance 2.0', isMock: false, resolution: '720p', durationSec: 5, estimateUsd: '0.7560', audio: true, noPeople: true };
    const kling = { ...seedance, id: 'kl', label: 'Kling', estimateUsd: '0.4200', noPeople: false };
    const partial = (reason: string | null, o: Partial<Board> = {}) => {
      const lost = (id: string) => ({ clipJob: job('failed', { id, modelId: 'sd', modelResolution: '720p', failureReason: reason }) });
      return board({ status: 'rendering', display: 'partial', rendered: true, modelId: 'sd', defaultModelId: 'sd', models: [...board().models, kling, seedance], scenes: [scene(1, lost('a')), scene(2, { clipJob: job('succeeded') }), scene(3, lost('b'))], ...o });
    };
    expect(retryModel(partial('real_person'))?.id).toBe('kl'); // the default one refuses people too: the cheapest with sound that is no less sharp, not the 480p one
    expect(retryModel(partial('real_person', { defaultModelId: 'turbo' }))?.id).toBe('kl');
    expect(retryModel(partial('real_person', { models: [...board().models, seedance] }))?.id).toBe('turbo'); // nothing as sharp takes people
    expect(retryModel(partial('real_person', { defaultModelId: 'kl' }))?.id).toBe('kl');
    expect(retryModel(partial('real_person', { models: [seedance] }))?.id).toBe('sd'); // nothing else is offered
    expect(retryModel(partial(null))?.id).toBe('sd');
    // A model not listed as refusing people that refused one here is left out as well, and a failed model no longer offered still sets the sharpness.
    expect(retryModel(partial('real_person', { models: [...board().models, { ...seedance, noPeople: false }, { ...kling, estimateUsd: '0.9000' }] }))?.id).toBe('kl');
    expect(retryModel(partial('real_person', { models: [...board().models, kling] }))?.id).toBe('kl');
    // Scene 1 failed on the 480p model for another reason, scene 2 was refused on the 720p one: the one choice suits both.
    const mixed = [scene(1, { clipJob: job('failed', { modelResolution: '480p' }) }), scene(2, { clipJob: job('failed', { id: 'b', modelId: 'sd', modelResolution: '720p', failureReason: 'real_person' }) }), scene(3)];
    expect(retryModel(partial(null, { scenes: mixed }))?.id).toBe('kl');
    expect(view(partial('real_person', { clipsToday: { used: 9, cap: 10 } }))).toMatch(/<button[^>]*disabled=""[^>]*>Thử lại cả 2 cảnh/); // one clip left today
    const html = view(partial('real_person'));
    expect(html.match(/Thử lại cảnh bằng Kling – \$0\.42/g)).toHaveLength(2);
    expect(html).toContain('Thử lại cả 2 cảnh – $0.84');
    expect(html).not.toContain('Mô hình này từ chối ảnh có người thật');
    expect(view(partial(null))).toContain('Mô hình này từ chối ảnh có người thật'); // still on Seedance: the note stays
    expect(view(board({ status: 'rendering', display: 'rendering', rendered: true, scenes: [scene(1, { clipJob: job('running') }), scene(2), scene(3)] }))).not.toContain('Thử lại');
  });

  test('a scene still being submitted offers no retry', () => {
    const html = view(board({ status: 'failed', display: 'failed', rendered: true, scenes: [scene(1, { clipJob: null, submitting: true }), scene(2, { clipJob: job('failed') }), scene(3, { clipJob: job('succeeded') })] }));
    expect(html.match(/Thử lại cảnh/g)).toHaveLength(1);
  });

  test('History pages with Xem thêm while the list has a next page', () => {
    const item = { id: 'b1', idea: 'a hoodie', aspect: '9:16', status: 'draft' as const, scenes: 3, outputAssetId: null, stillAssetId: null, createdAt: '2026-12-01T03:00:00Z' };
    const list = (next: string | null) => renderToStaticMarkup(<BoardList app={app} openId={null} onOpen={() => {}} onRemove={async () => false} onStart={() => {}} initial={{ boards: [item], next }} />);
    expect(list('b1')).toContain('>Xem thêm</button>');
    expect(list(null)).not.toContain('Xem thêm');
  });

  test('an empty History shows the app card art and a way to the form, as every app page does', () => {
    const empty = () => renderToStaticMarkup(<BoardList app={app} openId={null} onOpen={() => {}} onRemove={async () => false} onStart={() => {}} initial={{ boards: [], next: null }} />);
    samples.have = new Set(['app-storyboard-video.jpg', 'app-storyboard-video.mp4']);
    const html = empty();
    expect(html).toContain('class="library-empty"');
    expect(html).toContain('app-storyboard-video.mp4');
    expect(html).toContain('Chưa có kịch bản nào.');
    expect(html).toContain('>Viết kịch bản đầu tiên</button>');
  });
});

describe('second review fixes', () => {
  test('a draft whose still is being sent (no job yet) keeps polling', () => {
    expect(pollPlan(board({ scenes: [scene(1, { imageJob: null, submitting: true }), scene(2), scene(3)] }))).toEqual({ ms: 4000, tries: 45 });
  });

  test('an action’s answer is dropped once another board was opened, and applied while its board is still open', async () => {
    const a = board({ id: 'A' });
    fetched.answer = board({ id: 'A', rev: 2 });
    expect(await sendAction(a, '/images', {}, 'POST', () => 'B')).toBeNull();
    expect(await sendAction(a, '/images', {}, 'POST', () => null)).toBeNull();
    expect(await sendAction(a, '/images', {}, 'POST', () => 'A')).toBe(fetched.answer);
  });
});

describe('the product check of the stills', () => {
  const pending = { status: 'pending', reasons: [] };
  const flagged = { status: 'flagged', reasons: ['In, chữ hoặc logo bị méo hoặc thay đổi'] };

  test('keeps polling while a still’s check is pending, and stops once every check settled', () => {
    expect(pollPlan(board({ scenes: [scene(1, { imageJob: job('succeeded', { qc: pending }) }), scene(2), scene(3)] }))).toEqual({ ms: 4000, tries: 45 });
    expect(pollPlan(board({ scenes: [scene(1, { imageJob: job('succeeded', { qc: flagged }) }), scene(2, { imageJob: job('succeeded', { qc: { status: 'ok', reasons: [] } }) }), scene(3)] }))).toBeNull();
    expect(pollPlan(board({ scenes: [scene(1, { imageJob: job('succeeded', { qc: { status: 'error', reasons: [] } }) }), scene(2), scene(3)] }))).toBeNull(); // a lost check reads as error
  });

  test('a flagged still shows the reason as a status next to its redo button; a pending one a muted status line', () => {
    const html = view(board({ scenes: [scene(1, { imageJob: job('succeeded', { qc: flagged }) }), scene(2, { imageJob: job('succeeded', { id: 'j2', qc: pending }) }), scene(3)] }));
    expect(html).toMatch(/<div role="status" class="warn qc-flag"><p><strong>Sản phẩm có thể đã bị đổi<\/strong><\/p><ul><li>In, chữ hoặc logo bị méo hoặc thay đổi<\/li><\/ul><\/div>/);
    expect(html).toContain('<div role="status" class="muted qc-pending">Đang kiểm sản phẩm…</div>');
    expect(html.match(/Tạo lại ảnh – /g)).toHaveLength(3); // the redo stays as it was, with its own limit
    expect(html).toMatch(/<button type="button" class="primary"[^>]*>Làm video<\/button>/); // never blocked by a flag
  });

  test('"Làm video" asks once naming the flagged stills with the price; with none flagged it is the usual price confirm', async () => {
    asks.dialog = [];
    asks.run = [];
    expect(await confirmVideo(board({ scenes: [scene(1, { imageJob: job('succeeded', { qc: flagged }) }), scene(2, { imageJob: job('succeeded', { qc: flagged }) }), scene(3)] }))).toBe(true);
    expect(asks.dialog).toEqual([{ title: '2 cảnh có thể đã bị đổi sản phẩm. Vẫn làm video?', body: 'Bạn có thể bấm Tạo lại ảnh ở cảnh đó để sửa trước. Video 3 cảnh có giá $0.375.', confirmLabel: 'Vẫn làm video' }]);
    expect(asks.run).toEqual([]);
    await confirmVideo(board({ scenes: [scene(1, { imageJob: job('succeeded', { qc: pending }) }), scene(2), scene(3)] }));
    expect(asks.dialog).toHaveLength(1);
    expect(asks.run).toEqual([['0.3750', 'Làm video 3 cảnh với giá $0.375?']]);
  });
});

describe('costs, the contact sheet, the phone run bar and History thumbnails', () => {
  test('each scene shows what it cost so far and the board its total; nothing for a scene or board that cost nothing yet', () => {
    const html = view(board({ spentUsd: '0.4330', scenes: [scene(1, { spentUsd: '0.1790' }), scene(2, { spentUsd: '0.0540' }), scene(3)] }));
    expect(html).toContain('Đã tốn $0.433 cho kịch bản này, gồm ảnh, clip và AI viết kịch bản.');
    expect(html).toContain('<p class="muted">Đã tốn $0.179</p>');
    expect(html).toContain('<p class="muted">Đã tốn $0.054</p>');
    expect(html.match(/Đã tốn/g)).toHaveLength(3);
    expect(view(board())).not.toContain('Đã tốn');
  });

  test('the contact sheet button is off until a scene has its still, and on with one', () => {
    const none = board({ scenes: [scene(1, { imageJob: null }), scene(2, { imageJob: job('running') }), scene(3, { imageJob: job('succeeded', { gone: true }) })] });
    expect(view(none)).toMatch(/<button type="button" disabled="">Tải ảnh ghép các cảnh<\/button>/);
    expect(view(board({ scenes: [scene(1), scene(2, { imageJob: null }), scene(3, { imageJob: null })] }))).toMatch(/<button type="button">Tải ảnh ghép các cảnh<\/button>/);
    expect(view(board({ status: 'succeeded', display: 'succeeded', rendered: true, outputAssetId: 'v1' }))).toMatch(/<button type="button">Tải ảnh ghép các cảnh<\/button>/);
  });

  test('the contact sheet keeps one row of tall stills, wraps square and wide ones, and stays within 1600 px', () => {
    expect(sheetLayout(5, '9:16')).toEqual({ cols: 5, cellW: 300, cellH: 533, width: 1596, height: 613 });
    expect(sheetLayout(1, '9:16')).toEqual({ cols: 1, cellW: 360, cellH: 640, width: 392, height: 720 });
    expect(sheetLayout(4, '1:1')).toMatchObject({ cols: 3, width: 1600 });
    expect(sheetLayout(3, '16:9')).toMatchObject({ cols: 2, cellW: 776, cellH: 437, height: 16 + 2 * (437 + 48 + 16) });
  });

  test('the phone run bar holds the next paid step: the missing stills with their price, then the video with its price or its reason', () => {
    const bar = (b: Board) => renderToStaticMarkup(<RunStep board={b} busy={false} onImages={() => {}} onVideo={() => {}} />);
    expect(bar(board({ scenes: [scene(1, { imageJob: null }), scene(2, { imageJob: null }), scene(3, { imageJob: null })] }))).toMatch(/<button type="button" class="primary run">Tạo ảnh 3 cảnh<span class="run-cost">· \$0.15<\/span><\/button>/);
    expect(bar(board({ scenes: [scene(1, { imageJob: job('running') }), scene(2, { imageJob: null }), scene(3, { imageJob: null })] }))).toMatch(/disabled="">Tạo ảnh 2 cảnh/);
    expect(bar(board())).toMatch(/<button type="button" class="primary run">Làm video<span class="run-cost">· \$0.375<\/span><\/button>/);
    const off = bar(board({ clipsToday: { used: 9, cap: 10 } }));
    expect(off).toContain('class="sr-only">Không đủ lượt clip hôm nay: cần 3, còn 1.</span>');
    expect(off).toMatch(/disabled="" aria-describedby="[^"]+">Làm video/);
  });

  test('on a phone draft "Kịch bản mới" sits next to the state chip; elsewhere it stays in the run bar', () => {
    const html = renderToStaticMarkup(<BoardView board={board()} drafts={{}} setDrafts={() => {}} busy={false} isAdmin={false} onSave={() => {}} onAct={() => {}} onRetry={() => {}} onVideo={() => {}} onSeamless={() => {}} onNew={() => {}} />);
    expect(html).toMatch(/Bản nháp<\/span> <button type="button" class="link-button [^"]+">Kịch bản mới<\/button>/);
    expect(view(board())).not.toContain('Kịch bản mới');
  });

  test('History shows scene 1’s still in the board’s shape instead of a video player', () => {
    const item = { id: 'b1', idea: 'a hoodie', aspect: '16:9', status: 'succeeded' as const, scenes: 3, outputAssetId: 'v1', stillAssetId: 'still-1', createdAt: '2026-12-01T03:00:00Z' };
    const html = renderToStaticMarkup(<BoardList app={app} openId={null} onOpen={() => {}} onRemove={async () => false} onStart={() => {}} initial={{ boards: [item, { ...item, id: 'b2', stillAssetId: null }], next: null }} />);
    expect(html).not.toContain('<video');
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toMatch(/data-aspect="16:9"><img src="\/api\/assets\/still-1\/thumb" alt="" loading="lazy"\/>/);
    expect(html).toContain('href="/api/assets/v1/download"');
  });
});

describe('the seamless video', () => {
  const seamless = (o: Partial<Board> = {}) => board({ seamlessUsd: '1.4130', ...o });

  test('a draft shows the button with its price beside Làm video, off with the reason while a still is missing or the day lacks a clip per scene', () => {
    const html = view(seamless());
    expect(html).toMatch(/>Làm video<\/button>.*<button type="button">Làm video liền mạch – \$1.41<\/button>/s);
    expect(html).toContain('Video liền mạch: AI làm cả 3 cảnh trong một video 9 giây có âm thanh, không cần ghép · tính 3 lượt clip.');
    expect(renderReason(seamless(), true)).toBeNull();
    const missing = seamless({ scenes: [scene(1), scene(2, { imageJob: null }), scene(3)] });
    expect(renderReason(missing, true)).toBe('Mọi cảnh cần có ảnh trước khi làm video.');
    expect(view(missing)).toMatch(/<button type="button" disabled="" aria-describedby="[^"]+">Làm video liền mạch – \$1.41<\/button>/);
    const short = seamless({ clipsToday: { used: 8, cap: 10 } });
    expect(renderReason(short, true)).toBe('Không đủ lượt clip hôm nay: cần 3, còn 2.');
    expect(view(short)).toContain('disabled="" aria-describedby=');
    // Off (no price): no button; the make-video button keeps its own reason.
    expect(view(board())).not.toContain('liền mạch');
    expect(renderReason(board({ totalUsd: null, seamlessUsd: '1.4130' }), true)).toBeNull();
    expect(renderReason(board(), true)).toBe('Video liền mạch đang tắt.');
  });

  test('always asks with the price, and the product check warning applies to it too', async () => {
    asks.dialog = [];
    asks.run = [];
    expect(await confirmVideo(seamless(), true)).toBe(true);
    expect(asks.dialog).toEqual([{ title: 'Làm video liền mạch 3 cảnh với giá $1.41?', confirmLabel: 'Tiếp tục' }]);
    const flagged = { status: 'flagged', reasons: ['r'] };
    await confirmVideo(seamless({ scenes: [scene(1, { imageJob: job('succeeded', { qc: flagged }) }), scene(2), scene(3)] }), true);
    expect(asks.dialog[1]).toEqual({ title: '1 cảnh có thể đã bị đổi sản phẩm. Vẫn làm video?', body: 'Bạn có thể bấm Tạo lại ảnh ở cảnh đó để sửa trước. Video liền mạch 3 cảnh có giá $1.41.', confirmLabel: 'Vẫn làm video' });
    expect(asks.run).toEqual([]);
  });

  test('while it runs the board says so without clip chips; a failed one shows its failure on the draft; a done one plays', () => {
    const running = view(seamless({ status: 'rendering', display: 'rendering', rendered: true, seamlessJob: job('running') }));
    expect(running).toContain('Đang làm video liền mạch…');
    expect(running).not.toContain('Chưa có clip');
    expect(view(seamless({ seamlessJob: job('failed', { error: 'fal: boom' }) }))).toContain('Lần làm video liền mạch trước bị lỗi.');
    const done = view(seamless({ status: 'succeeded', display: 'succeeded', rendered: true, seamlessJob: job('succeeded'), outputAssetId: 'v1' }));
    expect(done).toContain('href="/api/assets/v1/download"');
    expect(done).toContain('href="/library?item=');
    expect(done).toContain('Xem trong Thư viện');
    expect(done).not.toContain('href="/history"');
  });

  test('a done board links its video to the Library item: the seamless job, or scene 1’s clip; nothing without either', () => {
    const clip = { id: 'c1', status: 'succeeded' as const, error: null, failureReason: null };
    expect(libraryLink({ seamlessJob: { ...clip, id: 'sj' } as Board['seamlessJob'], scenes: [] })).toEqual({ href: '/library?item=sj', label: 'Xem trong Thư viện' });
    expect(libraryLink({ seamlessJob: null, scenes: [{ clipJob: clip }, { clipJob: { ...clip, id: 'c2' } }] as Board['scenes'] })).toEqual({ href: '/library?item=c1', label: 'Xem các clip trong Thư viện' });
    expect(libraryLink({ seamlessJob: null, scenes: [{ clipJob: null }] as Board['scenes'] })).toBeNull();
    // A system account's results show in the Library only with system=1.
    expect(libraryLink({ seamlessJob: { ...clip, id: 'sj' } as Board['seamlessJob'], scenes: [], ownerSystem: true })?.href).toBe('/library?system=1&item=sj');
  });
});

describe('the audit leftovers', () => {
  const css = readFileSync(new URL('./StoryboardApp.module.css', import.meta.url), 'utf8');

  test('the result video keeps the board’s shape before its metadata arrives, its width capped where the 70vh height cap ends', () => {
    expect(css).toMatch(/\.result video \{ aspect-ratio: 9 \/ 16; max-width: calc\(70vh \* 9 \/ 16\); margin-inline: auto; \}/);
    expect(css).toMatch(/\.result video\[data-aspect='1:1'\] \{ aspect-ratio: 1; max-width: 70vh; \}/);
    expect(css).toMatch(/\.result video\[data-aspect='16:9'\] \{ aspect-ratio: 16 \/ 9; max-width: calc\(70vh \* 16 \/ 9\); \}/);
  });

  test('"Xem thêm" and "Viết lại" get a 44 px tap target on touch screens', () => {
    expect(css).toMatch(/@media \(pointer: coarse\) \{ \.tap \{ min-height: 44px; \} \}/);
    const item = { id: 'b1', idea: 'a hoodie', aspect: '9:16', status: 'draft' as const, scenes: 3, outputAssetId: null, stillAssetId: null, createdAt: '2026-12-01T03:00:00Z' };
    const more = renderToStaticMarkup(<BoardList app={app} openId={null} onOpen={() => {}} onRemove={async () => false} onStart={() => {}} initial={{ boards: [item], next: 'b1' }} />);
    expect(more).toMatch(/<button type="button" class="[^"]*tap[^"]*">Xem thêm<\/button>/);
    expect(view(board({ status: 'failed', display: 'failed', rendered: false }))).toMatch(/<button type="button" class="primary [^"]*tap[^"]*">Viết lại<\/button>/);
  });

  test('the cost line keeps a member’s real cap and leaves out an effectively unlimited one', () => {
    expect(clipsTodayText({ used: 12, cap: 100 })).toBe('dùng 12/100 lượt hôm nay');
    expect(clipsTodayText({ used: 12, cap: 9999 })).toBe('dùng 12/9999 lượt hôm nay');
    expect(clipsTodayText({ used: 12, cap: 10_000 })).toBe('dùng 12 lượt hôm nay');
    expect(clipsTodayText({ used: 12, cap: 100_000 })).toBe('dùng 12 lượt hôm nay');
    expect(view(board({ clipsToday: { used: 1, cap: 10 } }))).toContain('dùng 1/10 lượt hôm nay');
    expect(view(board({ clipsToday: { used: 12, cap: 100_000 } }))).toContain('ghép miễn phí · dùng 12 lượt hôm nay');
  });

  test('History reads the list again only when the open board is not in it', () => {
    const item = (id: string) => ({ id, idea: 'x', aspect: '9:16', status: 'draft' as const, scenes: 3, outputAssetId: null, stillAssetId: null, createdAt: '2026-12-01T03:00:00Z' });
    expect(listCovers(null, null)).toBe(false); // nothing read yet
    expect(listCovers(null, 'b1')).toBe(false);
    expect(listCovers([item('b1'), item('b2')], 'b2')).toBe(true); // opening a listed board
    expect(listCovers([item('b1')], null)).toBe(true); // a board closed or deleted
    expect(listCovers([item('b1')], 'new')).toBe(false); // a board just made
    expect(listCovers([], 'new')).toBe(false);
  });

  test('a phone on the Examples tab goes back to the form once the loaded samples hold no example clip', () => {
    expect(shownTab(true, 'examples', true)).toBe('examples'); // still loading, or the clip is there
    expect(shownTab(true, 'examples', false)).toBe('create');
    expect(shownTab(true, null, false)).toBe('create');
    expect(shownTab(false, 'examples', false)).toBe('about');
    expect(shownTab(false, 'history', false)).toBe('history');
  });
});
