// The traits behind the AI model generator and the one fixed English prompt they make. The page sends the prompt and the traits; POST /api/jobs builds the prompt
// again from the traits and refuses a mismatch, so what a saved model records is what was asked for.

/** `label` is what the member reads, `prompt` the English fragment that goes into the prompt. */
export type FashionOption = { id: string; label: string; prompt: string; swatch?: string };
/** A niche also names the traits the page pre-selects when it is chosen (the member may still change them); its ethnicity may be VARIED_ETHNICITY. */
export type FashionNiche = FashionOption & { defaults?: Partial<Omit<FashionTraits, 'extra' | 'niche'>> };

export type FashionTraits = {
  gender: string; age: string; ethnicity: string; skinTone: string; body: string; hair: string; framing: string; background: string; expression: string; niche: string;
  /** Free text of at most MAX_EXTRA characters. */
  extra: string;
};
export const MAX_EXTRA = 300;

/** A client-only ethnicity pick: not an option id, so the server never sees it. Image i of a run takes the pool's entry i (see traitsForImage). */
export const VARIED_ETHNICITY = 'varied';
export const VARIED_POOL = ['white', 'mixed', 'vietnamese_sea'];

export const FASHION_OPTIONS = {
  gender: [
    { id: 'female', label: 'Nữ', prompt: 'woman' },
    { id: 'male', label: 'Nam', prompt: 'man' },
  ],
  age: [
    { id: 'young', label: '18-25 tuổi', prompt: 'aged 18 to 25' },
    { id: 'adult', label: '26-40 tuổi', prompt: 'aged 26 to 40' },
    { id: 'mature', label: 'Trên 40 tuổi', prompt: 'aged over 40' },
  ],
  ethnicity: [
    { id: 'vietnamese_sea', label: 'Việt Nam / Đông Nam Á', prompt: 'of Vietnamese or Southeast Asian descent' },
    { id: 'east_asian', label: 'Đông Á', prompt: 'of East Asian descent' },
    { id: 'south_asian', label: 'Nam Á', prompt: 'of South Asian descent' },
    { id: 'black', label: 'Da đen / gốc Phi', prompt: 'of Black or African descent' },
    { id: 'white', label: 'Da trắng', prompt: 'of white European descent' },
    { id: 'latin', label: 'Latin', prompt: 'of Latin American descent' },
    { id: 'middle_eastern', label: 'Trung Đông', prompt: 'of Middle Eastern descent' },
    { id: 'native_american', label: 'Người bản địa Mỹ', prompt: 'of Native American descent' },
    { id: 'pacific_islander', label: 'Đảo Thái Bình Dương', prompt: 'of Pacific Islander descent' },
    { id: 'mixed', label: 'Lai nhiều dòng máu', prompt: 'of mixed heritage' },
  ],
  // The 10 tones of the Monk Skin Tone Scale (Ellis Monk, Google, CC BY 4.0); `swatch` is its published colour, drawn beside the chip.
  skinTone: [
    { id: 'auto', label: 'Tự động', prompt: 'with a natural skin tone for the chosen heritage' },
    { id: 'monk1', label: 'Tông 1 · Rất sáng', prompt: 'with very fair, porcelain skin (Monk skin tone 1 of 10)', swatch: '#f6ede4' },
    { id: 'monk2', label: 'Tông 2 · Sáng', prompt: 'with fair skin (Monk skin tone 2 of 10)', swatch: '#f3e7db' },
    { id: 'monk3', label: 'Tông 3 · Sáng ấm', prompt: 'with light, warm-undertone skin (Monk skin tone 3 of 10)', swatch: '#f7ead0' },
    { id: 'monk4', label: 'Tông 4 · Sáng vừa', prompt: 'with light-medium beige skin (Monk skin tone 4 of 10)', swatch: '#eadaba' },
    { id: 'monk5', label: 'Tông 5 · Trung bình', prompt: 'with medium olive-beige skin (Monk skin tone 5 of 10)', swatch: '#d7bd96' },
    { id: 'monk6', label: 'Tông 6 · Nâu nhạt', prompt: 'with light brown, tan skin (Monk skin tone 6 of 10)', swatch: '#a07e56' },
    { id: 'monk7', label: 'Tông 7 · Nâu', prompt: 'with medium brown skin (Monk skin tone 7 of 10)', swatch: '#825c43' },
    { id: 'monk8', label: 'Tông 8 · Nâu đậm', prompt: 'with rich brown skin (Monk skin tone 8 of 10)', swatch: '#604134' },
    { id: 'monk9', label: 'Tông 9 · Nâu sẫm', prompt: 'with deep brown skin (Monk skin tone 9 of 10)', swatch: '#3a312a' },
    { id: 'monk10', label: 'Tông 10 · Rất sẫm', prompt: 'with very deep, dark brown skin (Monk skin tone 10 of 10)', swatch: '#292420' },
  ],
  body: [
    { id: 'slim', label: 'Mảnh', prompt: 'a slim build' },
    { id: 'average', label: 'Vừa', prompt: 'an average build' },
    { id: 'plus', label: 'Plus-size', prompt: 'a plus-size build: keep true plus-size proportions, do not slim or reshape the body' },
  ],
  hair: [
    { id: 'short', label: 'Tóc ngắn', prompt: 'short hair' },
    { id: 'medium', label: 'Tóc vừa', prompt: 'medium-length hair' },
    { id: 'long', label: 'Tóc dài', prompt: 'long hair' },
  ],
  framing: [
    { id: 'half', label: 'Nửa người', prompt: 'half-body portrait, framed from the waist up' },
    { id: 'full', label: 'Toàn thân', prompt: 'full-body shot from head to toe, wearing plain light-blue jeans and plain white sneakers' },
  ],
  background: [
    { id: 'white', label: 'Trắng', prompt: 'white' },
    { id: 'light_gray', label: 'Xám nhạt', prompt: 'light gray' },
    { id: 'beige', label: 'Be', prompt: 'beige' },
  ],
  expression: [
    { id: 'natural', label: 'Tự nhiên', prompt: 'a natural, relaxed expression' },
    { id: 'smile', label: 'Mỉm cười', prompt: 'a warm smile' },
    { id: 'serious', label: 'Nghiêm, kiểu tạp chí', prompt: 'a serious editorial expression' },
  ],
  niche: [
    { id: 'none', label: 'Không chọn', prompt: '' },
    { id: 'native_contemporary', label: 'Người bản địa (hiện đại)', prompt: 'long dark hair worn loose or in simple braids, small turquoise or beaded stud earrings, calm dignified contemporary everyday look', defaults: { ethnicity: 'native_american' } },
    { id: 'black_natural_hair', label: 'Gốc Phi, tóc tự nhiên', prompt: 'natural hair as a defined afro, twist-out, locs or neat box braids, small gold hoops, confident warm smile, lighting that renders the skin tone accurately', defaults: { ethnicity: 'black' } },
    { id: 'melanin', label: 'Melanin', prompt: 'luminous evenly lit deep skin, minimal makeup, short natural coils or a sleek bun, simple gold jewelry, radiant self-assured expression', defaults: { ethnicity: 'black', skinTone: 'monk9' } },
    { id: 'heritage', label: 'Di sản / Black History', prompt: 'salt-and-pepper natural hair or gray locs, a groomed beard or a plain solid-color headwrap, proud thoughtful expression, timeless portrait light', defaults: { ethnicity: 'black', age: 'mature' } },
    { id: 'faith', label: 'Đức tin / Phúc âm', prompt: 'neat conservative grooming, soft natural makeup, an optional small plain cross pendant, gentle hopeful smile, bright airy light', defaults: { ethnicity: VARIED_ETHNICITY } },
    { id: 'americana', label: 'Yêu nước / Americana', prompt: 'friendly open face, classic all-American look with natural freckles or a light tan, classic haircut or relaxed waves, small simple stud earrings, everyday heartland casual vibe', defaults: { ethnicity: VARIED_ETHNICITY } },
    { id: 'veteran', label: 'Cựu chiến binh', prompt: 'short neat haircut, kind weathered face with fine laugh lines, upright confident posture, steady proud expression; if a man, a trimmed gray beard or clean-shaven', defaults: { gender: 'male', age: 'mature', ethnicity: VARIED_ETHNICITY } },
    { id: 'game_day', label: 'Fan thể thao', prompt: 'sporty ponytail or short fade, athletic build, excited natural grin, light sun-kissed glow, casual game-day energy', defaults: { ethnicity: VARIED_ETHNICITY } },
    { id: 'southern', label: 'Miền Nam / đồng quê', prompt: 'relaxed modern-western casual look, sun-kissed skin, easy waves or a side braid, a simple leather-band watch, friendly warm smile', defaults: { ethnicity: VARIED_ETHNICITY } },
    { id: 'family_milestone', label: 'Gia đình / mẹ trẻ', prompt: 'warm approachable young parent, natural soft makeup or clean grooming, hair in an easy low ponytail or loose waves, small stud earrings, relaxed genuine smile, cozy weekend-family vibe', defaults: { gender: 'female', age: 'adult', ethnicity: VARIED_ETHNICITY } },
  ] as FashionNiche[],
} satisfies Record<Exclude<keyof FashionTraits, 'extra'>, FashionOption[]>;

