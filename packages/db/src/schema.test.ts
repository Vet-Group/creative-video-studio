// Integration test of migration 0002 on a disposable database (needs the compose Postgres: `pnpm services:up`).
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ALWAYS_AUDIO, AUDIO_USD_PER_SECOND, BAKEOFF_MODELS, EXTRA_INPUT_IMAGE_USD, FAL_TEXT_ENDPOINTS } from '../../core/src/models';
import { tokenCost } from '../../core/src/providers/byteplus';
import { VIDEO_BODIES, videoInputs } from '../../core/src/providers/fal';
import { VERTEX_OMNI_MODEL } from '../../core/src/providers/vertex-omni';
import { PRESETS } from '../../core/src/presets';
import { createPool } from './client';
import { FEATURES } from './schema';
import { createTestDatabase } from './testing';

const testDb = await createTestDatabase();
const pool = createPool(testDb.url, 2);

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await testDb.drop();
  }
});

let seq = 0;
const next = () => `t${++seq}`;

async function insertUser(): Promise<string> {
  const id = next();
  await pool.query(`insert into users (id, email, name) values ($1, $2, $1)`, [id, `${id}@example.test`]);
  return id;
}

async function insertJob(userId: string): Promise<string> {
  const id = next();
  await pool.query(
    `insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, workspace_id)
     values ($1, $2, 'team-unassigned', 'kling-o3-pro', 'fal', 'p', '9:16', 5, '{}', 'ws_vet')`,
    [id, userId],
  );
  return id;
}

const entry = (kind: string, jobId: string | null, usd: string, extra: Record<string, unknown> = {}) =>
  pool.query(
    `insert into cost_entries (kind, usd, month, day, job_id, is_final, ref, note, workspace_id) values ($1, $2, '2026-10', $3, $4, $5, $6, $7, 'ws_vet')`,
    [kind, usd, jobId ? '2026-10-23' : null, jobId, extra.isFinal ?? false, extra.ref ?? null, extra.note ?? null],
  );

let userId = '';
beforeAll(async () => {
  userId = await insertUser();
});

describe('migration 0002 seed data', () => {
  test('seeds the unassigned team, which a new user joins by default', async () => {
    const { rows } = await pool.query(`select name, (select team_id from users where id = $1) as user_team from teams where id = 'team-unassigned'`, [userId]);
    expect(rows).toEqual([{ name: 'Chưa phân team', user_team: 'team-unassigned' }]);
  });

  test('rejects a user whose team does not exist', async () => {
    await expect(pool.query(`insert into users (id, email, name, team_id) values ('x', 'x@example.test', 'x', 'nope')`)).rejects.toThrow(/users_team_id_teams_id_fk/);
  });

  test('seeds the six presets from packages/core/src/presets.ts, the safe one flagged once', async () => {
    const { rows } = await pool.query(`select id, label, prompt, is_bakeoff_safe as "isBakeoffSafe" from presets where feature = 'video' and "group" = 'product' order by sort_order`);
    expect(rows).toEqual(PRESETS.map((p) => ({ id: p.id, label: p.label, prompt: p.prompt, isBakeoffSafe: p.isBakeoffSafe })));
    expect((await pool.query('select id from presets where is_bakeoff_safe')).rows).toHaveLength(1);
  });

  test('migration 0020 adds the 19 motion templates after the company presets, enabled, not bake-off safe, with ASCII prompts that keep the person and outfit', async () => {
    const { rows } = await pool.query(`select id, label, prompt, enabled, is_bakeoff_safe as safe, sort_order as sort from presets where "group" = 'fashion' order by sort_order`);
    expect(rows).toHaveLength(19);
    expect(rows.slice(0, 2).map((r) => r.id)).toEqual(['shoulder-sequence', 'turn-around']);
    expect(rows.at(-1)).toMatchObject({ id: 'golden-hour-wall', sort: 45 }); // 28, moved past the POD presets by 0097
    for (const r of rows) {
      expect(r).toMatchObject({ enabled: true, safe: false });
      expect(r.prompt).toMatch(/^[ -~]+$/);
      expect(r.prompt).toContain('Keep the person, their face, the outfit');
    }
  });

  test('migration 0024 gives the motion templates Vietnamese labels, as the company presets have', async () => {
    const { rows } = await pool.query(`select id, label from presets where "group" = 'fashion' order by sort_order`);
    expect(rows.at(0)).toEqual({ id: 'shoulder-sequence', label: 'Cận chi tiết rồi toàn thân' }); // renamed by 0065
    expect(rows.at(-1)).toEqual({ id: 'golden-hour-wall', label: 'Tường nắng hoàng hôn' });
    expect(new Set(rows.map((r) => r.label)).size).toBe(19);
    for (const r of rows) expect(r.label).not.toMatch(/^[A-Z][a-z-]+( [A-Z&][a-z-]*)+$/);
  });

  test('migration 0065 applies the reviewed prompts and labels and audits each change as the system', async () => {
    const turn = (await pool.query(`select label, prompt from presets where id = 'turn-around'`)).rows[0];
    expect(turn.label).toBe('Lia vòng ra sau lưng');
    expect(turn.prompt).toMatch(/^The camera orbits slowly around the model/);
    const untouched = (await pool.query(`select label from presets where id = 'arc-left'`)).rows[0];
    expect(untouched.label).toBe('Lia vòng sang trái');
    const audit = (await pool.query(`select target, old_value, new_value from audit_entries where action = 'preset.update' and actor_id is null order by target`)).rows;
    expect(audit).toHaveLength(14); // 13 from 0065, one more for floating-reveal from 0069
    expect(audit.find((a) => a.target === 'preset:turn-around')).toMatchObject({ old_value: { label: 'Xoay một vòng' }, new_value: { label: 'Lia vòng ra sau lưng' } });
  });

  test('migration 0069 adds the opening and the golden rods to floating-reveal and audits the change as the system', async () => {
    const { prompt } = (await pool.query(`select prompt from presets where id = 'floating-reveal'`)).rows[0];
    expect(prompt).toMatch(/^The product hovers in mid-air at the centre of the frame above a small round opening/);
    expect(prompt).toContain('Two small golden rods slide across the floor');
    const audit = (await pool.query(`select old_value, new_value from audit_entries where target = 'preset:floating-reveal' and actor_id is null order by id`)).rows;
    expect(audit).toHaveLength(2);
    expect(audit[1].old_value.prompt).toContain('with a soft shadow on the ground beneath it');
    expect(audit[1].new_value.prompt).toBe(prompt);
  });

  test('migration 0066 makes every earlier preset a Create one and adds eight enabled Image Generation styles with ASCII prompts that keep the subject', async () => {
    expect((await pool.query(`select count(*)::int as n from presets where feature = 'video' and "group" <> 'pod'`)).rows[0].n).toBe(25);
    const { rows } = await pool.query(`select id, label, prompt, enabled, sort_order as sort from presets where feature = 'image' and "group" <> 'pod' order by sort_order`);
    expect(rows.map((r) => r.sort)).toEqual([9, 10, 11, 12, 13, 14, 15, 16]); // 1 to 8, moved past the POD styles by 0097
    expect(rows.at(0)).toMatchObject({ id: 'style-white-studio', label: 'Studio nền trắng' });
    expect(rows.at(-1)).toMatchObject({ id: 'style-flat-lay', label: 'Phẳng nằm' });
    expect(rows.map((r) => r.label)).toContain('Ngoài trời giờ vàng');
    for (const r of rows) {
      expect(r.enabled).toBe(true);
      expect(r.label).toMatch(/[^ -~]/); // Vietnamese, with its marks
      expect(r.prompt).toMatch(/^[ -~]+$/);
      expect(r.prompt).toContain('Keep the product and any person exactly unchanged');
      expect(r.prompt).toContain('Do not add any text, logos or watermarks.');
    }
    await expect(pool.query(`update presets set feature = 'audio' where id = 'style-street'`)).rejects.toThrow(/presets_feature_check/);
  });

  test('migration 0097 puts 17 POD presets and 8 POD styles first in their pickers, the earlier ones after them in their order, each in its group', async () => {
    const picker = async (feature: string) => (await pool.query(`select id, label, prompt, enabled, "group", sort_order as sort from presets where feature = $1 order by sort_order, id`, [feature])).rows;
    const video = await picker('video');
    expect(video.map((r) => r.group)).toEqual([...Array(17).fill('pod'), ...Array(6).fill('product'), ...Array(19).fill('fashion')]);
    expect(video.slice(0, 18).map((r) => r.sort)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1)); // the first earlier preset right after the POD ones
    expect(video.slice(17, 23).map((r) => r.id)).toEqual(PRESETS.map((p) => p.id));
    expect(video[0]).toMatchObject({ id: 'pod-unbox-try-on', label: 'Mở túi rồi mặc thử', enabled: true });
    expect(video[16]).toMatchObject({ id: 'pod-jewelry-hand', label: 'Trang sức trên tay' });
    const image = await picker('image');
    expect(image.map((r) => [r.group, r.sort])).toEqual(Array.from({ length: 16 }, (_, i) => [i < 8 ? 'pod' : 'product', i + 1]));
    expect(image[0]).toMatchObject({ id: 'style-pod-hanger', label: 'Áo treo móc gỗ', enabled: true });
    expect(image[8]!.id).toBe('style-white-studio');
    for (const r of [...video, ...image].filter((p) => p.group === 'pod')) {
      expect(r.prompt).toMatch(/^[ -~]+$/);
      expect(r.prompt).toContain('Do not add any text, logos or watermarks.');
    }
    await expect(pool.query(`update presets set "group" = 'other' where id = 'style-street'`)).rejects.toThrow(/presets_group_check/);

    const job = await insertJob(userId);
    await expect(pool.query(`insert into examples (job_id, added_by, product_type) values ($1, $2, 'shirt')`, [job, userId])).rejects.toThrow(/examples_product_type_check/);
    await pool.query(`insert into examples (job_id, added_by) values ($1, $2)`, [job, userId]); // untagged
    await pool.query(`update examples set product_type = 'mug' where job_id = $1`, [job]);
  });

  test('seeds Kling with price, limits and bake-off record (migration 0013; 0022: Kling takes 7 references; Seedance 2.5 on Replicate was deleted by 0072), and the settings row', async () => {
    const models = await pool.query(`select id, provider, endpoint, enabled, usd_per_second::text as usd, max_images, output_resolution, pass_seed_passes as passes, pass_seed_total as total from model_configs where id in ('kling-o3-pro', 'seedance-2.5')`);
    expect(models.rows).toEqual([
      { id: 'kling-o3-pro', provider: 'fal', endpoint: 'fal-ai/kling-video/o3/pro/reference-to-video', enabled: true, usd: '0.1120', max_images: 7, output_resolution: '1080p', passes: 7, total: 10 },
    ]);
    // 0022 also widens Kling to every ratio and duration fal accepts, matching the model facts in packages/core.
    const kling = BAKEOFF_MODELS.find((m) => m.id === 'kling-o3-pro')!;
    expect((await pool.query(`select ratios, durations_sec from model_configs where id = 'kling-o3-pro'`)).rows).toEqual([{ ratios: kling.ratios, durations_sec: kling.durationsSec }]);
    expect([kling.ratios, kling.durationsSec[0], kling.durationsSec.at(-1)]).toEqual([['9:16', '1:1', '16:9'], 3, 15]);
    expect((await pool.query(`select monthly_cap_usd::text as cap, member_daily_clip_cap as daily from settings`)).rows).toEqual([{ cap: '200.0000', daily: 5 }]);
  });

  test('refuses to enable a model that has no price or limits', async () => {
    await expect(pool.query(`update model_configs set enabled = true, usd_per_second = null where id = 'seedance-2.5-byteplus'`)).rejects.toThrow(/model_configs_enabled_complete_check/);
  });
});

describe('migration 0041 Kling prompt limits', () => {
  test('gives Kling O3 Pro, Kling 3.0 Pro and both Kling 3.0 Motion Control endpoints the 2500 characters of their fal schemas', async () => {
    const { rows } = await pool.query(`select endpoint, max_prompt_chars as n from model_configs where endpoint like 'fal-ai/kling-video/%' order by endpoint`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.n, r.endpoint).toBe(2500);
  });
});

