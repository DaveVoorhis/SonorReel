import { describe, expect, it } from 'vitest';
import type { RenderRecord } from '@sonorreel/shared';
import { buildClipFadeFilters } from '../services/assemblyService.js';
import { sortRendersNewestFirst } from '../storage/projectStore.js';

describe('buildClipFadeFilters', () => {
  it('returns no filters when transitions are disabled', () => {
    expect(
      buildClipFadeFilters({
        targetDurationSec: 6,
        fps: 24,
        includeTransitions: false,
        transitionIn: 'fade-from-black',
        transitionDurationSec: 1,
        transitionOut: 'fade-to-white',
        transitionOutDurationSec: 1,
      }),
    ).toEqual([]);
  });

  it('builds fade-from-black and fade-from-white filters', () => {
    expect(
      buildClipFadeFilters({
        targetDurationSec: 6,
        fps: 24,
        includeTransitions: true,
        transitionIn: 'fade-from-black',
        transitionDurationSec: 1.2,
      }),
    ).toEqual(['fade=t=in:st=0:d=1.2000:color=black']);

    expect(
      buildClipFadeFilters({
        targetDurationSec: 6,
        fps: 24,
        includeTransitions: true,
        transitionIn: 'fade-from-white',
        transitionDurationSec: 0.8,
      }),
    ).toEqual(['fade=t=in:st=0:d=0.8000:color=white']);
  });

  it('builds fade-to-black and fade-to-white filters reaching pure color on the last frame', () => {
    const blackOut = buildClipFadeFilters({
      targetDurationSec: 6,
      fps: 24,
      includeTransitions: true,
      transitionIn: 'cut',
      transitionDurationSec: 0,
      transitionOut: 'fade-to-black',
      transitionOutDurationSec: 1,
    });
    expect(blackOut).toEqual([`fade=t=out:st=5.0000:d=${(1 - 1 / 24).toFixed(4)}:color=black`]);

    const whiteOut = buildClipFadeFilters({
      targetDurationSec: 6,
      fps: 30,
      includeTransitions: true,
      transitionIn: 'cut',
      transitionDurationSec: 0,
      transitionOut: 'fade-to-white',
      transitionOutDurationSec: 0.8,
    });
    expect(whiteOut).toEqual([`fade=t=out:st=5.2000:d=${(0.8 - 1 / 30).toFixed(4)}:color=white`]);
  });

  it('returns no fade filters for cut and xfade transitions when transitionOut is none', () => {
    for (const transitionIn of [
      'cut',
      'crossfade',
      'fade-black',
      'fade-white',
      'wipe-left',
      'wipe-right',
      'dissolve',
    ] as const) {
      expect(
        buildClipFadeFilters({
          targetDurationSec: 6,
          fps: 24,
          includeTransitions: true,
          transitionIn,
          transitionDurationSec: transitionIn === 'cut' ? 0 : 0.6,
          transitionOut: 'none',
          transitionOutDurationSec: 0,
        }),
      ).toEqual([]);
    }
  });

  it('clamps combined fade-in and fade-out durations to 45% each so they never overlap', () => {
    const filters = buildClipFadeFilters({
      targetDurationSec: 2,
      fps: 24,
      includeTransitions: true,
      transitionIn: 'fade-from-black',
      transitionDurationSec: 1.5,
      transitionOut: 'fade-to-white',
      transitionOutDurationSec: 1.5,
    });
    expect(filters).toEqual([
      'fade=t=in:st=0:d=0.9000:color=black',
      `fade=t=out:st=1.1000:d=${(0.9 - 1 / 24).toFixed(4)}:color=white`,
    ]);
  });
});

describe('sortRendersNewestFirst', () => {
  it('sorts renders with the most recent timestamp first without mutating input', () => {
    const base: Omit<RenderRecord, 'id' | 'filename' | 'createdAt'> = {
      durationSec: 12,
      resolution: '720p',
      fps: 24,
      burnLyrics: false,
      includeTransitions: true,
      fileSizeBytes: 1024,
    };
    const input: RenderRecord[] = [
      { ...base, id: 'old', filename: 'old.mp4', createdAt: '2026-12-30T10:00:00.000Z' },
      { ...base, id: 'newest', filename: 'newest.mp4', createdAt: '2027-01-01T00:20:00.000Z' },
      { ...base, id: 'mid', filename: 'mid.mp4', createdAt: '2026-12-31T15:30:00.000Z' },
    ];
    const sorted = sortRendersNewestFirst(input);
    expect(sorted.map((r) => r.id)).toEqual(['newest', 'mid', 'old']);
    expect(input.map((r) => r.id)).toEqual(['old', 'newest', 'mid']);
  });
});
