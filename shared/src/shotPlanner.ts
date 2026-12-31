import type { AssetRef, Resolution, Scene, Shot, StyleBible } from './types.js';

export interface ShotSlot {
  targetDurationSec: number;
  requestDurationSec: 4 | 6 | 8;
}

export interface PlanShotOptions {
  resolution: Resolution;
  hasReferenceImages: boolean;
}

const VALID_DURATIONS: Array<4 | 6 | 8> = [4, 6, 8];

function pickRequestDuration(targetDurationSec: number, lockTo8s: boolean): 4 | 6 | 8 {
  if (lockTo8s) return 8;
  for (const d of VALID_DURATIONS) {
    if (d >= targetDurationSec - 0.001) return d;
  }
  return 8;
}

function roundToMs(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

/**
 * Splits a scene duration into Veo-compatible shot slots whose target durations
 * sum exactly to sceneDurationSec without creating tiny (<1.5s) orphan tail shots.
 */
export function planShotSlots(sceneDurationSec: number, opts: PlanShotOptions): ShotSlot[] {
  const safeDuration = Math.max(0.5, roundToMs(sceneDurationSec));
  const lockTo8s = opts.resolution !== '720p' || opts.hasReferenceImages;

  if (safeDuration <= 8.001) {
    return [
      {
        targetDurationSec: safeDuration,
        requestDurationSec: pickRequestDuration(safeDuration, lockTo8s),
      },
    ];
  }

  const slotCount = Math.ceil(safeDuration / 8);

  // Build initial greedy split for exact 720p without refs (e.g. 14s -> [8, 6], 10s -> [6, 4]).
  if (!lockTo8s) {
    const greedy: number[] = [];
    let remaining = safeDuration;
    while (remaining > 0.001) {
      if (remaining > 8) {
        const take = Math.min(8, remaining);
        greedy.push(roundToMs(take));
        remaining = roundToMs(remaining - take);
      } else {
        greedy.push(roundToMs(remaining));
        remaining = 0;
      }
    }

    const last = greedy[greedy.length - 1];
    if (greedy.length >= 2 && last < 1.5) {
      // Balance the last two shots so we never produce a tiny orphan tail.
      const prev = greedy[greedy.length - 2];
      const combined = prev + last;
      const half = roundToMs(combined / 2);
      greedy[greedy.length - 2] = half;
      greedy[greedy.length - 1] = roundToMs(combined - half);
    } else if (greedy.length === 2 && greedy[0] === 8 && last <= 2.5 && safeDuration <= 12) {
      // e.g. 10s -> [6, 4] avoids a tiny 2s tail when 2 shots are required anyway.
      const first = Math.min(8, Math.max(4, Math.ceil(safeDuration - 4)));
      greedy[0] = roundToMs(first);
      greedy[1] = roundToMs(safeDuration - first);
    }

    // Check rounding drift on the final element.
    const sumBeforeLast = greedy.slice(0, -1).reduce((a, b) => a + b, 0);
    greedy[greedy.length - 1] = roundToMs(safeDuration - sumBeforeLast);

    return greedy.map((targetDurationSec) => ({
      targetDurationSec,
      requestDurationSec: pickRequestDuration(targetDurationSec, false),
    }));
  }

  // Locked to 8s clips (1080p / 4K / reference images): distribute evenly across slotCount.
  const base = Math.floor((safeDuration / slotCount) * 1000) / 1000;
  const slots: ShotSlot[] = [];
  let accumulated = 0;
  for (let i = 0; i < slotCount; i++) {
    const isLast = i === slotCount - 1;
    const targetDurationSec = isLast ? roundToMs(safeDuration - accumulated) : base;
    accumulated = roundToMs(accumulated + targetDurationSec);
    slots.push({
      targetDurationSec,
      requestDurationSec: 8,
    });
  }
  return slots;
}

/**
 * Reconciles a scene's shots with its current duration and project settings.
 * Preserves existing shots and their generated takes whenever possible, marking
 * resized shots as stale instead of deleting user work.
 */
export function reconcileSceneShots(
  scene: Scene,
  styleBible: StyleBible,
  makeId: () => string,
  availableAssets?: AssetRef[],
): Shot[] {
  const duration = Math.max(0.5, roundToMs(scene.endSec - scene.startSec));
  const hasReferenceImages = availableAssets
    ? scene.assetIds.some((id) => Boolean(availableAssets.find((a) => a.id === id)?.filename))
    : scene.assetIds.length > 0;
  const slots = planShotSlots(duration, {
    resolution: styleBible.defaultResolution,
    hasReferenceImages,
  });

  const existing = scene.shots ?? [];

  return slots.map((slot, index) => {
    const prev = existing[index];
    if (prev) {
      const durationChanged =
        Math.abs(prev.targetDurationSec - slot.targetDurationSec) > 0.05 ||
        prev.requestDurationSec !== slot.requestDurationSec;
      const hasAnyTakes = prev.keyframeTakes.length > 0 || prev.clipTakes.length > 0;
      return {
        ...prev,
        index,
        targetDurationSec: slot.targetDurationSec,
        requestDurationSec: slot.requestDurationSec,
        continuityMode:
          index === 0 ? (scene.continuityFromPrevious ? 'last-frame' : prev.continuityMode) : prev.continuityMode,
        stale: prev.stale || (durationChanged && hasAnyTakes),
      };
    }

    return {
      id: makeId(),
      index,
      targetDurationSec: slot.targetDurationSec,
      requestDurationSec: slot.requestDurationSec,
      continuityMode: index === 0 && scene.continuityFromPrevious ? 'last-frame' : index > 0 ? 'last-frame' : 'independent',
      keyframeTakes: [],
      clipTakes: [],
      stale: false,
      lipSyncMode: 'none',
    };
  });
}