type OptionKey = keyof typeof FASHION_OPTIONS;
const OPTION_KEYS = Object.keys(FASHION_OPTIONS) as OptionKey[];

export const DEFAULT_FASHION_TRAITS: FashionTraits = {
  gender: 'female', age: 'adult', ethnicity: 'vietnamese_sea', skinTone: 'auto', body: 'average', hair: 'medium', framing: 'half', background: 'white', expression: 'natural', niche: 'none', extra: '',
};

/** What the prompt always says it must not draw. */
export const FASHION_AVOID = 'Avoid: any text, logos, watermarks, team marks or flags; uniforms, insignia or medals; ceremonial regalia, headdresses or feathers; face paint; props; exaggerated features.';

const optionOf = (key: OptionKey, id: string): FashionOption => (FASHION_OPTIONS[key] as FashionOption[]).find((o) => o.id === id)!;
/** The free text as the prompt carries it: one line, trimmed. */
const cleanExtra = (extra: string) => extra.replace(/\s+/g, ' ').trim();

/** The traits a niche pre-selects once it is chosen; the member may still change them. */
export function withNiche(traits: FashionTraits, niche: string): FashionTraits {
  return { ...traits, ...(FASHION_OPTIONS.niche.find((n) => n.id === niche)?.defaults ?? {}), niche };
}

