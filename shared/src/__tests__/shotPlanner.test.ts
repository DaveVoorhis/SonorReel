import { describe, expect, it } from 'vitest';
import {
  mergeAdjacentScenes,
  planShotSlots,
  reconcileSceneShots,
  splitSceneIntoShotScenes,
} from '../shotPlanner.js';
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

  it('preserves a combined 2-shot layout (4s + 4s in an 8s scene) without dropping shot 2 or marking clips stale', () => {
    const now = new Date().toISOString();
    const mkTake = (id: string) => ({
      id,
      kind: 'clip' as const,
      filename: `${id}.mp4`,
      provider: 'mock' as const,
      tier: 'fast' as const,
      resolution: '720p' as const,
      durationSec: 4,
      promptUsed: 'p',
      costUsd: 0,
      seed: 1,
      createdAt: now,
    });
    const scene: Scene = {
      id: 'scene-combined-8s',
      title: 'Combined',
      startSec: 0,
      endSec: 8,
      lyrics: '',
      description: 'Two 4s shots combined',
      mood: 'warm',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'c-1',
          index: 0,
          targetDurationSec: 4,
          requestDurationSec: 4,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [mkTake('clip-c1')],
          activeClipTakeId: 'clip-c1',
          stale: false,
        },
        {
          id: 'c-2',
          index: 1,
          targetDurationSec: 4,
          requestDurationSec: 4,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [mkTake('clip-c2')],
          activeClipTakeId: 'clip-c2',
          stale: false,
        },
      ],
    };

    const reconciled = reconcileSceneShots(scene, baseStyle, () => 'unused');
    expect(reconciled).toHaveLength(2);
    expect(reconciled[0].id).toBe('c-1');
    expect(reconciled[0].targetDurationSec).toBe(4);
    expect(reconciled[0].requestDurationSec).toBe(4);
    expect(reconciled[0].stale).toBe(false);
    expect(reconciled[1].id).toBe('c-2');
    expect(reconciled[1].targetDurationSec).toBe(4);
    expect(reconciled[1].requestDurationSec).toBe(4);
    expect(reconciled[1].stale).toBe(false);
  });

  it('preserves [6s, 8s] in a 14s scene when switching to 1080p and re-plans when scene duration changes', () => {
    const now = new Date().toISOString();
    const mkClip = (id: string, dur: number) => ({
      id,
      kind: 'clip' as const,
      filename: `${id}.mp4`,
      provider: 'mock' as const,
      tier: 'fast' as const,
      resolution: '720p' as const,
      durationSec: dur,
      promptUsed: 'p',
      costUsd: 0,
      seed: 1,
      createdAt: now,
    });
    const scene: Scene = {
      id: 'scene-14s',
      title: 'Chorus',
      startSec: 0,
      endSec: 14,
      lyrics: '',
      description: 'Two asymmetric shots',
      mood: 'moody',
      cameraMove: 'tracking',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 's-6',
          index: 0,
          targetDurationSec: 6,
          requestDurationSec: 6,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [mkClip('clip-6', 6)],
          activeClipTakeId: 'clip-6',
          stale: false,
        },
        {
          id: 's-8',
          index: 1,
          targetDurationSec: 8,
          requestDurationSec: 8,
          continuityMode: 'last-frame',
          keyframeTakes: [],
          clipTakes: [mkClip('clip-8', 8)],
          activeClipTakeId: 'clip-8',
          stale: false,
        },
      ],
    };

    const hdStyle: StyleBible = { ...baseStyle, defaultResolution: '1080p' };
    const hdReconciled = reconcileSceneShots(scene, hdStyle, () => 'unused');
    expect(hdReconciled).toHaveLength(2);
    expect(hdReconciled.map((s) => s.targetDurationSec)).toEqual([6, 8]);
    expect(hdReconciled.map((s) => s.requestDurationSec)).toEqual([8, 8]);
    expect(hdReconciled[0].stale).toBe(true); // requestDurationSec changed 6 -> 8
    expect(hdReconciled[1].stale).toBe(false); // requestDurationSec stayed 8

    // Changing scene duration beyond 0.05s falls back to planShotSlots.
    const resized = reconcileSceneShots({ ...scene, endSec: 15 }, baseStyle, () => 'unused');
    expect(resized).toHaveLength(2);
    expect(resized.map((s) => s.targetDurationSec)).toEqual([8, 7]);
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

