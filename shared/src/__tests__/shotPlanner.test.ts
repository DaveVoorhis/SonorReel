import { describe, expect, it } from 'vitest';
import { planShotSlots, reconcileSceneShots, splitSceneIntoShotScenes } from '../shotPlanner.js';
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
          clipTakes: [
            {
              id: 'clip-1',
              kind: 'clip',
              filename: 'clip-1.mp4',
              provider: 'mock',
              tier: 'fast',
              resolution: '720p',
              durationSec: 6,
              promptUsed: 'test',
              costUsd: 0,
              seed: 42,
              createdAt: new Date().toISOString(),
            },
          ],
          activeClipTakeId: 'clip-1',
        },
      ],
    };

    const reconciled = reconcileSceneShots(scene, baseStyle, makeId);
    expect(reconciled).toHaveLength(2);
    expect(reconciled[0].id).toBe('existing-0');
    expect(reconciled[0].keyframeTakes).toHaveLength(1);
    expect(reconciled[0].clipTakes).toHaveLength(1);
    expect(reconciled[0].stale).toBe(true); // resized from 6s -> 8s with an existing clip
    expect(reconciled[1].id).toBe('shot-1');
    expect(reconciled[1].targetDurationSec).toBe(4);
  });

  it('does not mark keyframe-only shots stale when resized and clears leftover stale flags', () => {
    const scene: Scene = {
      id: 'scene-kf-only',
      title: 'Chorus',
      startSec: 0,
      endSec: 12,
      lyrics: '',
      description: 'Wide shot',
      mood: 'moody',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'kf-only-0',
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
          stale: true,
        },
      ],
    };

    const reconciled = reconcileSceneShots(scene, baseStyle, () => 'shot-new');
    expect(reconciled[0].targetDurationSec).toBe(8);
    expect(reconciled[0].keyframeTakes).toHaveLength(1);
    expect(reconciled[0].stale).toBe(false);
  });

  it('locks 720p shots to 8s only when attached assets have images', () => {
    const baseScene: Scene = {
      id: 'scene-2',
      title: 'Intro',
      startSec: 0,
      endSec: 6,
      lyrics: '',
      description: 'Character walks in',
      mood: 'warm',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: ['char-txt'],
      continuityFromPrevious: false,
      shots: [],
    };
    const textOnlyAssets = [
      { id: 'char-txt', name: 'Maya', type: 'character' as const, description: 'Blue coat', createdAt: '' },
    ];
    const unlocked = reconcileSceneShots(baseScene, baseStyle, () => 's-1', textOnlyAssets);
    expect(unlocked).toHaveLength(1);
    expect(unlocked[0].requestDurationSec).toBe(6);

    const imageBackedAssets = [
      {
        id: 'char-txt',
        name: 'Maya',
        type: 'character' as const,
        description: 'Blue coat',
        filename: 'maya.png',
        mimeType: 'image/png',
        createdAt: '',
      },
    ];
    const locked = reconcileSceneShots(baseScene, baseStyle, () => 's-2', imageBackedAssets);
    expect(locked).toHaveLength(1);
    expect(locked[0].requestDurationSec).toBe(8);
  });
});