/** The traits the chosen niche set that still hold its value, each with its option's label, so the page can say what the niche changed. */
export function nicheSetBy(traits: FashionTraits): { key: string; label: string }[] {
  const defaults = FASHION_OPTIONS.niche.find((n) => n.id === traits.niche)?.defaults ?? {};
  return (Object.entries(defaults) as [Exclude<OptionKey, 'niche'>, string][])
    .filter(([key, id]) => traits[key] === id)
    .map(([key, id]) => ({ key, label: id === VARIED_ETHNICITY ? 'Đa dạng' : optionOf(key, id).label }));
}

/** The traits of image `index` in a run: a varied ethnicity becomes a concrete one from the pool, so every job (and saved model) records a valid trait. */
export function traitsForImage(t: FashionTraits, index: number): FashionTraits {
  return t.ethnicity === VARIED_ETHNICITY ? { ...t, ethnicity: VARIED_POOL[index % VARIED_POOL.length]! } : t;
}

/** The one English prompt for these traits (valid ones: see parseFashionTraits). */
export function fashionModelPrompt(t: FashionTraits): string {
  const p = (key: OptionKey) => optionOf(key, t[key]).prompt;
  const extra = cleanExtra(t.extra);
  return [
    `Photorealistic studio photo of a fictional adult (clearly 18+) fashion model: a ${p('gender')} ${p('age')} ${p('ethnicity')}, ${p('skinTone')}, with ${p('body')}, ${p('hair')} and ${p('expression')}.`,
    `${p('framing')[0]!.toUpperCase()}${p('framing').slice(1)}.`,
    ...(p('niche') ? [`Styling: ${p('niche')}.`] : []),
    `Wearing a plain white crew-neck t-shirt with no print. Straight-on eye-level camera, soft even studio light, sharp focus, plain seamless ${p('background')} background, 3:4 portrait.`,
    ...(extra ? [`Additional details: ${extra}`] : []),
    FASHION_AVOID,
  ].join(' ');
}

