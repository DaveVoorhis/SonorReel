import { describe, expect, it } from 'vitest';
import { planShotSlots, reconcileSceneShots } from '../shotPlanner.js';
import type { Scene, StyleBible } from '../types.js';

const baseStyle: StyleBible = {
  visualStyle: 'Cyberpunk noir',
  colorPalette: 'Cyan and amber',
  cinematography: '35mm anamorphic',
  negativePrompt: 'blurry',
  aspectRatio: '16:9',
  defaultResolution: '720p',
  defaultTier: 'fast',
  generateAudio: false,
};

describe('planShotSlots', () => {
  it('picks 4/6/8s durations at 720p without reference images', () => {
    expect(planShotSlots(3.5, { resolution: '720p', hasReferenceImages: false })).toEqual([
      { targetDurationSec: 3.5, requestDurationSec: 4 },
    ]);
    expect(planShotSlots(6, { resolution: '720p', hasReferenceImages: false })).toEqual([
      { targetDurationSec: 6, requestDurationSec: 6 },
    ]);
    expect(planShotSlots(7.5, { resolution: '720p', hasReferenceImages: false })).toEqual([
      { targetDurationSec: 7.5, requestDurationSec: 8 },
    ]);
  });

  it('splits 14s cleanly into 8s + 6s at 720p without refs', () => {
    const slots = planShotSlots(14, { resolution: '720p', hasReferenceImages: false });
    expect(slots).toEqual([
      { targetDurationSec: 8, requestDurationSec: 8 },
      { targetDurationSec: 6, requestDurationSec: 6 },
    ]);
  });

  it('avoids tiny orphan tails (<1.5s)', () => {
    const slots = planShotSlots(9, { resolution: '720p', hasReferenceImages: false });
    expect(slots.length).toBe(2);
    expect(slots[0].targetDurationSec).toBeGreaterThanOrEqual(4);
    expect(slots[1].targetDurationSec).toBeGreaterThanOrEqual(4);
    expect(slots.reduce((s, x) => s + x.targetDurationSec, 0)).toBeCloseTo(9, 3);
  });

  it('locks requestDurationSec to 8s for 1080p or when reference images are attached', () => {
    const hd = planShotSlots(6, { resolution: '1080p', hasReferenceImages: false });
    expect(hd).toEqual([{ targetDurationSec: 6, requestDurationSec: 8 }]);

    const refs = planShotSlots(12, { resolution: '720p', hasReferenceImages: true });
    expect(refs).toEqual([
      { targetDurationSec: 6, requestDurationSec: 8 },
      { targetDurationSec: 6, requestDurationSec: 8 },
    ]);
  });
});

describe('reconcileSceneShots', () => {
  it('preserves existing takes and marks resized shots stale instead of deleting them', () => {
    let counter = 0;
    const makeId = () => `shot-${++counter}`;
    const scene: Scene = {
      id: 'scene-1',
      title: 'Verse 1',
      startSec: 0,
      endSec: 12,
      lyrics: 'Walking in neon rain',
      description: 'Wide shot',
      mood: 'moody',
      cameraMove: 'slow-push-in',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'existing-0',
          index: 0,
          targetDurationSec: 6,
          requestDurationSec: 6,
          continuityMode: 'independent',
          keyframeTakes: [
            {
              id: 'kf-1',
              kind: 'keyframe',
              filename: 'kf-1.png',
              provider: 'mock',
              tier: 'fast',
              resolution: '720p',
              promptUsed: 'test',
              costUsd: 0,
              seed: 42,
              createdAt: new Date().toISOString(),
            },
          ],
          activeKeyframeTakeId: 'kf-1',
          clipTakes: [],
        },
      ],
    };

    const reconciled = reconcileSceneShots(scene, baseStyle, makeId);
    expect(reconciled).toHaveLength(2);
    expect(reconciled[0].id).toBe('existing-0');
    expect(reconciled[0].keyframeTakes).toHaveLength(1);
    expect(reconciled[0].stale).toBe(true); // resized from 6s -> 8s
    expect(reconciled[1].id).toBe('shot-1');
    expect(reconciled[1].targetDurationSec).toBe(4);
  });
});