describe('splitSceneIntoShotScenes', () => {
  it('splits a 2-shot 14s scene into two 1-shot scenes preserving takes, transitions, continuity, and prompt overrides', () => {
    let sceneCounter = 0;
    let shotCounter = 0;
    const makeSceneId = () => `split-sc-${++sceneCounter}`;
    const makeShotId = () => `split-sh-${++shotCounter}`;
    const now = new Date().toISOString();

    const scene: Scene = {
      id: 'sc-orig',
      title: 'Chorus',
      startSec: 0,
      endSec: 14,
      lyrics: 'Running through the rain',
      description: 'Base chorus visual',
      mood: 'electric cyan',
      cameraMove: 'tracking',
      transitionIn: 'fade-from-black',
      transitionDurationSec: 1.0,
      transitionOut: 'fade-to-black',
      transitionOutDurationSec: 0.8,
      tierOverride: 'standard',
      assetIds: ['asset-1'],
      continuityFromPrevious: true,
      shots: [
        {
          id: 'sh-1',
          index: 0,
          targetDurationSec: 8,
          requestDurationSec: 8,
          continuityMode: 'last-frame',
          keyframeTakes: [
            {
              id: 'kf-1',
              kind: 'keyframe',
              filename: 'kf-1.png',
              provider: 'mock',
              tier: 'standard',
              resolution: '720p',
              promptUsed: 'p1',
              costUsd: 0,
              seed: 1,
              createdAt: now,
            },
          ],
          activeKeyframeTakeId: 'kf-1',
          clipTakes: [
            {
              id: 'clip-1',
              kind: 'clip',
              filename: 'clip-1.mp4',
              provider: 'mock',
              tier: 'standard',
              resolution: '720p',
              durationSec: 8,
              promptUsed: 'p1',
              costUsd: 0,
              seed: 1,
              createdAt: now,
            },
          ],
          activeClipTakeId: 'clip-1',
          stale: false,
        },
        {
          id: 'sh-2',
          index: 1,
          targetDurationSec: 6,
          requestDurationSec: 6,
          promptOverride: 'Close-up on neon reflections',
          continuityMode: 'independent',
          keyframeTakes: [
            {
              id: 'kf-2',
              kind: 'keyframe',
              filename: 'kf-2.png',
              provider: 'mock',
              tier: 'standard',
              resolution: '720p',
              promptUsed: 'p2',
              costUsd: 0,
              seed: 2,
              createdAt: now,
            },
          ],
          activeKeyframeTakeId: 'kf-2',
          clipTakes: [
            {
              id: 'clip-2',
              kind: 'clip',
              filename: 'clip-2.mp4',
              provider: 'mock',
              tier: 'standard',
              resolution: '720p',
              durationSec: 6,
              promptUsed: 'p2',
              costUsd: 0,
              seed: 2,
              createdAt: now,
            },
          ],
          activeClipTakeId: 'clip-2',
          stale: false,
        },
      ],
    };

    const textOnlyAssets = [
      { id: 'asset-1', name: 'Lead', type: 'character' as const, description: 'Coat', createdAt: now },
    ];
    const result = splitSceneIntoShotScenes(
      scene,
      baseStyle,
      makeSceneId,
      makeShotId,
      textOnlyAssets,
    );
    expect(result).toHaveLength(2);

    const [part1, part2] = result;
    expect(part1.id).toBe('sc-orig');
    expect(part1.title).toBe('Chorus (Part 1)');
    expect(part1.startSec).toBe(0);
    expect(part1.endSec).toBe(8);
    expect(part1.description).toBe('Base chorus visual');
    expect(part1.transitionIn).toBe('fade-from-black');
    expect(part1.transitionDurationSec).toBe(1.0);
    expect(part1.transitionOut).toBe('none');
    expect(part1.transitionOutDurationSec).toBe(0);
    expect(part1.continuityFromPrevious).toBe(true);
    expect(part1.assetIds).toEqual(['asset-1']);
    expect(part1.shots).toHaveLength(1);
    expect(part1.shots[0].id).toBe('sh-1');
    expect(part1.shots[0].index).toBe(0);
    expect(part1.shots[0].keyframeTakes).toHaveLength(1);
    expect(part1.shots[0].clipTakes).toHaveLength(1);
    expect(part1.shots[0].stale).toBe(false);

    expect(part2.id).toBe('split-sc-1');
    expect(part2.title).toBe('Chorus (Part 2)');
    expect(part2.startSec).toBe(8);
    expect(part2.endSec).toBe(14);
    expect(part2.description).toBe('Close-up on neon reflections');
    expect(part2.transitionIn).toBe('cut');
    expect(part2.transitionDurationSec).toBe(0);
    expect(part2.transitionOut).toBe('fade-to-black');
    expect(part2.transitionOutDurationSec).toBe(0.8);
    expect(part2.continuityFromPrevious).toBe(false);
    expect(part2.shots).toHaveLength(1);
    expect(part2.shots[0].id).toBe('sh-2');
    expect(part2.shots[0].index).toBe(0);
    expect(part2.shots[0].promptOverride).toBeUndefined();
    expect(part2.shots[0].keyframeTakes).toHaveLength(1);
    expect(part2.shots[0].clipTakes).toHaveLength(1);
    expect(part2.shots[0].stale).toBe(false);
  });

  it('preserves continuityFromPrevious: true when a subsequent shot uses last-frame continuity', () => {
    const scene: Scene = {
      id: 'sc-cont',
      title: 'Bridge',
      startSec: 0,
      endSec: 12,
      lyrics: '',
      description: 'Bridge visual',
      mood: 'warm',
      cameraMove: 'slow-push-in',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'sh-a',
          index: 0,
          targetDurationSec: 6,
          requestDurationSec: 6,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
        {
          id: 'sh-b',
          index: 1,
          targetDurationSec: 6,
          requestDurationSec: 6,
          continuityMode: 'last-frame',
          keyframeTakes: [],
          clipTakes: [],
        },
      ],
    };

    const [, part2] = splitSceneIntoShotScenes(
      scene,
      baseStyle,
      () => 'sc-b',
      () => 'sh-new',
    );
    expect(part2.continuityFromPrevious).toBe(true);
    expect(part2.shots[0].continuityMode).toBe('last-frame');
  });

  it('splits a 3-shot 20s 1080p scene into contiguous <=8s scenes without marking existing clips stale', () => {
    const hdStyle: StyleBible = { ...baseStyle, defaultResolution: '1080p' };
    const now = new Date().toISOString();
    const mkShot = (id: string, index: number, dur: number) => ({
      id,
      index,
      targetDurationSec: dur,
      requestDurationSec: 8 as const,
      continuityMode: index === 0 ? ('independent' as const) : ('last-frame' as const),
      keyframeTakes: [],
      clipTakes: [
        {
          id: `clip-${id}`,
          kind: 'clip' as const,
          filename: `${id}.mp4`,
          provider: 'mock' as const,
          tier: 'fast' as const,
          resolution: '1080p' as const,
          durationSec: 8,
          promptUsed: 'p',
          costUsd: 0,
          seed: index + 1,
          createdAt: now,
        },
      ],
      activeClipTakeId: `clip-${id}`,
      stale: false,
    });

    const scene: Scene = {
      id: 'sc-hd',
      title: 'Outro',
      startSec: 4.2,
      endSec: 24.2,
      lyrics: '',
      description: 'Wide sunset',
      mood: 'golden',
      cameraMove: 'aerial-crane',
      transitionIn: 'crossfade',
      transitionDurationSec: 0.6,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        mkShot('hd-1', 0, 6.666),
        mkShot('hd-2', 1, 6.666),
        mkShot('hd-3', 2, 6.668),
      ],
    };

    let scSeq = 0;
    const result = splitSceneIntoShotScenes(
      scene,
      hdStyle,
      () => `hd-sc-${++scSeq}`,
      () => 'unused',
    );
    expect(result).toHaveLength(3);
    expect(result[0].startSec).toBe(4.2);
    expect(result[0].endSec).toBe(result[1].startSec);
    expect(result[1].endSec).toBe(result[2].startSec);
    expect(result[2].endSec).toBe(24.2);

    for (let i = 0; i < 3; i++) {
      const dur = result[i].endSec - result[i].startSec;
      expect(dur).toBeGreaterThanOrEqual(0.5);
      expect(dur).toBeLessThanOrEqual(8.0);
      expect(result[i].shots).toHaveLength(1);
      expect(result[i].shots[0].id).toBe(`hd-${i + 1}`);
      expect(result[i].shots[0].stale).toBe(false);
    }
  });

  it('uses Part N fallback when scene title is blank', () => {
    const scene: Scene = {
      id: 'sc-blank',
      title: '   ',
      startSec: 0,
      endSec: 12,
      lyrics: '',
      description: 'Blank title scene',
      mood: 'calm',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'b-1',
          index: 0,
          targetDurationSec: 6,
          requestDurationSec: 6,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
        {
          id: 'b-2',
          index: 1,
          targetDurationSec: 6,
          requestDurationSec: 6,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
      ],
    };

    const result = splitSceneIntoShotScenes(
      scene,
      baseStyle,
      () => 'sc-blank-2',
      () => 'unused',
    );
    expect(result.map((s) => s.title)).toEqual(['Part 1', 'Part 2']);
  });

  it('throws when called on a scene with fewer than 2 shots', () => {
    const singleShotScene: Scene = {
      id: 'sc-single',
      title: 'Solo',
      startSec: 0,
      endSec: 6,
      lyrics: '',
      description: 'One shot',
      mood: 'calm',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'solo-1',
          index: 0,
          targetDurationSec: 6,
          requestDurationSec: 6,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
      ],
    };

    expect(() =>
      splitSceneIntoShotScenes(
        singleShotScene,
        baseStyle,
        () => 'x',
        () => 'y',
      ),
    ).toThrow(/at least 2 shots/i);
  });
});
