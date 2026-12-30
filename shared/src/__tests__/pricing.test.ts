import { describe, expect, it } from 'vitest';
import {
  estimateProjectCost,
  formatMoney,
  getPerSecondRate,
  lookupVeoRate,
  resolveCurrencyRate,
} from '../pricing.js';
import type { Project } from '../types.js';

describe('Veo 3.1 pricing', () => {
  it('matches exact Veo 3.1 per-second rates for all tiers and resolutions', () => {
    // Video-only (Vertex AI)
    expect(lookupVeoRate('lite', '720p', false).ratePerSec).toBe(0.03);
    expect(lookupVeoRate('lite', '1080p', false).ratePerSec).toBe(0.05);
    expect(lookupVeoRate('fast', '720p', false).ratePerSec).toBe(0.08);
    expect(lookupVeoRate('fast', '1080p', false).ratePerSec).toBe(0.1);
    expect(lookupVeoRate('fast', '4k', false).ratePerSec).toBe(0.25);
    expect(lookupVeoRate('standard', '720p', false).ratePerSec).toBe(0.2);
    expect(lookupVeoRate('standard', '1080p', false).ratePerSec).toBe(0.2);
    expect(lookupVeoRate('standard', '4k', false).ratePerSec).toBe(0.4);

    // With audio (Gemini API / Vertex with audio)
    expect(lookupVeoRate('lite', '720p', true).ratePerSec).toBe(0.05);
    expect(lookupVeoRate('lite', '1080p', true).ratePerSec).toBe(0.08);
    expect(lookupVeoRate('fast', '720p', true).ratePerSec).toBe(0.1);
    expect(lookupVeoRate('fast', '1080p', true).ratePerSec).toBe(0.12);
    expect(lookupVeoRate('fast', '4k', true).ratePerSec).toBe(0.3);
    expect(lookupVeoRate('standard', '720p', true).ratePerSec).toBe(0.4);
    expect(lookupVeoRate('standard', '1080p', true).ratePerSec).toBe(0.4);
    expect(lookupVeoRate('standard', '4k', true).ratePerSec).toBe(0.6);
  });

  it('flags Lite 4K as clamped to 1080p', () => {
    const res = lookupVeoRate('lite', '4k', false);
    expect(res.clampedFrom4k).toBe(true);
    expect(res.effectiveResolution).toBe('1080p');
    expect(res.ratePerSec).toBe(0.05);
  });

  it('computes 240s Standard 1080p video-only = $48 and with-audio = $96, mock = $0', () => {
    expect(getPerSecondRate('standard', '1080p', false, 'veo-vertex') * 240).toBeCloseTo(48, 2);
    expect(getPerSecondRate('standard', '1080p', false, 'veo-gemini') * 240).toBeCloseTo(96, 2);
    expect(getPerSecondRate('standard', '1080p', true, 'mock') * 240).toBe(0);

    const project: Project = {
      id: 'p1',
      name: '4min song',
      createdAt: '',
      updatedAt: '',
      audio: {
        originalName: 'song.wav',
        filename: 'song.wav',
        mimeType: 'audio/wav',
        durationSec: 240,
        sampleRate: 44100,
        channels: 2,
        peaksFilename: 'peaks.json',
      },
      styleBible: {
        visualStyle: '',
        colorPalette: '',
        cinematography: '',
        negativePrompt: '',
        aspectRatio: '16:9',
        defaultResolution: '1080p',
        defaultTier: 'standard',
        generateAudio: false,
      },
      assets: [],
      scenes: Array.from({ length: 30 }, (_, i) => ({
        id: `s-${i}`,
        title: `Scene ${i + 1}`,
        startSec: i * 8,
        endSec: (i + 1) * 8,
        lyrics: '',
        description: '',
        mood: '',
        cameraMove: 'static' as const,
        transitionIn: 'cut' as const,
        transitionDurationSec: 0,
        assetIds: [],
        continuityFromPrevious: false,
        shots: [
          {
            id: `sh-${i}`,
            index: 0,
            targetDurationSec: 8,
            requestDurationSec: 8 as const,
            continuityMode: 'independent' as const,
            keyframeTakes: [],
            clipTakes: [],
          },
        ],
      })),
      renders: [],
    };

    const vertexCost = estimateProjectCost(project, 'veo-vertex');
    expect(vertexCost.totalGeneratedSeconds).toBe(240);
    expect(vertexCost.totalEstimatedUsd).toBeCloseTo(48, 2);
    expect(vertexCost.byTierComparison.standardVideoOnly).toBeCloseTo(48, 2);
    expect(vertexCost.byTierComparison.standardWithAudio).toBeCloseTo(96, 2);

    const mockCost = estimateProjectCost(project, 'mock');
    expect(mockCost.totalEstimatedUsd).toBe(0);
    expect(mockCost.byTierComparison.standardVideoOnly).toBeCloseTo(48, 2);
  });

  it('resolves display currency rates and formats converted amounts including zero-decimal currencies', () => {
    const rates = { USD: 1, GBP: 0.7875, EUR: 0.94, JPY: 162.5 };

    expect(resolveCurrencyRate('USD', rates)).toEqual({
      currency: 'USD',
      rate: 1,
      isCustom: false,
      available: true,
    });
    expect(resolveCurrencyRate('gbp', rates)).toEqual({
      currency: 'GBP',
      rate: 0.7875,
      isCustom: false,
      available: true,
    });
    expect(resolveCurrencyRate('GBP', rates, 0.8)).toEqual({
      currency: 'GBP',
      rate: 0.8,
      isCustom: true,
      available: true,
    });
    expect(resolveCurrencyRate('ZZZ', rates)).toEqual({
      currency: 'USD',
      rate: 1,
      isCustom: false,
      available: false,
    });

    expect(formatMoney(10, { currency: 'USD', rate: 1 })).toBe('$10.00');
    expect(formatMoney(10, { currency: 'GBP', rate: 0.7875 })).toBe('£7.88');
    expect(formatMoney(10, { currency: 'EUR', rate: 0.94 })).toBe('€9.40');
    expect(formatMoney(10, { currency: 'JPY', rate: 162.5 })).toBe('¥1,625');
  });
});
