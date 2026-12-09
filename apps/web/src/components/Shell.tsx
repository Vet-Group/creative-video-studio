'use client';
// The frame of every signed-in page: navigation, the "My jobs" tray and the toasts.
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ComponentProps, createContext, Fragment, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, errorText, type JobStatus, sendJson, thumbUrl, type TrayJob, withWorkspace, WORKSPACE_CHANGED_EVENT } from '@/lib/api';
import { appBySlug, isNewApp, itemLabel } from '@/lib/apps';
import type { ChangeEntry } from '@/lib/changelog';
import { CHANGELOG_SEEN_EVENT, loadSeen, unseenEntries } from '@/lib/changelog-seen';
import { downloadCompressed, downloadCompressedVideo } from '@/lib/compress-download';
import { hdHref, hdOf } from '@/lib/draft-hd';
import { typicalLabel, waitProgress } from '@/lib/explore';
import { faceMatchLabel } from '@/lib/face-match';
import { qcNote } from '@/lib/qc';
import { featureLabel } from '@/lib/features';
import { cardTitleOfFormat } from '@/lib/marketing';
import { canReuse, refillFrom, reuseHref } from '@/lib/reuse';
import { userAvatarColor } from '@/lib/profile';
import { loginFor } from '@/lib/return-to';
import { APPS_OPEN_KEY, appShortcuts, COLLAPSED_COOKIE, isMac, isPaletteShortcut, isSettingsShortcut, navGroups } from '@/lib/sidebar';
import { confirmRerun, confirmRun, usd } from '@/lib/run-guard';
import { type TurntableRun, turntableRuns } from '@/lib/turntable-runs';
import { useHydrated } from '@/lib/use-hydrated';
import { NARROW, useMediaQuery } from '@/lib/use-media-query';
import { AccountMenu } from './AccountMenu';
import { ChangelogTip } from './ChangelogTip';
import { CommandPalette } from './CommandPalette';
import { CompareSlider } from './CompareSlider';
import { ConfirmHost, confirmDialog } from './Confirm';
import { FalLowNotice } from './FalLowNotice';
import { ImageViewer } from './ImageViewer';
import { QcFlag } from './QcFlag';
import { ImpersonationBanner } from './ImpersonationBanner';
import { EmptyArt } from './EmptyArt';
import { Icon, type IconName } from './Icon';
import { ImageToolButtons } from './ImageToolButtons';
import { LarkLinkPrompt } from './LarkLinkPrompt';
import { InlineRating, RatingPrompt } from './Rating';
import { Select } from './Select';
import { useSmartRemakeEnabled } from './SmartRemakeGate';
import { JobFailureNote, boardHref, canRetry, isCanceled, canRetryOnTwin, twinRetryText } from './JobFailure';
import { CancelAllQueued, CancelButton, elapsedLabel, providerQueueLabel, InputThumb, JobPrompt, JobsProvider, photoDrag, Recreate, resultHref, roleOf, toggleFullscreen, useForm, useJobs } from './jobs';
import { LoadError } from './LoadError';
import { Modal } from './Modal';
import type { Account, Section } from './Settings';
import { TemplateBlanksHost } from './TemplateBlanks';
import { TurntableBlock } from './TurntableBlock';
import { SaveTemplateDialog, type Scope } from './Templates';
import { OpenToolGuide, ToolGuide, ToolGuideButton } from './ToolGuide';
import { VetLogo } from './VetLogo';
import { SettingsBoundary } from './SettingsBoundary';
import { useZipDownload } from './ZipDownload';

// The Settings dialog and the account security panels load the first time it opens, so no page loads them up front.
const Settings = dynamic(() => import('./Settings').then((m) => m.Settings), { ssr: false });

/** The lazy Settings dialog; if its chunk cannot load, closes it and says to reload, as the page keeps its typed form state. */
function SettingsDialog(props: ComponentProps<typeof Settings>) {
  const { notify } = useJobs();
  return (
    <SettingsBoundary open={props.open} onFail={() => (props.onClose(), notify('Không mở được Cài đặt. Hãy tải lại trang.'))}>
      <Settings {...props} />
    </SettingsBoundary>
  );
}

const STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Đang chờ',
  submitting: 'Đang gửi',
  running: 'Đang tạo',
  succeeded: 'Hoàn tất',
  failed: 'Không thành công',
  failed_unknown: 'Không thành công (không rõ kết quả)',
  timed_out: 'Quá thời gian',
};

/** The status as a member reads it: a job canceled while queued reads as canceled, not as a failure. */
const statusText = (job: TrayJob) => (isCanceled(job) ? 'Đã huỷ' : STATUS_LABEL[job.status]);

const fmtTime = (iso: string) => new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));

function TrayItem({ job, isAdmin }: { job: TrayJob; isAdmin: boolean }) {
  const { refresh, jobs } = useJobs();
  const typical = typicalLabel(job, jobs);
  const [problem, setProblem] = useState('');
  const [sending, setSending] = useState(false);
  const thumb = job.posterAssetId ?? (job.resolution ? job.outputAssetId : null); // an image job's output is its own picture
  async function retry(onTwin = false) {
    setSending(true); // from the click on, so a double click cannot send two paid jobs
    if (await confirmRun(onTwin ? job.twin!.estimateUsd : job.estimateUsd, onTwin ? twinRetryText(job).ask : `Thử lại lượt tạo này với giá khoảng ${usd(job.estimateUsd ?? 0)}?`)) {
      setProblem('');
      try {
        await api('/api/jobs', sendJson('POST', { retryOf: job.id, ...(onTwin && { onTwin, twinModel: job.twin!.modelId, ...(job.twin!.estimateUsd !== null && { maxUsd: Number(job.twin!.estimateUsd) }) }) }));
        await refresh();
      } catch (e) {
        setProblem(errorText(e, 'Không thử lại được'));
      }
    }
    setSending(false);
  }
  return (
    <li className={`job job-${isCanceled(job) ? 'canceled' : job.status}`}>
      {thumb && <img className="job-poster" src={`/api/assets/${thumb}/content`} alt="" />}
      <div className="job-body">
        <p>
          <strong>{statusText(job)}</strong>
          {job.isMock && <span className="badge">MOCK</span>}
          {job.retryOf && <span className="tag">Thử lại</span>}
        </p>
        <p className="muted">
          {job.ratio} · {job.resolution ?? `${job.durationSec}s`} · {fmtTime(job.createdAt)}
          {elapsedLabel(job) && ` · ${elapsedLabel(job)}`}
          {providerQueueLabel(job) && ` · ${providerQueueLabel(job)}`}
          {typical && ` · ${typical}`}
        </p>
        <JobFailureNote job={job} isAdmin={isAdmin} />
        <CancelButton job={job} />
        {job.status === 'succeeded' && (
          <p className="job-links">
            <Link href={resultHref(job)}>Xem trong Thư viện</Link>
          </p>
        )}
        {(canRetry(job) || canRetryOnTwin(job) || reuseHref(job) || boardHref(job)) && (
          <div className="job-main">
            {boardHref(job) && (
              <Link href={boardHref(job)!} className="job-reuse job-primary">
                <Icon name="arrow" /> Mở kịch bản
              </Link>
            )}
            {canRetry(job) && (
              <button type="button" className="job-reuse job-primary" disabled={sending} onClick={() => void retry()}>
                <Icon name="arrow" /> Thử lại
              </button>
            )}
            {canRetryOnTwin(job) && (
              <button type="button" className="job-reuse job-primary" disabled={sending} onClick={() => void retry(true)}>
                <Icon name="arrow" /> {twinRetryText(job).button}
              </button>
            )}
            {reuseHref(job) && (
              <Link href={reuseHref(job)!} className="job-reuse">
                <Icon name="copy" /> Dùng lại
              </Link>
            )}
          </div>
        )}
        {job.retried && <p className="muted">Đã thử lại</p>}
        {problem && <p className="error">{problem}</p>}
      </div>
    </li>
  );
}

