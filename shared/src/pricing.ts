import type {
  CurrencyDisplayConfig,
  Project,
  ProviderId,
  Resolution,
  Scene,
  Shot,
  VeoTier,
} from './types.js';

export const VEO_PRICING_PER_SEC: {
  videoOnly: Record<VeoTier, Partial<Record<Resolution, number>>>;
  withAudio: Record<VeoTier, Partial<Record<Resolution, number>>>;
} = {
  videoOnly: {
    lite: { '720p': 0.03, '1080p': 0.05 },
    fast: { '720p': 0.08, '1080p': 0.1, '4k': 0.25 },
    standard: { '720p': 0.2, '1080p': 0.2, '4k': 0.4 },
  },
  withAudio: {
    lite: { '720p': 0.05, '1080p': 0.08 },
    fast: { '720p': 0.1, '1080p': 0.12, '4k': 0.3 },
    standard: { '720p': 0.4, '1080p': 0.4, '4k': 0.6 },
  },
};

export const KEYFRAME_IMAGE_COST_USD = 0.03;

export interface RateLookupResult {
  ratePerSec: number;
  effectiveResolution: Resolution;
  clampedFrom4k: boolean;
}

export function lookupVeoRate(
  tier: VeoTier,
  resolution: Resolution,
  withAudio: boolean,
): RateLookupResult {
  const table = withAudio ? VEO_PRICING_PER_SEC.withAudio : VEO_PRICING_PER_SEC.videoOnly;
  const tierTable = table[tier];
  const direct = tierTable[resolution];
  if (typeof direct === 'number') {
    return {
      ratePerSec: direct,
      effectiveResolution: resolution,
      clampedFrom4k: false,
    };
  }
  // Lite does not support 4K; fall back to 1080p and flag warning.
  return {
    ratePerSec: tierTable['1080p'] ?? 0.05,
    effectiveResolution: '1080p',
    clampedFrom4k: resolution === '4k',
  };
}

export function getPerSecondRate(
  tier: VeoTier,
  resolution: Resolution,
  withAudio: boolean,
  provider: ProviderId,
): number {
  if (provider === 'mock') return 0;
  // Gemini API Veo rates always include audio billing.
  const effectiveWithAudio = provider === 'veo-gemini' ? true : withAudio;
  return lookupVeoRate(tier, resolution, effectiveWithAudio).ratePerSec;
}

export function resolveEffectiveTier(scene: Scene, project: Project): VeoTier {
  return scene.tierOverride ?? project.styleBible.defaultTier;
}

export function estimateShotCost(
  shot: Shot,
  scene: Scene,
  project: Project,
  provider: ProviderId,
): { costUsd: number; ratePerSec: number; clampedFrom4k: boolean; durationSec: number } {
  const tier = resolveEffectiveTier(scene, project);
  const res = project.styleBible.defaultResolution;
  const withAudio = provider === 'veo-gemini' ? true : project.styleBible.generateAudio;
  const durationSec = shot.requestDurationSec;

  if (provider === 'mock') {
    const info = lookupVeoRate(tier, res, withAudio);
    return { costUsd: 0, ratePerSec: 0, clampedFrom4k: info.clampedFrom4k, durationSec };
  }

  const info = lookupVeoRate(tier, res, withAudio);
  return {
    costUsd: roundUsd(info.ratePerSec * durationSec),
    ratePerSec: info.ratePerSec,
    clampedFrom4k: info.clampedFrom4k,
    durationSec,
  };
}

export interface ProjectCostBreakdown {
  provider: ProviderId;
  totalEstimatedUsd: number;
  totalGeneratedSeconds: number;
  actualSpentUsd: number;
  has4kLiteWarning: boolean;
  keyframeEstimateUsd: number;
  byTierComparison: {
    liteVideoOnly: number;
    fastVideoOnly: number;
    standardVideoOnly: number;
    standardWithAudio: number;
    liteWithAudio: number;
    fastWithAudio: number;
  };
  perScene: Array<{
    sceneId: string;
    title: string;
    tier: VeoTier;
    estimatedUsd: number;
    actualUsd: number;
    plannedSeconds: number;
    shotCount: number;
  }>;
}

