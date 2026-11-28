'use client';
// A sample of the Examples tab (a Marketing clip, a Try On or an Image Generation picture) opened in place, as the reference site's Examples open: the sample, its prompt, photos and
// settings, and the reuse link (Fash's Recreate). The details come from the sample's own file (`<sample>.json`, uploaded by an Admin beside it); nothing here runs a job.
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { APPS } from '@/lib/apps';
import { FORMAT_NAME, hrefOfFormat, isParamFormat } from '@/lib/marketing';
import { exampleFrom } from '@/lib/reuse';
import { BACKGROUNDS } from '@/lib/try-on-stock';
import { NARROW, useMediaQuery } from '@/lib/use-media-query';
import { Icon } from './Icon';
import { ImageViewer } from './ImageViewer';
import { useImageModels } from './image-tools';
import { InputThumb, JobPrompt, Recreate, roleOf, toggleFullscreen, useForm } from './jobs';
import { Modal } from './Modal';
import { isNineSixteen, SafeZone, SafeZoneRow, type SafePlatform } from './SafeZone';

/** A sample's details file, in the shape its page refills from (`?example=`): Marketing's format and duration, or Try On's model, resolution and background. */
interface SampleDetails {
  format?: string | null;
  /** Marketing's library hook id, or its own hook words, and its last shot. */
  hook?: string | null;
  hookText?: string | null;
  ending?: string | null;
  brief?: string | null;
  /** Image Generation's words (its jobs keep the prompt itself). */
  prompt?: string | null;
  images: { sample: string }[];
  /** Left out where the app has no ratio field (Jewelry Try-On). */
  ratio?: string;
  durationSec?: number;
  modelId?: string | null;
  resolution?: string | null;
  /** The reference site's named background, shown as a chip; its picture is the last input. */
  background?: string | null;
  /** How many of a Try On sample's photos are garments (after the person, before the background). */
  garments?: number;
  date?: string;
}

/** A picture's heading is its model, as on Fash. */
function ModelName({ id, feature, fallback }: { id: string; feature: string; fallback: string }) {
  const { models } = useImageModels(feature);
  return <>{models?.find((m) => m.id === id)?.label ?? fallback}</>;
}

/** A chip: a button that sets its value on the form beside it, or plain text where there is none. */
const chip = (text: string, on: (() => void) | undefined, label: string) =>
  on ? (
    <button type="button" onClick={on} title={label}>
      {text}
    </button>
  ) : (
    <span>{text}</span>
  );

const fmtDate = (day: string) => new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(day));