const WAITING: JobStatus[] = ['queued', 'submitting', 'running'];
/** A job's ratio ('9:16') as a CSS aspect-ratio; 'auto' and anything else as portrait 3 / 4, the usual shape of a result. */
const ratioBox =(ratio: string): string => {
  const m = ratio.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  return m ? `${m[1]} / ${m[2]}` : '3 / 4';
};

/** The thin bar and caption of a running job's waiting picture: filled from the time since it started against its model's usual run time. Its own 2 s ticker runs only while the card waits. */
function WaitProgress({ job }: { job: TrayJob }) {
  const { jobs } = useJobs();
  const [now, setNow] = useState<number>();
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(t);
  }, []);
  const progress = now === undefined ? null : waitProgress(job, jobs, now);
  if (!progress) return null;
  return (
    <>
      <span className="job-wait-hint">{progress.label}</span>
      <span className="job-wait-bar" aria-hidden="true">
        <span style={{ transform: `scaleX(${progress.fraction})` }} />
      </span>
    </>
  );
}

/** The History card's title: the page's own name for what made it, as Fash titles its cards ("UGC Try On"); a batch app's card adds its item (view, breed, style, product or name), as each is its own job. */
const cardTitle = (job: TrayJob): string => {
  const view = itemLabel(job);
  return job.feature === 'marketing' ? cardTitleOfFormat(job.format) : view ? `${featureLabel(job.feature)} · ${view}` : featureLabel(job.feature);
};

/**
 * One job in a page's History tab, laid out as Fash's History card: the result on the left; on the right the title, the member's own words,
 * the inputs, the ratio and length chips, the status and date, the icon actions and Dùng lại (Fash's Recreate, without the run).
 */
