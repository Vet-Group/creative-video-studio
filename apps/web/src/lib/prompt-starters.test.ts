import { describe, expect, it } from 'vitest';
import { HOOK_EFFECTS, LISTING_SHOTS } from './apps';
import { endingLine, hookLine, MAX_ENDING, MAX_HOOK } from './marketing';
import { isProductType } from './product-types';
import { inSeason, MOTION_KINDS, PROMPT_TEMPLATES, STARTERS, suits } from './prompt-starters';
import { sampleType } from './samples';
import { isPackId, PACKS, type PackId } from './seasons';

describe('inSeason', () => {
  const list = [{ label: 'a', text: 'a' }, { label: 'x', text: 'x', holiday: true as const }, { label: 'b', text: 'b' }];
  it('puts the holiday chips first from 15 November to 31 December in Vietnam, and leaves them out otherwise', () => {
    expect(inSeason(list, new Date('2026-11-14T23:59:00+07:00')).map((s) => s.label)).toEqual(['a', 'b']);
    expect(inSeason(list, new Date('2026-11-14T17:30:00Z')).map((s) => s.label)).toEqual(['x', 'a', 'b']); // already 15 November in Vietnam
    expect(inSeason(list, new Date('2026-12-31T23:00:00+07:00')).map((s) => s.label)).toEqual(['x', 'a', 'b']);
    expect(inSeason(list, new Date('2027-01-01T00:00:00+07:00')).map((s) => s.label)).toEqual(['a', 'b']);
  });
  it('gives the try-on and background changer rows holiday chips, and the image row packs instead', () => {
    for (const k of ['try_on', 'background_changer']) expect(STARTERS[k]!.some((s) => s.holiday)).toBe(true);
    expect(STARTERS.image!.some((s) => s.holiday)).toBe(false);
    expect(Object.entries(STARTERS).filter(([, list]) => list.some((s) => s.packs)).map(([k]) => k)).toEqual(['image']);
  });
});

describe('season and niche packs', () => {
  const image = STARTERS.image!;
  const video = PROMPT_TEMPLATES.video;
  const scenes = LISTING_SHOTS.filter((s) => s.group === 'seasonal');
  /** Every text a pack puts in front of a model or a member. */
  const texts = (id: PackId) => [
    ...image.filter((s) => s.packs?.includes(id)).flatMap((s) => [s.label, s.text]),
    ...video.filter((t) => t.packs?.includes(id)).flatMap((t) => [t.name, t.desc, t.hook, t.body, t.ending]),
    ...scenes.filter((s) => s.packs?.includes(id)).flatMap((s) => [s.label, s.scene]),
    ...HOOK_EFFECTS.filter((e) => e.packs?.includes(id)).flatMap((e) => [e.label, e.prompt]),
  ];

  it('gives every season two image starters, a listing scene and a Create template, and every niche three starters', () => {
    for (const p of PACKS) {
      expect([p.id, image.filter((s) => s.packs?.includes(p.id)).length >= (p.kind === 'niche' ? 3 : 2)]).toEqual([p.id, true]);
      expect([p.id, scenes.some((s) => s.packs?.includes(p.id))]).toEqual([p.id, true]);
      expect([p.id, video.some((t) => t.packs?.includes(p.id))]).toEqual([p.id, true]);
    }
    expect(HOOK_EFFECTS.filter((e) => e.packs).flatMap((e) => e.packs)).toEqual(['christmas', 'christmas', 'valentines', 'halloween', 'july-4th', 'thanksgiving']);
    for (const t of [...image, ...video, ...scenes]) for (const id of 'packs' in t ? (t.packs ?? []) : []) expect(isPackId(id)).toBe(true);
  });

  it('keeps every pack text free of trademarks, and every image text on the photo without asking for added text', () => {
    for (const p of PACKS) for (const t of texts(p.id)) expect(t).not.toMatch(/grinch|rudolph|elf on the shelf|peeps|disney|marvel|pixar|hallmark|\bnfl\b|super bowl|insignia|\b(army|navy|marines?|air force)\b/i);
    for (const s of image.filter((x) => x.packs)) expect(s.text).toMatch(/exactly as in the photo\.$/);
    for (const t of video.filter((x) => x.packs)) expect(t.body).toMatch(/stays? exactly as in the photo\.$/);
    for (const s of [...image, ...scenes].filter((x) => x.packs)) expect('text' in s ? s.text : s.scene).not.toMatch(/\b(slogan|caption|words?|lettering|headline)\b|text saying/i);
  });

  it('shows products, landscapes and homes only for the Native packs, with no sacred regalia, people or authenticity claims', () => {
    for (const id of ['native', 'powwow', 'indigenous-peoples-day', 'native-heritage-month', 'orange-shirt-day'] as const) {
      expect(texts(id).length).toBeGreaterThan(0);
      for (const t of texts(id)) {
        expect(t).not.toMatch(/headdress|war bonnet|feather|face ?paint|regalia|dancer|dancing|\bpipe\b|kachina|totem|tipi|teepee|tribal|native-made|indian-made|authentic|\b(person|people|man|woman|model|child|children|kid|family|hands?)\b/i);
      }
    }
    for (const t of texts('orange-shirt-day')) expect(t).not.toMatch(/school|crying|sad|distress/i);
  });

  it('shows the faith packs with an empty cross, a church from outside, an open Bible, lilies and candles, never a holy face or scripture', () => {
    for (const id of ['faith', 'lent', 'advent', 'easter'] as const) for (const t of texts(id)) expect(t).not.toMatch(/jesus|\bchrist\b|saint|crucifix|corpus|ashes|verse|scripture|quote|\bfaces?\b/i);
  });

  it('never sells or celebrates on a day of remembrance', () => {
    const memorial = PACKS.filter((p) => p.tone === 'memorial');
    expect(memorial.map((p) => p.id)).toEqual(['memorial-day', 'orange-shirt-day', 'veterans-day', 'lent']);
    for (const p of memorial) for (const t of texts(p.id)) expect(t).not.toMatch(/\b(sale|deals?|discount|happy|party|celebrat\w*|festive)\b/i);
  });
});

