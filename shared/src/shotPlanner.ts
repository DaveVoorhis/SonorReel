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

function roundToCentisec(sec: number): number {
  return Math.round(sec * 100) / 100;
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

function adjustDurationsToTotal(durations: number[], totalDuration: number): number[] | null {
  const n = durations.length;
  if (n === 0) return null;
  if (totalDuration < n * 0.5 - 0.001 || totalDuration > n * 8 + 0.001) {
    return null;
  }

  const adjusted = durations.map((d) =>
    roundToMs(Math.min(8, Math.max(0.5, Number.isFinite(d) ? d : 0.5))),
  );
  let remaining = roundToMs(totalDuration - adjusted.reduce((a, b) => a + b, 0));

  for (let i = n - 1; i >= 0 && Math.abs(remaining) > 0.0005; i--) {
    if (remaining > 0) {
      const room = roundToMs(8 - adjusted[i]);
      const delta = Math.min(room, remaining);
      adjusted[i] = roundToMs(adjusted[i] + delta);
      remaining = roundToMs(remaining - delta);
    } else {
      const room = roundToMs(adjusted[i] - 0.5);
      const delta = Math.min(room, -remaining);
      adjusted[i] = roundToMs(adjusted[i] - delta);
      remaining = roundToMs(remaining + delta);
    }
  }

  if (Math.abs(remaining) > 0.002) {
    return null;
  }
  return adjusted;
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
  const lockTo8s = styleBible.defaultResolution !== '720p' || hasReferenceImages;

  const existing = scene.shots ?? [];
  const allValidDurations =
    existing.length > 0 &&
    existing.every(
      (sh) =>
        Number.isFinite(sh.targetDurationSec) &&
        sh.targetDurationSec >= 0.5 - 0.001 &&
        sh.targetDurationSec <= 8.001,
    );
  const existingSum = existing.reduce((sum, sh) => sum + sh.targetDurationSec, 0);
  const preservedDurations =
    allValidDurations && Math.abs(existingSum - duration) <= 0.05
      ? adjustDurationsToTotal(
          existing.map((sh) => sh.targetDurationSec),
          duration,
        )
      : null;

  const slots: ShotSlot[] = preservedDurations
    ? preservedDurations.map((targetDurationSec) => ({
        targetDurationSec,
        requestDurationSec: pickRequestDuration(targetDurationSec, lockTo8s),
      }))
    : planShotSlots(duration, {
        resolution: styleBible.defaultResolution,
        hasReferenceImages,
      });

  return slots.map((slot, index) => {
    const prev = existing[index];
    if (prev) {
      const durationChanged =
        Math.abs(prev.targetDurationSec - slot.targetDurationSec) > 0.05 ||
        prev.requestDurationSec !== slot.requestDurationSec;
      const hasClipTakes = prev.clipTakes.length > 0;
      return {
        ...prev,
        index,
        targetDurationSec: slot.targetDurationSec,
        requestDurationSec: slot.requestDurationSec,
        continuityMode:
          index === 0 ? (scene.continuityFromPrevious ? 'last-frame' : prev.continuityMode) : prev.continuityMode,
        stale: hasClipTakes ? Boolean(prev.stale || durationChanged) : false,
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

const PART_SUFFIX_RE = /\s*\(Part\s+\d+\)\s*$/i;

function mergeSceneTitles(firstTitle: string, secondTitle: string): string {
  const t1 = firstTitle.trim();
  const t2 = secondTitle.trim();
  if (!t1) return t2;
  if (!t2) return t1;
  const base1 = t1.replace(PART_SUFFIX_RE, '').trim();
  const base2 = t2.replace(PART_SUFFIX_RE, '').trim();
  if (base1 && base1 === base2) {
    return base1;
  }
  return t1;
}

function mergeSceneLyrics(firstLyrics: string, secondLyrics: string): string {
  const t1 = firstLyrics.trim();
  const t2 = secondLyrics.trim();
  if (!t1 && !t2) return '';
  if (!t1) return secondLyrics;
  if (!t2) return firstLyrics;
  if (t1 === t2) return firstLyrics;
  return `${t1}\n${t2}`;
}

function combineAssetIds(
  firstIds: string[],
  secondIds: string[],
  availableAssets?: AssetRef[],
): string[] {
  const raw = [...firstIds, ...secondIds];
  if (!availableAssets) {
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const id of raw) {
      if (seen.has(id)) continue;
      seen.add(id);
      kept.push(id);
    }
    return kept;
  }

  const byId = new Map(availableAssets.map((a) => [a.id, a]));
  const seen = new Set<string>();
  const kept: string[] = [];
  let imageCount = 0;
  for (const id of raw) {
    if (seen.has(id)) continue;
    const asset = byId.get(id);
    if (!asset) continue;
    if (asset.filename) {
      if (imageCount >= 3) continue;
      imageCount += 1;
    }
    seen.add(id);
    kept.push(id);
    if (kept.length >= 8) break;
  }
  return kept;
}

/**
 * Merges two adjacent scenes into a single scene combining all shots from both,
 * preserving shot IDs, generated takes, continuity, prompt overrides, and transitions.
 */
export function mergeAdjacentScenes(
  first: Scene,
  second: Scene,
  styleBible: StyleBible,
  makeShotId: () => string,
  availableAssets?: AssetRef[],
): Scene {
  const firstShots =
    (first.shots?.length ?? 0) > 0
      ? first.shots
      : reconcileSceneShots(first, styleBible, makeShotId, availableAssets);
  const secondShots =
    (second.shots?.length ?? 0) > 0
      ? second.shots
      : reconcileSceneShots(second, styleBible, makeShotId, availableAssets);

  const startSec = roundToCentisec(Math.max(0, Math.min(first.startSec, second.startSec)));
  const endSec = roundToCentisec(Math.max(startSec + 0.5, first.endSec, second.endSec));
  const mergedDuration = roundToMs(endSec - startSec);

  const firstDesc = first.description.trim();
  const secondDesc = second.description.trim();
  const description = firstDesc ? first.description : second.description;
  const mergedDescTrim = description.trim();
  const mood = first.mood.trim() ? first.mood : second.mood;
  const transitionOut = second.transitionOut ?? 'none';
  const transitionOutDurationSec =
    transitionOut !== 'none' ? (second.transitionOutDurationSec ?? 0) : 0;
  const assetIds = combineAssetIds(first.assetIds ?? [], second.assetIds ?? [], availableAssets);

  const preservedFirstShots: Shot[] = firstShots.map((shot) => ({
    ...shot,
    keyframeTakes: [...shot.keyframeTakes],
    clipTakes: [...shot.clipTakes],
  }));

  const preservedSecondShots: Shot[] = secondShots.map((shot, j) => {
    const trimmedOverride = shot.promptOverride?.trim();
    const promptOverride = trimmedOverride
      ? trimmedOverride
      : secondDesc && secondDesc !== mergedDescTrim
        ? secondDesc
        : undefined;
    const continuityMode =
      j === 0
        ? second.continuityFromPrevious || shot.continuityMode === 'last-frame'
          ? 'last-frame'
          : 'independent'
        : shot.continuityMode;

    return {
      ...shot,
      keyframeTakes: [...shot.keyframeTakes],
      clipTakes: [...shot.clipTakes],
      promptOverride,
      continuityMode,
    };
  });

  let combinedShots: Shot[] = [...preservedFirstShots, ...preservedSecondShots].map(
    (shot, index) => ({
      ...shot,
      index,
    }),
  );

  const rawSum = combinedShots.reduce((sum, sh) => sum + sh.targetDurationSec, 0);
  if (Math.abs(rawSum - mergedDuration) > 0.05 && rawSum > 0) {
    const scaled = combinedShots.map((sh) => (sh.targetDurationSec / rawSum) * mergedDuration);
    const adjusted = adjustDurationsToTotal(scaled, mergedDuration);
    if (adjusted) {
      combinedShots = combinedShots.map((sh, i) => {
        const oldDur = sh.targetDurationSec;
        const newDur = adjusted[i];
        return {
          ...sh,
          targetDurationSec: newDur,
          stale:
            sh.clipTakes.length > 0
              ? Boolean(sh.stale || Math.abs(oldDur - newDur) > 0.05)
              : false,
        };
      });
    }
  }

  const mergedScene: Scene = {
    id: first.id,
    title: mergeSceneTitles(first.title, second.title),
    startSec,
    endSec,
    lyrics: mergeSceneLyrics(first.lyrics, second.lyrics),
    description,
    mood,
    cameraMove: first.cameraMove,
    transitionIn: first.transitionIn,
    transitionDurationSec: first.transitionDurationSec,
    transitionOut,
    transitionOutDurationSec,
    tierOverride: first.tierOverride ?? null,
    assetIds,
    continuityFromPrevious: first.continuityFromPrevious,
    shots: combinedShots,
  };

  return {
    ...mergedScene,
    shots: reconcileSceneShots(mergedScene, styleBible, makeShotId, availableAssets),
  };
}

/**
 * Splits a multi-shot scene into N contiguous 1-shot scenes, preserving each
 * shot's ID, generated takes, continuity, transitions, and prompt overrides.
 */
export function splitSceneIntoShotScenes(
  scene: Scene,
  styleBible: StyleBible,
  makeSceneId: () => string,
  makeShotId: () => string,
  availableAssets?: AssetRef[],
): Scene[] {
  const shots = scene.shots ?? [];
  const n = shots.length;
  if (n < 2) {
    throw new Error('Scene must have at least 2 shots to split by shots.');
  }

  const b0 = roundToCentisec(Math.max(0, scene.startSec));
  const bn = roundToCentisec(Math.max(b0 + 0.5 * n, scene.endSec));
  const totalDur = roundToCentisec(bn - b0);
  const canFitIn8sSlots = totalDur <= n * 8 + 0.001;

  const rawDurations = shots.map((sh) => Math.max(0.5, sh.targetDurationSec || totalDur / n));
  const rawSum = rawDurations.reduce((a, b) => a + b, 0);
  const scale = Math.abs(rawSum - totalDur) > 0.05 ? totalDur / rawSum : 1;

  const boundaries: number[] = [b0];
  let rawCursor = b0;
  for (let i = 0; i < n - 1; i++) {
    rawCursor += rawDurations[i] * scale;
    const candidate = roundToCentisec(rawCursor);
    const prevStart = boundaries[i];
    const remainingCount = n - 1 - i;
    const minCut = roundToCentisec(
      Math.max(prevStart + 0.5, canFitIn8sSlots ? bn - remainingCount * 8 : prevStart + 0.5),
    );
    const maxCut = roundToCentisec(
      Math.min(canFitIn8sSlots ? prevStart + 8 : bn - remainingCount * 0.5, bn - remainingCount * 0.5),
    );
    const cut =
      minCut <= maxCut
        ? Math.min(maxCut, Math.max(minCut, candidate))
        : Math.max(prevStart + 0.5, Math.min(bn - remainingCount * 0.5, candidate));
    boundaries.push(roundToCentisec(cut));
  }
  boundaries.push(bn);

  const baseTitle = scene.title.trim();

  return shots.map((shot, i) => {
    const trimmedOverride = shot.promptOverride?.trim();
    const isFirst = i === 0;
    const isLast = i === n - 1;
    const transitionOut = isLast ? (scene.transitionOut ?? 'none') : 'none';
    const transitionOutDurationSec =
      isLast && transitionOut !== 'none' ? (scene.transitionOutDurationSec ?? 0) : 0;

    const preservedShot: Shot = {
      ...shot,
      index: 0,
      keyframeTakes: [...shot.keyframeTakes],
      clipTakes: [...shot.clipTakes],
      ...(trimmedOverride ? { promptOverride: undefined } : {}),
    };

    const nextScene: Scene = {
      id: isFirst ? scene.id : makeSceneId(),
      title: baseTitle ? `${baseTitle} (Part ${i + 1})` : `Part ${i + 1}`,
      startSec: boundaries[i],
      endSec: boundaries[i + 1],
      lyrics: scene.lyrics,
      description: trimmedOverride ? trimmedOverride : scene.description,
      mood: scene.mood,
      cameraMove: scene.cameraMove,
      transitionIn: isFirst ? scene.transitionIn : 'cut',
      transitionDurationSec: isFirst ? scene.transitionDurationSec : 0,
      transitionOut,
      transitionOutDurationSec,
      tierOverride: scene.tierOverride,
      assetIds: [...scene.assetIds],
      continuityFromPrevious: isFirst
        ? scene.continuityFromPrevious
        : shot.continuityMode === 'last-frame',
      shots: [preservedShot],
    };

    return {
      ...nextScene,
      shots: reconcileSceneShots(nextScene, styleBible, makeShotId, availableAssets),
    };
  });
}