/** The three skin tones before the Monk scale, as the jobs and saved models made then still record them. */
const LEGACY_SKIN: Record<string, string> = { light: 'monk2', medium: 'monk5', deep: 'monk9' };

/** The traits from a client's value, with the defaults for any missing one; null when it is not an object, a value is not an option's id, or the extra text is too long or not plain text. */
export function parseFashionTraits(value: unknown): FashionTraits | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const given = value as Record<string, unknown>;
  const out: FashionTraits = { ...DEFAULT_FASHION_TRAITS };
  for (const key of OPTION_KEYS) {
    const id = key === 'skinTone' && typeof given[key] === 'string' && Object.hasOwn(LEGACY_SKIN, given[key]) ? LEGACY_SKIN[given[key]] : given[key];
    if (id === undefined) continue;
    if (typeof id !== 'string' || !FASHION_OPTIONS[key].some((o) => o.id === id)) return null;
    out[key] = id;
  }
  if (given.extra !== undefined) {
    if (typeof given.extra !== 'string' || given.extra.length > MAX_EXTRA || /\p{Cc}/u.test(cleanExtra(given.extra))) return null;
    out.extra = cleanExtra(given.extra);
  }
  return out;
}

/** The name a save starts with: gender, age and heritage in the member's words, within the 60 characters a name may have. */
export function fashionModelName(t: FashionTraits): string {
  return (['gender', 'age', 'ethnicity'] as const).map((k) => optionOf(k, t[k]).label).join(' · ').slice(0, 60);
}

/** `name`, or with the first free number after it (" 2", " 3") when a saved model already has it, so two saves of like traits can be told apart; within 60 characters. */
export function freeName(name: string, taken: readonly string[]): string {
  let out = name;
  for (let n = 2; taken.includes(out); n++) out = `${name.slice(0, 60 - String(n).length - 1)} ${n}`;
  return out;
}

/** Lower case without accents or stroked d, so Vietnamese typed with or without diacritics matches. */
const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
/** Words (English and Vietnamese, folded) that name a minor. shortcut: a keyword match, so "kid" in a surname or "teenage-style font" also blocks; use a classifier if that costs real Runs. */
const MINOR_WORDS = /\b(?:child|children|kid|kids|teen|teens|teenage|teenager|teenagers|minor|minors|underage|under-age|schoolgirl|schoolboy|school girl|school boy|student uniform|loli\w*|toddler|infant|tre em|tre con|thieu nien|thieu nu|nhi dong|hoc sinh|be gai|be trai)\b/;
/** An age below 18: "15 years", "15-year-old", "15 tuoi", "age 15", "aged 15" and "under 18" (or below, younger than, duoi). */
const MINOR_AGE = [/\b(\d{1,2})\s*-?\s*(?:years?|yrs?|yo|y\/o|tuoi)\b/g, /\b(?:age|aged|tuoi)\s*:?\s*(\d{1,2})\b/g];
const UNDER_AGE = /\b(?:under|below|younger than|duoi|nho hon)\s*(?:age\s*)?(\d{1,2})\b/g;

/** Whether the free text names a minor or an age under 18; the model is always a clearly adult, fictional person, so POST /api/jobs refuses it and the page says so before Run. */
export function mentionsMinor(text: string): boolean {
  const t = plain(text);
  if (MINOR_WORDS.test(t)) return true;
  if (MINOR_AGE.some((re) => [...t.matchAll(re)].some((m) => Number(m[1]) < 18))) return true;
  return [...t.matchAll(UNDER_AGE)].some((m) => Number(m[1]) <= 18);
}

/** Why the free text is refused, in the member's words. */
export const MINOR_REASON = 'Chi tiết thêm không được nhắc đến trẻ em hoặc người dưới 18 tuổi. Người mẫu luôn là người lớn.';

