import { GoogleGenAI } from '@google/genai';
import { mergeAvailableAssets, type Project, type ProviderSettings, type Scene } from '@sonorreel/shared';
import { resolveVertexLocationForModel } from '../providers/veoProvider.js';
import { listSharedAssets } from '../storage/libraryStore.js';

export interface EnhanceResult {
  description: string;
  mood: string;
  usedGemini: boolean;
}

export function createAssistClient(settings: ProviderSettings): GoogleGenAI | null {
  if (settings.activeProvider === 'mock') {
    return null;
  }
  const model = settings.geminiTextModel || 'gemini-3.5-flash';
  if (settings.activeProvider === 'veo-vertex' && settings.vertexProject) {
    return new GoogleGenAI({
      vertexai: true,
      project: settings.vertexProject,
      location: resolveVertexLocationForModel(model, settings.vertexLocation),
    });
  }
  if (settings.geminiApiKey) {
    return new GoogleGenAI({ apiKey: settings.geminiApiKey });
  }
  if (settings.vertexProject) {
    return new GoogleGenAI({
      vertexai: true,
      project: settings.vertexProject,
      location: resolveVertexLocationForModel(model, settings.vertexLocation),
    });
  }
  return null;
}

export async function enhanceScenePrompt(opts: {
  project: Project;
  scene: Scene;
  settings: ProviderSettings;
}): Promise<EnhanceResult> {
  const { project, scene, settings } = opts;
  const ai = createAssistClient(settings);
  const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());

  if (ai) {
    try {
      const assetNames = scene.assetIds
        .map((id) => availableAssets.find((a) => a.id === id))
        .filter((a): a is NonNullable<typeof a> => Boolean(a))
        .map((a) => (a.description.trim() ? `${a.name} (${a.type}: ${a.description.trim()})` : `${a.name} (${a.type})`))
        .join(', ');

      const prompt = [
        'You are a music video director crafting prompts for Google Veo 3.1.',
        `Song project: "${project.name}"`,
        `Global visual style: ${project.styleBible.visualStyle}`,
        `Color palette: ${project.styleBible.colorPalette}`,
        `Cinematography: ${project.styleBible.cinematography}`,
        `Scene title: ${scene.title} (${(scene.endSec - scene.startSec).toFixed(1)}s)`,
        `Lyrics in this scene: ${scene.lyrics || '(instrumental)'}`,
        `Current visual notes: ${scene.description || '(none)'}`,
        `Featured assets: ${assetNames || '(none)'}`,
        `Camera move: ${scene.cameraMove}`,
        '',
        'Respond strictly with JSON containing {"description": "<vivid 1-2 sentence cinematic shot description focused on motion, lighting, and framing>", "mood": "<concise 3-5 word lighting and mood phrase>"}. No markdown fences.',
      ].join('\n');

      const response = await ai.models.generateContent({
        model: settings.geminiTextModel || 'gemini-3.5-flash',
        contents: prompt,
      });

      const rawText = (response.text ?? '').trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(rawText) as { description?: string; mood?: string };
      if (parsed.description && parsed.description.trim()) {
        return {
          description: parsed.description.trim(),
          mood: (parsed.mood ?? scene.mood).trim() || scene.mood,
          usedGemini: true,
        };
      }
    } catch {
      // Fall through cleanly to offline cinematic enhancer.
    }
  }

  // Deterministic offline enhancer for Mock Studio mode or when no API key is configured.
  const firstLyric = scene.lyrics.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  const assetRefs = scene.assetIds
    .map((id) => availableAssets.find((a) => a.id === id)?.name)
    .filter(Boolean);
  const subject = assetRefs.length > 0 ? assetRefs.join(' inside ') : 'the central protagonist';
  const baseDesc = scene.description.trim()
    ? scene.description.trim().replace(/\.$/, '')
    : `Cinematic frame featuring ${subject}`;

  const lyricCue = firstLyric ? `, visually echoing "${firstLyric}"` : '';
  const paletteHint = project.styleBible.colorPalette.trim()
    ? ` bathed in ${project.styleBible.colorPalette.trim().toLowerCase()}`
    : '';
  const lensHint = project.styleBible.cinematography.trim()
    ? ` Captured with ${project.styleBible.cinematography.trim().toLowerCase()}`
    : ' Captured with shallow depth of field and subtle atmospheric haze';

  return {
    description: `${baseDesc}${lyricCue}${paletteHint}.${lensHint}, natural subject motion matched to the musical beat.`,
    mood: scene.mood.trim() || 'Cinematic atmospheric glow',
    usedGemini: false,
  };
}
