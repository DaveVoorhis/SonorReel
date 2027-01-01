import { describe, expect, it } from 'vitest';
import {
  buildSceneShotTimings,
  getActiveKeyframeTake,
  hasAnyGeneratedKeyframes,
  resolvePlaybackPosition,
} from '../playbackTimeline.js';
import type { Scene, Shot, Take } from '../types.js';

function makeTake(id: string, kind: 'keyframe' | 'clip' = 'keyframe'): Take {
  return {
    id,
    kind,
    filename: `${id}.${kind === 'keyframe' ? 'png' : 'mp4'}`,
    provider: 'mock',
    tier: 'fast',
    resolution: '720p',
    promptUsed: 'prompt',
    costUsd: 0,
    seed: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeShot(
  id: string,
  index: number,
  targetDurationSec: number,
  overrides: Partial<Shot> = {},
): Shot {
  return {
    id,
    index,
    targetDurationSec,
    requestDurationSec: 8,
    continuityMode: 'independent',
    keyframeTakes: [],
    clipTakes: [],
    ...overrides,
  };
}

function makeScene(
  id: string,
  startSec: number,
  endSec: number,
  shots: Shot[],
  overrides: Partial<Scene> = {},
): Scene {
  return {
    id,
    title: `Scene ${id}`,
    startSec,
    endSec,
    lyrics: '',
    description: '',
    mood: 'cinematic',
    cameraMove: 'static',
    transitionIn: 'cut',
    transitionDurationSec: 0,
    assetIds: [],
    continuityFromPrevious: false,
    shots,
    ...overrides,
  };
}

describe('getActiveKeyframeTake & hasAnyGeneratedKeyframes', () => {
  it('returns null when there is no active keyframe take or id is invalid', () => {
    const emptyShot = makeShot('sh-1', 0, 4);
    expect(getActiveKeyframeTake(emptyShot)).toBeNull();

    const invalidShot = makeShot('sh-2', 0, 4, {
      keyframeTakes: [makeTake('kf-1')],
      activeKeyframeTakeId: 'missing',
    });
    expect(getActiveKeyframeTake(invalidShot)).toBeNull();
  });

  it('returns the matching active keyframe take', () => {
    const kf1 = makeTake('kf-1');
    const kf2 = makeTake('kf-2');
    const shot = makeShot('sh-1', 0, 4, {
      keyframeTakes: [kf1, kf2],
      activeKeyframeTakeId: 'kf-2',
    });
    expect(getActiveKeyframeTake(shot)).toEqual(kf2);
  });

  it('detects whether any scene has a valid generated keyframe', () => {
    expect(hasAnyGeneratedKeyframes([])).toBe(false);

    const clipOnlyScene = makeScene('sc-1', 0, 6, [
      makeShot('sh-1', 0, 6, {
        clipTakes: [makeTake('clip-1', 'clip')],
        activeClipTakeId: 'clip-1',
      }),
    ]);
    expect(hasAnyGeneratedKeyframes([clipOnlyScene])).toBe(false);

    const invalidKfScene = makeScene('sc-2', 6, 12, [
      makeShot('sh-2', 0, 6, {
        keyframeTakes: [makeTake('kf-1')],
        activeKeyframeTakeId: 'does-not-exist',
      }),
    ]);
    expect(hasAnyGeneratedKeyframes([clipOnlyScene, invalidKfScene])).toBe(false);

    const validKfScene = makeScene('sc-3', 12, 18, [
      makeShot('sh-3', 0, 6, {
        keyframeTakes: [makeTake('kf-2')],
        activeKeyframeTakeId: 'kf-2',
      }),
    ]);
    expect(hasAnyGeneratedKeyframes([clipOnlyScene, validKfScene])).toBe(true);
  });
});

describe('buildSceneShotTimings', () => {
  it('returns empty array for a scene with 0 shots', () => {
    const scene = makeScene('sc-0', 0, 6, []);
    expect(buildSceneShotTimings(scene, 0)).toEqual([]);
  });

  it('covers full scene duration for a single shot regardless of targetDurationSec', () => {
    const kf = makeTake('kf-1');
    const shot = makeShot('sh-1', 0, 4, {
      keyframeTakes: [kf],
      activeKeyframeTakeId: 'kf-1',
    });
    const scene = makeScene('sc-1', 2, 10, [shot]);
    const entries = buildSceneShotTimings(scene, 3);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      sceneIndex: 3,
      shotIndex: 0,
      startSec: 2,
      endSec: 10,
      keyframeTake: kf,
    });
    expect(entries[0].shot).toBe(shot);
  });

  it('uses exact offsets when multi-shot durations match scene duration', () => {
    const kf1 = makeTake('kf-1');
    const kf2 = makeTake('kf-2');
    const scene = makeScene('sc-1', 5, 20, [
      makeShot('sh-1', 0, 6, { keyframeTakes: [kf1], activeKeyframeTakeId: 'kf-1' }),
      makeShot('sh-2', 1, 5),
      makeShot('sh-3', 2, 4, { keyframeTakes: [kf2], activeKeyframeTakeId: 'kf-2' }),
    ]);

    const entries = buildSceneShotTimings(scene, 1);
    expect(entries.map((e) => [e.startSec, e.endSec, e.shotIndex, e.keyframeTake?.id ?? null])).toEqual([
      [5, 11, 0, 'kf-1'],
      [11, 16, 1, null],
      [16, 20, 2, 'kf-2'],
    ]);
  });

  it('scales shot durations proportionally when sum differs from scene duration', () => {
    const scene = makeScene('sc-1', 10, 22, [
      makeShot('sh-1', 0, 2),
      makeShot('sh-2', 1, 4),
    ]);

    const entries = buildSceneShotTimings(scene, 0);
    expect(entries).toHaveLength(2);
    expect(entries[0].startSec).toBeCloseTo(10, 6);
    expect(entries[0].endSec).toBeCloseTo(14, 6);
    expect(entries[1].startSec).toBeCloseTo(14, 6);
    expect(entries[1].endSec).toBeCloseTo(22, 6);
  });
});