function HistoryCard({ job, isAdmin, select, selectBatch, onView }: { job: TrayJob; isAdmin: boolean; select?: ReactNode; selectBatch?: () => void; onView: () => void }) {
  const form = useForm();
  const apply = form?.apply;
  const takes = (k: 'durationSec' | 'ratio' | 'resolution') => !!apply && (!form?.settings || form.settings.includes(k));
  const inputsWhyId = useId();
  const { refresh, jobs } = useJobs();
  const typical = typicalLabel(job, jobs);
  const [problem, setProblem] = useState('');
  const [sending, setSending] = useState(false);
  const [favorite, setFavorite] = useState(job.favorite);
  /** Save template: null while closed, else whether the member may share it with the company (asked when the dialog opens). */
  const [saving, setSaving] = useState<{ canShare: boolean } | null>(null);
  const [saved, setSaved] = useState(false);
  const [comparing, setComparing] = useState(false);
  const media = useRef<HTMLVideoElement & HTMLImageElement>(null);
  // A result that arrives while the card is open fades and unblurs in once it has loaded; one already there at the first render just shows.
  const [revealed, setRevealed] = useState(!WAITING.includes(job.status));
  const reveal = { className: `job-reveal${revealed ? ' is-in' : ''}`, onError: () => setRevealed(true) };
  const image = job.resolution !== null;
  const out = job.status === 'succeeded' ? job.outputAssetId : null;
  // Try On's first input is the person: the original its result is compared with.
  const original = job.feature === 'try_on' && image ? job.inputAssetIds[0] : undefined;
  const content = (id: string) => `/api/assets/${id}/content`;
  // An image card shows its preview; the History list's viewer shows the original, stepping to the cards beside it.
  const enlarge = () => (image ? onView() : toggleFullscreen(media.current));

  async function act(what: () => Promise<unknown>, fail: string) {
    setProblem('');
    try {
      await what();
    } catch (e) {
      setProblem(errorText(e, fail));
    }
  }
  const retry = async (onTwin = false) => {
    setSending(true); // from the click on, so a double click cannot send two paid jobs
    if (await confirmRun(onTwin ? job.twin!.estimateUsd : job.estimateUsd, onTwin ? twinRetryText(job).ask : `Thử lại lượt tạo này với giá khoảng ${usd(job.estimateUsd ?? 0)}?`)) await act(async () => (await api('/api/jobs', sendJson('POST', { retryOf: job.id, ...(onTwin && { onTwin, twinModel: job.twin!.modelId, ...(job.twin!.estimateUsd !== null && { maxUsd: Number(job.twin!.estimateUsd) }) }) })), await refresh()), 'Không thử lại được');
    setSending(false);
  };
  // A new paid job with the same inputs: the same confirm as a Run, and the server applies the caps and the ledger as for any other.
  const rerun = async () => {
    setSending(true); // from the click on, so a double click cannot send two paid jobs
    await act(async () => {
      if (await confirmRerun(job.estimateUsd, (usd) => `Chạy lại lượt tạo này với giá khoảng $${usd}?`, (maxUsd) => api('/api/jobs', sendJson('POST', { rerunOf: job.id, maxUsd })))) await refresh();
    }, 'Không chạy lại được.');
    setSending(false);
  };
  const toggleFavorite = () => act(async () => setFavorite((await api<{ favorite: boolean }>(`/api/jobs/${job.id}/favorite`, sendJson('PUT', { favorite: !favorite }))).favorite), 'Không lưu được mục yêu thích.');
  const remove = async () => {
    if (!(await confirmDialog({ title: `Xoá ${image ? 'ảnh' : 'clip'} này?`, body: 'Nó cũng biến khỏi Thư viện.', confirmLabel: 'Xoá', danger: true }))) return;
    void act(async () => (await api(`/api/jobs/${job.id}`, { method: 'DELETE' }), await refresh()), `Không xoá được ${image ? 'ảnh' : 'clip'}.`);
  };
  // Save template from a card: the job's own uploads, words and settings become a template of its page (POST /api/templates fromJob).
  // Its name carries the time, not the card title, so it never matches a Run button's name such as 'Tạo video'.
  const savable = canReuse(job.feature) && (job.inputAssetIds.length > 0 || job.text !== null);
  const openSave = () =>
    act(async () => {
      setSaved(false);
      setSaving({ canShare: (await api<{ canShare: boolean }>(`/api/templates?feature=${job.feature}`)).canShare });
    }, 'Không mở được Lưu thiết lập.');
  async function saveTemplate(name: string, scope: Scope) {
    await api('/api/templates', sendJson('POST', { name, fromJob: job.id, ...(scope === 'company' && { isCompany: true }) }));
    setSaving(null);
    setSaved(true);
  }
  // The server names the file as the Library does (YYYYMMDD-creator[-item]-id); the button waits for the link so a second click starts no second download.
  const [downloading, setDownloading] = useState(false);
  const download = async () => {
    setDownloading(true);
    await act(async () => {
      const a = document.createElement('a');
      a.href = (await api<{ downloadUrl: string }>(`/api/assets/${out}`)).downloadUrl;
      document.body.append(a);
      a.click();
      a.remove();
    }, 'Không tải xuống được.');
    setDownloading(false);
  };
  // Fash's Compress & download: a lighter file for chat or a marketplace; an image is re-encoded in the browser, a video by the worker (a short wait, then the file).
  const [compressing, setCompressing] = useState(false);
  const [note, setNote] = useState('');
  const compress = async () => {
    setCompressing(true);
    setNote('');
    await act(async () => {
      if (image) {
        if (!(await downloadCompressed(out!))) setNote('Bản nén không nhẹ hơn nên đã tải ảnh gốc.');
        return;
      }
      setNote('Đang nén video, vui lòng chờ…');
      setNote((await downloadCompressedVideo(out!)) ? '' : 'Bản nén không nhẹ hơn nên đã tải video gốc.');
    }, 'Không nén và tải xuống được.');
    setCompressing(false);
  };

  return (
    <li className={`job job-card job-${isCanceled(job) ? 'canceled' : job.status}`}>
      {out && select}
      <div className="job-media">
        {out ? (
          image ? (
            // A click on the picture is the full screen button's; the button stays the keyboard and screen-reader way in.
            <img ref={media} src={content(job.posterAssetId ?? out)} alt={cardTitle(job)} loading="lazy" onClick={enlarge} onLoad={() => setRevealed(true)} {...reveal} {...photoDrag(form?.result && form.photo ? (to) => form.photo!({ asset: out }, to) : undefined)} />
          ) : (
            // F opens full screen, as in most players; Space and the arrows are the video's own keys.
            <video ref={media} controls playsInline preload="metadata" poster={job.posterAssetId ? content(job.posterAssetId) : undefined} src={content(out)} onLoadedMetadata={() => setRevealed(true)} {...reveal} onKeyDown={(e) => e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.preventDefault(), toggleFullscreen(media.current))} />
          )
        ) : WAITING.includes(job.status) ? (
          <span className="job-media-empty job-media-wait skeleton" style={{ aspectRatio: ratioBox(job.ratio) }}>
            {/* The first input photo, blurred, behind the wait; a Motion Control or video edit input is a clip, which has no thumbnail. */}
            {job.inputAssetIds[0] && job.feature !== 'motion_control' && job.feature !== 'video_edit' && <img className="job-wait-input" src={thumbUrl(job.inputAssetIds[0])} alt="" onError={(e) => (e.currentTarget.hidden = true)} />}
            <span className="job-wait-status">
              <span>{statusText(job)}</span>
              <WaitProgress job={job} />
            </span>
          </span>
        ) : (
          <span className="job-media-empty">{statusText(job)}</span>
        )}
        {/* On the picture: full screen and the file in a new tab; they show on hover or focus. */}
        {out && (
          <div className="job-media-tools">
            <button type="button" className="icon-button" onClick={enlarge} aria-label="Toàn màn hình" title="Toàn màn hình (F)">
              <Icon name="expand" />
            </button>
            <a className="icon-button" href={content(out)} target="_blank" rel="noreferrer" aria-label="Mở bản gốc trong tab mới" title="Mở bản gốc trong tab mới">
              <Icon name="external" />
            </a>
            <button type="button" className="icon-button" disabled={compressing} aria-busy={compressing} onClick={() => void compress()} aria-label="Nén & tải về" title="Nén & tải về">
              <Icon name="compress" />
            </button>
            {original && (
              <button type="button" className="icon-button" aria-haspopup="dialog" onClick={() => setComparing(true)} aria-label="So sánh trước/sau" title="So sánh trước/sau">
                <Icon name="panel" />
              </button>
            )}
          </div>
        )}
        {out && original && (
          <Modal open={comparing} onClose={() => setComparing(false)} label={`So sánh trước/sau: ${cardTitle(job)}`} className="compare-modal">
            <CompareSlider before={content(original)} after={content(out)} beforeAlt="Ảnh người mẫu gốc" afterAlt={cardTitle(job)} />
          </Modal>
        )}
      </div>
      <div className="job-body">
        <h3>
          {cardTitle(job)}
          {job.isMock && <span className="badge">MOCK</span>}
          {job.retryOf && <span className="tag">Thử lại</span>}
        </h3>
        <p className="job-when" data-status={isCanceled(job) ? 'canceled' : job.status}>
          <strong>{statusText(job)}</strong> · {fmtTime(job.createdAt)}
          {elapsedLabel(job) && ` · ${elapsedLabel(job)}`}
          {providerQueueLabel(job) && ` · ${providerQueueLabel(job)}`}
          {typical && ` · ${typical}`}
        </p>
        {faceMatchLabel(job.faceMatch) && <p className="muted">{faceMatchLabel(job.faceMatch)}</p>}
        {/* A flagged result's one paid action is Làm lại, the same rerun as Chạy lại, by the reasons. */}
        <QcFlag qc={job.qc}>
          {job.status === 'succeeded' && reuseHref(job) && (
            <button type="button" className="job-reuse" title="Làm lại: gửi ngay với cùng cài đặt" disabled={sending} onClick={() => void rerun()}>
              <Icon name="arrow" /> Làm lại
            </button>
          )}
        </QcFlag>
        {/* As on Fash, the words, each input and the result can go on the form beside the History. */}
        {job.text && <JobPrompt text={job.text} onUse={form?.prompt && (() => form.prompt!(job.text!))} />}
        {/* A Motion Control job's inputs are a character image and a reference video: they go back together through Dùng lại, not one by one. */}
        {job.inputAssetIds.length > 0 && job.feature === 'motion_control' && (
          <div className="job-unavailable">
            <button type="button" className="job-reuse" disabled aria-describedby={inputsWhyId}>
              <Icon name="copy" /> Dùng ảnh đầu vào
            </button>
            <p id={inputsWhyId} className="help">
              Ảnh nhân vật và video tham chiếu chỉ dùng lại cùng nhau: bấm Dùng lại.
            </p>
          </div>
        )}
        {/* A video edit's one input is its clip, which goes back through Dùng lại. */}
        {job.inputAssetIds.length > 0 && job.feature !== 'motion_control' && job.feature !== 'video_edit' && (
          <ul className="job-inputs" aria-label="Ảnh đầu vào">
            {job.inputAssetIds.map((id, n) => (
              <InputThumb key={id} photo={{ asset: id }} n={n} role={roleOf(job.feature, n, { garments: job.garments, format: job.format, roles: job.roles })} thumb={thumbUrl(id)} full={content(id)} />
            ))}
          </ul>
        )}
        {/* As on Fash, a chip sets its value on the form beside the History; a setting the form does not take stays plain text. */}
        <p className="job-chips">
          {image ? (
            takes('resolution') ? (
              job.resolution && (
                <button type="button" onClick={() => apply!({ resolution: job.resolution! })} title="Dùng độ phân giải này">
                  {job.resolution}
                </button>
              )
            ) : (
              <span>{job.resolution}</span>
            )
          ) : takes('durationSec') ? (
            <button type="button" onClick={() => apply!({ durationSec: job.durationSec })} title="Dùng thời lượng này">
              {job.durationSec}s
            </button>
          ) : (
            <span>{job.durationSec}s</span>
          )}
          {takes('ratio') ? (
            <button type="button" onClick={() => apply!({ ratio: job.ratio })} title="Dùng tỉ lệ này">
              {job.ratio}
            </button>
          ) : (
            <span>{job.ratio}</span>
          )}
        </p>
        <JobFailureNote job={job} isAdmin={isAdmin} />
        <CancelButton job={job} />
        {job.retried && <p className="muted">Đã thử lại</p>}
        {problem && <p className="error">{problem}</p>}
        {saved && <p role="status">Đã lưu thiết lập.</p>}
        {note && <p role="status">{note}</p>}
        <div className="job-main">
          {boardHref(job) && (
            <Link href={boardHref(job)!} className="job-reuse job-primary">
              <Icon name="arrow" /> Mở kịch bản
            </Link>
          )}
          {canRetry(job) && (
            <button type="button" className="job-reuse job-primary" disabled={sending} onClick={() => void retry()}>
              <Icon name="arrow" /> Thử lại
            </button>
          )}
          {canRetryOnTwin(job) && (
            <button type="button" className="job-reuse job-primary" disabled={sending} onClick={() => void retry(true)}>
              <Icon name="arrow" /> {twinRetryText(job).button}
            </button>
          )}
          {job.status === 'succeeded' && reuseHref(job) && job.qc?.status !== 'flagged' && !job.seamless && (
            <button type="button" className="job-reuse" title="Chạy lại: gửi ngay với cùng cài đặt" disabled={sending} onClick={() => void rerun()}>
              <Icon name="arrow" /> Chạy lại
            </button>
          )}
          {reuseHref(job) && (
            <Recreate href={reuseHref(job)!} from={refillFrom({ reuse: job.id })!} className={out ? 'job-reuse job-primary' : 'job-reuse'} title="Dùng lại: điền lại form để sửa">
              <Icon name="copy" /> Dùng lại
            </Recreate>
          )}
          {hdHref(job) && (
            <Link href={hdHref(job)!} className="job-reuse" title={`Mở lại form với ${hdOf(job.modelId)!.name}: cùng ảnh và prompt, xem giá rồi mới chạy`}>
              <Icon name="expand" /> Làm bản {hdOf(job.modelId)!.short}
            </Link>
          )}
          {out && (
            <button type="button" className="job-reuse" disabled={downloading} aria-busy={downloading} onClick={() => void download()}>
              <Icon name="download" /> Tải xuống
            </button>
          )}
          {/* A batch app's Run: every result of it picked for the .zip under the cards. */}
          {out && selectBatch && (
            <button type="button" className="job-reuse" onClick={selectBatch}>
              <Icon name="check" /> Chọn cả lô
            </button>
          )}
          {out && image && form?.result && (
            <button type="button" className="job-reuse job-result" onClick={() => form.result!({ asset: out })}>
              <Icon name="right" /> Dùng kết quả
            </button>
          )}
          {out && image && form?.saveModel &&
            (form.savedModel?.(out) ? (
              <button type="button" className="job-reuse" disabled>
                <Icon name="check" /> Đã lưu
              </button>
            ) : (
              <button type="button" className="job-reuse job-primary" onClick={() => form.saveModel!(out, job.traits)}>
                <Icon name="plus" /> Lưu làm người mẫu
              </button>
            ))}
          {/* Fash's Generate Video on an image: Create video opens with the picture as its first image. */}
          {out && image && (
            <Link href={`/create?image=${out}`} className="job-reuse">
              <Icon name="film" /> Tạo video
            </Link>
          )}
          {/* A clip opens in the print fix on its poster, the first frame the worker cut. */}
          {out && (image || job.posterAssetId) && <ImageToolButtons assetId={image ? out : job.posterAssetId!} feature={job.feature} video={!image} className="job-reuse" act={act} />}
        </div>
        {(savable || out) && (
          <div className="job-actions" role="group" aria-label="Thao tác khác">
            {out && (
              <button type="button" className="favorite icon-button" aria-pressed={favorite} onClick={() => void toggleFavorite()} aria-label="Yêu thích" title={favorite ? 'Bỏ yêu thích' : 'Yêu thích'}>
                <Icon name="star" filled={favorite} />
              </button>
            )}
            {savable && (
              <button type="button" className="icon-button" onClick={() => void openSave()} aria-label={`Lưu thiết lập từ lượt tạo lúc ${fmtTime(job.createdAt)}`} title="Lưu thành thiết lập">
                <Icon name="plus" />
              </button>
            )}
            {out && (
              <button type="button" className="danger icon-button" onClick={() => void remove()} aria-label="Xoá" title="Xoá">
                <Icon name="x" />
              </button>
            )}
          </div>
        )}
      </div>
      <InlineRating job={job} />
      {savable && <SaveTemplateDialog open={saving !== null} onClose={() => setSaving(null)} onSave={saveTemplate} canShare={saving?.canShare ?? false} name={cardTitle(job)} />}
    </li>
  );
}

