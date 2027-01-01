import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { nanoid } from 'nanoid';
import {
  buildScenesFromLrc,
  formatLrc,
  mergeAvailableAssets,
  reconcileSceneShots,
  type CameraMove,
  type Project,
  type ProviderSettings,
  type Scene,
  type ScenePacing,
  type TranscribedLine,
  type TranscriptionRequest,
  type TranscriptionResult,
  type TransitionOutType,
  type TransitionType,
} from '@sonorreel/shared';
import { resolveMediaFile } from '../storage/projectStore.js';
import { listSharedAssets } from '../storage/libraryStore.js';
import { resolveVertexLocationForModel } from '../providers/veoProvider.js';
import { runFfmpeg } from '../utils/ffmpeg.js';
import { enhanceScenePrompt } from './aiAssistService.js';
import {
  getInstalledModelPath,
  resolveWhisperCliPath,
} from './whisperModelService.js';

const VALID_CAMERA_MOVES: Set<CameraMove> = new Set([
  'static',
  'slow-push-in',
  'slow-pull-out',
  'pan-left',
  'pan-right',
  'tracking',
  'orbit',
  'handheld',
  'aerial-crane',
]);

const FIRST_SCENE_TRANSITIONS: Set<TransitionType> = new Set([
  'cut',
  'fade-from-black',
  'fade-from-white',
]);

const BETWEEN_SCENE_TRANSITIONS: Set<TransitionType> = new Set([
  'cut',
  'crossfade',
  'fade-black',
  'fade-white',
  'wipe-left',
  'wipe-right',
  'dissolve',
]);

const VALID_TRANSITIONS_OUT: Set<TransitionOutType> = new Set([
  'none',
  'fade-to-black',
  'fade-to-white',
]);

const PACING_BOUNDS: Record<ScenePacing, { minSec: number; maxSec: number; label: string }> = {
  fast: { minSec: 3, maxSec: 7, label: 'fast cuts (~4–7s per scene)' },
  standard: { minSec: 4, maxSec: 10, label: 'balanced pacing (~6–10s per scene)' },
  dynamic: { minSec: 4, maxSec: 11, label: 'dynamic song-section pacing (~4–11s per scene)' },
  cinematic: { minSec: 6, maxSec: 14, label: 'slow cinematic shots (~8–14s per scene)' },
};

const NOISE_LINE_REGEX =
  /^(\[?(blank_audio|music|instrumental|applause|laughter|silence|singing|inaudible|no vocals|sound)]?|\(.*(music|instrumental|applause|silence|singing|inaudible).*\)|[♪♫♬\s.,!?-]+)$/i;

function roundSec(val: number): number {
  return Math.round(val * 100) / 100;
}

function cleanLyricText(raw: string): string {
  return raw
    .replace(/[♪♫♬]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTimestampString(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})$/);
  if (!m) return undefined;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  const sec = Number.parseInt(m[3], 10);
  const ms = Number.parseInt(m[4].padEnd(3, '0').slice(0, 3), 10);
  return roundSec(h * 3600 + min * 60 + sec + ms / 1000);
}

/**
 * Parses `whisper-cli -oj` JSON output into clean, time-clamped vocal lines,
 * stripping common music/silence non-lyric hallucination tokens.
 */
