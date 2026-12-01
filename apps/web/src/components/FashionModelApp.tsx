'use client';
// The AI model generator: the member picks traits, the page builds the one fixed English prompt (lib/fashion-model.ts) and sends N text-to-image jobs; a result worth keeping
// is saved as a model (POST /api/fashion-models) that the person pickers of Try On, Image Generation and Create Videos offer. Laid out like the other app pages
// (the form card beside History and About), with a fourth tab for the saved models.
import { useId, useState } from 'react';
import { api, errorText, sendJson } from '@/lib/api';
import type { AppConfig } from '@/lib/apps';
import { DEFAULT_FASHION_TRAITS, FASHION_OPTIONS, type FashionTraits, fashionModelName, fashionModelPrompt, freeName, MAX_EXTRA, mentionsMinor, MINOR_REASON, nicheSetBy, parseFashionTraits, traitsForImage, VARIED_ETHNICITY, withNiche } from '@/lib/fashion-model';
import { MAX_NAME } from '@/lib/fashion-models';
import { useFashionModels } from '@/lib/use-fashion-models';
import { waitLabel } from '@/lib/explore';
import { promptTooLong } from '@/lib/prompt-limit';
import { confirmRun, usd } from '@/lib/run-guard';
import { NARROW, useMediaQuery } from '@/lib/use-media-query';
import { FreeLeft } from './AllowanceBar';
import { AppAbout, AppHeader, AppHistoryArt, TAB_LABEL, type Tab } from './AppPage';
import s from './FashionModelApp.module.css';
import { FashionModelList } from './FashionModelList';
import { copyError, FormNotice, nearestOption, useImageChoice, useImageModels, useReuse, WorkTabs } from './image-tools';
import { FormContext, useJobs } from './jobs';
import { Modal } from './Modal';
import { ModelPicker } from './ModelPicker';
import { PromptComposer } from './PromptComposer';
import { Select } from './Select';
import { Tray } from './Shell';

type FashionTab = Tab | 'models';
const LABEL: Record<FashionTab, string> = { ...TAB_LABEL, models: 'Đã lưu' };
const MAX_IMAGES = 4;

type Key = Exclude<keyof FashionTraits, 'extra'>;
const FIELDS: { key: Key; label: string }[] = [
  { key: 'gender', label: 'Giới tính' },
  { key: 'age', label: 'Độ tuổi' },
  { key: 'skinTone', label: 'Màu da' },
  { key: 'body', label: 'Dáng người' },
  { key: 'hair', label: 'Tóc' },
  { key: 'framing', label: 'Khung hình' },
  { key: 'background', label: 'Màu nền' },
  { key: 'expression', label: 'Biểu cảm' },
];

/** The names of the traits a niche can set, in its note: the chips' labels, and the origin select's. */
const FIELD_LABEL: Record<string, string> = { ...Object.fromEntries(FIELDS.map((f) => [f.key, f.label])), ethnicity: 'Nguồn gốc' };

/** One trait as a row of radio chips. An option with a swatch (the skin tones) shows its colour and number, its full name under the row once chosen. */
function Choice({ label, options, value, onChange }: { label: string; options: { id: string; label: string; swatch?: string }[]; value: string; onChange: (id: string) => void }) {
  const name = useId();
  const labelId = useId();
  const chosen = options.find((o) => o.id === value);
  return (
    <div className="field">
      <span id={labelId} className="field-label">
        {label}
      </span>
      <div className={`segmented theme-choice ${s.wrap}`} role="radiogroup" aria-labelledby={labelId}>
        {options.map((o) => (
          <label key={o.id} title={o.swatch ? o.label : undefined}>
            <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => onChange(o.id)} />
            {o.swatch ? (
              <>
                <span className={s.swatch} style={{ background: o.swatch }} aria-hidden="true" />
                <span aria-hidden="true">{o.label.split(' · ')[0]!.replace('Tông ', '')}</span>
                <span className="sr-only">{o.label}</span>
              </>
            ) : (
              o.label
            )}
          </label>
        ))}
      </div>
      {chosen?.swatch && <p className="help">{chosen.label}</p>}
      {/* The swatches are the Monk Skin Tone Scale's published colours, under CC BY 4.0, which asks for this credit where they are shown. */}
      {options.some((o) => o.swatch) && (
        <p className="help">
          Màu mẫu theo thang{' '}
          <a href="https://skintone.google/" target="_blank" rel="noreferrer">
            Monk Skin Tone Scale
          </a>{' '}
          (Ellis Monk, Google), giấy phép CC BY 4.0.
        </p>
      )}
    </div>
  );
}