const AdminContext = createContext(false);

/** A picture an app page puts in its empty History in place of the generic one (AppHistoryArt). */
export const HistoryArtContext = createContext<ReactNode>(null);

/** The History of a page with no job yet, in the Library's empty style: its picture, what will appear here and a way to the form. On a phone the form is its own tab, which this opens first. */
function HistoryEmpty({ feature }: { feature: string }) {
  const art = useContext(HistoryArtContext);
  const toForm = () => {
    const form = document.querySelector<HTMLElement>('.form-card, .imagebar'); // Image Generation's form is its prompt bar
    if (!form) return;
    if (form.hidden) document.getElementById(form.getAttribute('aria-labelledby') ?? '')?.click();
    // After the tab has rendered the form.
    // The prompt bar starts with its uploaded-photos link; its prompt is what the member came for.
    const first = () => (form.matches('.imagebar') && form.querySelector<HTMLElement>('textarea')) || form.querySelector<HTMLElement>('textarea, select, input:not([type=file]):not([hidden]), button:not(:disabled)');
    requestAnimationFrame(() => first()?.focus());
  };
  return (
    <div className="library-empty">
      {art ?? <EmptyArt />}
      <p className="library-empty-title">Chưa có lượt tạo nào.</p>
      <p className="muted">Mỗi lần chạy {featureLabel(feature)}, kết quả sẽ hiện ở đây.</p>
      <p className="library-empty-actions">
        <button type="button" onClick={toForm}>
          Bắt đầu ngay
        </button>
      </p>
    </div>
  );
}

