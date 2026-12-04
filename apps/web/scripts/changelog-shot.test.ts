import { expect, test } from 'vitest';
import { parseArgs, sampleNames, withMedia } from './changelog-shot';

test('the command takes a PR number, a path in the studio and two flags, and refuses anything else', () => {
  expect(parseArgs(['812', '/changelog'])).toEqual({ pr: 812, path: '/changelog', video: false, dryRun: false });
  expect(parseArgs(['--video', '812', '/apps/video-edit?tab=history', '--dry-run'])).toEqual({ pr: 812, path: '/apps/video-edit?tab=history', video: true, dryRun: true });
  for (const bad of [[], ['812'], ['x', '/a'], ['0', '/a'], ['812', 'changelog'], ['812', '//evil.test'], ['812', '/a', 'extra'], ['812', '/a', '--force']]) expect(parseArgs(bad)).toMatch(/^usage:/);
});

test('the picture and clip of an entry are samples named after its PR', () => {
  expect(sampleNames(812)).toEqual({ picture: 'changelog-pr-812.jpg', video: 'changelog-pr-812.mp4' });
});

test('the entry gets media before its prs, once', () => {
  const entry = "export default {\n  at: '2026-12-04T20:55:00+07:00',\n  href: '/changelog',\n  prs: [812],\n  audience: 'all',\n};\n";
  const next = withMedia(entry, 'changelog-pr-812.jpg')!;
  expect(next).toContain("  href: '/changelog',\n  media: 'changelog-pr-812.jpg',\n  prs: [812],");
  expect(withMedia(next, 'changelog-pr-812.jpg')).toBeNull();
  expect(withMedia('export default {};', 'x.jpg')).toBeNull();
});