describe('STARTERS', () => {
  it.each(Object.entries(STARTERS))('%s: uniquely labelled chips with a Vietnamese label and English text', (_, list) => {
    expect(new Set(list.map((s) => s.label)).size).toBe(list.length);
    expect(new Set(list.map((s) => s.text)).size).toBe(list.length);
    for (const s of list) {
      expect(s.label.length).toBeLessThanOrEqual(20); // one chip in the scrolling row
      expect(s.text).not.toMatch(/[À-ỹ]/); // the image models read English best
    }
  });
});

describe('PROMPT_TEMPLATES', () => {
  it.each(Object.entries(PROMPT_TEMPLATES))('%s: uniquely named templates with a short Vietnamese line, whose English hook and ending fit their sections and read as written', (_, list) => {
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(new Set(list.map((t) => t.name)).size).toBe(list.length);
    for (const t of list) {
      expect(t.hook.length).toBeLessThanOrEqual(MAX_HOOK);
      expect(t.ending.length).toBeLessThanOrEqual(MAX_ENDING);
      for (const text of [t.hook, t.body, t.ending]) expect(text).not.toMatch(/[À-ỹ]/); // the video models read English best
      expect(t.desc).toMatch(/[À-ỹ]/); // the sheet's line under the name is Vietnamese
      expect(t.desc.length).toBeLessThanOrEqual(60); // and one line at 390 px
      expect(t.hook).toMatch(/^The clip opens /);
      expect(hookLine(t.hook)).toBe(t.hook);
      expect(endingLine(t.ending)).toBe(t.ending); // no "It ends with: The clip ends…"
    }
  });
});

describe('PROMPT_TEMPLATES ids', () => {
  it('gives every template a unique kebab slug that is a valid sample name, and a short Vietnamese needs note only where set', () => {
    const all = Object.values(PROMPT_TEMPLATES).flat();
    expect(new Set(all.map((t) => t.id)).size).toBe(all.length);
    for (const t of all) {
      expect(t.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      for (const ext of ['mp4', 'jpg']) expect(sampleType(`template-${t.id}.${ext}`)).not.toBeNull();
      if (t.needs !== undefined) {
        expect(t.needs).toMatch(/[À-ỹ]/);
        expect(t.needs.length).toBeLessThanOrEqual(60);
      }
    }
  });
});

describe('PROMPT_TEMPLATES across pages', () => {
  it('names the templates of each Marketing Studio format and never offers one template on two pages', () => {
    expect(PROMPT_TEMPLATES.marketing.map((t) => t.name)).toEqual(['Trước / sau', 'Cận chất liệu', 'Phối đồ', 'Quay bằng điện thoại', 'Dừng lướt', 'Phản ứng bất ngờ', 'Chỉ là cái hoodie', 'Cún nhà mình']);
    expect(PROMPT_TEMPLATES.advanced.map((t) => t.name)).toEqual(['Giới thiệu nhanh', 'Một ngày cùng sản phẩm', 'Vấn đề và giải pháp', 'Phim quảng cáo ngắn', 'Món quà', 'Dạo phố']);
    expect(PROMPT_TEMPLATES.unboxing.map((t) => t.name)).toEqual(['Hộp quà', 'POV tay', 'Mở nhanh ASMR', 'Hàng vừa giao', 'Nhiều đơn một lần', 'Tối giản']);
    expect(PROMPT_TEMPLATES.review.map((t) => t.name)).toEqual(['Review thật', 'Ưu và nhược', 'Mặc cả ngày', 'Trả lời bình luận', 'So với đồ cũ', 'Thử size']);
    const all = Object.values(PROMPT_TEMPLATES).flat();
    for (const key of ['name', 'hook', 'body', 'ending'] as const) expect(new Set(all.map((t) => t[key])).size).toBe(all.length);
  });
});

describe('motion packs (Create templates by product type)', () => {
  const video = PROMPT_TEMPLATES.video;
  it('tags only Create templates, with real product types, each covered by a type chip', () => {
    for (const t of Object.values(PROMPT_TEMPLATES).flat()) if (!video.includes(t)) expect(t.types).toBeUndefined();
    const chipTypes = MOTION_KINDS.flatMap((k) => k.types);
    for (const t of video) for (const type of t.types ?? []) (expect(isProductType(type)).toBe(true), expect(chipTypes).toContain(type));
  });
  it('gives every chip a motion of its own beside the ones for any product', () => {
    for (const k of MOTION_KINDS) expect(video.some((t) => t.types && suits(t, k.types))).toBe(true);
    expect(new Set(MOTION_KINDS.map((k) => k.label)).size).toBe(MOTION_KINDS.length);
  });
  it('shows an untyped template under every chip and a typed one only under its own', () => {
    const mug = MOTION_KINDS.find((k) => k.label === 'Cốc, tumbler')!.types;
    expect(suits(video.find((t) => t.id === 'xoay-360')!, mug)).toBe(true);
    expect(suits(video.find((t) => t.id === 'coc-boc-hoi')!, mug)).toBe(true);
    expect(suits(video.find((t) => t.id === 'treo-moc')!, mug)).toBe(false);
  });
});