/** History's "Ghép lookbook": 2 to 4 picked pictures as one JPEG, two per row (/api/library/lookbook), saved as a download; "Tải PDF" makes it one A4 page under the typed title. */
function LookbookButton({ ids, notify }: { ids: string[]; notify: (text: string) => void }) {
  const [busy, setBusy] = useState<'jpg' | 'pdf' | null>(null); // the format being made
  const [title, setTitle] = useState('');
  async function make(format: 'jpg' | 'pdf') {
    if (ids.length < 2 || ids.length > 4) return notify('Chọn 2 đến 4 ảnh để ghép lookbook.');
    setBusy(format);
    try {
      const res = await fetch('/api/library/lookbook', withWorkspace(sendJson('POST', format === 'pdf' ? { ids, format, title } : { ids })));
      // What api() does for any call: a lost session signs in again, a workspace switched in another tab says so.
      if (res.status === 401) return window.location.assign(loginFor(window.location.pathname + window.location.search));
      if (res.status === 409) return window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
      if (!res.ok) {
        const why: Record<number, string> = { 400: 'Chỉ ghép được ảnh, không ghép video.', 403: 'Có ảnh đã bị xoá hoặc không dùng được. Hãy bỏ chọn ảnh đó.', 422: 'Có ảnh không đọc được để ghép.' };
        return notify(why[res.status] ?? 'Không ghép được lookbook, hãy thử lại.');
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `lookbook.${format}`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      notify('Không ghép được lookbook, hãy thử lại.');
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      <button type="button" className="link-button" disabled={busy !== null} onClick={() => void make('jpg')}>
        {busy === 'jpg' ? 'Đang ghép…' : 'Ghép lookbook'}
      </button>
      <input type="text" className="lookbook-title" aria-label="Tiêu đề lookbook" placeholder="Lookbook" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} />
      <button type="button" className="link-button" disabled={busy !== null} onClick={() => void make('pdf')}>
        {busy === 'pdf' ? 'Đang ghép…' : 'Tải PDF'}
      </button>
    </>
  );
}

/** The "My jobs" list. It opens in the drawer of a page without its own History, or sits in the History tab of Create. With `feature`, only the jobs of that feature (the History tab of Try On and Image Generation).
 * Beside a form (FormContext), the cards' chips set their value on it and Dùng lại refills it in place. With `format` (Marketing Studio's), only that format's jobs; UGC's carry none. */
export function Tray({ feature, format }: { feature?: string; format?: string }) {
  const isAdmin = useContext(AdminContext);
  const all = useJobs();
  const { workerOffline, loaded, failed, refresh, queue } = all;
  const jobs = feature ? all.jobs.filter((j) => j.feature === feature && (format === undefined || (j.format ?? 'ugc') === format)) : all.jobs;
  // The picture shown full screen, and the finished pictures its arrows step through.
  const [viewing, setViewing] = useState<string | null>(null);
  const shown = jobs.filter((j) => j.status === 'succeeded' && j.outputAssetId && j.resolution !== null);
  const at = shown.findIndex((j) => j.id === viewing);
  const viewed = shown[at];
  // A page of pictures (an image job has no duration) can also lay 2 to 4 picked ones out as one lookbook.
  const pictures = jobs.some((j) => j.durationSec === 0 && j.outputAssetId);
  // Exactly two picked pictures can also start a video: the first picked is its start frame, the second its end frame (Create video, never run from here).
  const pair = (ids: string[]) => {
    const [a, b] = ids.map((id) => jobs.find((j) => j.id === id && j.durationSec === 0)?.outputAssetId);
    return ids.length === 2 && a && b ? `/create?image=${a}&end=${b}` : null;
  };
  const zip = useZipDownload({
    actions: pictures
      ? (ids) => (
          <>
            <LookbookButton ids={ids} notify={all.notify} />
            {pair(ids) && (
              <Link href={pair(ids)!} className="link-button">
                Tạo video từ 2 ảnh
              </Link>
            )}
          </>
        )
      : undefined,
  });
  // A batch Run's card (a batch app's, a Create camera-angle or a Marketing Studio Run's) offers its Run when the list shows another result of it. The Run's results are read from the job, as a Run can hold more than the 20 latest jobs.
  const inBatch = (j: TrayJob) => !!j.batch && jobs.some((b) => b.id !== j.id && b.batch === j.batch && b.status === 'succeeded' && b.outputAssetId);
  async function selectBatch(j: TrayJob) {
    const what = j.feature === 'video' || j.feature === 'marketing' ? 'clip' : 'ảnh'; // the only video features whose Runs carry a batch id
    try {
      const { batchItems } = await api<{ batchItems: { id: string; status: JobStatus; outputAssetId: string | null }[] | null }>(`/api/jobs/${j.id}`);
      const ids = (batchItems ?? []).filter((b) => b.status === 'succeeded' && b.outputAssetId).map((b) => b.id);
      zip.pickMany(ids);
      all.notify(`Đã chọn ${ids.length} ${what} của lô. Tải chúng bằng nút "Tải xuống .zip" dưới danh sách.`);
    } catch (e) {
      all.notify(errorText(e, `Không tải được các ${what} của lô, hãy thử lại.`));
    }
  }
  // A multi-angle Run of all 7 horizontal views gets its 360 turntable video under its last card.
  const turntables = feature === 'multi_angle' ? turntableRuns(jobs) : new Map<string, TurntableRun>();
  // InvokeAI's queue count badge: the member's own jobs against the whole app's, so a wait reads as a busy queue rather than a stuck job.
  const mineQueued = all.jobs.filter((j) => j.status === 'queued').length;
  const mineRunning = all.jobs.filter((j) => j.status === 'submitting' || j.status === 'running').length;
  return (
    <aside className={feature ? 'tray history' : 'tray'} aria-label="Lượt tạo của tôi">
      <h2>Lượt tạo của tôi</h2>
      {queue && (mineQueued + mineRunning > 0 || queue.queued > 0) && (
        <p className="muted tray-queue">
          Của bạn: {mineRunning} đang chạy, {mineQueued} đang chờ · Cả hệ thống: {queue.running} đang chạy, {queue.queued} đang chờ
        </p>
      )}
      <CancelAllQueued jobs={all.jobs} refresh={refresh} />
      {workerOffline && <p className="warn">Máy xử lý đang tạm ngừng: chưa nhận được tín hiệu, lượt tạo sẽ chạy khi máy hoạt động lại.</p>}
      {failed && <LoadError text={!navigator.onLine ? 'Mất kết nối mạng. Sẽ cập nhật lại khi có mạng.' : loaded ? 'Không cập nhật được danh sách lượt tạo.' : 'Không tải được danh sách lượt tạo.'} onRetry={refresh} />}
      {loaded && jobs.length === 0 && (feature ? <HistoryEmpty feature={feature} /> : <p className="muted">Chưa có lượt tạo nào.</p>)}
      <ul>
        {jobs.map((j) =>
          feature ? (
            <Fragment key={j.id}>
              <HistoryCard job={j} isAdmin={isAdmin} select={zip.check(j.id, `${cardTitle(j)} ${fmtTime(j.createdAt)}`)} selectBatch={inBatch(j) ? () => void selectBatch(j) : undefined} onView={() => setViewing(j.id)} />
              {turntables.get(j.id) && <TurntableBlock run={turntables.get(j.id)!} />}
            </Fragment>
          ) : (
            <TrayItem key={j.id} job={j} isAdmin={isAdmin} />
          ),
        )}
      </ul>
      {viewed && (
        <ImageViewer
          src={`/api/assets/${viewed.outputAssetId}/content`}
          alt={cardTitle(viewed)}
          placeholder={`/api/assets/${viewed.posterAssetId ?? viewed.outputAssetId}/content`}
          downloadId={viewed.outputAssetId!}
          note={qcNote(viewed.qc)}
          onPrev={at > 0 ? () => setViewing(shown[at - 1]!.id) : undefined}
          onNext={at < shown.length - 1 ? () => setViewing(shown[at + 1]!.id) : undefined}
          onClose={() => setViewing(null)}
        />
      )}
      {/* Under the cards, so turning History into a tool row does not move them. */}
      {feature && jobs.some((j) => j.status === 'succeeded' && j.outputAssetId) && (
        <div className="zip-tools">
          {zip.toggle}
          {zip.bar}
        </div>
      )}
    </aside>
  );
}

/** Opens the "My jobs" drawer of a page without its own History: the active jobs as a count, and the sidebar's dot once a job finishes until the drawer is opened.
 * Shown twice by width (the top bar below 1024 px, the frame from it); both follow `open`, so their dots agree. */
function JobsButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const { jobs, lastFinished, loaded } = useJobs();
  const [seen, setSeen] = useState<number | null>(null); // the newest finish time the member has had the drawer open for
  if (loaded && (seen === null || open) && seen !== lastFinished) setSeen(lastFinished); // what finished before this page, or while the drawer is open, is no news
  const active = jobs.filter((j) => j.status === 'queued' || j.status === 'submitting' || j.status === 'running').length;
  const fresh = seen !== null && lastFinished > seen;
  return (
    <button type="button" className="jobs-open" aria-haspopup="dialog" aria-label={['Lượt tạo', active > 0 && `${active} đang chạy`, fresh && 'có kết quả mới'].filter(Boolean).join(', ')} onClick={onOpen}>
      <span className="jobs-open-icon">
        <Icon name="clock" size={16} />
        {fresh && <span className="nav-dot" />}
      </span>
      <span className="jobs-open-label">Lượt tạo</span>
      {active > 0 && <span className="jobs-open-count">{active}</span>}
    </button>
  );
}