export function estimateProjectCost(project: Project, provider: ProviderId): ProjectCostBreakdown {
  const res = project.styleBible.defaultResolution;
  let totalEstimatedUsd = 0;
  let totalGeneratedSeconds = 0;
  let actualSpentUsd = 0;
  let has4kLiteWarning = false;
  let totalShots = 0;

  const perScene = project.scenes.map((scene) => {
    const tier = resolveEffectiveTier(scene, project);
    let sceneEstimatedUsd = 0;
    let sceneActualUsd = 0;
    let plannedSeconds = 0;

    for (const shot of scene.shots) {
      totalShots += 1;
      plannedSeconds += shot.requestDurationSec;
      const est = estimateShotCost(shot, scene, project, provider);
      sceneEstimatedUsd += est.costUsd;
      if (est.clampedFrom4k) has4kLiteWarning = true;

      for (const take of shot.keyframeTakes) {
        sceneActualUsd += take.costUsd;
      }
      for (const take of shot.clipTakes) {
        sceneActualUsd += take.costUsd;
      }
    }

    totalEstimatedUsd += sceneEstimatedUsd;
    totalGeneratedSeconds += plannedSeconds;
    actualSpentUsd += sceneActualUsd;

    return {
      sceneId: scene.id,
      title: scene.title,
      tier,
      estimatedUsd: roundUsd(sceneEstimatedUsd),
      actualUsd: roundUsd(sceneActualUsd),
      plannedSeconds,
      shotCount: scene.shots.length,
    };
  });

  const comparisonSeconds =
    totalGeneratedSeconds > 0
      ? totalGeneratedSeconds
      : Math.max(0, Math.round(project.audio?.durationSec ?? 0));

  const resForComparison = res;

  return {
    provider,
    totalEstimatedUsd: roundUsd(totalEstimatedUsd),
    totalGeneratedSeconds,
    actualSpentUsd: roundUsd(actualSpentUsd),
    has4kLiteWarning,
    keyframeEstimateUsd:
      provider === 'mock' ? 0 : roundUsd(totalShots * KEYFRAME_IMAGE_COST_USD),
    byTierComparison: {
      liteVideoOnly: roundUsd(lookupVeoRate('lite', resForComparison, false).ratePerSec * comparisonSeconds),
      fastVideoOnly: roundUsd(lookupVeoRate('fast', resForComparison, false).ratePerSec * comparisonSeconds),
      standardVideoOnly: roundUsd(lookupVeoRate('standard', resForComparison, false).ratePerSec * comparisonSeconds),
      liteWithAudio: roundUsd(lookupVeoRate('lite', resForComparison, true).ratePerSec * comparisonSeconds),
      fastWithAudio: roundUsd(lookupVeoRate('fast', resForComparison, true).ratePerSec * comparisonSeconds),
      standardWithAudio: roundUsd(lookupVeoRate('standard', resForComparison, true).ratePerSec * comparisonSeconds),
    },
    perScene,
  };
}

export const POPULAR_CURRENCIES: Array<{ code: string; name: string }> = [
  { code: 'USD', name: 'US Dollar' },
  { code: 'GBP', name: 'British Pound' },
  { code: 'EUR', name: 'Euro' },
  { code: 'CAD', name: 'Canadian Dollar' },
  { code: 'AUD', name: 'Australian Dollar' },
  { code: 'NZD', name: 'New Zealand Dollar' },
  { code: 'CHF', name: 'Swiss Franc' },
  { code: 'JPY', name: 'Japanese Yen' },
  { code: 'INR', name: 'Indian Rupee' },
  { code: 'SEK', name: 'Swedish Krona' },
  { code: 'NOK', name: 'Norwegian Krone' },
  { code: 'DKK', name: 'Danish Krone' },
  { code: 'SGD', name: 'Singapore Dollar' },
  { code: 'HKD', name: 'Hong Kong Dollar' },
  { code: 'MXN', name: 'Mexican Peso' },
  { code: 'BRL', name: 'Brazilian Real' },
  { code: 'PLN', name: 'Polish Zloty' },
  { code: 'ZAR', name: 'South African Rand' },
  { code: 'KRW', name: 'South Korean Won' },
];

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'HUF', 'ISK', 'IDR', 'VND', 'CLP']);

export function resolveCurrencyRate(
  currency: string,
  rates: Record<string, number> | null | undefined,
  customFxRate?: number | null,
): CurrencyDisplayConfig {
  const normalized = (currency || 'USD').trim().toUpperCase();
  const code = /^[A-Z]{3}$/.test(normalized) ? normalized : 'USD';

  if (code === 'USD') {
    return { currency: 'USD', rate: 1, isCustom: false, available: true };
  }

  if (typeof customFxRate === 'number' && Number.isFinite(customFxRate) && customFxRate > 0) {
    return { currency: code, rate: customFxRate, isCustom: true, available: true };
  }

  const lookedUp = rates?.[code];
  if (typeof lookedUp === 'number' && Number.isFinite(lookedUp) && lookedUp > 0) {
    return { currency: code, rate: lookedUp, isCustom: false, available: true };
  }

  return { currency: 'USD', rate: 1, isCustom: false, available: false };
}

export function formatMoney(
  amountUsd: number,
  config?: Pick<CurrencyDisplayConfig, 'currency' | 'rate'>,
): string {
  const currency = config?.currency || 'USD';
  const rate = config?.rate && Number.isFinite(config.rate) && config.rate > 0 ? config.rate : 1;
  const converted = amountUsd * rate;
  const digits = ZERO_DECIMAL_CURRENCIES.has(currency) ? 0 : 2;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(converted);
  } catch {
    return `${currency} ${converted.toFixed(digits)}`;
  }
}

export function roundUsd(amount: number): number {
  return Math.round(amount * 10000) / 10000;
}

export function formatUsd(amount: number): string {
  return formatMoney(amount, { currency: 'USD', rate: 1 });
}