describe('resolvePlaybackPosition', () => {
  it('returns null for empty scenes', () => {
    expect(resolvePlaybackPosition([], 0)).toBeNull();
  });

  it('resolves single-shot contiguous scenes across boundaries and end tolerances', () => {
    const kf1 = makeTake('kf-1');
    const kf2 = makeTake('kf-2');
    const s1 = makeScene('sc-1', 0, 5, [
      makeShot('sh-1', 0, 5, { keyframeTakes: [kf1], activeKeyframeTakeId: 'kf-1' }),
    ]);
    const s2 = makeScene('sc-2', 5, 10, [
      makeShot('sh-2', 0, 5, { keyframeTakes: [kf2], activeKeyframeTakeId: 'kf-2' }),
    ]);
    const scenes = [s1, s2];

    expect(resolvePlaybackPosition(scenes, 0)?.scene.id).toBe('sc-1');
    expect(resolvePlaybackPosition(scenes, 2.5)?.scene.id).toBe('sc-1');
    expect(resolvePlaybackPosition(scenes, 5)?.scene.id).toBe('sc-2');
    expect(resolvePlaybackPosition(scenes, 10)?.scene.id).toBe('sc-2');
    expect(resolvePlaybackPosition(scenes, 10.2)?.scene.id).toBe('sc-2');
    expect(resolvePlaybackPosition(scenes, 11.0)).toBeNull();
    expect(resolvePlaybackPosition(scenes, -2)?.scene.id).toBe('sc-1');
  });

  it('transitions across multiple shots in a scene and then into the next scene', () => {
    const kf1 = makeTake('kf-1');
    const kf2 = makeTake('kf-2');
    const kf3 = makeTake('kf-3');
    const kf4 = makeTake('kf-4');
    const s1 = makeScene('sc-1', 0, 14, [
      makeShot('sh-1', 0, 4, { keyframeTakes: [kf1], activeKeyframeTakeId: 'kf-1' }),
      makeShot('sh-2', 1, 6, { keyframeTakes: [kf2], activeKeyframeTakeId: 'kf-2' }),
      makeShot('sh-3', 2, 4, { keyframeTakes: [kf3], activeKeyframeTakeId: 'kf-3' }),
    ]);
    const s2 = makeScene('sc-2', 14, 20, [
      makeShot('sh-4', 0, 6, { keyframeTakes: [kf4], activeKeyframeTakeId: 'kf-4' }),
    ]);
    const scenes = [s1, s2];

    expect(resolvePlaybackPosition(scenes, 0)?.shot?.id).toBe('sh-1');
    expect(resolvePlaybackPosition(scenes, 3.99)?.shot?.id).toBe('sh-1');
    expect(resolvePlaybackPosition(scenes, 4)?.shot?.id).toBe('sh-2');
    expect(resolvePlaybackPosition(scenes, 9.99)?.shot?.id).toBe('sh-2');
    expect(resolvePlaybackPosition(scenes, 10)?.shot?.id).toBe('sh-3');
    expect(resolvePlaybackPosition(scenes, 13.99)?.shot?.id).toBe('sh-3');
    expect(resolvePlaybackPosition(scenes, 14)?.scene.id).toBe('sc-2');
    expect(resolvePlaybackPosition(scenes, 14)?.shot?.id).toBe('sh-4');
  });

  it('orders scenes chronologically while preserving original sceneIndex', () => {
    const sLate = makeScene('late', 10, 20, [makeShot('sh-late', 0, 10)]);
    const sEarly = makeScene('early', 0, 10, [makeShot('sh-early', 0, 10)]);
    const scenes = [sLate, sEarly];

    const earlyHit = resolvePlaybackPosition(scenes, 3);
    expect(earlyHit?.scene.id).toBe('early');
    expect(earlyHit?.sceneIndex).toBe(1);

    const lateHit = resolvePlaybackPosition(scenes, 12);
    expect(lateHit?.scene.id).toBe('late');
    expect(lateHit?.sceneIndex).toBe(0);
  });

  it('favors later-starting overlapping scenes and handles gaps and start tolerance', () => {
    const sTinyStart = makeScene('tiny', 0.08, 4, [makeShot('sh-1', 0, 4)]);
    const sOverlap = makeScene('overlap', 2, 6, [makeShot('sh-2', 0, 4)]);
    const sAfterGap = makeScene('after-gap', 8, 12, [makeShot('sh-3', 0, 4)]);

    expect(resolvePlaybackPosition([sTinyStart, sOverlap, sAfterGap], 0)?.scene.id).toBe('tiny');
    expect(resolvePlaybackPosition([sTinyStart, sOverlap, sAfterGap], 2.5)?.scene.id).toBe('overlap');
    expect(resolvePlaybackPosition([sTinyStart, sOverlap, sAfterGap], 7)).toBeNull();

    const sLateIntro = makeScene('late-intro', 0.5, 5, [makeShot('sh-intro', 0, 4.5)]);
    expect(resolvePlaybackPosition([sLateIntro], 0)).toBeNull();
    expect(resolvePlaybackPosition([sLateIntro], 0.4)).toBeNull();
    expect(resolvePlaybackPosition([sLateIntro], 0.5)?.scene.id).toBe('late-intro');
  });

  it('respects constrainedSceneId and steps across shots within that scene', () => {
    const s1 = makeScene('sc-1', 0, 10, [
      makeShot('sh-1', 0, 4),
      makeShot('sh-2', 1, 6),
    ]);
    const s2 = makeScene('sc-2', 10, 20, [makeShot('sh-3', 0, 10)]);
    const scenes = [s1, s2];

    expect(resolvePlaybackPosition(scenes, 15, { constrainedSceneId: 'sc-1' })).toMatchObject({
      sceneIndex: 0,
      shotIndex: 1,
    });
    expect(resolvePlaybackPosition(scenes, 15, { constrainedSceneId: 'sc-1' })?.shot?.id).toBe('sh-2');
    expect(resolvePlaybackPosition(scenes, 2, { constrainedSceneId: 'sc-2' })?.scene.id).toBe('sc-2');
    expect(resolvePlaybackPosition(scenes, 2, { constrainedSceneId: 'sc-2' })?.sceneIndex).toBe(1);
    expect(resolvePlaybackPosition(scenes, 2, { constrainedSceneId: 'missing' })).toBeNull();
  });

  it('returns shot: null cleanly when a scene has 0 shots', () => {
    const emptyScene = makeScene('sc-empty', 0, 8, []);
    const target = resolvePlaybackPosition([emptyScene], 3);
    expect(target).toEqual({
      scene: emptyScene,
      sceneIndex: 0,
      shot: null,
      shotIndex: -1,
      startSec: 0,
      endSec: 8,
      keyframeTake: null,
    });
  });
});
