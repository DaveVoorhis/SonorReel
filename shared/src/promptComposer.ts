import type { AssetRef, CameraMove, Project, Scene, Shot } from './types.js';

const CAMERA_PHRASING: Record<CameraMove, string> = {
  static: 'locked-off static tripod framing',
  'slow-push-in': 'slow cinematic dolly push-in toward the subject',
  'slow-pull-out': 'slow pull-out revealing the surrounding environment',
  'pan-left': 'smooth horizontal pan to the left',
  'pan-right': 'smooth horizontal pan to the right',
  tracking: 'fluid tracking shot moving smoothly with the subject',
  orbit: 'gentle orbital camera arc around the subject',
  handheld: 'expressive subtle handheld documentary camera motion',
  'aerial-crane': 'sweeping elevated crane descent establishing scale',
};

export interface ComposedPrompt {
  prompt: string;
  negativePrompt: string;
  referencedAssetIds: string[];
}

function trimTrailingPeriods(text: string): string {
  return text.trim().replace(/\.+$/, '');
}

export function mergeAvailableAssets(
  projectAssets: AssetRef[],
  sharedAssets: AssetRef[] = [],
): AssetRef[] {
  const seen = new Set<string>();
  const merged: AssetRef[] = [];
  for (const a of projectAssets) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    merged.push({ ...a, scope: a.scope ?? 'project' });
  }
  for (const a of sharedAssets) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    merged.push({ ...a, scope: 'shared' });
  }
  return merged;
}

export function composeShotPrompt(
  project: Project,
  scene: Scene,
  shot: Shot,
  sharedAssets: AssetRef[] = [],
): ComposedPrompt {
  const parts: string[] = [];

  const mainVisual = trimTrailingPeriods(
    shot.promptOverride?.trim() || scene.description.trim() || scene.title.trim(),
  );
  if (mainVisual) {
    parts.push(`${mainVisual}.`);
  }

  const mood = trimTrailingPeriods(scene.mood);
  if (mood) {
    parts.push(`Mood and lighting: ${mood}.`);
  }

  parts.push(`Camera movement: ${CAMERA_PHRASING[scene.cameraMove] ?? scene.cameraMove}.`);

  // Veo 3.1 supports up to 3 reference images per shot; keep all text-only refs plus up to 3 image-backed refs.
  const availableAssets = mergeAvailableAssets(project.assets, sharedAssets);
  const byId = new Map(availableAssets.map((a) => [a.id, a]));
  const referencedAssets: AssetRef[] = [];
  const imageBackedIds: string[] = [];
  for (const id of scene.assetIds) {
    const asset = byId.get(id);
    if (!asset) continue;
    if (asset.filename) {
      if (imageBackedIds.length >= 3) continue;
      imageBackedIds.push(asset.id);
    }
    referencedAssets.push(asset);
  }

  if (referencedAssets.length > 0) {
    const assetDescriptions = referencedAssets.map((a) =>
      a.description.trim() ? `${a.name} (${a.type}: ${a.description.trim()})` : `${a.name} (${a.type})`,
    );
    parts.push(`Featured consistency references: ${assetDescriptions.join('; ')}.`);
  }

  if (scene.lyrics.trim()) {
    const compactLyrics = scene.lyrics
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join(' / ');
    if (compactLyrics) {
      parts.push(`Visual storytelling evokes the lyric theme: "${compactLyrics}".`);
    }
  }

  const { visualStyle, colorPalette, cinematography, negativePrompt, aspectRatio } = project.styleBible;
  const cleanStyle = trimTrailingPeriods(visualStyle);
  if (cleanStyle) {
    parts.push(`Visual style: ${cleanStyle}.`);
  }
  const cleanPalette = trimTrailingPeriods(colorPalette);
  if (cleanPalette) {
    parts.push(`Color palette: ${cleanPalette}.`);
  }
  const cleanCine = trimTrailingPeriods(cinematography);
  if (cleanCine) {
    parts.push(`Cinematography: ${cleanCine}.`);
  }

  if (shot.index > 0 || scene.continuityFromPrevious) {
    parts.push(
      `Seamless visual continuity from the preceding frame (shot ${shot.index + 1} of ${scene.shots.length}, ${shot.targetDurationSec.toFixed(1)}s beat, ${aspectRatio} composition).`,
    );
  } else {
    parts.push(`Composed for ${aspectRatio} framing, ${shot.targetDurationSec.toFixed(1)}s duration.`);
  }

  return {
    prompt: parts.join(' '),
    negativePrompt: negativePrompt.trim(),
    referencedAssetIds: imageBackedIds,
  };
}