/** `names`: the samples in tile order (`marketing-example-<n>.mp4`, `try-on-example-<n>.jpg`); `index` the open one. One without a details file (`hasDetails`) shows the sample and its file actions only. */
export function SampleDetail({ names, index, onIndex, hasDetails = () => true }: { names: string[]; index: number; onIndex: (i: number | null) => void; hasDetails?: (name: string) => boolean }) {
  const name = names[index]!;
  const video = name.endsWith('.mp4');
  const bare = !hasDetails(name);
  const base = name.replace(/\.(mp4|jpg)$/, '');
  const [details, setDetails] = useState<SampleDetails | null>(null);
  const [note, setNote] = useState('');
  const [viewing, setViewing] = useState(false);
  const [safe, setSafe] = useState<SafePlatform | null>(null); // the safe zone shown over a 9:16 video; kept while stepping
  const [tall, setTall] = useState<string | null>(null); // the sample whose file measured 9:16: a sample has no clip.ratio, and its details may not name one
  const media = useRef<HTMLVideoElement & HTMLImageElement>(null);
  const narrow = useMediaQuery(NARROW);
  const form = useForm();
  useEffect(() => {
    setDetails(null);
    setNote('');
    if (bare) return;
    api<SampleDetails>(`/api/samples/${base}.json`).then(setDetails, () => setNote(video ? 'Không tải được chi tiết của video mẫu.' : 'Không tải được chi tiết của ảnh mẫu.'));
  }, [base, video, bare]);
  const picture = !video; // a Try On or an Image Generation sample: the photos before the words, resolution chips, Use Result
  const tryOn = base.startsWith('try-on-');
  const app = APPS.find((a) => base.startsWith(`${a.slug}-example-`)); // Jewelry and Lingerie Try-On samples
  const feature = video ? 'marketing' : tryOn ? 'try_on' : (app?.feature ?? 'image');
  const text = details?.brief ?? details?.prompt ?? null;
  const title = bare ? (video ? 'Video mẫu' : 'Ảnh mẫu') : tryOn ? 'Thử đồ' : app ? app.name : picture ? 'Tạo ảnh' : FORMAT_NAME[isParamFormat(details?.format) ? details.format : 'ugc'];
  // As on Fash, each photo, the words, a chip and the result can go on the form beside the Examples.
  const inputs = details && details.images.length > 0 && (
    <ul className="job-inputs" aria-label="Ảnh đầu vào">
      {details.images.map((i, n) => (
        <InputThumb key={i.sample} photo={i} n={n} role={roleOf(feature, n, { garments: details.garments, format: details.format })} thumb={`/api/samples/${i.sample}`} full={`/api/samples/${i.sample}`} />
      ))}
    </ul>
  );
  const apply = form?.apply;
  const [busy, setBusy] = useState(false);
  /** Marketing Studio only: the example's hook and ending on the form, its hook saved as the member's own, its clip as Advanced's reference video. Each runs once at a time. */
  const hooked = details && (details.hook || details.hookText);
  const act = (run: () => Promise<void> | void) => async () => {
    setBusy(true);
    try {
      await run();
      if (narrow) onIndex(null); // the form is behind the dialog on a phone
    } finally {
      setBusy(false);
    }
  };
  const backdrop = details?.background ? details.images.at(-1) : undefined;
  // The picker's name for the same picture: the reference site's file sometimes shortens it ("Poolside").
  const backdropLabel = BACKGROUNDS.find(([value]) => backdrop?.sample === `try-on-bg-${value}.jpg`)?.[1] ?? details?.background;

  return (
    <Modal open onClose={() => onIndex(null)} label={`Chi tiết: ${title}`} className="lightbox" zoom>
      <div className="lightbox-media">
        {video ? (
          <>
            <video key={name} ref={media} controls autoPlay muted playsInline poster={`/api/samples/${base}.jpg`} src={`/api/samples/${name}`} onLoadedMetadata={(e) => setTall(isNineSixteen(e.currentTarget.videoWidth, e.currentTarget.videoHeight) ? name : null)} />
            {safe && tall === name && <SafeZone platform={safe} />}
          </>
        ) : (
          <img key={name} ref={media} src={`/api/samples/${name}`} alt="Ảnh mẫu" />
        )}
      </div>
      <div className="lightbox-side">
        {/* Fash's Try On lists the photos before the prompt; its Marketing the other way round. */}
        <h2>{picture && details?.modelId ? <ModelName id={details.modelId} feature={feature} fallback={title} /> : title}</h2>
        {video && tall === name && <SafeZoneRow value={safe} onChange={setSafe} />}
        {picture && inputs}
        {text && <JobPrompt text={text} onUse={form?.prompt && (() => form.prompt!(text))} />}
        {!picture && inputs}
        {details && (
          <p className="job-chips">
            {picture ? chip(details.resolution ?? '', apply && details.resolution ? () => apply({ resolution: details.resolution! }) : undefined, 'Dùng độ phân giải này') : chip(`${details.durationSec}s`, apply && details.durationSec ? () => apply({ durationSec: details.durationSec }) : undefined, 'Dùng thời lượng này')}
            {details.ratio && chip(details.ratio, apply && (() => apply({ ratio: details.ratio })), 'Dùng tỉ lệ này')}
          </p>
        )}
        {details?.background && <p className="job-chips">{chip(backdropLabel!, form?.photo && backdrop && (() => form.photo!(backdrop, 'background')), 'Dùng bối cảnh này')}</p>}
        {details?.date && <p className="job-when">{fmtDate(details.date)}</p>}
        {note && (
          <p className="muted" role="status">
            {note}
          </p>
        )}
        <div className="job-actions">
          <a className="icon-button" href={`/api/samples/${name}`} download={name} aria-label="Tải xuống" title="Tải xuống">
            <Icon name="download" />
          </a>
          <button type="button" className="icon-button" onClick={() => (video ? toggleFullscreen(media.current) : setViewing(true))} aria-label="Toàn màn hình" title="Toàn màn hình">
            <Icon name="expand" />
          </button>
          <a className="icon-button" href={`/api/samples/${name}`} target="_blank" rel="noreferrer" aria-label="Mở bản gốc trong tab mới" title="Mở bản gốc trong tab mới">
            <Icon name="external" />
          </a>
        </div>
        {video && details && (form?.hook || form?.saveHook || form?.video) && (
          <div>
            {form.hook && (
              <button type="button" className="lightbox-result" disabled={busy || (!hooked && !details.ending)} onClick={() => void act(() => form.hook!({ hook: details.hook, hookText: details.hookText, ending: details.ending }))()}>
                Dùng hook này
              </button>
            )}
            {form.saveHook && hooked && (
              <button type="button" className="lightbox-result" disabled={busy} onClick={() => void act(() => form.saveHook!({ hook: details.hook, hookText: details.hookText, name: `${title} - ví dụ ${index + 1}`, poster: `${base}.jpg` }))()}>
                Lưu thành hook của tôi
              </button>
            )}
            {form.video && (
              <button type="button" className="lightbox-result" disabled={busy} onClick={() => void act(() => form.video!(name))()}>
                Dùng làm video tham chiếu
              </button>
            )}
          </div>
        )}
        {details && (
          <Recreate href={tryOn ? `/try-on?example=${base}` : app ? `/apps/${app.slug}?example=${base}` : picture ? `/image-generation?example=${base}` : `${hrefOfFormat(details.format)}?example=${base}`} from={exampleFrom({ example: base })!} className="lightbox-reuse" onDone={() => narrow && onIndex(null)}>
            Dùng lại
          </Recreate>
        )}
        {picture && form?.result && (
          <button type="button" className="lightbox-result" onClick={() => form.result!({ sample: name })}>
            <Icon name="right" /> Dùng kết quả
          </button>
        )}
      </div>
      {index > 0 && (
        <button type="button" className="lightbox-step lightbox-prev" onClick={() => onIndex(index - 1)} aria-label="Mục trước">
          <Icon name="left" size={20} />
        </button>
      )}
      {index < names.length - 1 && (
        <button type="button" className="lightbox-step lightbox-next" onClick={() => onIndex(index + 1)} aria-label="Mục tiếp theo">
          <Icon name="right" size={20} />
        </button>
      )}
      {viewing && <ImageViewer src={`/api/samples/${name}`} alt="Ảnh mẫu" onClose={() => setViewing(false)} />}
    </Modal>
  );
}