describe('migration 0028 prompt limits', () => {
  test('gives each model the prompt limit of its fal schema with the source, and 2000 where the schema states none', async () => {
    const { rows } = await pool.query(`select id, endpoint, max_prompt_chars as n, sources->'maxPromptChars' as src from model_configs where id = any($1) order by id`, [
      ['nano-banana-pro', 'kling-2.6', 'minimax-hailuo-2.3-pro', 'veo-3.1', 'grok-imagine-1.5', 'kling-o3-pro'],
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(Object.fromEntries(rows.map((r) => [r.id, r.n]))).toMatchObject({ 'nano-banana-pro': 50000, 'kling-2.6': 2500, 'minimax-hailuo-2.3-pro': 2000, 'veo-3.1': 20000, 'grok-imagine-1.5': 4096, 'kling-o3-pro': 2500 });
    expect(by['kling-2.6'].src).toEqual({ url: `https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${by['kling-2.6'].endpoint}`, readAt: '2026-10-28' });
    // 0028 read no limit for Kling O3 Pro; 0041 found 2500 inside the schema's anyOf.
    expect(by['kling-o3-pro'].src).toEqual({ url: `https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${by['kling-o3-pro'].endpoint}`, readAt: '2026-10-30' });
    await expect(pool.query(`update model_configs set max_prompt_chars = 0 where id = 'veo-3.1'`)).rejects.toThrow(/model_configs_max_prompt_chars_check/);
  });
});

describe('migration 0015 Fash video models', () => {
  test('adds 22 fal video models, disabled and complete, each with a request builder and its sources', async () => {
    const { rows } = await pool.query(
      `select id, endpoint, ratios, durations_sec, max_images, output_resolution, usd_per_second::float as usd, sources from model_configs where kind = 'video' and provider = 'fal' and id <> 'kling-o3-pro' and not features && ARRAY['motion_control', 'video_edit'] and (not enabled or id = 'veo-3.1') and id !~ '^minimax-h3-max.*-(480|1080)p$' and id not in ('seedance-2.5-image-1080p', 'pixverse-v7') and id !~ '^(veo-3.1-(lite|fast)|minimax-h3-max-turbo.*)$' order by id`, // 0036's and 0094's resolution rows have their own tests; 0075 switches Veo 3.1 on
    );
    expect(rows).toHaveLength(22);
    for (const r of rows) {
      expect(VIDEO_BODIES[r.endpoint], r.id).toBeDefined();
      expect(r.ratios.length * r.durations_sec.length * r.max_images * r.usd, r.id).toBeGreaterThan(0);
      expect(['720p', '768p', '1080p'], r.id).toContain(r.output_resolution);
      expect(Object.keys(r.sources).filter((k) => k !== 'maxPromptChars' && k !== 'passSeed' && k !== 'nativeAudio' && k !== 'ratiosUltrawide' && k !== 'ratiosAuto').sort(), r.id).toEqual(['durationsSec', 'maxImages', 'outputResolution', 'ratios', 'usdPerSecond']); // 0028 adds the prompt limit's source, 0057 the bake-off prior's, 0060 the audio test's, 0094 the ratios'
    }
    expect(rows.find((r) => r.id === 'veo-3.1')).toMatchObject({ ratios: ['9:16', '16:9'], durations_sec: [8] }); // no 1:1, and Fash's 8 s only; 0037 adds 16:9
    await pool.query(`update model_configs set enabled = true where id = 'kling-3.0-pro'`); // complete enough for the enable check
    await pool.query(`update model_configs set enabled = false where id = 'kling-3.0-pro'`);
  });
});

describe('migrations 0023 and 0060 in Marketing Studio', () => {
  test('lists Kling O3 Pro, the two Seedance reference models and the four always-audio reference models for marketing, each able to make audio, and no other video model', async () => {
    const { rows } = await pool.query(`select id, endpoint, ratios, max_images, sources->'nativeAudio'->>'readAt' as audio_read from model_configs where 'marketing' = any(features) and provider <> 'mock' order by id`);
    expect(rows.map((r) => [r.id, r.ratios, r.max_images])).toEqual([
      ['gemini-omni-flash-reference', ['9:16', '16:9'], 9], // no 1:1 in its schema
      ['gemini-omni-flash-reference-vertex', ['9:16', '16:9'], 9], // 0074, the Vertex twin: Google's ratios are the same two
      ['grok-imagine-reference', ['9:16', '1:1', '16:9', '4:3', '3:4'], 7],
      ['kling-o3-pro', ['9:16', '1:1', '16:9'], 7],
      ['minimax-h3-max-reference', ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9'], 9],
      ['minimax-h3-max-reference-1080p', ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9'], 9],
      ['minimax-h3-max-reference-480p', ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9'], 9],
      ['seedance-2.0-byteplus', ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9'], 9], // 0078, the cheaper twin of the fal reference row
      ['seedance-2.0-reference', ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9'], 9], // 0037 widens both Seedance rows and gives 2.0 its 9 references
      ['seedance-2.5-byteplus', ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9'], 9], // 0078
      ['seedance-2.5-reference', ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9'], 7],
      ['wan-2.7-reference', ['9:16', '1:1', '16:9', '4:3', '3:4'], 4], // the app caps Advanced at the row's 4
    ]);
    // An audio switch with its own price (0023), or always sound at the stored price with the paid test's note (0060; the Vertex Omni row has Google's statement of 2026-11-06 instead, 0074).
    // A BytePlus row is priced for the silent clip: a job with sound runs on its fal twin (0078, lib/model-twins.ts servingRow), which has the audio price.
    const twinOf = new Map((await pool.query(`select twin_of, endpoint from model_configs where twin_of is not null and 'marketing' = any(features)`)).rows.map((t) => [t.twin_of, t.endpoint]));
    for (const r of rows) expect(r.endpoint in AUDIO_USD_PER_SECOND || (twinOf.get(r.id) ?? '') in AUDIO_USD_PER_SECOND || (ALWAYS_AUDIO.has(r.endpoint) && r.audio_read === (r.id === 'gemini-omni-flash-reference-vertex' ? '2026-11-06' : '2026-11-04')), r.id).toBe(true);
    for (const e of ALWAYS_AUDIO) expect(e in AUDIO_USD_PER_SECOND, e).toBe(false);
  });
});

describe('migration 0016 video models at 1080p', () => {
  test('FLUX 3, FLUX 3 Reference and Seedance 1.0 Pro carry the 1080p output and price their builders ask for', async () => {
    const { rows } = await pool.query(`select id, output_resolution, usd_per_second::float as usd from model_configs where id in ('flux-3', 'flux-3-reference', 'seedance-1.0-pro') order by id`);
    expect(rows).toEqual([
      { id: 'flux-3', output_resolution: '1080p', usd: 0.29 },
      { id: 'flux-3-reference', output_resolution: '1080p', usd: 0.29 },
      { id: 'seedance-1.0-pro', output_resolution: '1080p', usd: 0.124 },
    ]);
  });
});

describe('migration 0094 1080p Seedance and the ratios 21:9 and auto', () => {
  test('gives 21:9 to the rows whose provider schema takes it and auto only to the image-to-video rows that follow the input image, and no other row', async () => {
    const { rows } = await pool.query(`select id, ratios from model_configs where kind = 'video' and ('21:9' = any(ratios) or 'auto' = any(ratios)) and not features && ARRAY['motion_control', 'video_edit'] order by id`); // their auto follows the clip
    const ultrawide = ['flux-3', 'flux-3-reference', 'minimax-h3-max-reference', 'minimax-h3-max-reference-1080p', 'minimax-h3-max-reference-480p', 'seedance-1.0-pro', 'seedance-1.0-pro-byteplus', 'seedance-1.0-pro-fast-byteplus', 'seedance-1.5-pro', 'seedance-2.0', 'seedance-2.0-byteplus', 'seedance-2.0-fast-byteplus', 'seedance-2.0-mini-byteplus', 'seedance-2.0-reference', 'seedance-2.5-byteplus', 'seedance-2.5-reference'];
    const auto = ['flux-3', 'flux-3-reference', 'seedance-1.0-pro', 'seedance-1.5-pro', 'seedance-2.0', 'seedance-2.5-image', 'seedance-2.5-image-1080p'];
    expect(rows.filter((r) => r.ratios.includes('21:9')).map((r) => r.id)).toEqual(ultrawide.sort());
    expect(rows.filter((r) => r.ratios.includes('auto')).map((r) => r.id)).toEqual(auto.sort());
  });

  test('adds Seedance 2.5 at 1080p beside the 720p row: the same endpoint and limits, fal’s $1.164 a second, disabled, no twin, with its sources', async () => {
    const { rows } = await pool.query(`select id, provider, endpoint, label, features, ratios, durations_sec, max_images, output_resolution, usd_per_second::float as usd, enabled, twin_of, sources from model_configs where id in ('seedance-2.5-image', 'seedance-2.5-image-1080p') order by id`);
    const [p720, p1080] = rows;
    expect(p1080).toMatchObject({ id: 'seedance-2.5-image-1080p', provider: 'fal', label: 'Seedance 2.5 1080p', output_resolution: '1080p', usd: 1.164, enabled: false, twin_of: null });
    expect(p720).toMatchObject({ output_resolution: '720p', usd: 0.473 });
    expect(p1080).toMatchObject({ endpoint: p720.endpoint, features: p720.features, ratios: p720.ratios, durations_sec: p720.durations_sec, max_images: p720.max_images });
    expect(p1080.sources.usdPerSecond).toEqual({ url: 'https://fal.ai/models/bytedance/seedance-2.5/us/image-to-video', readAt: '2026-11-14' });
    await pool.query(`update model_configs set enabled = true where id = 'seedance-2.5-image-1080p'`); // complete enough for the enable check
    await pool.query(`update model_configs set enabled = false where id = 'seedance-2.5-image-1080p'`);
  });
});

describe('migrations 0018 and 0019 Motion Control', () => {
  test('adds the two Kling V3 Motion Control models disabled: ratio auto, 3 to 30 s, the image and the video, a request builder each', async () => {
    const { rows } = await pool.query(`select id, endpoint, features, ratios, durations_sec, max_images, usd_per_second::text as usd, enabled from model_configs where 'motion_control' = any(features) order by id`);
    expect(rows.map((r) => [r.id, r.endpoint, r.usd, r.enabled])).toEqual([
      ['kling-v3-motion-pro', 'fal-ai/kling-video/v3/pro/motion-control', '0.1680', false],
      ['kling-v3-motion-standard', 'fal-ai/kling-video/v3/standard/motion-control', '0.1260', false],
    ]);
    for (const r of rows) {
      expect([r.features, r.ratios, r.max_images, r.durations_sec[0], r.durations_sec.at(-1), r.durations_sec.length]).toEqual([['motion_control'], ['auto'], 2, 3, 30, 28]);
      expect(VIDEO_BODIES[r.endpoint], r.id).toMatchObject({ upload: true });
    }
  });

  test('an asset can carry the length of a video', async () => {
    expect((await pool.query(`select data_type, is_nullable from information_schema.columns where table_name = 'assets' and column_name = 'duration_ms'`)).rows).toEqual([{ data_type: 'integer', is_nullable: 'YES' }]);
  });
});

describe('migration 0017 GPT Image 2.5', () => {
  test('adds Flare and Sunburst disabled, with the ratios of GPT Image 2 and (0148) the price at the high quality the app sends', async () => {
    const { rows } = await pool.query(`select id, endpoint, features, ratios, max_images, image_prices, enabled from model_configs where id like 'gpt-image-2.5%' order by id`);
    expect(rows.map((r) => [r.id, r.endpoint, r.features, r.image_prices, r.max_images, r.enabled])).toEqual([
      ['gpt-image-2.5-flare', 'openai/gpt-image-2.5/flare/edit', ['image'], { '1K': '0.065' }, 4, false],
      ['gpt-image-2.5-sunburst', 'openai/gpt-image-2.5/sunburst/edit', ['image'], { '1K': '0.065' }, 4, false],
    ]);
    for (const r of rows) expect(r.ratios).toEqual(['auto', '1:1', '9:16', '16:9', '3:4', '4:3']);
  });
});

describe('migration 0031 Vertex models', () => {
  test('adds the Vertex image models disabled, the Nano Banana ones with the features and limits of their fal twins', async () => {
    // But the seamless pattern, on the Vertex rows only (0130): its calls need a model that answers at once.
    const { rows } = await pool.query(`select v.id, v.endpoint, v.label, v.kind, v.features, v.ratios, v.max_images, v.max_prompt_chars, v.image_prices, v.enabled,
      v.sources->'imagePrices'->>'readAt' as read_at, f.features = array_remove(v.features, 'seamless_pattern') and f.ratios = v.ratios and f.max_images = v.max_images and f.max_prompt_chars = v.max_prompt_chars as same_as_twin
      from model_configs v left join model_configs f on f.id = replace(v.id, '-vertex', '') and f.provider = 'fal' where v.provider = 'vertex' and v.kind = 'image' and v.id <> 'nano-banana-3-vertex' order by v.id`);
    expect(rows.map((r) => [r.id, r.endpoint, r.image_prices, r.same_as_twin])).toEqual([
      ['nano-banana-2-vertex', 'gemini-3.1-flash-image', { '1K': '0.067' }, true],
      ['nano-banana-2.1-vertex', 'gemini-nano-banana-2.1', { '1K': '0.034', '2K': '0.05' }, true],
      ['nano-banana-pro-vertex', 'gemini-3-pro-image', { '1K': '0.134', '2K': '0.134', '4K': '0.24' }, true],
      ['nano-banana-vertex', 'gemini-2.5-flash-image', { '1K': '0.039' }, true],
      ['product-recontext-vertex', 'imagen-product-recontext-preview-06-30', { '1K': '0.12' }, null],
      ['virtual-try-on-vertex', 'virtual-try-on-001', { '1K': '0.06' }, null],
    ]);
    for (const r of rows) {
      expect([r.kind, r.enabled, r.read_at], r.id).toEqual(['image', false, '2026-10-29']);
      expect(r.label, r.id).not.toMatch(/Vertex/); // 0078 drops the provider suffix the rows were added with
    }
    const [recontext, tryOn] = rows.slice(4);
    expect([recontext.features, recontext.ratios, recontext.max_images]).toEqual([['image'], ['auto'], 3]);
    expect([tryOn.features, tryOn.ratios, tryOn.max_images]).toEqual([['try_on'], ['auto'], 2]);
  });

  test('vertex and byteplus are providers for models and jobs, and an unknown one is still refused', async () => {
    await pool.query(`update model_configs set enabled = true where id = 'virtual-try-on-vertex'`);
    await pool.query(`update model_configs set enabled = false where id = 'virtual-try-on-vertex'`);
    const user = await insertUser();
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
       values ($1, $2, 'team-unassigned', 'try_on', 'virtual-try-on-vertex', 'vertex', '', 'auto', 0, '{"resolution": "1K"}', '{}', 'ws_vet')`,
      [next(), user],
    );
    await expect(pool.query(`update model_configs set provider = 'openai' where id = 'virtual-try-on-vertex'`)).rejects.toThrow(/model_configs_provider_check/);
    await expect(
      pool.query(
        `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
         values ($1, $2, 'team-unassigned', 'try_on', 'virtual-try-on-vertex', 'openai', '', 'auto', 0, '{"resolution": "1K"}', '{}', 'ws_vet')`,
        [next(), user],
      ),
    ).rejects.toThrow(/jobs_provider_check/);
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
       values ($1, $2, 'team-unassigned', 'image', 'seedream-5-pro-byteplus', 'byteplus', '', '1:1', 0, '{"resolution": "1K"}', '{}', 'ws_vet')`,
      [next(), user],
    );
  });
});

describe('migration 0035 user choices', () => {
  test("keeps a member's hook or location with its limits, and drops it with the member", async () => {
    const user = await insertUser();
    const add = (kind: string, name: string, phrase: string, description: string | null = null) =>
      pool.query(`insert into user_choices (id, user_id, kind, name, phrase, description, workspace_id) values ($1, $2, $3, $4, $5, $6, 'ws_vet')`, [next(), user, kind, name, phrase, description]);
    await add('hook', 'x'.repeat(40), 'y'.repeat(300), 'z'.repeat(100));
    await add('location', 'n', 'p');
    expect((await pool.query(`select kind, is_company, description from user_choices where user_id = $1 order by kind`, [user])).rows.map((r) => [r.kind, r.is_company, r.description?.length ?? null])).toEqual([['hook', false, 100], ['location', false, null]]);
    await expect(add('music', 'n', 'p')).rejects.toThrow(/user_choices_kind_check/);
    await expect(add('hook', '', 'p')).rejects.toThrow(/user_choices_name_check/);
    await expect(add('hook', 'x'.repeat(41), 'p')).rejects.toThrow(/user_choices_name_check/);
    await expect(add('hook', 'n', 'y'.repeat(301))).rejects.toThrow(/user_choices_phrase_check/);
    await expect(add('hook', 'n', 'p', 'z'.repeat(101))).rejects.toThrow(/user_choices_description_check/);
    await pool.query('delete from users where id = $1', [user]);
    expect((await pool.query('select count(*)::int as n from user_choices where user_id = $1', [user])).rows[0].n).toBe(0);
  });
});

describe('migration 0007 image models', () => {
  test('seeds the seven fal image models disabled, each with its prices, ratios and features', async () => {
    const { rows } = await pool.query(`select id, endpoint, features, ratios, durations_sec, max_images, image_prices, usd_per_second, enabled, sources from model_configs where kind = 'image' and cardinality(features) > 0 and not features && ARRAY['character_swap', 'model_swap', 'background_changer', 'reframe', 'image_upscale', 'face_swap', 'background_remover', 'multi_angle', 'area_fix']::text[] and id <> 'nano-banana-3' and id not like 'gpt-image-2.5%' and id <> 'seedream-5.5' and provider = 'fal' order by id`);
    expect(rows.map((r) => [r.id, r.endpoint, r.features, r.image_prices])).toEqual([
      ['fashn-v1.6', 'fal-ai/fashn/tryon/v1.6', ['try_on'], { '1K': '0.075' }],
      ['gpt-image-2', 'openai/gpt-image-2/edit', ['image'], { '1K': '0.281', '2K': '0.301', '4K': '0.530' }],
      ['nano-banana', 'fal-ai/nano-banana/edit', ['image', 'try_on', 'jewelry_try_on'], { '1K': '0.0398' }],
      ['nano-banana-2', 'fal-ai/nano-banana-2/edit', ['image', 'fashion_model'], { '1K': '0.08' }],
      ['nano-banana-2.1', 'google/nano-banana-2.1/edit', ['image', 'try_on', 'jewelry_try_on', 'breed_swap', 'pet_portrait', 'mockup_pack', 'name_swap', 'pose_generator', 'product_recolor', 'listing_set', 'print_fix', 'angle_grid'], { '1K': '0.04', '2K': '0.059' }],
      ['nano-banana-pro', 'fal-ai/nano-banana-pro/edit', ['image', 'try_on', 'jewelry_try_on', 'lingerie_try_on', 'breed_swap', 'pet_portrait', 'mockup_pack', 'name_swap', 'pose_generator', 'product_recolor', 'listing_set', 'print_fix', 'angle_grid'], { '1K': '0.15', '2K': '0.15', '4K': '0.30' }],
      ['seedream-5-pro', 'bytedance/seedream/v5/pro/edit', ['image', 'lingerie_try_on'], { '1K': '0.0675', '2K': '0.135' }],
    ]);
    for (const r of rows) {
      expect(r.enabled).toBe(false);
      expect(r.durations_sec).toEqual([]);
      expect(r.usd_per_second).toBeNull();
      expect(r.sources.imagePrices.readAt).toBe(r.id === 'gpt-image-2' ? '2026-11-04' : r.id === 'topaz-upscale' ? '2026-12-24' : '2026-10-24');
      expect(r.sources.ratios.url).toContain(`endpoint_id=${r.endpoint}`);
    }
  });

  test('a video row keeps its defaults: kind video, no image prices (features: see migration 0010)', async () => {
    expect((await pool.query(`select kind, features, image_prices from model_configs where id = 'kling-o3-pro'`)).rows).toEqual([{ kind: 'video', features: ['video', 'marketing'], image_prices: null }]);
  });

  test('an image model can be enabled with prices, a limit and a ratio, and not without them', async () => {
    await pool.query(`update model_configs set enabled = true where id = 'nano-banana-pro'`);
    await pool.query(`update model_configs set enabled = false where id = 'nano-banana-pro'`);
    for (const [what, set] of [['image_prices', `image_prices = null`], ['empty image_prices', `image_prices = '{}'::jsonb`], ['max_images', `max_images = null`], ['ratios', `ratios = '{}'`]]) {
      await expect(pool.query(`update model_configs set ${set}, enabled = true where id = 'nano-banana-pro'`), what).rejects.toThrow(/model_configs_enabled_complete_check/);
    }
    // A video row is still judged by the video rule, whatever else it carries.
    await expect(pool.query(`update model_configs set image_prices = '{"1K": "1"}'::jsonb, max_images = 4, ratios = '{9:16}', usd_per_second = null, enabled = true where id = 'seedance-2.5-byteplus'`)).rejects.toThrow(/model_configs_enabled_complete_check/);
    await expect(pool.query(`update model_configs set kind = 'audio' where id = 'seedance-2.5-byteplus'`)).rejects.toThrow(/model_configs_kind_check/);
  });

  test('a job takes the image ratios and params; 0 seconds and the default params are fine', async () => {
    const user = await insertUser();
    const id = next();
    await pool.query(
      `insert into jobs (id, user_id, team_id, feature, model, provider, prompt, aspect, duration_s, params, input_asset_ids, workspace_id)
       values ($1, $2, 'team-unassigned', 'image', 'nano-banana-pro', 'fal', 'p', '21:9', 0, '{"resolution": "2K"}', '{}', 'ws_vet')`,
      [id, user],
    );
    expect((await pool.query(`select params, duration_s from jobs where id = $1`, [id])).rows).toEqual([{ params: { resolution: '2K' }, duration_s: 0 }]);
    expect((await pool.query(`select params from jobs where id = $1`, [await insertJob(user)])).rows).toEqual([{ params: {} }]);
    await expect(pool.query(`update jobs set aspect = '7:5' where id = $1`, [id])).rejects.toThrow(/jobs_aspect_check/);
  });
});

describe('migration 0009 image app models', () => {
  test('seeds one disabled row per app with its endpoint, input count, prices and a dated source', async () => {
    const { rows } = await pool.query(`select id, endpoint, features, ratios, max_images, image_prices, enabled, sources from model_configs where features && ARRAY['character_swap', 'model_swap', 'background_changer', 'reframe', 'image_upscale', 'face_swap', 'background_remover']::text[] order by id`);
    expect(rows.map((r) => [r.id, r.endpoint, r.features, r.max_images, r.image_prices])).toEqual([
      ['bria-background-remove', 'fal-ai/bria/background/remove', ['background_remover'], 1, { '1K': '0.018' }],
      ['bria-background-replace', 'fal-ai/bria/background/replace', ['background_changer', 'listing_set'], 2, { '1K': '0.04' }],
      ['ideogram-v3-reframe', 'fal-ai/ideogram/v3/reframe', ['reframe'], 1, { '1K': '0.03' }],
      ['nano-banana-pro-character-swap', 'fal-ai/nano-banana-pro/edit', ['character_swap'], 2, { '1K': '0.15' }],
      ['nano-banana-pro-face-swap', 'fal-ai/nano-banana-pro/edit', ['face_swap'], 2, { '1K': '0.15' }],
      ['nano-banana-pro-model-swap', 'fal-ai/nano-banana-pro/edit', ['model_swap'], 2, { '1K': '0.15' }],
      ['topaz-upscale', 'topaz/upscale/image/precision', ['image_upscale'], 1, { '2K': '0.08', '4K': '0.08' }],
    ]);
    for (const r of rows) {
      expect(r.enabled).toBe(false);
      expect(r.sources.imagePrices.readAt).toBe(r.id === 'gpt-image-2' ? '2026-11-04' : r.id === 'topaz-upscale' ? '2026-12-24' : '2026-10-24');
      expect(r.sources.ratios.url).toBe(`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${r.endpoint}`);
    }
    expect(rows.find((r) => r.id === 'topaz-upscale').sources.imagePrices.note).toContain('up to 24 MP');
    // Reframe is the only app with a choice of ratio; the rest take the image as it is.
    expect(rows.filter((r) => r.ratios.length > 1).map((r) => r.id)).toEqual(['ideogram-v3-reframe']);
    expect(rows.find((r) => r.id === 'ideogram-v3-reframe').ratios).not.toContain('auto');
  });

  test('every app row can be enabled', async () => {
    const ids = ['bria-background-remove', 'bria-background-replace', 'ideogram-v3-reframe', 'nano-banana-pro-character-swap', 'nano-banana-pro-face-swap', 'nano-banana-pro-model-swap', 'topaz-upscale'];
    await pool.query(`update model_configs set enabled = true where id = any($1)`, [ids]);
    await pool.query(`update model_configs set enabled = false where id = any($1)`, [ids]);
  });
});

describe('migration 0010 marketing model', () => {
  test('adds marketing to Kling O3 Pro and records the schema read', async () => {
    const { rows } = await pool.query(`select features, sources from model_configs where id = 'kling-o3-pro'`);
    expect(rows[0].features).toEqual(['video', 'marketing']);
    expect(rows[0].sources.referenceImages).toMatchObject({ readAt: '2026-10-24', url: expect.stringContaining('endpoint_id=fal-ai/kling-video/o3/pro/reference-to-video') });
  });
});

describe('migration 0011 face swap model', () => {
  test('moves Face Swap from the deprecated Easel app to a disabled Nano Banana Pro row, and the Easel row serves no feature', async () => {
    const { rows } = await pool.query(`select id, features, enabled from model_configs where 'face_swap' = any(features) or id = 'easel-advanced-face-swap' order by id`);
    expect(rows).toEqual([
      { id: 'easel-advanced-face-swap', features: [], enabled: false },
      { id: 'nano-banana-pro-face-swap', features: ['face_swap'], enabled: false },
    ]);
  });
});

describe('migration 0013 real video models', () => {
  test('the rows carry the BAKEOFF_MODELS facts and the pass counts of docs/BAKEOFF.md', async () => {
    const doc = readFileSync(new URL('../../../docs/BAKEOFF.md', import.meta.url), 'utf8');
    for (const m of BAKEOFF_MODELS) {
      const row = (await pool.query(`select *, usd_per_second::float8 as usd from model_configs where id = $1`, [m.id])).rows[0];
      expect(row, m.id).toMatchObject({
        provider: m.provider, endpoint: m.endpoint, label: m.label, ratios: m.ratios, durations_sec: m.durationsSec, max_images: m.maxImages,
        output_resolution: m.outputResolution, usd: m.usdPerSecond, billed_amount_field: m.billedAmountField, sources: m.sources,
      });
      // Later rounds (0057) add to the row, so the prior is the sum of every table row of this model.
      const counts = [...doc.matchAll(new RegExp(`\\| ${m.id} \\| (\\d+)/(\\d+) \\|`, 'g'))].map(([, p, t]): [number, number] => [Number(p), Number(t)]);
      expect(counts.length, m.id).toBeGreaterThan(0);
      expect([row.pass_seed_passes, row.pass_seed_total], m.id).toEqual(counts.reduce(([p, t], [q, u]) => [p + q, t + u], [0, 0]));
    }
  });
});

describe('migrations 0057, 0061 and 0070 Replicate round scores', () => {
  // The Replicate twins of Seedance 2.0 and Veo 3.1 carried these totals too; migrations 0062 and 0072 deleted those rows, so the rows left are listed.
  test('every row of a model carries the same prior, and the Replicate-round twins carry the docs/BAKEOFF.md totals', async () => {
    const twins: [number, number, string[]][] = [
      [3, 10, ['seedance-2.0', 'seedance-2.0-byteplus']],
      [7, 12, ['seedance-2.5-byteplus']],
      [2, 7, ['veo-3.1', 'veo-3.1-vertex']],
      [11, 25, ['seedream-5-pro', 'seedream-5-pro-byteplus']],
      [13, 25, ['nano-banana-2', 'nano-banana-2-vertex']],
      [4, 18, ['nano-banana', 'nano-banana-vertex']],
      [9, 10, ['nano-banana-2.1', 'nano-banana-2.1-vertex']],
    ];
    const doc = readFileSync(new URL('../../../docs/BAKEOFF.md', import.meta.url), 'utf8');
    for (const [passes, total, ids] of twins) {
      const { rows } = await pool.query(`select id, pass_seed_passes as p, pass_seed_total as t from model_configs where id = any($1)`, [ids]);
      expect(rows.map((r) => [r.id, r.p, r.t]).sort()).toEqual([...ids].sort().map((id) => [id, passes, total]));
      if (ids[0] !== 'nano-banana-2.1') expect(doc).toContain(`${passes}/${total}`);
    }
  });
});

describe('migrations 0032 and 0034 Try On bake-off prior', () => {
  test('both Nano Banana 2.1 rows carry its Try On bake-off pass count from docs/BAKEOFF.md, above every other Try On model', async () => {
    const doc = readFileSync(new URL('../../../docs/BAKEOFF.md', import.meta.url), 'utf8');
    const [, passes, total] = /\| nano-banana-2\.1 \| (\d+)\/(\d+) \|/.exec(doc)!;
    const { rows } = await pool.query(`select id, pass_seed_passes::float8 / pass_seed_total as rate from model_configs where 'try_on' = any(features) order by rate desc nulls last, id`);
    const rate = Number(passes) / Number(total);
    expect(rows.slice(0, 2)).toEqual([{ id: 'nano-banana-2.1', rate }, { id: 'nano-banana-2.1-vertex', rate }]);
    expect(rows[2].rate).toBeLessThan(rate);
  });
});

describe('migration 0036 Minimax H3 Max resolutions', () => {
  test('adds disabled 480P and 1080P rows beside each 768P Minimax H3 Max row, at the fal price, otherwise the same as their twin', async () => {
    const { rows } = await pool.query(
      `select id, endpoint, label, output_resolution as res, usd_per_second::text as usd, enabled, features, ratios, durations_sec, max_images from model_configs where id like 'minimax-h3-max%' and id not like 'minimax-h3-max-turbo%' order by id`,
    );
    expect(rows.map((r) => [r.id, r.endpoint, r.label, r.res, r.usd])).toEqual([
      ['minimax-h3-max', 'minimax/h3-max/image-to-video', 'MiniMax H3 Max', '768p', '0.0800'],
      ['minimax-h3-max-1080p', 'minimax/h3-max/image-to-video', 'MiniMax H3 Max 1080p', '1080p', '0.1600'],
      ['minimax-h3-max-480p', 'minimax/h3-max/image-to-video', 'MiniMax H3 Max 480p', '480p', '0.0500'],
      ['minimax-h3-max-reference', 'minimax/h3-max/reference-to-video', 'MiniMax H3 Max Reference', '768p', '0.0800'],
      ['minimax-h3-max-reference-1080p', 'minimax/h3-max/reference-to-video', 'MiniMax H3 Max Reference 1080p', '1080p', '0.1600'],
      ['minimax-h3-max-reference-480p', 'minimax/h3-max/reference-to-video', 'MiniMax H3 Max Reference 480p', '480p', '0.0500'],
    ]);
    const twin = (id: string) => rows.find((r) => r.id === id)!;
    for (const r of rows.filter((r) => r.res !== '768p')) {
      expect(r.enabled, r.id).toBe(false);
      const { features, ratios, durations_sec, max_images } = twin(r.id.replace(/-(480p|1080p)$/, ''));
      // 0123 adds hook_effect to the two 480p rows only.
      expect({ features: r.features.filter((f: string) => f !== 'hook_effect'), ratios: r.ratios, durations_sec: r.durations_sec, max_images: r.max_images }, r.id).toEqual({ features, ratios, durations_sec, max_images });
    }
  });
});

describe('migration 0037 references and ratios', () => {
  test('raises the reference limits to the fal maxItems and adds the 16:9, 4:3 and 3:4 that each endpoint lists, after the rows own', async () => {
    const { rows } = await pool.query(`select id, ratios, max_images, sources from model_configs where provider = 'fal' and kind = 'video' order by id`);
    const of = (id: string) => rows.find((r) => r.id === id)!;
    expect(['minimax-h3-max-reference', 'minimax-h3-max-reference-480p', 'minimax-h3-max-reference-1080p', 'seedance-2.0-reference', 'gemini-omni-flash-reference', 'grok-imagine-reference'].map((id) => [id, of(id).max_images])).toEqual([
      ['minimax-h3-max-reference', 9],
      ['minimax-h3-max-reference-480p', 9],
      ['minimax-h3-max-reference-1080p', 9],
      ['seedance-2.0-reference', 9],
      ['gemini-omni-flash-reference', 9],
      ['grok-imagine-reference', 7],
    ]);
    expect(of('minimax-h3-max-reference').ratios).toEqual(['9:16', '1:1', '16:9', '4:3', '3:4', '21:9']); // 0094 adds 21:9
    expect(of('gemini-omni-flash-reference').ratios).toEqual(['9:16', '16:9']); // its enum has no 4:3 or 3:4
    expect(of('kling-o3-pro').sources.ratios.readAt).not.toBe('2026-10-29'); // it already had 16:9, so it is left as it was
    expect(of('minimax-h3-max').ratios).toEqual(['9:16', '1:1']); // its endpoint has no aspect_ratio: the first image is cropped
    for (const r of rows) expect(r.ratios.every((x: string) => ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9', 'auto'].includes(x)), r.id).toBe(true); // 0094 adds 21:9 and auto to some
    const motion = rows.filter((r) => r.ratios.includes('auto') && r.ratios.length === 1); // Motion Control's rows have no other ratio
    expect(motion.length).toBeGreaterThan(0);
    for (const r of motion) expect(r.ratios, r.id).toEqual(['auto']);
  });
});

describe('migration 0038 ultra-wide ratios and thinking levels', () => {
  test('gives Nano Banana 2 and 2.1 the four ultra-wide ratios and 2.1 its thinking levels, on fal and Vertex, and lets a job store the ratios', async () => {
    const { rows } = await pool.query(`select id, ratios, thinking_levels, sources from model_configs where kind = 'image' and id not like 'nano-banana-3%' order by id`);
    const wide = ['4:1', '1:4', '8:1', '1:8'];
    const nb2 = ['nano-banana-2', 'nano-banana-2-vertex', 'nano-banana-2.1', 'nano-banana-2.1-vertex'];
    for (const r of rows) {
      expect(r.ratios.slice(-4).join() === wide.join(), r.id).toBe(nb2.includes(r.id));
      expect(r.thinking_levels, r.id).toEqual(r.id.startsWith('nano-banana-2.1') ? ['minimal', 'medium', 'high'] : []);
    }
    for (const id of nb2) expect(rows.find((r) => r.id === id)!.sources.ratios.readAt, id).toBe('2026-10-30');
    expect(rows.find((r) => r.id === 'nano-banana-2.1-vertex')!.sources.thinkingLevels.url).toBe('https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking');
    const user = await insertUser();
    const job = await insertJob(user);
    await pool.query(`update jobs set aspect = '8:1' where id = $1`, [job]);
    await pool.query(`update jobs set aspect = '1:4' where id = $1`, [job]);
    await expect(pool.query(`update jobs set aspect = '2:1' where id = $1`, [job])).rejects.toThrow(/jobs_aspect_check/);
  });
});

describe('migration 0039 thinking prices', () => {
  test('prices each thinking level of Nano Banana 2.1, Minimal at the row price and the others by Fash ratio, and no other row', async () => {
    const { rows } = await pool.query(`select id, thinking_levels, image_prices, thinking_prices, sources from model_configs where kind = 'image' order by id`);
    for (const r of rows) expect(r.thinking_prices === null, r.id).toBe(r.thinking_levels.length === 0);
    const of = (id: string) => rows.find((r) => r.id === id)!;
    expect(of('nano-banana-2.1').thinking_prices).toEqual({ minimal: { '1K': '0.04', '2K': '0.059' }, medium: { '1K': '0.0473', '2K': '0.0627' }, high: { '1K': '0.0618', '2K': '0.0774' } });
    expect(of('nano-banana-2.1-vertex').thinking_prices).toEqual({ minimal: { '1K': '0.034', '2K': '0.05' }, medium: { '1K': '0.0402', '2K': '0.0531' }, high: { '1K': '0.0525', '2K': '0.0656' } });
    for (const id of ['nano-banana-2.1', 'nano-banana-2.1-vertex']) {
      const r = of(id);
      expect(Object.keys(r.thinking_prices), id).toEqual(expect.arrayContaining(r.thinking_levels));
      expect(r.thinking_prices[r.thinking_levels[0]], id).toEqual(r.image_prices); // the default level keeps the row price
      expect(r.sources.thinkingPrices, id).toEqual({ url: 'https://fash.studio/dashboard/image-generation', readAt: '2026-10-30', note: 'ratio of Fash credits, not a provider price' });
    }
  });
});

describe('migration 0042 Veo 3.1 on Vertex', () => {
  test('adds a disabled Vertex row at an estimated $0.20 that otherwise matches the fal twin, within what the adapter sends, with an audio price', async () => {
    const pick = `select kind, features, ratios, durations_sec, max_images, max_prompt_chars, output_resolution from model_configs where id = $1`;
    const [twin] = (await pool.query(pick, ['veo-3.1'])).rows;
    const [row] = (await pool.query(pick, ['veo-3.1-vertex'])).rows;
    expect(row).toEqual(twin);
    expect(row).toMatchObject({ ratios: ['9:16', '16:9'], durations_sec: [8], max_images: 1, output_resolution: '720p' });
    const [facts] = (await pool.query(`select provider, endpoint, label, enabled, usd_per_second::text as usd, sources from model_configs where id = 'veo-3.1-vertex'`)).rows;
    expect(facts).toMatchObject({ provider: 'vertex', endpoint: 'veo-3.1-generate-001', label: 'Veo 3.1', enabled: true, usd: '0.2000' }); // 0075 switches it on; 0093 offers it ahead of the fal row
    expect(facts.sources.usdPerSecond).toMatchObject({ url: 'https://cloud.google.com/vertex-ai/generative-ai/pricing', readAt: '2026-11-01' });
    expect(facts.sources.usdPerSecond.note).toMatch(/^estimate:/);
    expect(AUDIO_USD_PER_SECOND['veo-3.1-generate-001']).toBe(0.4);
  });
});

describe('migration 0043 Seedance 2.0 label', () => {
  test('drops the provider suffix from the Seedance 2.0 label and changes nothing else (the Replicate row it also changed is deleted by 0062)', async () => {
    const { rows } = await pool.query(`select id, label from model_configs where label like 'Seedance 2.0%' and provider <> 'byteplus' order by id`);
    expect(rows).toEqual([
      { id: 'seedance-2.0', label: 'Seedance 2.0' },
      { id: 'seedance-2.0-reference', label: 'Seedance 2.0 Reference' },
    ]);
  });
});

describe('migration 0050 Vertex accounts', () => {
  test('seeds cvs-vertex with its FreeTrial credit, starts with no active account and lets the system write an audit entry', async () => {
    const pick = `select project_id, credit_total::text as total, credit_currency, credit_expires_on::text as expires, stop_when_credits_end as stop from vertex_accounts where project_id = $1`;
    expect((await pool.query(pick, ['cvs-vertex'])).rows).toEqual([{ project_id: 'cvs-vertex', total: '7825800', credit_currency: 'VND', expires: '2026-12-30', stop: true }]);
    await pool.query(`insert into vertex_accounts (project_id) values ('next-project')`);
    expect((await pool.query(pick, ['next-project'])).rows).toEqual([{ project_id: 'next-project', total: null, credit_currency: 'USD', expires: null, stop: false }]);
    expect((await pool.query('select vertex_active_project from settings where id = 1')).rows).toEqual([{ vertex_active_project: null }]);
    await pool.query(`insert into audit_entries (actor_id, action, target) values (null, 'vertex.switch_account', 'settings:1')`);
  });
});

describe('migration 0051 provider balances', () => {
  test('starts with a 10 USD balance warning', async () => {
    const { rows } = await pool.query('select balance_warning_usd::text as warning from settings where id = 1');
    expect(rows).toEqual([{ warning: '10.0000' }]);
  });
});

describe('migration 0056 BytePlus', () => {
  const link = (page: string) => `https://ai.byteplus.com/ark/region:ap-southeast-1/docs/${page}.md`;

  test('adds the six Seedance rows disabled, at the list price per second of the row resolution (million-token price x tokens per second)', async () => {
    const { rows } = await pool.query(
      `select id, provider, endpoint, enabled, kind, features, ratios, durations_sec, max_images, output_resolution, usd_per_second::text as usd, billed_amount_field from model_configs where provider = 'byteplus' and kind = 'video' order by id`,
    );
    // tokens per second: 21,600 at 720p (1280x720), 48,960 at Seedance 1.0's 1080p (1920x1088); USD per million tokens from the pricing page, read 2026-11-03.
    const per = (usdPerMillion: number, tokensPerSecond: number) => (Math.ceil((usdPerMillion * tokensPerSecond) / 100) / 10_000).toFixed(4);
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const ratios = ['9:16', '1:1', '16:9', '4:3', '3:4', '21:9']; // 0094 adds 21:9
    const row = (id: string, endpoint: string, durations: number[], maxImages: number, resolution: string, usd: string) => ({
      id, provider: 'byteplus', endpoint, enabled: false, kind: 'video', features: ['video'], ratios, durations_sec: durations, max_images: maxImages, output_resolution: resolution, usd, billed_amount_field: 'usage.completion_tokens',
    });
    expect(rows).toEqual([
      row('seedance-1.0-pro-byteplus', 'seedance-1-0-pro-250528', range(2, 12), 1, '1080p', per(2.5, 48_960)),
      row('seedance-1.0-pro-fast-byteplus', 'seedance-1-0-pro-fast-251015', range(2, 12), 1, '1080p', per(1, 48_960)),
      { ...row('seedance-2.0-byteplus', 'dreamina-seedance-2-0-260128', range(4, 15), 9, '720p', per(7, 21_600)), features: ['video', 'marketing'] }, // 0078
      row('seedance-2.0-fast-byteplus', 'dreamina-seedance-2-0-fast-260128', range(4, 15), 9, '720p', per(5.6, 21_600)),
      row('seedance-2.0-mini-byteplus', 'dreamina-seedance-2-0-mini-260615', range(4, 15), 9, '720p', per(3.5, 21_600)),
      { ...row('seedance-2.5-byteplus', 'dreamina-seedance-2-5-260628', range(4, 15), 9, '720p', per(10.7, 21_600)), features: ['video', 'marketing'], durations_sec: range(4, 30) }, // 4 to 30 s on the API; 0056 held it at 15 s, 0078 opens 30 s after the canary made 30 s in 266 s
    ]);
    // 5 s at 720p on Seedance 2.5: 108,000 tokens at $10.70 per million.
    expect(rows.find((r) => r.id === 'seedance-2.5-byteplus')!.usd).toBe('0.2312');
  });

  test('the adapter turns reported tokens into the same USD as the list price per million tokens, for every row price here', async () => {
    // The frame of each row's resolution as the API renders it (create page, pixel table): 1280x720 for Seedance 2.x at 720p, 1920x1088 for Seedance 1.0 at 1080p.
    const list: Record<string, [number, number]> = {
      'seedance-2.5-byteplus': [10.7, 1280 * 720], 'seedance-2.0-byteplus': [7, 1280 * 720], 'seedance-2.0-fast-byteplus': [5.6, 1280 * 720], 'seedance-2.0-mini-byteplus': [3.5, 1280 * 720],
      'seedance-1.0-pro-byteplus': [2.5, 1920 * 1088], 'seedance-1.0-pro-fast-byteplus': [1, 1920 * 1088],
    };
    const { rows } = await pool.query(`select id, endpoint, output_resolution, usd_per_second::float as usd from model_configs where provider = 'byteplus' and kind = 'video' order by id`);
    expect(rows.map((r) => r.id)).toEqual(Object.keys(list).sort());
    for (const r of rows) {
      const [usdPerMillion, pixels] = list[r.id]!;
      const tokens = (5 * pixels * 24) / 1024; // tokens = seconds x width x height x 24 / 1024
      const booked = tokenCost({ endpoint: r.endpoint, outputResolution: r.output_resolution, usdPerSecond: r.usd }, tokens)!;
      expect(booked, r.id).toBeCloseTo((usdPerMillion * tokens) / 1e6, 2); // the row price is rounded up to 4 decimals of USD per second
      expect(booked, r.id).toBeGreaterThanOrEqual(Number(((usdPerMillion * tokens) / 1e6).toFixed(4)));
    }
  });

  test('adds Seedream 5.0 Pro and Flash and (0059) 4.5 and 4.0 disabled, with the features, ratios and limits of the fal Pro row and the per-image list price', async () => {
    const pick = `select kind, features, ratios, max_images, max_prompt_chars from model_configs where id = $1`;
    const [twin] = (await pool.query(pick, ['seedream-5-pro'])).rows;
    for (const id of ['seedream-5-pro-byteplus', 'seedream-5-flash-byteplus', 'seedream-4.5-byteplus', 'seedream-4.0-byteplus']) expect((await pool.query(pick, [id])).rows[0], id).toEqual(twin);
    const { rows } = await pool.query(`select id, provider, endpoint, enabled, image_prices, durations_sec from model_configs where provider = 'byteplus' and kind = 'image' order by id`);
    expect(rows).toEqual([
      { id: 'seedream-4.0-byteplus', provider: 'byteplus', endpoint: 'seedream-4-0-250828', enabled: false, image_prices: { '1K': '0.03', '2K': '0.03' }, durations_sec: [] },
      { id: 'seedream-4.5-byteplus', provider: 'byteplus', endpoint: 'seedream-4-5-251128', enabled: false, image_prices: { '2K': '0.04' }, durations_sec: [] },
      { id: 'seedream-5-flash-byteplus', provider: 'byteplus', endpoint: 'dola-seedream-5-0-flash-260915', enabled: false, image_prices: { '1K': '0.018', '2K': '0.018' }, durations_sec: [] },
      { id: 'seedream-5-pro-byteplus', provider: 'byteplus', endpoint: 'dola-seedream-5-0-pro-260628', enabled: false, image_prices: { '1K': '0.045', '2K': '0.09' }, durations_sec: [] },
    ]);
  });

  test('records where each fact was read, and changes no row that is enabled today', async () => {
    const { rows } = await pool.query(`select id, sources from model_configs where provider = 'byteplus' order by id`);
    for (const { id, sources } of rows) {
      const price = sources.usdPerSecond ?? sources.imagePrices;
      expect(price, id).toMatchObject({ url: 'https://docs.byteplus.com/en/docs/modelark/model-pricing', readAt: id.startsWith('seedream-4') ? '2026-11-04' : '2026-11-03' });
      expect(sources.endpoint, id).toEqual({ url: link('model-list'), readAt: '2026-11-04' });
    }
    expect((await pool.query(`select count(*)::int as n from model_configs where provider = 'byteplus' and enabled`)).rows).toEqual([{ n: 0 }]);
  });
});

describe('cost_entries', () => {
  test('is append-only: UPDATE, DELETE and TRUNCATE raise', async () => {
    const job = await insertJob(userId);
    await entry('estimate', job, '1.5000');
    await expect(pool.query(`update cost_entries set usd = 0 where job_id = $1`, [job])).rejects.toThrow(/append-only/);
    await expect(pool.query(`delete from cost_entries where job_id = $1`, [job])).rejects.toThrow(/append-only/);
    await expect(pool.query(`truncate cost_entries`)).rejects.toThrow(/append-only/);
    expect((await pool.query(`select usd::text from cost_entries where job_id = $1`, [job])).rows).toEqual([{ usd: '1.5000' }]);
  });

  test('refuses a manual_adjustment without a note', async () => {
    await expect(entry('manual_adjustment', null, '1', { note: null })).rejects.toThrow(/cost_entries_manual_note_check/);
    await expect(entry('manual_adjustment', null, '1', { note: '   ' })).rejects.toThrow(/cost_entries_manual_note_check/);
    await entry('manual_adjustment', null, '1', { note: 'fixed a typo in the invoice' });
  });

  test('allows a job row only with a job and a shared row only without one', async () => {
    const job = await insertJob(userId);
    await expect(entry('estimate', null, '1')).rejects.toThrow(/cost_entries_job_shared_check/);
    await expect(entry('bakeoff', job, '1')).rejects.toThrow(/cost_entries_job_shared_check/);
  });

  test('blocks a second estimate, actual_adjustment, release or late_bill for one job, but not a second store_reassign', async () => {
    const job = await insertJob(userId);
    for (const kind of ['estimate', 'actual_adjustment', 'release', 'late_bill']) {
      await entry(kind, job, '1');
      await expect(entry(kind, job, '1')).rejects.toThrow(/cost_entries_job_kind_once_idx/);
    }
    await entry('store_reassign', job, '1');
    await entry('store_reassign', job, '-1');
  });

  test('keeps a shared ref unique, so a second booking of the same ref fails', async () => {
    await entry('bakeoff', null, '3', { ref: 'bakeoff-2026-08-fal' });
    await expect(entry('bakeoff', null, '3', { ref: 'bakeoff-2026-08-fal' })).rejects.toThrow(/cost_entries_ref_unique/);
  });

  test('refuses a month that is not YYYY-MM and a shared row that names a user', async () => {
    await expect(pool.query(`insert into cost_entries (kind, usd, month, workspace_id) values ('bakeoff', 1, '2026-13', 'ws_vet')`)).rejects.toThrow(/cost_entries_month_check/);
    await expect(pool.query(`insert into cost_entries (kind, usd, month, user_id, workspace_id) values ('bakeoff', 1, '2026-10', $1, 'ws_vet')`, [userId])).rejects.toThrow(/cost_entries_shared_unattributed_check/);
  });

  test('migration 0055: an llm row may go without a job but names its user, team, day and a unique ref; the other kinds keep their rules', async () => {
    const llm = (jobId: string | null, ref: string | null, o: { user?: string | null; team?: string | null; day?: string | null; isFinal?: boolean } = {}) =>
      pool.query(
        `insert into cost_entries (kind, usd, month, day, user_id, team_id, job_id, provider, model, is_final, ref, workspace_id) values ('llm', 0.0004, '2026-11', $1, $2, $3, $4, 'fal', 'm', $5, $6, 'ws_vet')`,
        [o.day === undefined ? '2026-11-04' : o.day, o.user === undefined ? userId : o.user, o.team === undefined ? 'team-unassigned' : o.team, jobId, o.isFinal ?? jobId === null, ref],
      );
    const job = await insertJob(userId);
    await llm(null, 'llm:suggestion:s1');
    await llm(job, 'llm:enhance:j1');
    await expect(llm(null, 'llm:suggestion:s1')).rejects.toThrow(/cost_entries_ref_unique/);
    await expect(llm(null, null)).rejects.toThrow(/cost_entries_llm_check/);
    await expect(llm(null, 'llm:x1', { user: null })).rejects.toThrow(/cost_entries_llm_check/);
    await expect(llm(null, 'llm:x2', { team: null })).rejects.toThrow(/cost_entries_llm_check/);
    await expect(llm(null, 'llm:x3', { day: null })).rejects.toThrow(/cost_entries_llm_check/);
    await expect(llm(job, 'llm:x4', { isFinal: true })).rejects.toThrow(/cost_entries_llm_check/); // a job's llm row never closes it
    await expect(llm(null, 'llm:x5', { isFinal: false })).rejects.toThrow(/cost_entries_llm_check/); // a job-less one is always final
    // The rules of the other kinds are unchanged.
    await expect(entry('store_reassign', null, '1')).rejects.toThrow(/cost_entries_job_shared_check/);
    await expect(entry('invoice_diff', job, '1')).rejects.toThrow(/cost_entries_job_shared_check/);
    await expect(pool.query(`insert into cost_entries (kind, usd, month, team_id, workspace_id) values ('invoice_diff', 1, '2026-10', 'team-unassigned', 'ws_vet')`)).rejects.toThrow(/cost_entries_shared_unattributed_check/);
    await expect(pool.query(`insert into cost_entries (kind, usd, month, day, job_id, workspace_id) values ('estimate', 1, '2026-10', null, $1, 'ws_vet')`, [job])).rejects.toThrow(/cost_entries_day_check/);
    await expect(pool.query(`insert into cost_entries (kind, usd, month, day, job_id, workspace_id) values ('token', 1, '2026-10', '2026-10-01', $1, 'ws_vet')`, [job])).rejects.toThrow(/cost_entries_kind_check/);
  });

  test('job_costs sums the rows of a job and is final once a row closes it', async () => {
    const job = await insertJob(userId);
    await entry('estimate', job, '2.0000');
    expect((await pool.query(`select usd::text, is_final from job_costs where job_id = $1`, [job])).rows).toEqual([{ usd: '2.0000', is_final: false }]);
    await entry('actual_adjustment', job, '0.5000', { isFinal: true });
    expect((await pool.query(`select usd::text, is_final from job_costs where job_id = $1`, [job])).rows).toEqual([{ usd: '2.5000', is_final: true }]);
  });
});

describe('migration 0073 Gemini Omni Flash 1.2', () => {
  test('moves both rows to the v1.2 endpoints in place, at 3 to 15 s and $0.0819 a second, with every source on v1.2', async () => {
    const { rows } = await pool.query(`select id, endpoint, ratios, durations_sec, max_images, max_prompt_chars, usd_per_second::float as usd, enabled, sources from model_configs where id like 'gemini-omni-flash%' and provider = 'fal' order by id`);
    expect(rows.map((r) => [r.id, r.endpoint, r.durations_sec, r.usd, r.max_images, r.max_prompt_chars])).toEqual([
      ['gemini-omni-flash', 'google/gemini-omni-flash/v1.2/image-to-video', [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 0.0819, 1, 20000],
      ['gemini-omni-flash-reference', 'google/gemini-omni-flash/v1.2/reference-to-video', [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], 0.0819, 9, 20000],
    ]);
    for (const r of rows) {
      expect(r.ratios, r.id).toEqual(['9:16', '16:9']);
      expect(VIDEO_BODIES[r.endpoint], r.id).toBeDefined();
      expect(JSON.stringify(r.sources), r.id).not.toContain('v1.1/');
      for (const [k, v] of Object.entries(r.sources as Record<string, { url: string; readAt: string }>)) expect(v.url, `${r.id} ${k}`).toContain(`google/gemini-omni-flash/v1.2/${r.endpoint.split('/').pop()}`);
      expect(r.sources.usdPerSecond.readAt, r.id).toBe('2026-11-06');
    }
    expect(rows[1].sources.nativeAudio.readAt).toBe('2026-11-04'); // the paid test ran on v1.1
    expect(VIDEO_BODIES['google/gemini-omni-flash/v1.2/image-to-video']!.text).toBe('google/gemini-omni-flash/v1.2/text-to-video');
  });
});

describe('migration 0076 BytePlus Seedance 2.0 resource pack', () => {
  test('seeds the pack read from the BytePlus bill on 2026-11-06 and adds the per-job token count', async () => {
    const { rows } = await pool.query(
      `select byteplus_pack_total_tokens as total, byteplus_pack_tokens as tokens, byteplus_pack_as_of as as_of, byteplus_pack_expires_at as expires from settings where id = 1`,
    );
    expect(rows).toEqual([{ total: 7_000_000, tokens: 6_891_100, as_of: new Date('2026-11-06T02:50:00Z'), expires: new Date('2027-02-01T15:59:59Z') }]);
    expect((await pool.query(`select is_nullable from information_schema.columns where table_name = 'jobs' and column_name = 'provider_tokens'`)).rows).toEqual([{ is_nullable: 'YES' }]);
    expect((await pool.query(`select count(*)::int as n from jobs where provider_tokens is not null`)).rows[0].n).toBe(0);
  });

  test('the pack is all set or all null, and its tokens stay within 0 and the total (a NULL cannot slip past the check)', async () => {
    const bad = (set: string) => expect(pool.query(`update settings set ${set} where id = 1`), set).rejects.toThrow(/settings_byteplus_pack_check/);
    await bad('byteplus_pack_tokens = null');
    await bad('byteplus_pack_as_of = null');
    await bad('byteplus_pack_expires_at = null');
    await bad('byteplus_pack_tokens = -1');
    await bad('byteplus_pack_tokens = byteplus_pack_total_tokens + 1');
    await bad('byteplus_pack_total_tokens = 0, byteplus_pack_tokens = 0');
    await pool.query(`update settings set byteplus_pack_total_tokens = null, byteplus_pack_tokens = null, byteplus_pack_as_of = null, byteplus_pack_expires_at = null where id = 1`);
    await pool.query(`update settings set byteplus_pack_total_tokens = 7000000, byteplus_pack_tokens = 6891100, byteplus_pack_as_of = '2026-11-06T02:50:00Z', byteplus_pack_expires_at = '2027-02-01T15:59:59Z' where id = 1`);
  });
});

describe('migration 0075 hide the pricier duplicate models', () => {
  const PAIRS = [
    ['nano-banana', 'nano-banana-vertex'],
    ['nano-banana-2', 'nano-banana-2-vertex'],
    ['nano-banana-2.1', 'nano-banana-2.1-vertex'],
    ['nano-banana-pro', 'nano-banana-pro-vertex'],
    ['seedream-5-pro', 'seedream-5-pro-byteplus'],
    ['seedance-1.0-pro', 'seedance-1.0-pro-byteplus'],
    ['seedance-2.0', 'seedance-2.0-byteplus'],
    ['gemini-omni-flash', 'gemini-omni-flash-vertex'],
    ['gemini-omni-flash-reference', 'gemini-omni-flash-reference-vertex'],
    ['veo-3.1', 'veo-3.1-vertex'], // 0075 hid the Vertex row; 0093 swaps the pair
  ] as const;

  test('points exactly ten dearer rows at the row that replaces each, and leaves the rows that have no like-for-like twin visible', async () => {
    const { rows } = await pool.query(`select id, twin_of from model_configs where twin_of is not null and id not in ('seedance-2.0-reference', 'seedance-2.5-reference', 'seedance-2.5-image') order by id`); // 0078 pairs those
    expect(rows.map((r) => [r.id, r.twin_of])).toEqual([...PAIRS].sort((a, b) => a[0].localeCompare(b[0])));
    const { rows: kept } = await pool.query(`select id, twin_of from model_configs where id in ('seedance-1.5-pro', 'nano-banana-pro-face-swap')`);
    expect(kept.every((r) => r.twin_of === null)).toBe(true);
  });

  test('pairs rows of the same kind and features, with the replacing row no dearer, the dearer row never the one the Admin sees', async () => {
    const price = `select kind, features, usd_per_second::float as usd, (select min(v::float) from jsonb_each_text(image_prices) e(k, v)) as image from model_configs where id = $1`;
    for (const [dear, cheap] of PAIRS) {
      const [d] = (await pool.query(price, [dear])).rows;
      const [c] = (await pool.query(price, [cheap])).rows;
      expect(c.kind, dear).toBe(d.kind);
      expect(c.features, dear).toEqual(expect.arrayContaining(d.features)); // 0078 adds Marketing Studio to the BytePlus Seedance rows
      expect(c.usd ?? c.image, dear).toBeLessThanOrEqual(d.usd ?? d.image);
    }
  });

  test('switches Veo 3.1 on at fal with its Vertex row as the enabled fallback, and leaves the other pairs as they were', async () => {
    const { rows } = await pool.query(`select id, enabled from model_configs where id in ('veo-3.1', 'veo-3.1-vertex', 'nano-banana', 'nano-banana-vertex', 'seedance-2.0') order by id`);
    expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana', false], ['nano-banana-vertex', false], ['seedance-2.0', false], ['veo-3.1', true], ['veo-3.1-vertex', true]]);
  });

  test('refuses a row that is its own twin or a twin that does not exist, and a twin cannot be deleted while another row points at it', async () => {
    await expect(pool.query(`update model_configs set twin_of = id where id = 'kling-2.6'`)).rejects.toThrow(/model_configs_twin_of_check/);
    await expect(pool.query(`update model_configs set twin_of = 'nope' where id = 'kling-2.6'`)).rejects.toThrow(/model_configs_twin_of_model_configs_id_fk/);
    await expect(pool.query(`delete from model_configs where id = 'veo-3.1-vertex'`)).rejects.toThrow(/model_configs_twin_of_model_configs_id_fk/);
  });
});

describe('migration 0093 Veo 3.1 on Vertex first', () => {
  test('offers the Vertex row and makes the fal row its twin, with both still enabled', async () => {
    const { rows } = await pool.query(`select id, twin_of, enabled from model_configs where id in ('veo-3.1', 'veo-3.1-vertex') order by id`);
    expect(rows).toEqual([
      { id: 'veo-3.1', twin_of: 'veo-3.1-vertex', enabled: true },
      { id: 'veo-3.1-vertex', twin_of: null, enabled: true },
    ]);
  });
});

describe('migration 0074 Gemini Omni 1.2 Flash on Vertex', () => {
  test('adds two disabled Vertex rows that copy their fal twins within what the adapter sends, at $0.0695 a second, with Google sources', async () => {
    const pick = `select kind, features, ratios, durations_sec, max_images, max_prompt_chars, pass_seed_passes, pass_seed_total from model_configs where id = $1`;
    for (const [id, twin, label, images] of [
      ['gemini-omni-flash-vertex', 'gemini-omni-flash', 'Gemini Omni Flash', 1],
      ['gemini-omni-flash-reference-vertex', 'gemini-omni-flash-reference', 'Gemini Omni Flash Reference', 9],
    ] as const) {
      expect((await pool.query(pick, [id])).rows[0], id).toEqual((await pool.query(pick, [twin])).rows[0]);
      const [row] = (await pool.query(`select provider, endpoint, label, enabled, ratios, durations_sec, max_images, output_resolution, usd_per_second::text as usd, sources from model_configs where id = $1`, [id])).rows;
      expect(row, id).toMatchObject({ provider: 'vertex', endpoint: VERTEX_OMNI_MODEL, label, enabled: false, ratios: ['9:16', '16:9'], durations_sec: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], max_images: images, output_resolution: '720p', usd: '0.0695' });
      expect(row.sources.usdPerSecond, id).toMatchObject({ url: 'https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing', readAt: '2026-11-06' });
      expect(row.sources.usdPerSecond.note, id).toMatch(/^estimate:/);
      for (const k of ['endpoint', 'ratios', 'durationsSec', 'outputResolution', 'usdPerSecond', 'nativeAudio']) expect(row.sources[k], `${id} ${k}`).toMatchObject({ url: expect.stringContaining('google'), readAt: '2026-11-06' });
      expect(row.sources.billedAmountField, id).toBeUndefined();
      expect(ALWAYS_AUDIO.has(row.endpoint), id).toBe(true);
    }
    expect((await pool.query(`select features from model_configs where id = 'gemini-omni-flash-reference-vertex'`)).rows[0].features).toContain('marketing');
    expect(videoInputs(VERTEX_OMNI_MODEL)).toEqual({ endFrame: true, endMaxSec: 10, endMaxImages: 1, textOnly: true, audioClips: null, videoRefs: null });
  });
});

describe('migration 0072 Replicate dropped', () => {
  test('leaves no Replicate model row and no Replicate credit column, and the provider checks refuse the value', async () => {
    expect((await pool.query(`select count(*)::int as n from model_configs where provider = 'replicate' or id = 'seedance-2.5'`)).rows[0].n).toBe(0);
    expect((await pool.query(`select column_name from information_schema.columns where table_name = 'settings' and column_name like 'replicate%'`)).rows).toEqual([]);
    await expect(
      pool.query(
        `insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled)
         values ('rep-new', 'replicate', 'x', 'x', '{9:16}', '{5}', 2, '720p', 0.4, '{}', false)`,
      ),
    ).rejects.toThrow(/model_configs_provider_check/);
    const user = await insertUser();
    await expect(
      pool.query(`insert into jobs (id, user_id, team_id, model, provider, prompt, aspect, duration_s, input_asset_ids, workspace_id) values ('rep-job', $1, 'team-unassigned', 'kling-o3-pro', 'replicate', 'p', '9:16', 5, '{}', 'ws_vet')`, [user]),
    ).rejects.toThrow(/jobs_provider_check/);
  });

  test('leaves the October bake-off ledger line untouched (append-only, model is plain text), so month totals do not change', async () => {
    const { rows } = await pool.query(`select usd::text as usd, provider, model from cost_entries where ref = 'bakeoff-2026-10-replicate'`);
    expect(rows).toEqual([{ usd: '9.2480', provider: 'replicate', model: 'seedance-2.5' }]);
  });
});

describe('migration 0071 choices by store', () => {
  test('lets a choice be an ending, carry a store (FK set null, store/kind index), a niche of 1 to 30 characters and a photo (FK set null), never store and company at once', async () => {
    const user = await insertUser();
    await pool.query(`insert into stores (id, name, code, workspace_id) values ('cs1', 'Shop CS', 'CS1', 'ws_vet')`);
    await pool.query(`insert into assets (id, owner_id, kind, s3_key, filename, mime, bytes, workspace_id) values ('ca1', $1, 'input', 'ca1', 'f.jpg', 'image/jpeg', 1, 'ws_vet')`, [user]);
    const choice = (id: string, extra: Record<string, unknown> = {}) => {
      const row = { id, user_id: user, kind: 'ending', name: 'n', phrase: 'p', workspace_id: 'ws_vet', ...extra };
      const cols = Object.keys(row);
      return pool.query(`insert into user_choices (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    await choice('c1', { store_id: 'cs1', niche: 'Áo dài', image_asset_id: 'ca1' });
    await expect(choice('c2', { kind: 'music' })).rejects.toThrow(/user_choices_kind_check/);
    await expect(choice('c3', { niche: '' })).rejects.toThrow(/user_choices_niche_check/);
    await expect(choice('c4', { niche: 'x'.repeat(31) })).rejects.toThrow(/user_choices_niche_check/);
    await expect(choice('c5', { store_id: 'cs1', is_company: true })).rejects.toThrow(/user_choices_scope_check/);
    await expect(choice('c6', { store_id: 'nope' })).rejects.toThrow(/user_choices_store_id_stores_id_fk/);
    await expect(choice('c7', { image_asset_id: 'nope' })).rejects.toThrow(/user_choices_image_asset_id_assets_id_fk/);
    await choice('c8', { kind: 'hook', niche: 'x'.repeat(30), is_company: true });
    const index = await pool.query(`select indexdef from pg_indexes where indexname = 'user_choices_store_id_kind_idx'`);
    expect(index.rows[0].indexdef).toContain('(store_id, kind)');
    await pool.query(`delete from assets where id = 'ca1'`);
    await pool.query(`delete from stores where id = 'cs1'`);
    expect((await pool.query(`select store_id, image_asset_id, niche from user_choices where id = 'c1'`)).rows).toEqual([{ store_id: null, image_asset_id: null, niche: 'Áo dài' }]);
  });
});

describe('migration 0078 one model per duplicate pair', () => {
  test('drops the provider suffix from every model name', async () => {
    const { rows } = await pool.query(`select id from model_configs where label ~ '\((BytePlus|Vertex)\)'`);
    expect(rows).toEqual([]);
    const names = (await pool.query(`select id, label from model_configs where id in ('seedance-2.5-byteplus', 'nano-banana-pro-vertex', 'veo-3.1-vertex') order by id`)).rows;
    expect(names).toEqual([
      { id: 'nano-banana-pro-vertex', label: 'Nano Banana Pro' },
      { id: 'seedance-2.5-byteplus', label: 'Seedance 2.5' },
      { id: 'veo-3.1-vertex', label: 'Veo 3.1' },
    ]);
  });

  test('offers BytePlus Seedance 2.0 and 2.5 in Marketing Studio, with the dearer fal rows as their twins for what BytePlus does not take', async () => {
    const pairs = [
      ['seedance-2.0-reference', 'seedance-2.0-byteplus'],
      ['seedance-2.5-image', 'seedance-2.5-byteplus'],
      ['seedance-2.5-reference', 'seedance-2.5-byteplus'],
    ];
    const { rows } = await pool.query(`select id, twin_of from model_configs where id = any($1::text[]) order by id`, [pairs.map((p) => p[0])]);
    expect(rows.map((r) => [r.id, r.twin_of])).toEqual(pairs);
    const pick = `select features, usd_per_second::float as usd, durations_sec, endpoint from model_configs where id = $1`;
    for (const [dear, cheap] of pairs) {
      const [d] = (await pool.query(pick, [dear])).rows;
      const [c] = (await pool.query(pick, [cheap])).rows;
      expect(c.features, dear).toEqual(expect.arrayContaining(d.features));
      expect(c.usd, dear).toBeLessThan(d.usd);
      // What only the fal row makes is what a request runs on it for (servingRow): a reference video or audio clips.
      expect(videoInputs(c.endpoint)).toMatchObject({ videoRefs: null, audioClips: null });
    }
    expect((await pool.query(pick, ['seedance-2.5-reference'])).rows[0].durations_sec.at(-1)).toBe(30);
    expect((await pool.query(pick, ['seedance-2.5-byteplus'])).rows[0].durations_sec).toEqual(Array.from({ length: 27 }, (_, i) => i + 4)); // the 30 s canary
    // Sound at the row's own price (the canary of 2026-11-08): a BytePlus job with sound stays on BytePlus.
    for (const id of ['seedance-2.0-byteplus', 'seedance-2.0-fast-byteplus', 'seedance-2.0-mini-byteplus', 'seedance-2.5-byteplus']) {
      const [r] = (await pool.query(`select endpoint, usd_per_second::float as usd from model_configs where id = $1`, [id])).rows;
      expect(AUDIO_USD_PER_SECOND[r.endpoint], id).toBe(r.usd);
    }
  });
});

describe('migration 0079 model name case', () => {
  test('writes every model name as its maker does', async () => {
    const { rows } = await pool.query(`select label from model_configs where label ~ '^(Minimax|WAN) ' or label ~ ' \\d+P$' or label in ('Kling o1', 'Google VEO 3.1')`);
    expect(rows).toEqual([]);
    const names = (await pool.query(`select id, label from model_configs where id in ('kling-o1', 'veo-3.1', 'wan-2.7', 'minimax-h3-max-1080p') order by id`)).rows;
    expect(names).toEqual([
      { id: 'kling-o1', label: 'Kling O1' },
      { id: 'minimax-h3-max-1080p', label: 'MiniMax H3 Max 1080p' },
      { id: 'veo-3.1', label: 'Veo 3.1' },
      { id: 'wan-2.7', label: 'Wan 2.7' },
    ]);
  });
});

describe('migration 0098 shared analyses', () => {
  test('sets a shared title and its time together or neither, with a partial index for the shared list', async () => {
    const analysis = (id: string, title: string | null, at: string | null) =>
      pool.query(`insert into analyses (id, user_id, team_id, source_key, shared_title, shared_at, workspace_id) values ($1, $2, 'team-unassigned', $1, $3, $4, 'ws_vet')`, [id, userId, title, at]);
    await analysis('sa1', null, null);
    await analysis('sa2', 'Áo thun', '2026-11-15T10:00:00Z');
    await expect(analysis('sa3', 'Áo thun', null)).rejects.toThrow(/analyses_shared_check/);
    await expect(analysis('sa4', null, '2026-11-15T10:00:00Z')).rejects.toThrow(/analyses_shared_check/);
    const index = await pool.query(`select indexdef from pg_indexes where indexname = 'analyses_shared_at_idx'`);
    expect(index.rows[0].indexdef).toContain('WHERE (shared_at IS NOT NULL)');
  });
});

describe('migration 0103 ratings', () => {
  test('keeps a score from 1 to 10 and a comment of at most 1000 characters, and leaves a user unsnoozed by default', async () => {
    const rate = (id: string, score: number, comment: string | null) =>
      pool.query(`insert into ratings (id, user_id, team_id, score, comment) values ($1, $2, null, $3, $4)`, [id, userId, score, comment]);
    await rate('r1', 1, null);
    await rate('r2', 10, 'x'.repeat(1000));
    await expect(rate('r3', 0, null)).rejects.toThrow(/ratings_score_check/);
    await expect(rate('r4', 11, null)).rejects.toThrow(/ratings_score_check/);
    await expect(rate('r5', 5, 'x'.repeat(1001))).rejects.toThrow(/ratings_comment_check/);
    expect((await pool.query('select rating_snoozed_until from users where id = $1', [userId])).rows[0].rating_snoozed_until).toBeNull();
  });
});

describe('migration 0105 multi-angle views', () => {
  test('adds the enabled Qwen multiple-angles row for multi_angle at its one-megapixel price, its soft cap, and lets a job of the feature be stored', async () => {
    const { rows } = await pool.query(`select id, provider, endpoint, kind, features, ratios, max_images, image_prices, enabled, sources from model_configs where 'multi_angle' = any(features)`);
    expect(rows.map((r) => [r.id, r.provider, r.endpoint, r.kind, r.features, r.ratios, r.max_images, r.image_prices, r.enabled])).toEqual([
      ['qwen-multiple-angles', 'fal', 'fal-ai/qwen-image-edit-2511-multiple-angles', 'image', ['multi_angle'], ['auto'], 1, { '1K': '0.035' }, true],
    ]);
    expect(rows[0].sources.ratios).toEqual({ url: 'https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=fal-ai/qwen-image-edit-2511-multiple-angles', readAt: '2026-11-18' });
    expect(rows[0].sources.imagePrices.readAt).toBe('2026-11-18');
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'multi_angle'`)).rows[0].usd).toBe(10);
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'multi_angle', params = '{"resolution": "1K", "view": "back"}' where id = $1`, [id]);
  });
});

describe('migration 0107 pet pack', () => {
  test('adds breed_swap to the Nano Banana 2.1 and Pro rows and their Vertex twins (none enabled or repriced), its soft cap, a breed swap job and a rug example', async () => {
    const { rows } = await pool.query(`select id, enabled, image_prices from model_configs where 'breed_swap' = any(features) order by id`);
    expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana-2.1', false], ['nano-banana-2.1-vertex', false], ['nano-banana-pro', false], ['nano-banana-pro-vertex', false]]);
    expect(rows.find((r) => r.id === 'nano-banana-pro').image_prices).toEqual({ '1K': '0.15', '2K': '0.15', '4K': '0.30' });
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'breed_swap'`)).rows[0].usd).toBe(10);
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'breed_swap', params = '{"resolution": "1K", "breed": "Pug"}' where id = $1`, [id]);
    await pool.query(`insert into examples (job_id, added_by, product_type) values ($1, $2, 'rug')`, [id, userId]);
  });
});

describe('migration 0109 pet apps', () => {
  test('adds the three pet apps to the Nano Banana 2.1 and Pro rows and their Vertex twins (none enabled or repriced), a 50 USD soft cap each, and their jobs', async () => {
    for (const feature of ['pet_portrait', 'mockup_pack', 'name_swap']) {
      const { rows } = await pool.query(`select id, enabled, image_prices from model_configs where $1 = any(features) order by id`, [feature]);
      expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana-2.1', false], ['nano-banana-2.1-vertex', false], ['nano-banana-pro', false], ['nano-banana-pro-vertex', false]]);
      expect(rows.find((r) => r.id === 'nano-banana-pro').image_prices).toEqual({ '1K': '0.15', '2K': '0.15', '4K': '0.30' });
      expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = $1`, [feature])).rows[0].usd).toBe(50);
      const id = await insertJob(userId);
      await pool.query(`update jobs set feature = $2, params = '{"resolution": "1K", "batch": "7d0e2f54-3c55-4a0e-9a59-2f3f0c8b1a11"}' where id = $1`, [id, feature]);
    }
  });
});

describe('migration 0110 workspace contract', () => {
  test('leaves no workspace_id column with a default, so an insert that names no workspace fails instead of landing in the company workspace', async () => {
    const { rows } = await pool.query(`select table_name, column_default from information_schema.columns where table_schema = 'public' and column_name = 'workspace_id' order by table_name`);
    expect(rows.length).toBeGreaterThanOrEqual(13); // the 12 root tables and workspace_members
    expect(rows.filter((r) => r.column_default !== null)).toEqual([]);
    await expect(pool.query(`insert into stores (id, name, code) values ('no-ws', 'No workspace', 'NO-WS')`)).rejects.toThrow(/null value in column "workspace_id"/);
  });
});

describe('migration 0111 billing teams', () => {
  test('teams are not billable with a 20 USD allowance by default, refuse a negative one, and a store loses its team when the team goes', async () => {
    await pool.query(`insert into teams (id, name) values ('bill-t', 'Sales')`);
    expect((await pool.query(`select billable, free_monthly_usd::text as free from teams where id = 'bill-t'`)).rows[0]).toEqual({ billable: false, free: '20.0000' });
    await expect(pool.query(`update teams set free_monthly_usd = -1 where id = 'bill-t'`)).rejects.toThrow(/teams_free_monthly_usd_check/);
    await pool.query(`insert into stores (id, name, code, workspace_id, team_id) values ('bill-s', 'Shop', 'BILL-S', 'ws_vet', 'bill-t')`);
    await pool.query(`delete from teams where id = 'bill-t'`);
    expect((await pool.query(`select team_id from stores where id = 'bill-s'`)).rows[0].team_id).toBeNull();
  });

  test('a month close takes one row per month in the ledger format', async () => {
    const close = (month: string) => pool.query(`insert into billing_month_closes (month, as_of, buckets, lines, totals) values ($1, 0, '[]', '[]', '{}')`, [month]);
    await close('2026-11');
    await expect(close('2026-11')).rejects.toThrow(/billing_month_closes_pkey/);
    await expect(close('2026-13')).rejects.toThrow(/billing_month_closes_month_check/);
  });
});

describe('migration 0112 pose generator', () => {
  test('adds the pose generator to the Nano Banana 2.1 and Pro rows and their Vertex twins (none enabled or repriced), a 50 USD soft cap, and its jobs', async () => {
    const { rows } = await pool.query(`select id, enabled, image_prices from model_configs where 'pose_generator' = any(features) order by id`);
    expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana-2.1', false], ['nano-banana-2.1-vertex', false], ['nano-banana-pro', false], ['nano-banana-pro-vertex', false]]);
    expect(rows.find((r) => r.id === 'nano-banana-2.1').image_prices).toEqual({ '1K': '0.04', '2K': '0.059' });
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'pose_generator'`)).rows[0].usd).toBe(50);
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'pose_generator', params = '{"resolution": "1K", "pose": "front", "batch": "7d0e2f54-3c55-4a0e-9a59-2f3f0c8b1a11"}' where id = $1`, [id]);
    await expect(pool.query(`update jobs set feature = 'pose_maker' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0117 recolor and listing apps', () => {
  test('adds product recolor and the listing set to the Nano Banana 2.1 and Pro rows and their Vertex twins (none enabled or repriced), a 50 USD soft cap each, and their jobs', async () => {
    for (const feature of ['product_recolor', 'listing_set']) {
      const { rows } = await pool.query(`select id, enabled, image_prices from model_configs where $1 = any(features) and id like 'nano-banana%' order by id`, [feature]);
      expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana-2.1', false], ['nano-banana-2.1-vertex', false], ['nano-banana-pro', false], ['nano-banana-pro-vertex', false]]);
      expect(rows.find((r) => r.id === 'nano-banana-pro').image_prices).toEqual({ '1K': '0.15', '2K': '0.15', '4K': '0.30' });
      expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = $1`, [feature])).rows[0].usd).toBe(50);
      const id = await insertJob(userId);
      await pool.query(`update jobs set feature = $2, params = '{"resolution": "1K", "batch": "7d0e2f54-3c55-4a0e-9a59-2f3f0c8b1a11"}' where id = $1`, [id, feature]);
    }
    // The features before it stay allowed, an unknown one is still refused.
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'pose_generator' where id = $1`, [id]);
    await expect(pool.query(`update jobs set feature = 'recolor' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0118 job face match', () => {
  test('adds a nullable jobs.face_match with no default: a job starts with none and takes a score or a no-face verdict', async () => {
    const { rows } = await pool.query(`select is_nullable, column_default, data_type from information_schema.columns where table_name = 'jobs' and column_name = 'face_match'`);
    expect(rows).toEqual([{ is_nullable: 'YES', column_default: null, data_type: 'jsonb' }]);
    const id = await insertJob(userId);
    expect((await pool.query(`select face_match from jobs where id = $1`, [id])).rows[0].face_match).toBeNull();
    for (const value of [{ score: 0.72 }, { noFace: 'result' }]) {
      await pool.query(`update jobs set face_match = $2 where id = $1`, [id, JSON.stringify(value)]);
      expect((await pool.query(`select face_match from jobs where id = $1`, [id])).rows[0].face_match).toEqual(value);
    }
  });
});

describe('migration 0119 team report exclusion', () => {
  test('adds teams.excluded_from_reports, false for every team unless the Admin ticks it', async () => {
    const { rows } = await pool.query(`select is_nullable, column_default, data_type from information_schema.columns where table_name = 'teams' and column_name = 'excluded_from_reports'`);
    expect(rows).toEqual([{ is_nullable: 'NO', column_default: 'false', data_type: 'boolean' }]);
    await pool.query(`insert into teams (id, name) values ('team-0119', 'Kỹ thuật')`);
    expect((await pool.query(`select excluded_from_reports from teams where id = 'team-0119'`)).rows[0].excluded_from_reports).toBe(false);
    await pool.query(`update teams set excluded_from_reports = true where id = 'team-0119'`);
    expect((await pool.query(`select excluded_from_reports from teams where id = 'team-0119'`)).rows[0].excluded_from_reports).toBe(true);
    await expect(pool.query(`update teams set excluded_from_reports = null where id = 'team-0119'`)).rejects.toThrow(/null value/);
  });
});

describe('migration 0120 cheaper fal models', () => {
  const ids = ['minimax-h3-max-turbo', 'minimax-h3-max-turbo-1080p', 'minimax-h3-max-turbo-480p', 'seedream-5.5', 'veo-3.1-fast', 'veo-3.1-lite'];

  test('adds six rows, disabled and no twin of anything, each with a request builder, a label and the facts of its fal page', async () => {
    const { rows } = await pool.query(`select id, provider, endpoint, label, kind, features, ratios, durations_sec, max_images, max_prompt_chars, output_resolution, usd_per_second::text as usd, image_prices, enabled, twin_of, sources from model_configs where id = any($1) order by id`, [ids]);
    expect(rows.map((r) => [r.id, r.endpoint, r.label, r.output_resolution, r.usd, r.image_prices, r.max_prompt_chars])).toEqual([
      ['minimax-h3-max-turbo', 'minimax/h3-max-turbo/image-to-video', 'MiniMax H3 Max Turbo', '768p', '0.0400', null, 50000],
      ['minimax-h3-max-turbo-1080p', 'minimax/h3-max-turbo/image-to-video', 'MiniMax H3 Max Turbo 1080p', '1080p', '0.0800', null, 50000],
      ['minimax-h3-max-turbo-480p', 'minimax/h3-max-turbo/image-to-video', 'MiniMax H3 Max Turbo 480p', '480p', '0.0250', null, 50000],
      ['seedream-5.5', 'bytedance/seedream/v5.5/edit', 'Seedream 5.5', null, null, { '1K': '0.042', '2K': '0.0645' }, 2000],
      ['veo-3.1-fast', 'fal-ai/veo3.1/fast/image-to-video', 'Veo 3.1 Fast', '720p', '0.1000', null, 20000],
      ['veo-3.1-lite', 'fal-ai/veo3.1/lite/image-to-video', 'Veo 3.1 Lite', '720p', '0.0300', null, 20000],
    ]);
    for (const r of rows) {
      expect([r.provider, r.enabled, r.twin_of], r.id).toEqual(['fal', false, null]);
      if (r.kind === 'video') {
        expect(VIDEO_BODIES[r.endpoint], r.id).toBeDefined();
        expect(r.durations_sec, r.id).toEqual(r.id.startsWith('veo') ? [4, 6, 8] : [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
        expect(r.ratios, r.id).toEqual(r.id.startsWith('veo') ? ['9:16', '16:9'] : ['9:16', '1:1']);
        expect(Object.keys(r.sources).sort(), r.id).toEqual(['durationsSec', 'maxImages', 'maxPromptChars', 'outputResolution', 'ratios', 'usdPerSecond']);
      } else {
        expect(Object.hasOwn(FAL_TEXT_ENDPOINTS, r.endpoint)).toBe(true);
        expect([r.features, r.max_images, r.durations_sec]).toEqual([['image'], 10, []]);
        expect(Object.keys(r.sources).sort()).toEqual(['imagePrices', 'maxImages', 'ratios']);
      }
    }
  });

  test('an Admin can switch each row on, and the prices the app reserves are the page rates: the audio price beside Lite and Fast, the input-image fee beside Seedream', async () => {
    await pool.query(`update model_configs set enabled = true where id = any($1)`, [ids]);
    await pool.query(`update model_configs set enabled = false where id = any($1)`, [ids]);
    expect([AUDIO_USD_PER_SECOND['fal-ai/veo3.1/lite/image-to-video'], AUDIO_USD_PER_SECOND['fal-ai/veo3.1/fast/image-to-video']]).toEqual([0.05, 0.15]);
    expect(AUDIO_USD_PER_SECOND).not.toHaveProperty('minimax/h3-max-turbo/image-to-video');
    expect(EXTRA_INPUT_IMAGE_USD['bytedance/seedream/v5.5/edit']).toBe(0.012);
  });
});

describe('migration 0121 products', () => {
  let owner = '';
  let other = '';
  const make = (id: string, name: string, assets: string[], user = owner, workspace = 'ws_vet') =>
    pool.query(`insert into products (id, user_id, workspace_id, name, asset_ids) values ($1, $2, $3, $4, $5::text[])`, [id, user, workspace, name, assets]);

  beforeAll(async () => {
    owner = await insertUser();
    other = await insertUser();
    await pool.query(`insert into workspaces (id, name) values ('ws_0121', 'Partner 0121')`);
  });

  test('keeps one to four photos: none and five are refused', async () => {
    await expect(make('p-0', 'None', [])).rejects.toThrow(/products_photos_check/);
    await expect(make('p-5', 'Five', ['a', 'b', 'c', 'd', 'e'])).rejects.toThrow(/products_photos_check/);
    for (const n of [1, 2, 3, 4]) await make(`p-n${n}`, `Photos ${n}`, ['a', 'b', 'c', 'd'].slice(0, n));
    await expect(pool.query(`insert into products (id, user_id, workspace_id, name, asset_ids) values ('p-null', $1, 'ws_vet', 'Null', null)`, [owner])).rejects.toThrow(/null value/);
  });

  test('keeps the name to 1 to 60 characters, counted as characters: an empty and a 61-character name are refused', async () => {
    await expect(make('p-empty', '', ['a'])).rejects.toThrow(/products_name_check/);
    await expect(make('p-61', 'x'.repeat(61), ['a'])).rejects.toThrow(/products_name_check/);
    await make('p-60', 'x'.repeat(60), ['a']);
    await make('p-emoji', '😀'.repeat(60), ['a']); // 60 characters, 240 bytes
  });

  test('a second name that differs only in case is refused for the same member and workspace, and accepted for another member or in another workspace', async () => {
    await make('p-u1', 'Áo Thun', ['a']);
    await expect(make('p-u2', 'áo thun', ['a'])).rejects.toThrow(/products_user_name_key/);
    await expect(make('p-u3', 'ÁO THUN', ['a'])).rejects.toThrow(/products_user_name_key/);
    await make('p-u4', 'Áo Thun', ['a'], other);
    await make('p-u5', 'Áo Thun', ['a'], owner, 'ws_0121');
  });

  test('a deleted user takes their products, a deleted store only clears the products’ store, and a workspace with products cannot be deleted', async () => {
    const user = await insertUser();
    await pool.query(`insert into stores (id, name, code, workspace_id) values ('st-0121', 'Shop 0121', 'S0121', 'ws_vet')`);
    await pool.query(`insert into products (id, user_id, workspace_id, name, store_id, asset_ids) values ('p-s', $1, 'ws_vet', 'With store', 'st-0121', '{a}')`, [user]);
    await pool.query(`delete from stores where id = 'st-0121'`);
    expect((await pool.query(`select store_id from products where id = 'p-s'`)).rows[0].store_id).toBeNull();
    await expect(pool.query(`delete from workspaces where id = 'ws_0121'`)).rejects.toThrow(/products_workspace_id_workspaces_id_fk/);
    await pool.query(`delete from users where id = $1`, [user]);
    expect((await pool.query(`select 1 from products where id = 'p-s'`)).rowCount).toBe(0);
  });
});

describe('migration 0122 library boards', () => {
  let owner = '';
  let other = '';
  const make = (id: string, name: string, user = owner, workspace = 'ws_vet') =>
    pool.query(`insert into library_boards (id, user_id, workspace_id, name) values ($1, $2, $3, $4)`, [id, user, workspace, name]);

  beforeAll(async () => {
    owner = await insertUser();
    other = await insertUser();
    await pool.query(`insert into workspaces (id, name) values ('ws_0122', 'Partner 0122')`);
  });

  test('keeps the name to 1 to 60 characters: an empty and a 61-character name are refused', async () => {
    await expect(make('b-empty', '')).rejects.toThrow(/library_boards_name_check/);
    await expect(make('b-61', 'x'.repeat(61))).rejects.toThrow(/library_boards_name_check/);
    await make('b-60', 'x'.repeat(60));
  });

  test('a second name that differs only in case is refused for the same member and workspace, and accepted for another member or in another workspace', async () => {
    await make('b-u1', 'TẾT 2027');
    await expect(make('b-u2', 'tết 2027')).rejects.toThrow(/library_boards_user_name_key/);
    await make('b-u3', 'TẾT 2027', other);
    await make('b-u4', 'TẾT 2027', owner, 'ws_0122');
  });

  test('a deleted board takes its items and leaves the jobs, and a deleted job takes its item', async () => {
    const user = await insertUser();
    const [j1, j2] = [await insertJob(user), await insertJob(user)];
    await make('b-c1', 'Cascade', user);
    await pool.query(`insert into library_board_items (board_id, job_id) values ('b-c1', $1), ('b-c1', $2)`, [j1, j2]);
    await pool.query(`delete from jobs where id = $1`, [j1]);
    expect((await pool.query(`select job_id from library_board_items where board_id = 'b-c1'`)).rows).toEqual([{ job_id: j2 }]);
    await pool.query(`delete from library_boards where id = 'b-c1'`);
    expect((await pool.query(`select 1 from library_board_items where board_id = 'b-c1'`)).rowCount).toBe(0);
    expect((await pool.query(`select 1 from jobs where id = $1`, [j2])).rowCount).toBe(1);
  });
});

describe('migration 0123 hook effects', () => {
  test('lists hook_effect on exactly the two 480p MiniMax H3 rows (none enabled or repriced), a 50 USD soft cap, and accepts the feature on a job beside every other one', async () => {
    const { rows } = await pool.query(`select id, enabled, usd_per_second::text as usd, features from model_configs where 'hook_effect' = any(features) order by id`);
    expect(rows).toEqual([
      { id: 'minimax-h3-max-reference-480p', enabled: false, usd: '0.0500', features: expect.arrayContaining(['video', 'hook_effect']) },
      { id: 'minimax-h3-max-turbo-480p', enabled: false, usd: '0.0250', features: ['video', 'hook_effect'] },
    ]);
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'hook_effect'`)).rows[0].usd).toBe(50);
    const id = await insertJob(userId);
    for (const feature of FEATURES) await pool.query(`update jobs set feature = $2 where id = $1`, [id, feature]);
    await expect(pool.query(`update jobs set feature = 'hook' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0124 custom apps', () => {
  let owner = '';
  let job = '';
  const make = (id: string, over: Record<string, unknown> = {}) => {
    const r = { workspace: 'ws_vet', job, feature: 'video', name: 'App', description: '', category: 'video', model: 'kling-o3-pro', prompt: 'p', aspect: '9:16', ...over };
    return pool.query(
      `insert into custom_apps (id, workspace_id, source_job_id, feature, name, description, category, model, prompt, aspect, duration_s, inputs)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 5, '[]')`,
      [id, r.workspace, r.job, r.feature, r.name, r.description, r.category, r.model, r.prompt, r.aspect],
    );
  };

  beforeAll(async () => {
    owner = await insertUser();
    job = await insertJob(owner);
    await pool.query(`insert into workspaces (id, name) values ('ws_0124', 'Partner 0124')`);
  });

  test('has no default workspace and keeps a draft and its defaults: no published_at, an empty description, empty params', async () => {
    await expect(pool.query(`insert into custom_apps (id, source_job_id, feature, name, category, model, prompt, aspect, duration_s, inputs) values ('ca-nows', $1, 'video', 'A', 'video', 'kling-o3-pro', 'p', '9:16', 5, '[]')`, [job])).rejects.toThrow(/workspace_id/);
    await make('ca-draft');
    expect((await pool.query(`select published_at, description, params from custom_apps where id = 'ca-draft'`)).rows[0]).toEqual({ published_at: null, description: '', params: {} });
  });

  test('refuses another feature, category or ratio', async () => {
    await expect(make('ca-f', { feature: 'try_on' })).rejects.toThrow(/custom_apps_feature_check/);
    await expect(make('ca-c', { category: 'misc' })).rejects.toThrow(/custom_apps_category_check/);
    await expect(make('ca-a', { aspect: '7:3' })).rejects.toThrow(/custom_apps_aspect_check/);
  });

  test('keeps the name to 1 to 60 characters, the description to 200 and the prompt to 1 to 5000', async () => {
    await expect(make('ca-n0', { name: '' })).rejects.toThrow(/custom_apps_name_check/);
    await expect(make('ca-n61', { name: 'x'.repeat(61) })).rejects.toThrow(/custom_apps_name_check/);
    await make('ca-n60', { name: 'x'.repeat(60) });
    await expect(make('ca-d201', { description: 'x'.repeat(201) })).rejects.toThrow(/custom_apps_description_check/);
    await make('ca-d200', { description: 'x'.repeat(200) });
    await expect(make('ca-p0', { prompt: '' })).rejects.toThrow(/custom_apps_prompt_check/);
    await expect(make('ca-p5001', { prompt: 'x'.repeat(5001) })).rejects.toThrow(/custom_apps_prompt_check/);
    await make('ca-p5000', { prompt: 'x'.repeat(5000) });
  });

  test('restricts the workspace, the source job and the model, and clears created_by with its user', async () => {
    await make('ca-ws', { workspace: 'ws_0124' });
    await expect(pool.query(`delete from workspaces where id = 'ws_0124'`)).rejects.toThrow(/custom_apps_workspace_id_workspaces_id_fk/);
    await expect(pool.query(`delete from jobs where id = $1`, [job])).rejects.toThrow(/custom_apps_source_job_id_jobs_id_fk/);
    await pool.query(`insert into model_configs (id, provider, endpoint, label, ratios, durations_sec, max_images, output_resolution, usd_per_second, sources, enabled) values ('ca-model', 'fal', 'x', 'CA', '{9:16}', '{5}', 2, '720p', 0.2, '{}', true)`);
    await make('ca-model-app', { model: 'ca-model' });
    await expect(pool.query(`delete from model_configs where id = 'ca-model'`)).rejects.toThrow(/custom_apps_model_model_configs_id_fk/);
    await expect(make('ca-nojob', { job: 'no-such-job' })).rejects.toThrow(/custom_apps_source_job_id_jobs_id_fk/);
    const user = await insertUser();
    await pool.query(`update custom_apps set created_by = $1 where id = 'ca-draft'`, [user]);
    await pool.query(`delete from users where id = $1`, [user]);
    expect((await pool.query(`select created_by from custom_apps where id = 'ca-draft'`)).rows[0].created_by).toBeNull();
  });
});

describe('migration 0125 video edit', () => {
  test('adds the Kling O3 Standard Edit row disabled (ratio auto, 3 to 15 s, the one clip, $0.14 a second, its sources), a 30 USD soft cap, and accepts the feature on a job', async () => {
    const { rows } = await pool.query(
      `select id, provider, endpoint, kind, features, ratios, durations_sec, max_images, max_prompt_chars, output_resolution, usd_per_second::text as usd, enabled, twin_of, sources from model_configs where 'video_edit' = any(features)`,
    );
    expect(rows).toHaveLength(1);
    const [r] = rows;
    expect(r).toMatchObject({ id: 'kling-o3-edit-standard', provider: 'fal', endpoint: 'fal-ai/kling-video/o3/standard/video-to-video/edit', kind: 'video', features: ['video_edit'], ratios: ['auto'], max_images: 1, max_prompt_chars: 2500, output_resolution: '720p', usd: '0.1260', enabled: false, twin_of: null });
    expect(r.durations_sec).toEqual(Array.from({ length: 13 }, (_, i) => i + 3));
    expect(Object.keys(r.sources).sort()).toEqual(['durationsSec', 'maxImages', 'maxPromptChars', 'outputResolution', 'ratios', 'usdPerSecond']);
    expect(VIDEO_BODIES[r.endpoint]).toMatchObject({ upload: true });
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'video_edit'`)).rows[0].usd).toBe(30);
    await pool.query(`update model_configs set enabled = true where id = 'kling-o3-edit-standard'`); // complete enough for the enable check
    await pool.query(`update model_configs set enabled = false where id = 'kling-o3-edit-standard'`);
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'video_edit' where id = $1`, [id]);
    await expect(pool.query(`update jobs set feature = 'edit' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0126 print fix', () => {
  test('adds the print fix to the Nano Banana 2.1 and Pro rows and their Vertex twins (none enabled or repriced), a 50 USD soft cap, and accepts the feature on a job', async () => {
    const { rows } = await pool.query(`select id, enabled, image_prices from model_configs where 'print_fix' = any(features) order by id`);
    expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana-2.1', false], ['nano-banana-2.1-vertex', false], ['nano-banana-pro', false], ['nano-banana-pro-vertex', false]]);
    expect(rows.find((r) => r.id === 'nano-banana-2.1').image_prices).toEqual({ '1K': '0.04', '2K': '0.059' });
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'print_fix'`)).rows[0].usd).toBe(50);
    expect(FEATURES).toContain('print_fix');
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'print_fix' where id = $1`, [id]);
    await pool.query(`update jobs set feature = 'video_edit' where id = $1`, [id]); // the features before it stay allowed
    await expect(pool.query(`update jobs set feature = 'print' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0130 seamless pattern', () => {
  test('adds the seamless pattern to the Vertex Nano Banana 2.1 and Pro rows only (none enabled or repriced), a 50 USD soft cap, and accepts the feature on a job', async () => {
    const { rows } = await pool.query(`select id, enabled, image_prices from model_configs where 'seamless_pattern' = any(features) order by id`);
    expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana-2.1-vertex', false], ['nano-banana-pro-vertex', false]]);
    expect(rows.find((r) => r.id === 'nano-banana-2.1-vertex').image_prices).toEqual({ '1K': '0.034', '2K': '0.05' });
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'seamless_pattern'`)).rows[0].usd).toBe(50);
    expect(FEATURES).toContain('seamless_pattern');
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'seamless_pattern' where id = $1`, [id]);
    await pool.query(`update jobs set feature = 'print_fix' where id = $1`, [id]); // the features before it stay allowed
    await expect(pool.query(`update jobs set feature = 'seamless' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0132 job qc', () => {
  test('adds a nullable jobs.qc with no default: a job starts unchecked and takes a pending, then a final verdict', async () => {
    const { rows } = await pool.query(`select is_nullable, column_default, data_type from information_schema.columns where table_name = 'jobs' and column_name = 'qc'`);
    expect(rows).toEqual([{ is_nullable: 'YES', column_default: null, data_type: 'jsonb' }]);
    const id = await insertJob(userId);
    expect((await pool.query(`select qc from jobs where id = $1`, [id])).rows[0].qc).toBeNull();
    const value = { status: 'flagged', pendingAt: '2026-11-30T08:00:00.000Z', reasons: ['print_changed'] };
    await pool.query(`update jobs set qc = $2 where id = $1`, [id, JSON.stringify(value)]);
    expect((await pool.query(`select qc from jobs where id = $1`, [id])).rows[0].qc).toEqual(value);
  });
});

describe('migration 0133 storyboards', () => {
  const board = (id: string, scenes: unknown[], o: { workspace?: string; aspect?: string; status?: string } = {}) =>
    pool.query(
      `insert into storyboards (id, image_batch, user_id, team_id, workspace_id, idea, aspect, model_id, duration_s, scenes, status) values ($1, $1 || '-img', $2, 'team-unassigned', $3, 'An idea', $4, 'veo-3.1-lite', 6, $5, $6)`,
      [id, userId, o.workspace ?? 'ws_vet', o.aspect ?? '9:16', JSON.stringify(scenes), o.status ?? 'writing'],
    );
  const scene = (key: string) => ({ key, vi: 'Cảnh', image: 'An image', motion: 'A motion', redos: 0 });

  test('a board starts writing with no scenes, rev 0 and no join attempt, in a workspace that must exist', async () => {
    await pool.query(`insert into storyboards (id, image_batch, user_id, team_id, workspace_id, idea, aspect, model_id, duration_s) values ('sb-new', 'sb-new-img', $1, 'team-unassigned', 'ws_vet', 'An idea', '16:9', 'veo-3.1-lite', 6)`, [userId]);
    expect((await pool.query(`select status, scenes, rev, attempts, output_clip_ids, status_at is not null as timed from storyboards where id = 'sb-new'`)).rows[0]).toEqual({ status: 'writing', scenes: [], rev: 0, attempts: 0, output_clip_ids: null, timed: true });
    await expect(board('sb-ws', [], { workspace: 'nope' })).rejects.toThrow(/storyboards_workspace_id_workspaces_id_fk/);
  });

  test('holds at most 5 scenes in an array, one of three aspects and a known status', async () => {
    await board('sb-5', ['a', 'b', 'c', 'd', 'e'].map(scene));
    await expect(board('sb-6', ['a', 'b', 'c', 'd', 'e', 'f'].map(scene))).rejects.toThrow(/storyboards_scenes_check/);
    await expect(pool.query(`update storyboards set scenes = '{"key":"a"}' where id = 'sb-5'`)).rejects.toThrow(/storyboards_scenes_check/);
    await expect(board('sb-21', [], { aspect: '21:9' })).rejects.toThrow(/storyboards_aspect_check/);
    await expect(board('sb-st', [], { status: 'partial' })).rejects.toThrow(/storyboards_status_check/);
    await expect(pool.query(`update storyboards set idea = $1 where id = 'sb-5'`, ['x'.repeat(501)])).rejects.toThrow(/storyboards_idea_check/);
  });
});

describe('migration 0134 listing keep exactly', () => {
  test('adds the listing set to Bria Background Replace, neither enabled nor repriced, keeping its background changer', async () => {
    const r = (await pool.query(`select features, enabled, image_prices from model_configs where id = 'bria-background-replace'`)).rows[0];
    expect([r.features, r.enabled, r.image_prices]).toEqual([['background_changer', 'listing_set'], false, { '1K': '0.04' }]);
  });
});

describe('migration 0137 area fix', () => {
  test('adds Bria GenFill as the one enabled row of the paint-to-fix app (photo, then mask, a flat 0.04 under 1K), a 50 USD soft cap, and accepts the feature on a job', async () => {
    const { rows } = await pool.query(`select id, provider, endpoint, features, ratios, max_images, image_prices, enabled, sources->'imagePrices' as price_source from model_configs where 'area_fix' = any(features) order by id`);
    expect(rows).toEqual([
      { id: 'bria-genfill', provider: 'fal', endpoint: 'fal-ai/bria/genfill', features: ['area_fix'], ratios: ['auto'], max_images: 3, image_prices: { '1K': '0.04' }, enabled: true, price_source: { url: 'https://fal.ai/models/fal-ai/bria/genfill', readAt: '2026-12-01' } },
    ]); // max_images 3 since 0139 (the optional reference); the price stands
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'area_fix'`)).rows[0].usd).toBe(50);
    expect(FEATURES).toContain('area_fix');
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'area_fix' where id = $1`, [id]);
    await pool.query(`update jobs set feature = 'seamless_pattern' where id = $1`, [id]); // the features before it stay allowed
    await expect(pool.query(`update jobs set feature = 'area' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0140 angle grid', () => {
  test('adds the angle grid to the Nano Banana 2.1 and Pro rows and their Vertex twins (none enabled or repriced, all with the 1:1 and 3:2 ratios), a 50 USD soft cap, and accepts the feature on a job', async () => {
    const { rows } = await pool.query(`select id, enabled, ratios, image_prices from model_configs where 'angle_grid' = any(features) order by id`);
    expect(rows.map((r) => [r.id, r.enabled])).toEqual([['nano-banana-2.1', false], ['nano-banana-2.1-vertex', false], ['nano-banana-pro', false], ['nano-banana-pro-vertex', false]]);
    for (const r of rows) expect(r.ratios).toEqual(expect.arrayContaining(['1:1', '3:2']));
    expect(rows.find((r) => r.id === 'nano-banana-pro').image_prices).toEqual({ '1K': '0.15', '2K': '0.15', '4K': '0.30' });
    expect((await pool.query(`select monthly_usd::int as usd from feature_caps where feature = 'angle_grid'`)).rows[0].usd).toBe(50);
    expect(FEATURES).toContain('angle_grid');
    const id = await insertJob(userId);
    await pool.query(`update jobs set feature = 'angle_grid' where id = $1`, [id]);
    await pool.query(`update jobs set feature = 'area_fix' where id = $1`, [id]); // the features before it stay allowed
    await expect(pool.query(`update jobs set feature = 'angle' where id = $1`, [id])).rejects.toThrow(/jobs_feature_check/);
  });
});

describe('migration 0146 retired models', () => {
  test('switches off the rows whose model is gone, even when an Admin had them on, and moves Topaz to its successor with its switch and price kept', async () => {
    const ids = ['product-recontext-vertex', 'seedance-1.0-pro', 'seedance-1.0-pro-byteplus', 'seedance-1.5-pro', 'topaz-upscale'];
    await pool.query(`update model_configs set enabled = true where id = any($1)`, [ids]);
    try {
      await pool.query(`update model_configs set endpoint = 'fal-ai/topaz/upscale/image' where id = 'topaz-upscale'`);
      for (const step of readFileSync(new URL('../migrations/0146_retired_models.sql', import.meta.url), 'utf8').split('--> statement-breakpoint')) await pool.query(step);
      const { rows } = await pool.query(`select id, enabled, endpoint, image_prices from model_configs where id = any($1) order by id`, [ids]);
      expect(rows.map((r) => [r.id, r.enabled])).toEqual([
        ['product-recontext-vertex', false],
        ['seedance-1.0-pro', false],
        ['seedance-1.0-pro-byteplus', true],
        ['seedance-1.5-pro', false],
        ['topaz-upscale', true],
      ]);
      expect(rows.at(-1)).toMatchObject({ endpoint: 'topaz/upscale/image/precision', image_prices: { '2K': '0.08', '4K': '0.08' } });
    } finally {
      await pool.query(`update model_configs set enabled = false where id = any($1)`, [ids]);
    }
  });
});

describe('migration 0147 Nano Banana 3 and PixVerse V7', () => {
  test('adds them disabled: Nano Banana 3 with the prices, ratios and levels of 2.1 on each provider, for Image Generation only; PixVerse V7 with sound at its own price', async () => {
    const image = async (id: string) =>
      (await pool.query('select label, kind, ratios, thinking_levels, max_images, max_prompt_chars, image_prices, thinking_prices, enabled from model_configs where id = $1', [id])).rows[0];
    expect(await image('nano-banana-3')).toEqual({ ...(await image('nano-banana-2.1')), label: 'Nano Banana 3' });
    expect(await image('nano-banana-3-vertex')).toEqual({ ...(await image('nano-banana-2.1-vertex')), label: 'Nano Banana 3' });
    const { rows } = await pool.query(`select id, provider, endpoint, features, twin_of, enabled from model_configs where id like 'nano-banana-3%' or id = 'pixverse-v7' order by id`);
    expect(rows).toEqual([
      { id: 'nano-banana-3', provider: 'fal', endpoint: 'google/nano-banana-3/edit', features: ['image'], twin_of: null, enabled: false },
      { id: 'nano-banana-3-vertex', provider: 'vertex', endpoint: 'gemini-nano-banana-3', features: ['image'], twin_of: null, enabled: false },
      { id: 'pixverse-v7', provider: 'fal', endpoint: 'pixverse/v7/image-to-video', features: ['video'], twin_of: null, enabled: false },
    ]);
    const { usd } = (await pool.query(`select usd_per_second::float as usd from model_configs where id = 'pixverse-v7'`)).rows[0];
    expect(AUDIO_USD_PER_SECOND['pixverse/v7/image-to-video']).toBe(usd);
    await pool.query(`update model_configs set enabled = true where id = any($1)`, [rows.map((r) => r.id)]); // complete enough for the enable check
    await pool.query(`update model_configs set enabled = false where id = any($1)`, [rows.map((r) => r.id)]);
  });
});