/** A job's own traits (JSON); null when they cannot be read. */
function traitsOf(json: string | null | undefined): FashionTraits | null {
  try {
    return parseFashionTraits(JSON.parse(json ?? 'null'));
  } catch {
    return null;
  }
}

/** The name a save starts with: from the job's own traits, else a plain default. */
function savedName(json: string | null): string {
  const traits = traitsOf(json);
  return traits ? fashionModelName(traits) : 'Người mẫu AI';
}

export function FashionModelApp({ app, isAdmin, reuse }: { app: AppConfig; isAdmin: boolean; reuse?: string }) {
  const { refresh } = useJobs();
  const narrow = useMediaQuery(NARROW);
  const [traits, setTraits] = useState<FashionTraits>(DEFAULT_FASHION_TRAITS);
  const [count, setCount] = useState(1); // one image a click, as nothing else on the page asks before Run spends
  const [tab, setTab] = useState<FashionTab | null>(null); // null: the default for the width (the form below 1024 px, else About)
  const [running, setRunning] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  /** The save dialog: the result's asset, and the name and sharing it starts with. */
  const [saving, setSaving] = useState<{ assetId: string; name: string; shared: boolean } | null>(null);
  const [saveError, setSaveError] = useState('');
  const [version, setVersion] = useState(0); // bumped when the saved models change, so the list and the pickers read them again
  // shortcut: the results saved in this page load only, as a saved model keeps a copy of the picture and not its source; store the source asset on the model if a reload must know.
  const [savedAssets, setSavedAssets] = useState<string[]>([]);
  const extraId = useId();
  const reasonId = useId();
  const nameId = useId();
  const { models, failed } = useImageModels(app.feature);
  // A job with no input image needs a model that makes a picture from words.
  const offered = models?.filter((m) => m.textToImage) ?? (models === null ? null : []);
  const pick = useImageChoice(offered, 0);
  const { chosen } = pick;
  // Dùng lại: the job's traits back on the form for one more image, and its model; the ratio is the page's own.
  const recreate = useReuse(
    reuse,
    app.feature,
    (j) => {
      const t = traitsOf(j.traits);
      if (!t) return setError('Không đọc được đặc điểm của lượt tạo này.');
      setTraits(t);
      setCount(1);
      pick.refill({ ...j, ratio: null });
    },
    (e) => setError(copyError(e, 'Không tìm thấy lượt tạo để dùng lại.')),
  );
  const prompt = fashionModelPrompt(traitsForImage(traits, 0)); // the preview and the length check use the first image's ethnicity
  const portrait = chosen?.ratios.filter((r) => r !== 'auto') ?? [];
  const ratio = portrait.length > 0 ? nearestOption(portrait, '3:4') : 'auto';
  const price = Number(pick.estimate ?? 0);
  const total = price * count;
  const reason = offered === null ? 'Đang tải danh sách mô hình...' : failed ? 'Không tải được danh sách mô hình.' : !chosen ? 'Ứng dụng này chưa được Admin bật' : promptTooLong(chosen, prompt.length);
  const minor = mentionsMinor(traits.extra);
  const canRun = reason === null && !minor && !running;
  const nicheSet = nicheSetBy(traits);
  const set = (key: Key) => (id: string) => setTraits((t) => ({ ...t, [key]: id }));

  async function run() {
    if (!(await confirmRun(total, `Tạo lượt này với giá ${usd(total)}?`))) return; // the price as the button shows it
    setRunning(true);
    setError('');
    setNotice('');
    let sent = 0;
    try {
      for (; sent < count; sent++) {
        const own = traitsForImage(traits, sent);
        await api('/api/jobs', sendJson('POST', { feature: app.feature, modelId: pick.modelId, assetIds: [], ratio, prompt: fashionModelPrompt(own), params: { resolution: pick.resolution, traits: JSON.stringify(own) } }));
      }
      setNotice('Đã gửi lượt tạo. Theo dõi trong tab "Lịch sử".');
      if (!narrow) setTab('history');
    } catch (e) {
      setError(`${errorText(e, 'Không gửi được lượt tạo, hãy thử lại.')}${sent > 0 ? ` Đã gửi ${sent}/${count} ảnh.` : ''}`);
    } finally {
      setRunning(false);
      await refresh();
    }
  }

  async function save() {
    if (!saving) return;
    setSaveBusy(true);
    setSaveError('');
    try {
      await api('/api/fashion-models', sendJson('POST', { assetId: saving.assetId, name: saving.name.trim(), shared: saving.shared }));
      setSavedAssets((cur) => [...cur, saving.assetId]);
      setSaving(null);
      setVersion((v) => v + 1);
      setNotice('Đã lưu người mẫu. Xem trong tab "Đã lưu".');
    } catch (e) {
      setSaveError(errorText(e, 'Không lưu được người mẫu, hãy thử lại.'));
    } finally {
      setSaveBusy(false);
    }
  }

  const tabs: FashionTab[] = narrow ? ['create', 'history', 'models', 'about'] : ['history', 'models', 'about'];
  const shown: FashionTab = narrow ? (tab ?? 'create') : tab === 'history' || tab === 'models' ? tab : 'about';
  const { models: savedModels } = useFashionModels(shown === 'history', version); // the names taken, so a save of like traits starts with another
  const panel = shown === 'create' ? 'about' : shown;

  return (
    <section aria-labelledby="app-title" className="create app-page">
      <h1 id="app-title" className="sr-only">
        {app.name}
      </h1>
      <div className="create-grid">
        <WorkTabs prefix="app" tabs={tabs} labels={LABEL} shown={shown} onSelect={setTab} />

        <div className="card form-card" id="app-panel-create" role={narrow ? 'tabpanel' : undefined} aria-labelledby={narrow ? 'app-tab-create' : undefined} hidden={narrow && shown !== 'create'}>
          <div className="form-scroll">
            <AppHeader app={app} />
            <Select
              label="Phong cách (tuỳ chọn)"
              icon="preset"
              heading="Chọn phong cách"
              value={traits.niche}
              options={FASHION_OPTIONS.niche.map((n) => ({ value: n.id, label: n.label }))}
              onChange={(id) => setTraits((t) => withNiche(t, id))}
            />
            {nicheSet.length > 0 && (
              <p className="help" role="status">
                Phong cách đã đặt: {nicheSet.map((n) => `${FIELD_LABEL[n.key]} = ${n.label}`).join(', ')}.
              </p>
            )}
            {FIELDS.slice(0, 2).map((f) => (
              <Choice key={f.key} label={f.label} options={FASHION_OPTIONS[f.key]} value={traits[f.key]} onChange={set(f.key)} />
            ))}
            <Select label="Nguồn gốc" icon="image" heading="Chọn nguồn gốc" value={traits.ethnicity} options={[{ value: VARIED_ETHNICITY, label: 'Đa dạng (mỗi ảnh một kiểu: Da trắng, Lai, Việt Nam/ĐNÁ)' }, ...FASHION_OPTIONS.ethnicity.map((o) => ({ value: o.id, label: o.label }))]} onChange={set('ethnicity')} />
            {FIELDS.slice(2).map((f) => (
              <Choice key={f.key} label={f.label} options={FASHION_OPTIONS[f.key]} value={traits[f.key]} onChange={set(f.key)} />
            ))}
            <PromptComposer
              id={extraId}
              label="Chi tiết thêm"
              optional
              feature={app.feature}
              value={traits.extra}
              onChange={(extra) => setTraits((t) => ({ ...t, extra }))}
              maxLength={MAX_EXTRA}
              onRun={() => canRun && void run()}
              placeholder="Ví dụ: có tàn nhang nhẹ, đeo khuyên tai nhỏ"
              parts={['clear']}
              starters={[]}
              ask={null}
            />
            <details className={s.prompt}>
              <summary>Xem mô tả gửi đi (tiếng Anh)</summary>
              <p>{prompt}</p>
            </details>

            {offered && offered.length > 1 && <ModelPicker models={pick.options} value={pick.modelId} onChange={pick.setModelId} />}

            <div className="field">
              <span id="fashion-count" className="field-label">
                Số ảnh
              </span>
              <div className={s.count} role="group" aria-labelledby="fashion-count">
                <button type="button" aria-label="Giảm số ảnh" disabled={count <= 1} onClick={() => setCount(count - 1)}>
                  −
                </button>
                <output aria-live="polite">{count}</output>
                <button type="button" aria-label="Tăng số ảnh" disabled={count >= MAX_IMAGES} onClick={() => setCount(count + 1)}>
                  +
                </button>
              </div>
              {chosen && (
                <p className={s.cost} role="status">
                  {count} ảnh × {usd(price)} = {usd(total)}
                </p>
              )}
            </div>
          </div>

          <div className="form-message">
            {(minor || reason) && (
              <p id={reasonId} className={minor ? 'error' : 'help'} role="status">
                {minor ? MINOR_REASON : reason}
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {pick.note && <p className="help" role="status">{pick.note}</p>}
            <FormNotice text={notice} onHistory={narrow ? () => setTab('history') : undefined} />
          </div>
          <div className="runbar">
            <FreeLeft />
            <button type="button" className="primary run" disabled={!canRun} aria-describedby={minor || reason ? reasonId : undefined} onClick={() => void run()}>
              Chạy
              {running ? <span className="run-cost">· Đang gửi…</span> : chosen && <span className="run-cost">· {usd(total)}{chosen.typicalSec && ` · ${waitLabel(chosen.typicalSec)}`}</span>}
            </button>
          </div>
        </div>

        <div className="side" id={`app-panel-${panel}`} role="tabpanel" aria-labelledby={`app-tab-${panel}`} hidden={narrow && shown === 'create'}>
          {shown === 'history' && (
            <FormContext.Provider value={{ recreate: (from) => (recreate(from), narrow && setTab('create')), saveModel: (assetId, jobTraits) => (setSaveError(''), setSaving({ assetId, name: freeName(savedName(jobTraits), savedModels?.map((m) => m.name) ?? []), shared: false })), savedModel: (assetId) => savedAssets.includes(assetId) }}>
              <AppHistoryArt app={app}>
                <Tray feature={app.feature} />
              </AppHistoryArt>
            </FormContext.Provider>
          )}
          {shown === 'models' && <FashionModelList version={version} isAdmin={isAdmin} change={() => setVersion((v) => v + 1)} />}
          {(shown === 'about' || shown === 'create') && <AppAbout app={app} />}
        </div>
      </div>

      <Modal open={saving !== null} onClose={() => setSaving(null)} label="Lưu làm người mẫu" className="choice-dialog">
        <h2>Lưu làm người mẫu</h2>
        <label className="field-label" htmlFor={nameId}>
          Tên người mẫu
        </label>
        <input id={nameId} value={saving?.name ?? ''} maxLength={MAX_NAME} onChange={(e) => setSaving((cur) => cur && { ...cur, name: e.target.value })} />
        <label className="template-share">
          <input type="checkbox" checked={saving?.shared ?? false} onChange={(e) => setSaving((cur) => cur && { ...cur, shared: e.target.checked })} /> Dùng chung cho cả công ty
        </label>
        {saveError && (
          <p className="error" role="alert">
            {saveError}
          </p>
        )}
        <button type="button" className="primary" disabled={saveBusy || !saving?.name.trim()} onClick={() => void save()}>
          Lưu
        </button>
      </Modal>
    </section>
  );
}