export function parseWhisperJsonOutput(jsonPayload: unknown, durationSec: number): TranscribedLine[] {
  const safeDuration = Math.max(0.5, roundSec(durationSec));
  const payload = jsonPayload as {
    transcription?: Array<{
      offsets?: { from?: number; to?: number };
      timestamps?: { from?: string; to?: string };
      text?: string;
    }>;
  };
  const items = Array.isArray(payload?.transcription) ? payload.transcription : [];
  const results: TranscribedLine[] = [];

  for (const item of items) {
    const rawText = typeof item?.text === 'string' ? item.text : '';
    const cleaned = cleanLyricText(rawText);
    if (!cleaned || NOISE_LINE_REGEX.test(cleaned)) continue;

    let startSec: number | undefined;
    let endSec: number | undefined;

    if (typeof item.offsets?.from === 'number') {
      startSec = roundSec(item.offsets.from / 1000);
    } else {
      startSec = parseTimestampString(item.timestamps?.from);
    }
    if (typeof item.offsets?.to === 'number') {
      endSec = roundSec(item.offsets.to / 1000);
    } else {
      endSec = parseTimestampString(item.timestamps?.to);
    }

    if (startSec === undefined || !Number.isFinite(startSec)) continue;
    startSec = Math.max(0, Math.min(safeDuration, startSec));
    if (endSec !== undefined && Number.isFinite(endSec)) {
      endSec = Math.max(startSec, Math.min(safeDuration, endSec));
    }

    // Deduplicate immediate exact repeats caused by silent-loop hallucinations.
    const prev = results[results.length - 1];
    if (prev && prev.text.toLowerCase() === cleaned.toLowerCase() && startSec - prev.startSec < 0.8) {
      continue;
    }

    results.push({ startSec, endSec, text: cleaned });
  }

  return results.sort((a, b) => a.startSec - b.startSec);
}

function stripJsonFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

/**
 * Parses and normalizes structured JSON from Gemini Audio into clean timestamped lines
 * and contiguous scenes covering [0, durationSec].
 */