function Toasts() {
  const { toasts, dismiss } = useJobs();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el?.showPopover) return;
    if (el.matches(':popover-open')) el.hidePopover();
    if (toasts.length > 0) el.showPopover(); // shown last, so above a dialog opened before it
  }, [toasts]);
  return (
    <div ref={ref} popover="manual" className="toasts" role="region" aria-label="Thông báo" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={t.ok ? 'toast' : 'toast toast-bad'}>
          <span>
            {t.text}
            {t.count && t.count > 1 && <span className="toast-count"> ×{t.count}</span>}
          </span>
          {t.href && !t.note && <Link href={t.href}>Xem</Link>}
          <button type="button" onClick={() => dismiss(t.id)} aria-label="Đóng thông báo">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * A thin bar along the top while any link of the app opens another page (Explore cards, Dùng lại, Dùng ví dụ này, the sidebar too), shown after 150 ms.
 * The App Router has no navigation events: a plain click on a same-site link to another address starts it, the new page showing (Next then sets the
 * address and a new history.state, also when a redirect lands back on the current address) or Back ends it, and it gives up after 15 s in case a link handled the click without navigating.
 */
function NavProgress() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let timer = 0;
    let poll = 0;
    const stop = () => {
      clearTimeout(timer);
      cancelAnimationFrame(poll);
      setOn(false);
    };
    const click = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download') || a.origin !== location.origin) return;
      if (a.pathname === location.pathname && a.search === location.search) return; // the same page, or only its #fragment
      const from = location.href;
      const state = history.state;
      stop();
      setOn(true);
      const watch = () => {
        // The router writes a new history.state each time a page commits, even when a redirect lands on the address already shown.
        if (location.href !== from || history.state !== state) return stop();
        poll = requestAnimationFrame(watch);
      };
      poll = requestAnimationFrame(watch);
      timer = window.setTimeout(stop, 15_000);
    };
    document.addEventListener('click', click, true); // capture: Next's Link cancels the click's default before the bubble phase
    window.addEventListener('popstate', stop);
    return () => {
      document.removeEventListener('click', click, true);
      window.removeEventListener('popstate', stop);
      stop();
    };
  }, []);
  return <div className="nav-progress" data-on={on} aria-hidden="true" />;
}

/** Centres a nav item's hint on its link. The hint sits against the sidebar so the scrolling nav cannot clip it, so its top follows the link only when the pointer or focus arrives (after the focus scroll). */
function placeHint(target: EventTarget) {
  const item = target instanceof Element ? target.closest<HTMLElement>('.nav-item') : null;
  const side = item?.closest('.sidebar');
  if (!item || !side) return;
  requestAnimationFrame(() => {
    const link = item.getBoundingClientRect();
    item.style.setProperty('--hint-top', `${link.top + link.height / 2 - side.getBoundingClientRect().top}px`); // the item is as tall as its link: the hint is out of flow
  });
}

/** The pages that show their own History tab instead of the "Lượt tạo" button and its drawer. */
const OWN_HISTORY = ['/create', '/try-on', '/image-generation', '/marketing-studio', '/analyze']; // an analysis is not a job: its page lists its own History

/** Explore, the Apps index and the Library give the full width to their grids (the Library already lists every result), and the Admin pages to their tables; the jobs show in Library and in the History tabs. */
const NO_TRAY = ['/explore', '/apps', '/library'];

/** The app pages have a History tab too; the coming-soon pages keep the tray. */
const hasOwnHistory = (path: string): boolean => {
  if (NO_TRAY.includes(path) || path.startsWith('/admin') || OWN_HISTORY.some((p) => path.startsWith(p))) return true;
  const app = path.startsWith('/apps/') ? appBySlug(path.split('/')[2]!) : undefined;
  return app !== undefined && !app.soon;
};

const PAGE_TITLES: [prefix: string, title: string][] = [
  ['/explore', 'Khám phá'],
  ['/try-on', 'Thử đồ'],
  ['/image-generation', 'Tạo ảnh'],
  ['/create', 'Tạo video'],
  ['/marketing-studio', 'Marketing Studio'],
  ['/analyze', 'Phân tích'],
  ['/apps', 'Ứng dụng'],
  ['/library', 'Thư viện'],
  ['/changelog', 'Có gì mới'],
  ['/tutorials', 'Hướng dẫn'],
  ['/feedback', 'Góp ý'],
  ['/admin', 'Quản trị'],
  ['/members', 'Thành viên'],
  ['/account', 'Phương thức đăng nhập'],
];

/**
 * The "Ứng dụng" row with a chevron that opens a sub-list of the apps behind it (Jewelry Try-On to Background Changer, as on the reference site), under the
 * "Tất cả ứng dụng" link; an app launched in the last NEW_DAYS days carries the New badge. The choice is kept in localStorage (closed until chosen, and always when storage is unavailable); the icon rail hides both.
 */
function AppsNav({ row, pathname }: { row: ReactNode; pathname: string }) {
  const listId = useId();
  const apps = appShortcuts(useSmartRemakeEnabled());
  const hydrated = useHydrated(); // the New badge reads the viewer's clock
  const [open, setOpen] = useState(false);
  useEffect(() => {
    try {
      setOpen(localStorage.getItem(APPS_OPEN_KEY) === '1');
    } catch {}
  }, []);
  function toggle() {
    try {
      localStorage.setItem(APPS_OPEN_KEY, open ? '0' : '1');
    } catch {}
    setOpen(!open);
  }
  const item = (href: string, text: string, current: boolean, isNew = false) => (
    <li key={href}>
      <Link href={href} aria-current={current ? 'page' : undefined}>
        {text}
        {isNew && (
          <span className="nav-badge" aria-hidden="true">
            Mới
          </span>
        )}
      </Link>
    </li>
  );
  return (
    <>
      <div className="nav-parent">
        {row}
        <button type="button" className="nav-toggle" aria-expanded={open} aria-controls={listId} aria-label="Ứng dụng nhanh" onClick={toggle}>
          <Icon name="down" size={16} />
        </button>
      </div>
      <ul id={listId} className="nav-sub" aria-label="Ứng dụng nhanh" hidden={!open}>
        {item('/apps', 'Tất cả ứng dụng', pathname === '/apps')}
        {apps.map((a) => item(`/apps/${a.slug}`, a.name, pathname === `/apps/${a.slug}`, hydrated && isNewApp(a)))}
      </ul>
    </>
  );
}

