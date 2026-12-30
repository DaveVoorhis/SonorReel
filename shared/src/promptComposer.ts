import type { CameraMove, Project, Scene, Shot } from './types.js';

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

export function composeShotPrompt(project: Project, scene: Scene, shot: Shot): ComposedPrompt {
  const parts: string[] = [];

  const mainVisual = (shot.promptOverride?.trim() || scene.description.trim() || scene.title.trim());
  if (mainVisual) {
    parts.push(mainVisual.endsWith('.') ? mainVisual : `${mainVisual}.`);
  }

  if (scene.mood.trim()) {
    parts.push(`Mood and lighting: ${scene.mood.trim()}.`);
  }

  parts.push(`Camera movement: ${CAMERA_PHRASING[scene.cameraMove] ?? scene.cameraMove}.`);

  // Veo 3.1 supports up to 3 reference images per shot.
  const referencedAssets = scene.assetIds
    .map((id) => project.assets.find((a) => a.id === id))
    .filter((a): a is NonNullable<typeof a> => Boolean(a))
    .slice(0, 3);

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
  if (visualStyle.trim()) {
    parts.push(`Visual style: ${visualStyle.trim()}.`);
  }
  if (colorPalette.trim()) {
    parts.push(`Color palette: ${colorPalette.trim()}.`);
  }
  if (cinematography.trim()) {
    parts.push(`Cinematography: ${cinematography.trim()}.`);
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
    referencedAssetIds: referencedAssets.map((a) => a.id),
  };
}
