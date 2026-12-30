// The price and model of a custom app's run page (components/CustomAppForm.tsx), read from the model lists the app's own pair of duplicate models appears in.
import { useEffect, useState } from 'react';
import { extraImagesUsd } from '@cvs/core/models';
import type { ImageModel } from '@/components/image-tools';
import { api } from './api';
import type { CustomAppConfig, CustomAppSettings } from './custom-apps';

/** `row` is the listed model of the app's pair with its price of one run, and whether it refuses a photo with a real person in it; null when no row of the pair is enabled. */
export interface AppPrice {
  loading: boolean;
  failed: boolean;
  row: { label: string; usd: string; noPeople?: boolean } | null;
}

interface VideoModel {
  id: string;
  label: string;
  estimateUsd: string;
  audioEstimateUsd: string | null;
  noPeople?: boolean;
}

/** The listed row of the app's pair and the price of one run with the app's inputs, as the server reserves it. Null when no
 * row of the pair is listed, or an image row has no price for the app's resolution: the page then says the model is off instead of showing $0.00. */
export function appPrice(feature: string, models: (VideoModel | ImageModel)[], custom: Pick<CustomAppSettings, 'modelIds' | 'inputCount' | 'audio' | 'resolution' | 'quality' | 'thinking'>): AppPrice['row'] {
  const m = models.find((x) => custom.modelIds.includes(x.id));
  if (!m) return null;
  if (feature === 'video') {
    const v = m as VideoModel;
    return { label: v.label, usd: (custom.audio === 'on' && v.audioEstimateUsd) || v.estimateUsd, noPeople: v.noPeople };
  }
  const i = m as ImageModel;
  const size = custom.resolution ?? i.resolutions[0] ?? '';
  const usd = (custom.quality && i.qualityPrices[custom.quality]?.[size]) || (custom.thinking && i.thinkingPrices[custom.thinking]?.[size]) || i.prices[size];
  return usd ? { label: i.label, usd: (Number(usd) + extraImagesUsd(i.extraImageUsd, custom.inputCount)).toFixed(4) } : null;
}

/** `ids` are the photos on the form so far: some video models bill an image by its shape. A change of them asks again, and the price is `loading` until that answer. */
export function useAppPrice(app: Pick<CustomAppConfig, 'feature' | 'custom'>, ids: string[]): AppPrice {
  const { modelIds, ratio, durationSec, inputCount, audio, resolution, quality, thinking } = app.custom;
  const named = app.feature === 'video' ? ids.join(',') : '';
  const [state, setState] = useState<AppPrice & { named: string }>({ named, loading: true, failed: false, row: null });
  useEffect(() => {
    let stale = false;
    const list =
      app.feature === 'video'
        ? `/api/models?feature=video&ratio=${encodeURIComponent(ratio)}&durationSec=${durationSec}${named && `&imageIds=${named}`}&images=${inputCount}`
        : '/api/image-models?feature=image';
    api<{ models: (VideoModel | ImageModel)[] }>(list).then(
      (r) => !stale && setState({ named, loading: false, failed: false, row: appPrice(app.feature, r.models, { modelIds, inputCount, audio, resolution, quality, thinking }) }),
      () => !stale && setState({ named, loading: false, failed: true, row: null }),
    );
    return () => {
      stale = true;
    };
  }, [app.feature, named, modelIds, ratio, durationSec, inputCount, audio, resolution, quality, thinking]);
  return state.named === named ? state : { ...state, loading: true };
}
