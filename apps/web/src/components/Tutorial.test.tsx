import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';
import { Tutorial } from './About';

const samples = vi.hoisted(() => ({ pending: true, have: new Set<string>(), phone: false }));
vi.mock('@/lib/use-samples', async (orig) => ({ ...(await orig<typeof import('@/lib/use-samples')>()), useSamples: () => samples.have, samplesPending: () => samples.pending }));
vi.mock('@/lib/use-media-query', async (orig) => ({ ...(await orig<typeof import('@/lib/use-media-query')>()), useMediaQuery: () => samples.phone }));

beforeEach(() => Object.assign(samples, { pending: true, have: new Set<string>(), phone: false }));

const html = () => renderToStaticMarkup(<Tutorial name="tutorial-tour" title="Làm quen với CVS" />);

test('a tutorial keeps its 16:9 box while the sample list loads, so the text below does not jump down when the video arrives', () => {
  expect(html()).toBe('<figure class="about-video" aria-hidden="true"></figure>');
});

test('once the list is in, a tutorial shows its video, or nothing when it is not uploaded', () => {
  samples.pending = false;
  expect(html()).toBe('');
  samples.have = new Set(['tutorial-tour.mp4']);
  expect(html()).toContain('<video');
  expect(html()).toContain('src="/api/samples/tutorial-tour.mp4"');
});

test('a phone plays the vertical cut with its poster and captions when it is uploaded, a wider screen keeps the 16:9 files', () => {
  samples.pending = false;
  samples.have = new Set(['tutorial-tour.mp4', 'tutorial-tour.jpg', 'tutorial-tour.vtt', 'tutorial-tour-9x16.mp4', 'tutorial-tour-9x16.jpg', 'tutorial-tour-9x16.vtt']);
  samples.phone = true;
  expect(html()).toContain('class="about-video about-video-tall"');
  expect(html()).toContain('src="/api/samples/tutorial-tour-9x16.mp4"');
  expect(html()).toContain('poster="/api/samples/tutorial-tour-9x16.jpg"');
  expect(html()).toContain('src="/api/samples/tutorial-tour-9x16.vtt"');
  samples.phone = false;
  expect(html()).toContain('class="about-video"');
  expect(html()).toContain('src="/api/samples/tutorial-tour.mp4"');
  expect(html()).toContain('poster="/api/samples/tutorial-tour.jpg"');
  expect(html()).toContain('src="/api/samples/tutorial-tour.vtt"');
  expect(html()).not.toContain('9x16');
});

test('a phone falls back to the 16:9 files while the vertical cut is not uploaded, and a lone vertical cut shows nothing on a wider screen', () => {
  samples.pending = false;
  samples.phone = true;
  samples.have = new Set(['tutorial-tour.mp4', 'tutorial-tour.jpg']);
  expect(html()).toContain('class="about-video"');
  expect(html()).toContain('src="/api/samples/tutorial-tour.mp4"');
  samples.have = new Set(['tutorial-tour-9x16.mp4']);
  samples.phone = false;
  expect(html()).toBe('');
});
