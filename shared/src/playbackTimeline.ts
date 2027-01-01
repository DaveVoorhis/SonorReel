import type { Scene, Shot, Take } from './types.js';

export interface ShotTimingEntry {
  scene: Scene;
  sceneIndex: number;
  shot: Shot;
  shotIndex: number;
  startSec: number;
  endSec: number;
  keyframeTake: Take | null;
}

export interface PlaybackTarget {
  scene: Scene;
  sceneIndex: number;
  shot: Shot | null;
  shotIndex: number;
  startSec: number;
  endSec: number;
  keyframeTake: Take | null;
}

export interface ResolvePlaybackOptions {
  constrainedSceneId?: string | null;
}

export function getActiveKeyframeTake(shot: Shot): Take | null {
  return shot.keyframeTakes.find((t) => t.id === shot.activeKeyframeTakeId) ?? null;
}

export function hasAnyGeneratedKeyframes(scenes: Scene[]): boolean {
  return scenes.some((scene) => scene.shots.some((shot) => getActiveKeyframeTake(shot) !== null));
}

export function buildSceneShotTimings(scene: Scene, sceneIndex: number): ShotTimingEntry[] {
  const sceneStart = scene.startSec;
  const sceneEnd = Math.max(scene.startSec, scene.endSec);
  const sceneDur = sceneEnd - sceneStart;
  const shots = scene.shots;

  if (shots.length === 0) {
    return [];
  }

  if (shots.length === 1) {
    return [
      {
        scene,
        sceneIndex,
        shot: shots[0],
        shotIndex: 0,
        startSec: sceneStart,
        endSec: sceneEnd,
        keyframeTake: getActiveKeyframeTake(shots[0]),
      },
    ];
  }

  const rawDurs = shots.map((sh) =>
    Math.max(0.01, Number.isFinite(sh.targetDurationSec) ? sh.targetDurationSec : 0),
  );
  const rawSum = rawDurs.reduce((sum, d) => sum + d, 0);
  const scale = rawSum > 0 && sceneDur > 0 ? sceneDur / rawSum : 1;

  const entries: ShotTimingEntry[] = [];
  let cursor = sceneStart;
  for (let i = 0; i < shots.length; i++) {
    const isLast = i === shots.length - 1;
    const endSec = isLast ? sceneEnd : Math.min(sceneEnd, cursor + rawDurs[i] * scale);
    entries.push({
      scene,
      sceneIndex,
      shot: shots[i],
      shotIndex: i,
      startSec: cursor,
      endSec,
      keyframeTake: getActiveKeyframeTake(shots[i]),
    });
    cursor = endSec;
  }

  return entries;
}

function pickShotInScene(scene: Scene, sceneIndex: number, time: number): PlaybackTarget {
  const entries = buildSceneShotTimings(scene, sceneIndex);
  if (entries.length === 0) {
    return {
      scene,
      sceneIndex,
      shot: null,
      shotIndex: -1,
      startSec: scene.startSec,
      endSec: scene.endSec,
      keyframeTake: null,
    };
  }

  const matched = entries.find((entry) => time >= entry.startSec && time < entry.endSec);
  if (matched) {
    return { ...matched };
  }

  const fallback = time < entries[0].startSec ? entries[0] : entries[entries.length - 1];
  return { ...fallback };
}

export function resolvePlaybackPosition(
  scenes: Scene[],
  timeSec: number,
  options?: ResolvePlaybackOptions,
): PlaybackTarget | null {
  const t = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);

  if (options?.constrainedSceneId) {
    const sceneIndex = scenes.findIndex((s) => s.id === options.constrainedSceneId);
    if (sceneIndex < 0) return null;
    return pickShotInScene(scenes[sceneIndex], sceneIndex, t);
  }

  const ordered = scenes
    .map((scene, sceneIndex) => ({ scene, sceneIndex }))
    .sort((a, b) => a.scene.startSec - b.scene.startSec || a.sceneIndex - b.sceneIndex);

  if (ordered.length === 0) {
    return null;
  }

  let matched: { scene: Scene; sceneIndex: number } | null = null;
  for (const item of ordered) {
    if (t >= item.scene.startSec && t < item.scene.endSec) {
      matched = item;
    }
  }

  if (!matched) {
    if (t < ordered[0].scene.startSec && ordered[0].scene.startSec <= 0.1) {
      matched = ordered[0];
    } else {
      const last = ordered[ordered.length - 1];
      if (t >= last.scene.startSec && t <= last.scene.endSec + 0.25) {
        matched = last;
      } else {
        return null;
      }
    }
  }

  return pickShotInScene(matched.scene, matched.sceneIndex, t);
}