export function normalizeGeminiTranscription(
  rawJson: string,
  durationSec: number,
  makeId: () => string,
): { lines: TranscribedLine[]; scenes: Scene[]; warnings: string[] } {
  const safeDuration = Math.max(4, roundSec(durationSec));
  const warnings: string[] = [];

  let parsed: {
    lines?: Array<{ startSec?: unknown; endSec?: unknown; text?: unknown }>;
    scenes?: Array<{
      title?: unknown;
      startSec?: unknown;
      endSec?: unknown;
      lyrics?: unknown;
      description?: unknown;
      mood?: unknown;
      cameraMove?: unknown;
      transitionIn?: unknown;
      transitionDurationSec?: unknown;
      transitionOut?: unknown;
      transitionOutDurationSec?: unknown;
    }>;
  };

  try {
    parsed = JSON.parse(stripJsonFences(rawJson));
  } catch (err) {
    throw new Error(`Gemini returned invalid JSON transcript: ${(err as Error).message}`);
  }

  const lines: TranscribedLine[] = [];
  if (Array.isArray(parsed.lines)) {
    for (const l of parsed.lines) {
      const text = typeof l?.text === 'string' ? cleanLyricText(l.text) : '';
      const startRaw = Number(l?.startSec);
      if (!text || !Number.isFinite(startRaw)) continue;
      const startSec = roundSec(Math.max(0, Math.min(safeDuration, startRaw)));
      const endRaw = Number(l?.endSec);
      const endSec =
        Number.isFinite(endRaw) && endRaw >= startSec
          ? roundSec(Math.min(safeDuration, endRaw))
          : undefined;
      lines.push({ startSec, endSec, text });
    }
    lines.sort((a, b) => a.startSec - b.startSec);
  }

  const rawScenes = Array.isArray(parsed.scenes) ? parsed.scenes : [];
  const normalizedScenes: Scene[] = [];

  if (rawScenes.length > 0) {
    const sorted = [...rawScenes]
      .filter((s) => Number.isFinite(Number(s?.startSec)))
      .sort((a, b) => Number(a.startSec) - Number(b.startSec));

    let cursor = 0;
    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i];
      const isFirst = i === 0;
      const isLast = i === sorted.length - 1;
      const rawEnd = Number(s.endSec);

      let startSec = isFirst ? 0 : cursor;
      let endSec: number;
      if (isLast) {
        endSec = safeDuration;
      } else if (Number.isFinite(rawEnd) && rawEnd > startSec + 1.5) {
        endSec = Math.min(safeDuration - 1.5, rawEnd);
      } else {
        const nextStart = Number(sorted[i + 1]?.startSec);
        endSec =
          Number.isFinite(nextStart) && nextStart > startSec + 1.5
            ? Math.min(safeDuration - 1.5, nextStart)
            : Math.min(safeDuration, startSec + 6);
      }

      if (endSec - startSec < 1.5 && !isLast) {
        continue;
      }
      startSec = roundSec(startSec);
      endSec = roundSec(Math.max(startSec + 0.5, endSec));
      cursor = endSec;

      const camRaw = String(s.cameraMove ?? 'slow-push-in') as CameraMove;
      const cameraMove: CameraMove = VALID_CAMERA_MOVES.has(camRaw) ? camRaw : 'slow-push-in';

      const transRaw = String(s.transitionIn ?? (isFirst ? 'cut' : 'crossfade')) as TransitionType;
      let transitionIn: TransitionType;
      if (isFirst) {
        transitionIn = FIRST_SCENE_TRANSITIONS.has(transRaw) ? transRaw : 'cut';
      } else if (transRaw === 'fade-from-black') {
        transitionIn = 'fade-black';
      } else if (transRaw === 'fade-from-white') {
        transitionIn = 'fade-white';
      } else if (BETWEEN_SCENE_TRANSITIONS.has(transRaw)) {
        transitionIn = transRaw;
      } else {
        transitionIn = 'crossfade';
      }

      const rawTransDur = Number(s.transitionDurationSec);
      const isFadeTrans =
        transitionIn === 'fade-from-black' ||
        transitionIn === 'fade-from-white' ||
        transitionIn === 'fade-black' ||
        transitionIn === 'fade-white';
      const transitionDurationSec =
        transitionIn === 'cut'
          ? 0
          : Number.isFinite(rawTransDur)
            ? roundSec(Math.max(0.2, Math.min(5, rawTransDur)))
            : isFadeTrans
              ? 1
              : 0.6;

      const transOutRaw = String(s.transitionOut ?? 'none') as TransitionOutType;
      const transitionOut: TransitionOutType = VALID_TRANSITIONS_OUT.has(transOutRaw)
        ? transOutRaw
        : 'none';
      const rawTransOutDur = Number(s.transitionOutDurationSec);
      const transitionOutDurationSec =
        transitionOut === 'none'
          ? 0
          : Number.isFinite(rawTransOutDur)
            ? roundSec(Math.max(0.2, Math.min(5, rawTransOutDur)))
            : 1;

      normalizedScenes.push({
        id: makeId(),
        title: typeof s.title === 'string' && s.title.trim() ? s.title.trim() : `Scene ${normalizedScenes.length + 1}`,
        startSec,
        endSec,
        lyrics: typeof s.lyrics === 'string' ? s.lyrics.trim() : '',
        description:
          typeof s.description === 'string' && s.description.trim()
            ? s.description.trim()
            : 'Atmospheric cinematic visual sequence matched to the musical arrangement.',
        mood: typeof s.mood === 'string' && s.mood.trim() ? s.mood.trim() : 'Cinematic, evocative',
        cameraMove,
        transitionIn,
        transitionDurationSec,
        transitionOut,
        transitionOutDurationSec,
        tierOverride: null,
        assetIds: [],
        continuityFromPrevious: false,
        shots: [],
      });
    }

    if (normalizedScenes.length > 0) {
      normalizedScenes[0].startSec = 0;
      normalizedScenes[normalizedScenes.length - 1].endSec = safeDuration;
      for (let i = 1; i < normalizedScenes.length; i++) {
        normalizedScenes[i].startSec = normalizedScenes[i - 1].endSec;
      }
      for (let i = 0; i < normalizedScenes.length - 1; i++) {
        normalizedScenes[i].transitionOut = 'none';
        normalizedScenes[i].transitionOutDurationSec = 0;
      }
    }
  }

  if (normalizedScenes.length === 0) {
    warnings.push('No structured scenes returned; grouped scenes directly from timestamped lyrics.');
    const fallbackScenes = buildScenesFromLrc(
      lines.map((l) => ({ timeSec: l.startSec, text: l.text })),
      safeDuration,
      makeId,
    );
    return { lines, scenes: fallbackScenes, warnings };
  }

  if (lines.length === 0) {
    warnings.push('No sung lyrics were detected — created instrumental scene structure.');
  }

  return { lines, scenes: normalizedScenes, warnings };
}