/**
 * The workspace switcher under the brand, for a user in two or more active workspaces (docs/WORKSPACES.md phase 3): marks the one this page acts in, and a
 * pick sets the browser's workspace (POST /api/me/workspace, which checks the membership) and reloads the page in it.
 */
function WorkspaceSwitcher({ current, workspaces }: { current: string; workspaces: { id: string; name: string; company: boolean }[] }) {
  const { notify } = useJobs();
  const pathname = usePathname();
  async function pick(id: string) {
    if (id === current) return;
    // shortcut: asks on every page with a form (OWN_HISTORY and the apps), not only when the form holds photos or choices, which the Shell cannot see; the reload loses them.
    const form = OWN_HISTORY.some((p) => pathname.startsWith(p)) || pathname.startsWith('/apps/');
    if (form && !(await confirmDialog({ title: 'Chuyển không gian làm việc?', body: 'Trang sẽ tải lại, nên ảnh đã chọn và các lựa chọn chưa chạy trên trang này sẽ mất.', confirmLabel: 'Chuyển' }))) return;
    try {
      await api('/api/me/workspace', sendJson('POST', { workspaceId: id }));
      window.location.reload();
    } catch (e) {
      // A tab another tab moved gets the reload dialog instead (WorkspaceChanged).
      if (!(e instanceof ApiError && e.status === 409)) notify('Không chuyển được không gian làm việc. Hãy thử lại.');
    }
  }
  return (
    <div className="ws-switch">
      <Select label="Không gian làm việc" icon="team" heading="Chuyển không gian làm việc" value={current} options={workspaces.map((w) => ({ value: w.id, label: w.name, ...(w.company ? { tag: 'Công ty' } : {}) }))} onChange={(id) => void pick(id)} />
    </div>
  );
}

/** A write this tab sent was refused because another tab switched the browser to another workspace (409 workspace_changed): offers the reload. */
function WorkspaceChanged() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(WORKSPACE_CHANGED_EVENT, show);
    return () => window.removeEventListener(WORKSPACE_CHANGED_EVENT, show);
  }, []);
  return (
    <Modal open={open} onClose={() => setOpen(false)} label="Đã đổi không gian làm việc" className="confirm">
      <h2>Đã đổi không gian làm việc</h2>
      <p>Bạn vừa chuyển sang không gian làm việc khác ở một tab khác, nên thao tác vừa rồi ở tab này chưa được lưu. Tải lại trang để làm tiếp trong không gian đang chọn.</p>
      <div className="actions">
        <button type="button" onClick={() => setOpen(false)}>
          Để sau
        </button>
        <button type="button" className="primary" onClick={() => window.location.reload()}>
          Tải lại trang
        </button>
      </div>
    </Modal>
  );
}