describe('mergeAdjacentScenes', () => {
  it('acts as an exact round-trip inverse of splitSceneIntoShotScenes', () => {
    let scSeq = 0;
    const now = new Date().toISOString();
    const original: Scene = {
      id: 'sc-roundtrip',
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
          id: 'rt-1',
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
          id: 'rt-2',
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
    const [part1, part2] = splitSceneIntoShotScenes(
      original,
      baseStyle,
      () => `split-${++scSeq}`,
      () => 'unused-shot',
      textOnlyAssets,
    );
    const merged = mergeAdjacentScenes(part1, part2, baseStyle, () => 'unused', textOnlyAssets);

    expect(merged.id).toBe('sc-roundtrip');
    expect(merged.title).toBe('Chorus');
    expect(merged.startSec).toBe(0);
    expect(merged.endSec).toBe(14);
    expect(merged.lyrics).toBe('Running through the rain');
    expect(merged.description).toBe('Base chorus visual');
    expect(merged.mood).toBe('electric cyan');
    expect(merged.cameraMove).toBe('tracking');
    expect(merged.transitionIn).toBe('fade-from-black');
    expect(merged.transitionDurationSec).toBe(1.0);
    expect(merged.transitionOut).toBe('fade-to-black');
    expect(merged.transitionOutDurationSec).toBe(0.8);
    expect(merged.tierOverride).toBe('standard');
    expect(merged.assetIds).toEqual(['asset-1']);
    expect(merged.continuityFromPrevious).toBe(true);
    expect(merged.shots).toHaveLength(2);
    expect(merged.shots[0].id).toBe('rt-1');
    expect(merged.shots[0].targetDurationSec).toBe(8);
    expect(merged.shots[0].keyframeTakes).toHaveLength(1);
    expect(merged.shots[0].clipTakes).toHaveLength(1);
    expect(merged.shots[0].stale).toBe(false);
    expect(merged.shots[1].id).toBe('rt-2');
    expect(merged.shots[1].index).toBe(1);
    expect(merged.shots[1].targetDurationSec).toBe(6);
    expect(merged.shots[1].promptOverride).toBe('Close-up on neon reflections');
    expect(merged.shots[1].continuityMode).toBe('independent');
    expect(merged.shots[1].keyframeTakes).toHaveLength(1);
    expect(merged.shots[1].clipTakes).toHaveLength(1);
    expect(merged.shots[1].stale).toBe(false);
  });

  it('merges two 4s 1-shot scenes into an 8s 2-shot scene preserved by reconcileSceneShots', () => {
    const mkScene = (id: string, title: string, startSec: number, endSec: number, shotId: string): Scene => ({
      id,
      title,
      startSec,
      endSec,
      lyrics: '',
      description: `${title} visual`,
      mood: 'warm',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: shotId,
          index: 0,
          targetDurationSec: 4,
          requestDurationSec: 4,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
      ],
    });

    const first = mkScene('sc-a', 'Intro A', 0, 4, 'sh-a');
    const second = mkScene('sc-b', 'Intro B', 4, 8, 'sh-b');
    const merged = mergeAdjacentScenes(first, second, baseStyle, () => 'unused');

    expect(merged.startSec).toBe(0);
    expect(merged.endSec).toBe(8);
    expect(merged.shots).toHaveLength(2);
    expect(merged.shots.map((s) => s.id)).toEqual(['sh-a', 'sh-b']);
    expect(merged.shots.map((s) => s.targetDurationSec)).toEqual([4, 4]);

    const afterReconcile = reconcileSceneShots(
      { ...merged, title: 'Renamed Intro' },
      baseStyle,
      () => 'unused',
    );
    expect(afterReconcile).toHaveLength(2);
    expect(afterReconcile.map((s) => s.id)).toEqual(['sh-a', 'sh-b']);
    expect(afterReconcile.map((s) => s.targetDurationSec)).toEqual([4, 4]);
  });

  it('combines distinct metadata, preserves existing promptOverride, maps continuity, and caps image assets at 3', () => {
    const availableAssets = [
      { id: 'img-1', name: 'A', type: 'character' as const, description: '', filename: 'a.png', createdAt: '' },
      { id: 'img-2', name: 'B', type: 'character' as const, description: '', filename: 'b.png', createdAt: '' },
      { id: 'txt-1', name: 'T', type: 'style' as const, description: 'Grain', createdAt: '' },
      { id: 'img-3', name: 'C', type: 'location' as const, description: '', filename: 'c.png', createdAt: '' },
      { id: 'img-4', name: 'D', type: 'location' as const, description: '', filename: 'd.png', createdAt: '' },
    ];
    const first: Scene = {
      id: 'sc-1',
      title: 'Verse One',
      startSec: 0,
      endSec: 6,
      lyrics: 'First lyric line',
      description: 'First description',
      mood: 'amber',
      cameraMove: 'slow-push-in',
      transitionIn: 'crossfade',
      transitionDurationSec: 0.5,
      assetIds: ['img-1', 'img-2', 'txt-1'],
      continuityFromPrevious: false,
      shots: [
        {
          id: 's1',
          index: 0,
          targetDurationSec: 6,
          requestDurationSec: 8,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
      ],
    };
    const second: Scene = {
      id: 'sc-2',
      title: 'Bridge',
      startSec: 6,
      endSec: 16,
      lyrics: 'Second lyric line',
      description: 'Second description',
      mood: 'violet',
      cameraMove: 'orbit',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: ['img-2', 'img-3', 'img-4', 'txt-1', 'missing-id'],
      continuityFromPrevious: true,
      shots: [
        {
          id: 's2',
          index: 0,
          targetDurationSec: 5,
          requestDurationSec: 8,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
        {
          id: 's3',
          index: 1,
          targetDurationSec: 5,
          requestDurationSec: 8,
          promptOverride: 'Explicit shot override',
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [],
        },
      ],
    };

    const merged = mergeAdjacentScenes(first, second, baseStyle, () => 'unused', availableAssets);
    expect(merged.title).toBe('Verse One');
    expect(merged.lyrics).toBe('First lyric line\nSecond lyric line');
    expect(merged.description).toBe('First description');
    expect(merged.mood).toBe('amber');
    expect(merged.assetIds).toEqual(['img-1', 'img-2', 'txt-1', 'img-3']);
    expect(merged.shots).toHaveLength(3);
    expect(merged.shots[1].promptOverride).toBe('Second description');
    expect(merged.shots[1].continuityMode).toBe('last-frame');
    expect(merged.shots[2].promptOverride).toBe('Explicit shot override');
    expect(merged.shots[2].continuityMode).toBe('independent');
  });

  it('merges multi-shot scenes sequentially into 4 shots', () => {
    const mkShot = (id: string, index: number, dur: number) => ({
      id,
      index,
      targetDurationSec: dur,
      requestDurationSec: 6 as const,
      continuityMode: 'independent' as const,
      keyframeTakes: [],
      clipTakes: [],
    });
    const first: Scene = {
      id: 'm1',
      title: 'A',
      startSec: 0,
      endSec: 12,
      lyrics: 'Line 1',
      description: 'Desc A',
      mood: 'cool',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [mkShot('a1', 0, 6), mkShot('a2', 1, 6)],
    };
    const second: Scene = {
      id: 'm2',
      title: 'B',
      startSec: 12,
      endSec: 22,
      lyrics: 'Line 2',
      description: 'Desc A',
      mood: 'warm',
      cameraMove: 'tracking',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [mkShot('b1', 0, 5), mkShot('b2', 1, 5)],
    };

    const merged = mergeAdjacentScenes(first, second, baseStyle, () => 'unused');
    expect(merged.shots).toHaveLength(4);
    expect(merged.shots.map((s) => s.id)).toEqual(['a1', 'a2', 'b1', 'b2']);
    expect(merged.shots.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(merged.shots[2].promptOverride).toBeUndefined();
    expect(merged.shots[3].promptOverride).toBeUndefined();
  });

  it('sequentially merges 3 split parts back into the base title without duplicating lyrics', () => {
    const scene: Scene = {
      id: 'sc-3p',
      title: 'Chorus',
      startSec: 0,
      endSec: 18,
      lyrics: 'Echoes in the sky',
      description: 'Wide chorus',
      mood: 'gold',
      cameraMove: 'aerial-crane',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        { id: 'p1', index: 0, targetDurationSec: 6, requestDurationSec: 6, continuityMode: 'independent', keyframeTakes: [], clipTakes: [] },
        { id: 'p2', index: 1, targetDurationSec: 6, requestDurationSec: 6, continuityMode: 'last-frame', keyframeTakes: [], clipTakes: [] },
        { id: 'p3', index: 2, targetDurationSec: 6, requestDurationSec: 6, continuityMode: 'last-frame', keyframeTakes: [], clipTakes: [] },
      ],
    };
    let seq = 0;
    const [s1, s2, s3] = splitSceneIntoShotScenes(scene, baseStyle, () => `sp-${++seq}`, () => 'u');
    const merged12 = mergeAdjacentScenes(s1, s2, baseStyle, () => 'u');
    expect(merged12.title).toBe('Chorus');
    expect(merged12.lyrics).toBe('Echoes in the sky');

    const merged123 = mergeAdjacentScenes(merged12, s3, baseStyle, () => 'u');
    expect(merged123.title).toBe('Chorus');
    expect(merged123.lyrics).toBe('Echoes in the sky');
    expect(merged123.shots).toHaveLength(3);
    expect(merged123.shots.map((s) => s.id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('scales shots across a gap between scenes and marks resized clip-bearing shots stale', () => {
    const now = new Date().toISOString();
    const mkClip = (id: string) => ({
      id,
      kind: 'clip' as const,
      filename: `${id}.mp4`,
      provider: 'mock' as const,
      tier: 'fast' as const,
      resolution: '720p' as const,
      durationSec: 4,
      promptUsed: 'p',
      costUsd: 0,
      seed: 1,
      createdAt: now,
    });
    const first: Scene = {
      id: 'g1',
      title: 'Gap A',
      startSec: 0,
      endSec: 4,
      lyrics: '',
      description: 'First',
      mood: 'calm',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'gs1',
          index: 0,
          targetDurationSec: 4,
          requestDurationSec: 4,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [mkClip('c1')],
          activeClipTakeId: 'c1',
          stale: false,
        },
      ],
    };
    const second: Scene = {
      id: 'g2',
      title: 'Gap B',
      startSec: 6,
      endSec: 10,
      lyrics: '',
      description: 'Second',
      mood: 'calm',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [
        {
          id: 'gs2',
          index: 0,
          targetDurationSec: 4,
          requestDurationSec: 4,
          continuityMode: 'independent',
          keyframeTakes: [],
          clipTakes: [mkClip('c2')],
          activeClipTakeId: 'c2',
          stale: false,
        },
      ],
    };

    const merged = mergeAdjacentScenes(first, second, baseStyle, () => 'unused');
    expect(merged.startSec).toBe(0);
    expect(merged.endSec).toBe(10);
    expect(merged.shots).toHaveLength(2);
    expect(merged.shots.map((s) => s.targetDurationSec)).toEqual([5, 5]);
    expect(merged.shots[0].stale).toBe(true);
    expect(merged.shots[1].stale).toBe(true);
  });
});