function createGeminiClient(settings: ProviderSettings, modelName = ''): GoogleGenAI {
  if (settings.activeProvider === 'veo-vertex' && settings.vertexProject) {
    return new GoogleGenAI({
      vertexai: true,
      project: settings.vertexProject,
      location: resolveVertexLocationForModel(modelName, settings.vertexLocation),
    });
  }
  if (settings.geminiApiKey) {
    return new GoogleGenAI({ apiKey: settings.geminiApiKey });
  }
  if (settings.vertexProject) {
    return new GoogleGenAI({
      vertexai: true,
      project: settings.vertexProject,
      location: resolveVertexLocationForModel(modelName, settings.vertexLocation),
    });
  }
  throw new Error(
    'Gemini Audio requires a Gemini API key (or Vertex AI Project ID). Open Settings to configure one, or switch to Local Whisper.',
  );
}

async function runWhisperCli(
  cliPath: string,
  args: string[],
  signal?: AbortSignal,
  onProgress?: (fraction: number, message: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cliPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let tick = 0;
    let aborted = false;

    const progressTimer = setInterval(() => {
      if (aborted) return;
      tick += 1;
      const pct = Math.min(0.78, 0.22 + tick * 0.04);
      onProgress?.(pct, 'Transcribing vocals with local Whisper (Metal GPU)…');
    }, 2500);

    const onAbort = () => {
      aborted = true;
      proc.kill('SIGTERM');
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    proc.stdout.on('data', () => {
      // whisper-cli prints transcribed lines to stdout; actual structured output is in JSON file.
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 6000) stderr = stderr.slice(-4000);
    });
    proc.on('error', (err) => {
      clearInterval(progressTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(new Error(`Failed to launch whisper-cli: ${err.message}`));
    });
    proc.on('close', (code) => {
      clearInterval(progressTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (aborted) return reject(new Error('Cancelled by user'));
      if (code !== 0) {
        return reject(new Error(`whisper-cli exited with code ${code}: ${stderr.trim().slice(-800)}`));
      }
      resolve();
    });
  });
}

async function batchEnhanceScenesWithGemini(
  project: Project,
  scenes: Scene[],
  settings: ProviderSettings,
): Promise<Scene[] | null> {
  if (!settings.geminiApiKey && !settings.vertexProject) return null;
  try {
    const modelName = settings.geminiTextModel || 'gemini-3.5-flash';
    const ai = createGeminiClient(settings, modelName);
    const assetList = mergeAvailableAssets(project.assets, listSharedAssets())
      .map((a) => `${a.name} (${a.type}: ${a.description || 'no description'})`)
      .join('; ');

    const sceneInputs = scenes.map((s, idx) => ({
      index: idx,
      startSec: s.startSec,
      endSec: s.endSec,
      lyrics: s.lyrics,
    }));

    const prompt = [
      'You are an award-winning music video director crafting prompts for Google Veo 3.1.',
      `Project: "${project.name}"`,
      `Style Bible — Visual Style: ${project.styleBible.visualStyle}; Color Palette: ${project.styleBible.colorPalette}; Cinematography: ${project.styleBible.cinematography}`,
      `Available cast/locations: ${assetList || '(none specified)'}`,
      '',
      'For each timed scene below, return strictly a JSON object {"scenes": [{ "index": number, "title": string, "description": string, "mood": string, "cameraMove": string }]}.',
      `Valid cameraMove values: ${[...VALID_CAMERA_MOVES].join(', ')}.`,
      'Make descriptions vivid, 1-2 sentences, focused on visual storytelling, subject action, lighting, and framing.',
      'Scenes:',
      JSON.stringify(sceneInputs),
    ].join('\n');

    const res = await ai.models.generateContent({
      model: modelName,
      contents: prompt,
      config: { responseMimeType: 'application/json' },
    });

    const parsed = JSON.parse(stripJsonFences(res.text ?? '')) as {
      scenes?: Array<{
        index?: number;
        title?: string;
        description?: string;
        mood?: string;
        cameraMove?: string;
      }>;
    };

    if (!Array.isArray(parsed.scenes)) return null;
    const byIdx = new Map<number, (typeof parsed.scenes)[number]>();
    for (const s of parsed.scenes) {
      if (typeof s?.index === 'number') byIdx.set(s.index, s);
    }

    return scenes.map((scene, idx) => {
      const enh = byIdx.get(idx);
      if (!enh) return scene;
      const camRaw = String(enh.cameraMove ?? scene.cameraMove) as CameraMove;
      return {
        ...scene,
        title: typeof enh.title === 'string' && enh.title.trim() ? enh.title.trim() : scene.title,
        description:
          typeof enh.description === 'string' && enh.description.trim()
            ? enh.description.trim()
            : scene.description,
        mood: typeof enh.mood === 'string' && enh.mood.trim() ? enh.mood.trim() : scene.mood,
        cameraMove: VALID_CAMERA_MOVES.has(camRaw) ? camRaw : scene.cameraMove,
      };
    });
  } catch {
    return null;
  }
}

async function transcribeWithWhisper(opts: {
  project: Project;
  audioPath: string;
  durationSec: number;
  request: TranscriptionRequest;
  settings: ProviderSettings;
  onProgress?: (fraction: number, message: string) => void;
  signal?: AbortSignal;
}): Promise<TranscriptionResult> {
  const { project, audioPath, durationSec, request, settings, onProgress, signal } = opts;

  const cliPath = resolveWhisperCliPath();
  if (!cliPath) {
    throw new Error(
      'whisper-cli is not installed on this machine. Install whisper-cpp via Homebrew (`brew install whisper-cpp`) or switch to Gemini Audio.',
    );
  }

  const modelId = request.whisperModelId ?? settings.defaultWhisperModel ?? 'large-v3-turbo-q5_0';
  const modelPath = getInstalledModelPath(modelId);
  if (!modelPath) {
    throw new Error(
      `Whisper model "${modelId}" is not downloaded yet. Click Download next to "${modelId}" in the Auto-Transcribe dialog (or Settings), then try again.`,
    );
  }

  const tmpId = nanoid(8);
  const tmpWav = path.join(os.tmpdir(), `sonorreel-whisper-${tmpId}.wav`);
  const tmpOutPrefix = path.join(os.tmpdir(), `sonorreel-whisper-${tmpId}`);
  const tmpJson = `${tmpOutPrefix}.json`;

  try {
    onProgress?.(0.08, 'Preparing 16 kHz mono audio for Whisper…');
    await runFfmpeg(
      ['-i', audioPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-y', tmpWav],
      { signal },
    );

    const language = request.language && request.language.trim() ? request.language.trim() : 'auto';
    onProgress?.(0.2, `Running local Whisper (${modelId})…`);

    await runWhisperCli(
      cliPath,
      [
        '-m',
        modelPath,
        '-l',
        language,
        '-oj',
        '-of',
        tmpOutPrefix,
        '-sns',
        '-nth',
        '0.65',
        '-t',
        '4',
        tmpWav,
      ],
      signal,
      onProgress,
    );

    if (!fs.existsSync(tmpJson)) {
      throw new Error('whisper-cli completed without writing JSON output.');
    }

    const rawJson = JSON.parse(fs.readFileSync(tmpJson, 'utf8'));
    const lines = parseWhisperJsonOutput(rawJson, durationSec);
    const lrcLines = lines.map((l) => ({ timeSec: l.startSec, text: l.text }));
    const lrcText = formatLrc(lrcLines);

    const warnings: string[] = [];
    if (lines.length === 0) {
      warnings.push(
        'No vocals detected by Whisper. Try a larger model (e.g. Large v3 Turbo), set the explicit language, or use Gemini Audio for heavily mixed tracks.',
      );
    }

    const pacing = request.pacing ?? 'standard';
    const bounds = PACING_BOUNDS[pacing];
    let scenes = buildScenesFromLrc(lrcLines, durationSec, () => nanoid(8), {
      minSceneDurationSec: bounds.minSec,
      maxSceneDurationSec: bounds.maxSec,
    });

    if (request.generateVisualPrompts !== false && scenes.length > 0) {
      onProgress?.(0.84, 'Drafting cinematic scene prompts from lyrics…');
      if (request.enhancePromptsWithGemini && (settings.geminiApiKey || settings.vertexProject)) {
        const enhanced = await batchEnhanceScenesWithGemini(project, scenes, settings);
        if (enhanced) {
          scenes = enhanced;
        } else {
          warnings.push('Gemini prompt enhancement failed; fell back to offline cinematic prompt drafts.');
          scenes = await Promise.all(
            scenes.map(async (scene) => {
              const enh = await enhanceScenePrompt({
                project,
                scene,
                settings: { ...settings, activeProvider: 'mock' },
              });
              return { ...scene, description: enh.description, mood: enh.mood };
            }),
          );
        }
      } else {
        scenes = await Promise.all(
          scenes.map(async (scene) => {
            const enh = await enhanceScenePrompt({
              project,
              scene,
              settings: { ...settings, activeProvider: 'mock' },
            });
            return { ...scene, description: enh.description, mood: enh.mood };
          }),
        );
      }
    }

    const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
    scenes = scenes.map((scene) => ({
      ...scene,
      shots: reconcileSceneShots(scene, project.styleBible, () => nanoid(8), availableAssets),
    }));

    onProgress?.(1, `Transcribed ${lines.length} lyric line(s) into ${scenes.length} scene(s)`);
    return {
      engine: 'local-whisper',
      modelUsed: modelId,
      lines,
      lrcText,
      scenes,
      warnings,
    };
  } finally {
    for (const f of [tmpWav, tmpJson]) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }
}

async function transcribeWithGeminiAudio(opts: {
  project: Project;
  audioPath: string;
  durationSec: number;
  request: TranscriptionRequest;
  settings: ProviderSettings;
  onProgress?: (fraction: number, message: string) => void;
  signal?: AbortSignal;
}): Promise<TranscriptionResult> {
  const { project, audioPath, durationSec, request, settings, onProgress, signal } = opts;

  const modelName = settings.geminiTextModel || 'gemini-3.5-flash';
  const ai = createGeminiClient(settings, modelName);
  const tmpMp3 = path.join(os.tmpdir(), `sonorreel-gemini-${nanoid(8)}.mp3`);

  try {
    onProgress?.(0.15, 'Compressing audio for Gemini upload…');
    await runFfmpeg(
      ['-i', audioPath, '-vn', '-ac', '1', '-ar', '24000', '-b:a', '64k', '-y', tmpMp3],
      { signal },
    );

    const mp3Bytes = fs.readFileSync(tmpMp3);
    const base64Audio = mp3Bytes.toString('base64');

    const pacing = request.pacing ?? 'standard';
    const pacingDesc = PACING_BOUNDS[pacing].label;
    const languageNote =
      request.language && request.language !== 'auto'
        ? `Primary language hint: ${request.language}.`
        : 'Detect the sung language automatically.';
    const wantPrompts = request.generateVisualPrompts !== false;
    const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
    const assetList = availableAssets
      .map((a) => `${a.name} (${a.type}: ${a.description || 'no description'})`)
      .join('; ');

    const prompt = [
      `Listen carefully to this music track (exact total duration: ${durationSec.toFixed(2)} seconds).`,
      languageNote,
      'Transcribe all audible sung lyrics with accurate phrase timestamps.',
      `Group the song chronologically into contiguous visual music-video scenes covering 0 to ${durationSec.toFixed(2)} seconds with ${pacingDesc} (include Intro / Instrumental / Outro scenes if needed).`,
      wantPrompts
        ? [
            `Style Bible — Visual Style: ${project.styleBible.visualStyle}. Color Palette: ${project.styleBible.colorPalette}. Cinematography: ${project.styleBible.cinematography}.`,
            `Available reference assets: ${assetList || '(none)'}.`,
            'For each scene write a vivid 1-2 sentence cinematic Veo 3.1 visual description grounded in the lyrics, mood/lighting phrase, cameraMove, and transitionIn.',
          ].join(' ')
        : 'Keep scene descriptions brief placeholders derived from the lyric line.',
      '',
      'Respond STRICTLY with JSON matching this schema:',
      `{
  "lines": [{ "startSec": number, "endSec": number, "text": string }],
  "scenes": [{
    "title": string,
    "startSec": number,
    "endSec": number,
    "lyrics": string,
    "description": string,
    "mood": string,
    "cameraMove": "${[...VALID_CAMERA_MOVES].join('|')}",
    "transitionIn": "${[...FIRST_SCENE_TRANSITIONS].join('|')} (first scene) or ${[...BETWEEN_SCENE_TRANSITIONS].join('|')} (scenes 2+)",
    "transitionDurationSec": number,
    "transitionOut": "${[...VALID_TRANSITIONS_OUT].join('|')} (last scene only, otherwise none)",
    "transitionOutDurationSec": number
  }]
}`,
    ].join('\n');

    onProgress?.(0.45, `Analyzing vocals & storyboarding with ${modelName}…`);
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { data: base64Audio, mimeType: 'audio/mp3' } },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        abortSignal: signal,
      },
    });

    onProgress?.(0.88, 'Structuring timeline scenes…');
    const rawText = response.text ?? '';
    const { lines, scenes: rawScenes, warnings } = normalizeGeminiTranscription(
      rawText,
      durationSec,
      () => nanoid(8),
    );

    const scenes = rawScenes.map((scene) => ({
      ...scene,
      shots: reconcileSceneShots(scene, project.styleBible, () => nanoid(8), availableAssets),
    }));
    const lrcText = formatLrc(lines.map((l) => ({ timeSec: l.startSec, text: l.text })));

    onProgress?.(1, `Transcribed ${lines.length} lyric line(s) into ${scenes.length} scene(s)`);
    return {
      engine: 'gemini-audio',
      modelUsed: modelName,
      lines,
      lrcText,
      scenes,
      warnings,
    };
  } finally {
    if (fs.existsSync(tmpMp3)) {
      try {
        fs.unlinkSync(tmpMp3);
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

export async function transcribeProjectAudio(opts: {
  project: Project;
  request: TranscriptionRequest;
  settings: ProviderSettings;
  onProgress?: (fraction: number, message: string) => void;
  signal?: AbortSignal;
}): Promise<TranscriptionResult> {
  const { project, request, settings, onProgress, signal } = opts;
  if (!project.audio) {
    throw new Error('Project has no audio track uploaded.');
  }
  const audioPath = resolveMediaFile(project.id, 'audio', project.audio.filename);
  if (!fs.existsSync(audioPath)) {
    throw new Error('Master audio file is missing on disk.');
  }

  if (request.engine === 'gemini-audio') {
    return transcribeWithGeminiAudio({
      project,
      audioPath,
      durationSec: project.audio.durationSec,
      request,
      settings,
      onProgress,
      signal,
    });
  }

  return transcribeWithWhisper({
    project,
    audioPath,
    durationSec: project.audio.durationSec,
    request,
    settings,
    onProgress,
    signal,
  });
}