export function Shell({ userId, userName, isAdmin, workspace, workspaces = [], feedbackNew = 0, analyzeEnabled = false, account, larkPrompt = false, impersonating = false, changelog = [], tips = [], initialCollapsed, children }: { userId: string; userName: string; isAdmin: boolean; /** The workspace this page acts in: `owner` of it, `company` when it is the company's (a partner's hides company-only surfaces). */ workspace: { id: string; owner: boolean; company: boolean }; /** The user's active workspaces, for the switcher; `company` gets the fixed badge. */ workspaces?: { id: string; name: string; company: boolean }[]; feedbackNew?: number; analyzeEnabled?: boolean; account: Account; /** Show the once-a-day reminder to link Lark (lib/lark-prompt.ts). */ larkPrompt?: boolean; /** An Admin is signed in as this user (a session with impersonatedBy): shows the banner with the way out. */ impersonating?: boolean; /** The newest entries this user may read (lib/changelog-seen.ts), for the sidebar dot and the account menu's "Có gì mới?". */ changelog?: ChangeEntry[]; tips?: ChangeEntry[]; initialCollapsed: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const narrow = useMediaQuery(NARROW);
  const [open, setOpen] = useState(false); // the drawer, below 1024 px
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(initialCollapsed); // the icon rail, from 1024 px
  const [settings, setSettings] = useState<Section | null>(null); // the open Settings dialog's first section
  const [settingsUsed, setSettingsUsed] = useState(false); // once opened it stays mounted, so closing returns focus as before
  if (settings !== null && !settingsUsed) setSettingsUsed(true);
  const [guide, setGuide] = useState(false); // the "Chọn công cụ nào?" dialog
  const [palette, setPalette] = useState(false); // the quick search (command palette)
  const [mac, setMac] = useState(false); // after the first paint, so the server's Ctrl hint does not mismatch a Mac's ⌘
  const [jobsOpen, setJobsOpen] = useState(false); // the "Lượt tạo của tôi" drawer of a page without its own History
  const trayPage = !hasOwnHistory(pathname);
  const openGuide = useCallback(() => (setOpen(false), setGuide(true)), []);
  const [changelogDot, setChangelogDot] = useState(false); // entries the member has not seen: the red dot on the changelog item
  useEffect(() => {
    const sync = () => setChangelogDot(unseenEntries(changelog, loadSeen(changelog)).length > 0);
    sync();
    window.addEventListener(CHANGELOG_SEEN_EVENT, sync);
    return () => window.removeEventListener(CHANGELOG_SEEN_EVENT, sync);
  }, [changelog]);
  const [hintOff, setHintOff] = useState(false); // Esc hides a sidebar line until focus or the pointer moves on
  const link = (href: string, text: string, icon: IconName, current = pathname === href, badge?: string, hint?: string, dot = false) => {
    const a = (
      <Link key={href} href={href} aria-current={current ? 'page' : undefined} aria-describedby={hint ? `nav-hint-${icon}` : undefined} title={collapsed && !hint ? text : undefined}>
        <span className="nav-icon">
          <Icon name={icon} size={16} filled />
          {dot && <span className="nav-dot" aria-hidden="true" />}
        </span>
        <span className="nav-label">{text}</span>
        {dot && <span className="sr-only"> (có mục mới)</span>}
        {badge && <span className="nav-badge" aria-hidden="true">{badge}</span>}
      </Link>
    );
    if (!hint) return a;
    // Beside the link, not in it, so the link's name stays the page's name.
    return (
      <div key={href} className="nav-item">
        {a}
        <span className="nav-hint">
          <strong>{text}</strong>
          <span id={`nav-hint-${icon}`}>{hint}</span>
        </span>
      </div>
    );
  };
  function toggleRail() {
    document.cookie = `${COLLAPSED_COOKIE}=${collapsed ? '0' : '1'}; path=/; max-age=31536000; samesite=lax`;
    setCollapsed(!collapsed);
  }

  useEffect(() => {
    setMac(isMac());
    const onKey = (e: KeyboardEvent) => {
      if (isPaletteShortcut(e, isMac())) {
        e.preventDefault(); // not the browser's own search box
        if (e.repeat || document.querySelector('dialog[open]:not(.palette)')) return; // held down it would flicker; over another dialog it would leave that one open behind the page it opens
        setOpen(false); // the phone drawer, as the sidebar row does
        setPalette((p) => !p);
        return;
      }
      if (!isSettingsShortcut(e, isMac()) || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      setSettings('profile');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => (setOpen(false), setJobsOpen(false)), [pathname]); // a link in the jobs drawer (Xem trong Thư viện, Dùng lại) closes it too
  useEffect(() => {
    if (!narrow) setOpen(false); // the drawer is for narrow screens only
  }, [narrow]);
  useEffect(() => {
    if (!open) return;
    sidebar.current?.querySelector<HTMLElement>('nav a')?.focus();
    document.body.style.overflow = 'hidden'; // the page behind the drawer does not scroll
    // Esc inside a dialog opened from the drawer (Settings) closes only that dialog.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('dialog')) && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = '';
      document.removeEventListener('keydown', onKey);
      menuButton.current?.focus(); // runs once the drawer has closed and the page is no longer inert
    };
  }, [open]);

  const current = (href: string) => (href.startsWith('/admin') ? pathname.startsWith('/admin') : pathname === href || pathname.startsWith(`${href}/`));
  const accountMenu = (variant: 'chip' | 'avatar') => (
    <AccountMenu name={userName} email={account.email} color={userAvatarColor(userName, account.avatarColor)} variant={variant} onSettings={setSettings} news={changelog.slice(0, 3)} />
  );
  const hydrated = useHydrated(); // the New badge reads the viewer's clock, so the server leaves it out
  const groups = navGroups(isAdmin, feedbackNew, analyzeEnabled, workspace.owner && !workspace.company, hydrated ? Date.now() : undefined);
  // An app page is named by its app (Smart Remake), the other pages by PAGE_TITLES; the tab title carries the same name.
  const page = (pathname.startsWith('/apps/') ? appBySlug(pathname.split('/')[2]!)?.name : undefined) ?? PAGE_TITLES.find(([prefix]) => pathname.startsWith(prefix))?.[1];
  const title = page ?? 'Creative Video Studio';
  return (
    <JobsProvider userId={userId} page={page}>
      <AdminContext value={isAdmin}>
        <OpenToolGuide value={openGuide}>
          <div className="app" data-collapsed={collapsed}>
            <a className="skip-link" href="#main" inert={narrow && open}>
              Bỏ qua đến nội dung
            </a>
            <NavProgress />
            <div className="scrim" data-open={open} onClick={() => setOpen(false)} aria-hidden="true" />
            <div
              ref={sidebar}
              className="sidebar"
              id="sidebar"
              data-open={open}
              role={narrow && open ? 'dialog' : undefined}
              aria-modal={narrow && open ? true : undefined}
              aria-label={narrow && open ? 'Menu' : undefined}
              onClick={(e) => e.target instanceof Element && e.target.closest('a') && setOpen(false)} // any link, even to the page already open
            >
              <div className="brand">
                <span className="logo" aria-hidden="true">
                  <VetLogo size={28} />
                </span>
                <strong>Video Studio</strong>
                <span className="brand-tools">
                  <button type="button" className="rail-toggle" aria-label="Thu gọn thanh bên" title="Thu gọn thanh bên" aria-pressed={collapsed} onClick={toggleRail}>
                    <Icon name="panel" size={16} />
                  </button>
                </span>
                <button type="button" className="drawer-close" aria-label="Đóng menu" onClick={() => setOpen(false)}>
                  <Icon name="x" size={16} />
                </button>
              </div>
              {workspaces.length > 1 && <WorkspaceSwitcher current={workspace.id} workspaces={workspaces} />}
              <nav aria-label="Điều hướng chính" data-hint-off={hintOff || undefined} onKeyDown={(e) => e.key === 'Escape' && setHintOff(true)} onFocus={(e) => (setHintOff(false), placeHint(e.target))} onPointerOver={(e) => (hintOff && setHintOff(false), placeHint(e.target))}>
                {groups.map((g, i) => (
                  <div key={g.label ?? 'home'} className="nav-group" role={g.label ? 'group' : undefined} aria-labelledby={g.label ? `nav-group-${i}` : undefined}>
                    {g.label && (
                      <div className="nav-group-head">
                        <p className="nav-group-label" id={`nav-group-${i}`}>
                          {g.label}
                        </p>
                        {g.items.some((n) => n.hint) && <ToolGuideButton className="nav-guide">Chọn công cụ nào?</ToolGuideButton>}
                      </div>
                    )}
                    {g.items.map((n) => {
                      const row = link(n.href, n.text, n.icon, current(n.href), n.badge, n.hint, n.href === '/changelog' && changelogDot);
                      return n.href === '/apps' ? <AppsNav key={n.href} row={row} pathname={pathname} /> : row;
                    })}
                    {!g.label && (
                      <button type="button" className="nav-search" aria-haspopup="dialog" aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} title={collapsed ? `Tìm nhanh (${mac ? '⌘K' : 'Ctrl+K'})` : undefined} onClick={() => (setOpen(false), setPalette(true))}>
                        <span className="nav-icon">
                          <Icon name="search" size={16} />
                        </span>
                        <span className="nav-label">Tìm nhanh</span>
                        <kbd className="nav-kbd" aria-hidden="true">
                          {mac ? '⌘K' : 'Ctrl K'}
                        </kbd>
                      </button>
                    )}
                  </div>
                ))}
              </nav>
              {accountMenu('chip')}
            </div>
            {settingsUsed && <SettingsDialog open={settings !== null} onClose={() => setSettings(null)} userName={userName} account={account} start={settings ?? 'profile'} />}
            {trayPage && (
              <Modal open={jobsOpen} onClose={() => setJobsOpen(false)} label="Lượt tạo của tôi" className="jobs-drawer">
                <Tray />
              </Modal>
            )}
            <div className="content" inert={narrow && open}>
              {impersonating && <ImpersonationBanner name={userName} />}
              <header className="topbar">
                <button ref={menuButton} type="button" className="menu-button" aria-label="Mở menu" aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen(true)}>
                  <Icon name="menu" size={20} />
                </button>
                <strong>{title}</strong>
                {trayPage && <JobsButton open={jobsOpen} onOpen={() => setJobsOpen(true)} />}
                {accountMenu('avatar')}
              </header>
              {isAdmin && workspace.company && <FalLowNotice />}
              {larkPrompt && <LarkLinkPrompt />}
              {!impersonating && <RatingPrompt />}
              {!impersonating && <ChangelogTip entries={tips} pathname={pathname} />}
              <div className="frame">
                {trayPage && <JobsButton open={jobsOpen} onOpen={() => setJobsOpen(true)} />}
                <main id="main" tabIndex={-1}>{children}</main>
              </div>
            </div>
            <Toasts />
          </div>
          <ToolGuide open={guide} onClose={() => setGuide(false)} analyzeEnabled={analyzeEnabled} />
          <CommandPalette open={palette} onClose={() => setPalette(false)} pages={groups.flatMap((g) => g.items)} mac={mac} />
          <ConfirmHost />
          <TemplateBlanksHost />
          <WorkspaceChanged />
        </OpenToolGuide>
      </AdminContext>
    </JobsProvider>
  );
}
