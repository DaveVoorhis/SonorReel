import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  buildScenesFromLrc,
  buildScenesFromPlainLyrics,
  mergeAdjacentScenes,
  mergeAvailableAssets,
  parseLrc,
  reconcileSceneShots,
  splitSceneIntoShotScenes,
  type AssetRef,
  type Scene,
  type StyleBible,
} from '@sonorreel/shared';
import {
  REPO_ROOT,
  getDataDir,
  getPublicSettings,
  getSettings,
  updateSettings,
} from './config.js';
import { getProvider } from './providers/providerFactory.js';
import { enhanceScenePrompt } from './services/aiAssistService.js';
import { analyzeAudio } from './services/audioService.js';
import { getFxRates } from './services/fxService.js';
import { jobManager } from './services/jobManager.js';
import {
  cancelModelDownload,
  deleteWhisperModel,
  getWhisperCatalog,
  isValidWhisperModelId,
  startModelDownload,
} from './services/whisperModelService.js';
import {
  createSharedAsset,
  deleteSharedAsset,
  getLibraryAssetsDir,
  getSharedAsset,
  listSharedAssets,
  resolveLibraryAssetFile,
  updateSharedAsset,
} from './storage/libraryStore.js';
import {
  createProject,
  deleteProject,
  getProject,
  getProjectCategoryDir,
  isValidMediaCategory,
  listProjects,
  resolveMediaFile,
  saveProject,
} from './storage/projectStore.js';
import { getFfmpegVersion } from './utils/ffmpeg.js';

const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.flac',
  '.m4a',
  '.mp4',
  '.ogg',
  '.opus',
  '.aac',
  '.mov',
  '.webm',
  '.mkv',
  '.aif',
  '.aiff',
]);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function safeExt(originalName: string, fallback: string): string {
  const ext = path.extname(originalName).toLowerCase();
  return /^[.][a-z0-9]{2,5}$/.test(ext) ? ext : fallback;
}

const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      const projectId = String(req.params.id);
      const isAudio = file.fieldname === 'audio';
      const dir = getProjectCategoryDir(projectId, isAudio ? 'audio' : 'assets');
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    } catch (err) {
      cb(err as Error, '');
    }
  },
  filename: (_req, file, cb) => {
    const ext = safeExt(file.originalname, file.fieldname === 'audio' ? '.mp3' : '.png');
    cb(null, `${file.fieldname}-${nanoid(8)}${ext}`);
  },
});

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: 150 * 1024 * 1024 },
});

const libraryUploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    try {
      const dir = getLibraryAssetsDir();
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    } catch (err) {
      cb(err as Error, '');
    }
  },
  filename: (_req, file, cb) => {
    const ext = safeExt(file.originalname, '.png');
    cb(null, `asset-${nanoid(8)}${ext}`);
  },
});

const libraryUpload = multer({
  storage: libraryUploadStorage,
  limits: { fileSize: 150 * 1024 * 1024 },
});

function parseAssetType(raw: unknown, fallback: AssetRef['type'] = 'character'): AssetRef['type'] {
  const val = String(raw ?? fallback);
  if (val === 'location' || val === 'style' || val === 'character') return val;
  return fallback;
}

function validateUploadedImage(file: Express.Multer.File): string | null {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(ext) && !file.mimetype.startsWith('image/')) {
    try {
      fs.unlinkSync(file.path);
    } catch {
      // ignore cleanup error
    }
    return 'Unsupported image format. Upload PNG, JPG, or WEBP.';
  }
  return null;
}

function normalizeSceneAssetIds(rawIds: string[], availableAssets: AssetRef[]): string[] {
  const byId = new Map(availableAssets.map((a) => [a.id, a]));
  const seen = new Set<string>();
  const kept: string[] = [];
  let imageCount = 0;
  for (const id of rawIds) {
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

function buildAssetReferencePrompt(
  asset: AssetRef,
  styleBible?: StyleBible,
): { prompt: string; negativePrompt: string } {
  const roleLabel =
    asset.type === 'character'
      ? `Clean character reference portrait of ${asset.name}, clearly showing face, wardrobe, and distinctive visual traits against a simple uncluttered neutral background`
      : asset.type === 'location'
        ? `Establishing location reference plate of ${asset.name}, wide architectural framing with clear lighting and atmosphere`
        : `Visual style reference plate for ${asset.name}, showcasing color, lighting, texture, and artistic mood`;
  const parts = [`${roleLabel}.`];
  if (asset.description.trim()) {
    parts.push(`${asset.description.trim().replace(/\.+$/, '')}.`);
  }
  if (styleBible?.visualStyle.trim()) {
    parts.push(`Visual style: ${styleBible.visualStyle.trim().replace(/\.+$/, '')}.`);
  }
  if (styleBible?.colorPalette.trim()) {
    parts.push(`Color palette: ${styleBible.colorPalette.trim().replace(/\.+$/, '')}.`);
  }
  if (styleBible?.cinematography.trim()) {
    parts.push(`Cinematography: ${styleBible.cinematography.trim().replace(/\.+$/, '')}.`);
  }
  return {
    prompt: parts.join(' '),
    negativePrompt:
      styleBible?.negativePrompt.trim() || 'text, watermark, blurry, distorted anatomy',
  };
}

function reconcileAllProjectsUsingAsset(assetId: string, removeFromScenes: boolean): void {
  const sharedAssets = listSharedAssets();
  for (const summary of listProjects()) {
    const proj = getProject(summary.id);
    if (!proj) continue;
    let touched = false;
    const available = mergeAvailableAssets(proj.assets, sharedAssets);
    proj.scenes = proj.scenes.map((scene) => {
      if (!scene.assetIds.includes(assetId)) return scene;
      touched = true;
      const nextScene: Scene = removeFromScenes
        ? { ...scene, assetIds: scene.assetIds.filter((id) => id !== assetId) }
        : scene;
      return {
        ...nextScene,
        shots: reconcileSceneShots(nextScene, proj.styleBible, () => nanoid(8), available),
      };
    });
    if (touched) {
      const saved = saveProject(proj);
      jobManager.notifyProjectUpdated(saved);
    }
  }
}

const SettingsPatchSchema = z.object({
  activeProvider: z.enum(['mock', 'veo-gemini', 'veo-vertex']).optional(),
  geminiApiKey: z.string().optional(),
  clearGeminiApiKey: z.boolean().optional(),
  vertexProject: z.string().optional(),
  vertexLocation: z.string().optional(),
  preferVideoOnlyOnVertex: z.boolean().optional(),
  veoLiteModel: z.string().optional(),
  veoFastModel: z.string().optional(),
  veoStandardModel: z.string().optional(),
  imageModel: z.string().optional(),
  geminiTextModel: z.string().optional(),
  defaultTranscriptionEngine: z.enum(['local-whisper', 'gemini-audio']).optional(),
  defaultWhisperModel: z
    .enum(['tiny', 'base', 'small', 'medium', 'large-v3-turbo-q5_0', 'large-v3-turbo'])
    .optional(),
  displayCurrency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
  customFxRate: z.number().positive().nullable().optional(),
});

const StyleBiblePatchSchema = z.object({
  visualStyle: z.string().optional(),
  colorPalette: z.string().optional(),
  cinematography: z.string().optional(),
  negativePrompt: z.string().optional(),
  aspectRatio: z.enum(['16:9', '9:16']).optional(),
  defaultResolution: z.enum(['720p', '1080p', '4k']).optional(),
  defaultTier: z.enum(['lite', 'fast', 'standard']).optional(),
  generateAudio: z.boolean().optional(),
});

const SceneSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  lyrics: z.string(),
  description: z.string(),
  mood: z.string(),
  cameraMove: z.enum([
    'static',
    'slow-push-in',
    'slow-pull-out',
    'pan-left',
    'pan-right',
    'tracking',
    'orbit',
    'handheld',
    'aerial-crane',
  ]),
  transitionIn: z.enum([
    'cut',
    'crossfade',
    'fade-black',
    'fade-white',
    'fade-from-black',
    'fade-from-white',
    'wipe-left',
    'wipe-right',
    'dissolve',
  ]),
  transitionDurationSec: z.number().min(0).max(5),
  transitionOut: z.enum(['none', 'fade-to-black', 'fade-to-white']).optional(),
  transitionOutDurationSec: z.number().min(0).max(5).optional(),
  tierOverride: z.enum(['lite', 'fast', 'standard']).nullable().optional(),
  assetIds: z.array(z.string()),
  continuityFromPrevious: z.boolean(),
  shots: z.array(z.any()).optional(),
});

export interface CreateAppOptions {
  onSessionClientCountChange?: (count: number) => void;
}

export function createApp(options?: CreateAppOptions): express.Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  let activeSessionClients = 0;

  app.get('/api/health', async (_req, res) => {
    const ffmpegVersion = await getFfmpegVersion();
    res.json({
      ok: true,
      app: 'sonorreel',
      ffmpegVersion,
      dataDir: getDataDir(),
    });
  });

  app.get('/api/ratelimit', (_req, res) => {
    res.json(jobManager.getRateLimitState());
  });

  // Settings (never returns raw API key)
  app.get('/api/settings', (_req, res) => {
    res.json(getPublicSettings());
  });

  app.patch('/api/settings', (req, res) => {
    const parsed = SettingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.message });
    }
    res.json(updateSettings(parsed.data));
  });

  // Live USD exchange rates (cached locally with fallback)
  app.get('/api/fx/rates', async (req, res, next) => {
    try {
      const refresh = req.query.refresh === '1';
      const currency =
        typeof req.query.currency === 'string' && /^[A-Za-z]{3}$/.test(req.query.currency.trim())
          ? req.query.currency.trim().toUpperCase()
          : undefined;
      const rates = await getFxRates({ forceRefresh: refresh, requireCurrency: currency });
      res.json(rates);
    } catch (err) {
      next(err);
    }
  });

  // Local Whisper GGML model manager
  app.get('/api/whisper/models', (_req, res) => {
    res.json(getWhisperCatalog());
  });

  app.post('/api/whisper/models/:id/download', (req, res) => {
    const id = req.params.id;
    if (!isValidWhisperModelId(id)) {
      return res.status(400).json({ error: `Unknown Whisper model: ${id}` });
    }
    const info = startModelDownload(id);
    res.status(202).json(info);
  });

  app.post('/api/whisper/models/:id/cancel', (req, res) => {
    const id = req.params.id;
    if (!isValidWhisperModelId(id)) {
      return res.status(400).json({ error: `Unknown Whisper model: ${id}` });
    }
    const cancelled = cancelModelDownload(id);
    res.json({ ok: cancelled });
  });

  app.delete('/api/whisper/models/:id', (req, res) => {
    const id = req.params.id;
    if (!isValidWhisperModelId(id)) {
      return res.status(400).json({ error: `Unknown Whisper model: ${id}` });
    }
    const deleted = deleteWhisperModel(id);
    res.json({ ok: deleted });
  });

  // Projects CRUD
  app.get('/api/projects', (_req, res) => {
    res.json(listProjects());
  });

  app.post('/api/projects', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name : 'Untitled Music Video';
    const project = createProject(name);
    res.status(201).json(project);
  });

  app.get('/api/projects/:id', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    res.json(project);
  });

  app.patch('/api/projects/:id', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      project.name = req.body.name.trim();
    }

    if (req.body?.styleBible) {
      const parsed = StyleBiblePatchSchema.safeParse(req.body.styleBible);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.message });
      }
      const prevRes = project.styleBible.defaultResolution;
      project.styleBible = { ...project.styleBible, ...parsed.data };
      if (parsed.data.defaultResolution && parsed.data.defaultResolution !== prevRes) {
        const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
        project.scenes = project.scenes.map((scene) => ({
          ...scene,
          shots: reconcileSceneShots(scene, project.styleBible, () => nanoid(8), availableAssets),
        }));
      }
    }

    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.delete('/api/projects/:id', (req, res) => {
    const deleted = deleteProject(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'Project not found' });
    res.status(204).end();
  });

  // Audio upload & peaks
  app.post('/api/projects/:id/audio', upload.single('audio'), async (req, res, next) => {
    try {
      const project = getProject(String(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found' });
      if (!req.file) return res.status(400).json({ error: 'Missing audio file' });

      const ext = path.extname(req.file.originalname).toLowerCase();
      if (
        !AUDIO_EXTENSIONS.has(ext) &&
        !req.file.mimetype.startsWith('audio/') &&
        !req.file.mimetype.startsWith('video/')
      ) {
        fs.unlinkSync(req.file.path);
        return res
          .status(400)
          .json({ error: 'Unsupported audio format. Upload MP3, WAV, FLAC, M4A, MP4, OGG, or AAC.' });
      }

      const audioDir = getProjectCategoryDir(project.id, 'audio');
      const peaksFilename = 'peaks.json';
      const peaksPath = path.join(audioDir, peaksFilename);
      let track;
      try {
        track = await analyzeAudio(
          req.file.path,
          req.file.originalname,
          req.file.mimetype || 'audio/mpeg',
          peaksPath,
        );
      } catch (err) {
        if (fs.existsSync(req.file.path)) {
          try {
            fs.unlinkSync(req.file.path);
          } catch {
            // ignore cleanup failure
          }
        }
        return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }

      project.audio = track;

      // Seed starter scenes across the track if none exist yet.
      if (project.scenes.length === 0) {
        const dur = Math.max(4, track.durationSec);
        const chunkLen = dur <= 12 ? dur : Math.min(8, Math.max(6, Math.round(dur / Math.min(4, Math.ceil(dur / 8)))));
        const starterScenes: Scene[] = [];
        let cursor = 0;
        let idx = 0;
        while (cursor < dur - 0.5 && idx < 40) {
          const end = dur - (cursor + chunkLen) < 2.5 ? dur : Math.round((cursor + chunkLen) * 100) / 100;
          const base: Scene = {
            id: nanoid(8),
            title: idx === 0 ? 'Opening Scene' : `Scene ${idx + 1}`,
            startSec: Math.round(cursor * 100) / 100,
            endSec: Math.round(end * 100) / 100,
            lyrics: '',
            description: '',
            mood: idx === 0 ? 'Atmospheric, evocative' : 'Cinematic',
            cameraMove: idx % 2 === 0 ? 'slow-push-in' : 'tracking',
            transitionIn: idx === 0 ? 'cut' : 'crossfade',
            transitionDurationSec: idx === 0 ? 0 : 0.6,
            transitionOut: 'none',
            transitionOutDurationSec: 0,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
            shots: [],
          };
          base.shots = reconcileSceneShots(base, project.styleBible, () => nanoid(8));
          starterScenes.push(base);
          cursor = end;
          idx += 1;
        }
        project.scenes = starterScenes;
      }

      const saved = saveProject(project);
      jobManager.notifyProjectUpdated(saved);
      res.json(saved);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/projects/:id/audio/peaks', (req, res) => {
    const project = getProject(req.params.id);
    if (!project?.audio) return res.status(404).json({ error: 'Audio peaks not found' });
    const peaksPath = resolveMediaFile(project.id, 'audio', project.audio.peaksFilename);
    if (!fs.existsSync(peaksPath)) return res.status(404).json({ error: 'Peaks file missing' });
    res.sendFile(peaksPath);
  });

  // Shared Cross-Project Reference Library (Cast / Location / Style)
  app.get('/api/library/assets', (_req, res) => {
    res.json(listSharedAssets());
  });

  app.post('/api/library/assets', libraryUpload.single('image'), (req, res) => {
    if (req.file) {
      const invalidMsg = validateUploadedImage(req.file);
      if (invalidMsg) return res.status(400).json({ error: invalidMsg });
    }

    const fallbackName = req.file
      ? path.basename(req.file.originalname, path.extname(req.file.originalname))
      : '';
    const name = String(req.body?.name ?? fallbackName).trim();
    if (!name) {
      if (req.file && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore cleanup error
        }
      }
      return res.status(400).json({ error: 'Name or image file is required.' });
    }

    const asset: AssetRef = {
      id: nanoid(8),
      name,
      type: parseAssetType(req.body?.type, 'character'),
      description: String(req.body?.description ?? '').trim(),
      scope: 'shared',
      ...(req.file
        ? {
            filename: req.file.filename,
            mimeType: req.file.mimetype || 'image/png',
          }
        : {}),
      createdAt: new Date().toISOString(),
    };

    const created = createSharedAsset(asset);
    res.status(201).json(created);
  });

  app.patch('/api/library/assets/:assetId', libraryUpload.single('image'), (req, res) => {
    const existing = getSharedAsset(String(req.params.assetId));
    if (!existing) {
      if (req.file && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore cleanup error
        }
      }
      return res.status(404).json({ error: 'Shared asset not found' });
    }

    if (req.file) {
      const invalidMsg = validateUploadedImage(req.file);
      if (invalidMsg) return res.status(400).json({ error: invalidMsg });
    }

    const hadImage = Boolean(existing.filename);
    const clearImage = req.body?.clearImage === true || req.body?.clearImage === 'true';

    let nextFilename: string | null | undefined;
    let nextMimeType: string | null | undefined;
    if (req.file) {
      nextFilename = req.file.filename;
      nextMimeType = req.file.mimetype || 'image/png';
    } else if (clearImage) {
      nextFilename = null;
      nextMimeType = null;
    }

    if ((req.file || clearImage) && existing.filename) {
      try {
        const oldPath = resolveLibraryAssetFile(existing.filename);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {
        // ignore old file delete error
      }
    }

    const nextName =
      req.body?.name !== undefined ? String(req.body.name).trim() || existing.name : undefined;
    const nextType =
      req.body?.type !== undefined ? parseAssetType(req.body.type, existing.type) : undefined;
    const nextDescription =
      req.body?.description !== undefined ? String(req.body.description).trim() : undefined;

    const updated = updateSharedAsset(existing.id, {
      name: nextName,
      type: nextType,
      description: nextDescription,
      filename: nextFilename,
      mimeType: nextMimeType,
    });
    if (!updated) return res.status(404).json({ error: 'Shared asset not found' });

    if (hadImage !== Boolean(updated.filename)) {
      reconcileAllProjectsUsingAsset(updated.id, false);
    }
    res.json(updated);
  });

  app.post('/api/library/assets/:assetId/generate-image', async (req, res, next) => {
    try {
      const existing = getSharedAsset(String(req.params.assetId));
      if (!existing) return res.status(404).json({ error: 'Shared asset not found' });

      const contextProject =
        typeof req.body?.projectId === 'string' && req.body.projectId.trim()
          ? getProject(req.body.projectId.trim())
          : null;
      const settings = getSettings();
      const provider = getProvider(settings.activeProvider, settings);
      const { prompt, negativePrompt } = buildAssetReferencePrompt(
        existing,
        contextProject?.styleBible,
      );

      fs.mkdirSync(getLibraryAssetsDir(), { recursive: true });
      const filename = `asset-${nanoid(8)}.png`;
      const outputPath = resolveLibraryAssetFile(filename);

      const genRes = await provider.generateKeyframe({
        outputPath,
        prompt,
        negativePrompt,
        aspectRatio: contextProject?.styleBible.aspectRatio ?? '16:9',
        resolution: contextProject?.styleBible.defaultResolution ?? '720p',
        tier: contextProject?.styleBible.defaultTier ?? 'fast',
        seed: Math.floor(Math.random() * 99999) + 1,
        sceneIndex: 0,
        shotIndex: 0,
        totalShots: 1,
        title: existing.name,
        lyrics: '',
        description: existing.description || existing.name,
        mood: `${existing.type} reference`,
        cameraMove: 'static',
        durationSec: 4,
        onRateLimit: (untilMs, reason) => jobManager.recordRateLimitCooldown(untilMs, reason),
      });

      const hadImage = Boolean(existing.filename);
      if (existing.filename) {
        try {
          const oldPath = resolveLibraryAssetFile(existing.filename);
          if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
        } catch {
          // ignore old file delete error
        }
      }

      const updated = updateSharedAsset(existing.id, {
        filename,
        mimeType: 'image/png',
      });
      if (!updated) return res.status(404).json({ error: 'Shared asset not found' });

      if (!hadImage) {
        reconcileAllProjectsUsingAsset(updated.id, false);
      }
      res.json({ asset: updated, costUsd: genRes.costUsd });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/library/assets/:assetId', (req, res) => {
    const deleted = deleteSharedAsset(String(req.params.assetId));
    if (!deleted) return res.status(404).json({ error: 'Shared asset not found' });
    reconcileAllProjectsUsingAsset(deleted.id, true);
    res.json({ ok: true });
  });

  // Assets (Per-project Cast / Location / Style references)
  app.post('/api/projects/:id/assets', upload.single('image'), (req, res) => {
    const project = getProject(String(req.params.id));
    if (!project) {
      if (req.file && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore cleanup error
        }
      }
      return res.status(404).json({ error: 'Project not found' });
    }

    if (req.file) {
      const invalidMsg = validateUploadedImage(req.file);
      if (invalidMsg) return res.status(400).json({ error: invalidMsg });
    }

    const fallbackName = req.file
      ? path.basename(req.file.originalname, path.extname(req.file.originalname))
      : '';
    const name = String(req.body?.name ?? fallbackName).trim();
    if (!name) {
      if (req.file && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore cleanup error
        }
      }
      return res.status(400).json({ error: 'Name or image file is required.' });
    }

    const asset: AssetRef = {
      id: nanoid(8),
      name,
      type: parseAssetType(req.body?.type, 'character'),
      description: String(req.body?.description ?? '').trim(),
      scope: 'project',
      ...(req.file
        ? {
            filename: req.file.filename,
            mimeType: req.file.mimetype || 'image/png',
          }
        : {}),
      createdAt: new Date().toISOString(),
    };

    project.assets.push(asset);
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.status(201).json(saved);
  });

  app.patch('/api/projects/:id/assets/:assetId', upload.single('image'), (req, res) => {
    const project = getProject(String(req.params.id));
    if (!project) {
      if (req.file && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore cleanup error
        }
      }
      return res.status(404).json({ error: 'Project not found' });
    }

    const target = project.assets.find((a) => a.id === String(req.params.assetId));
    if (!target) {
      if (req.file && fs.existsSync(req.file.path)) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore cleanup error
        }
      }
      return res.status(404).json({ error: 'Asset not found' });
    }

    if (req.file) {
      const invalidMsg = validateUploadedImage(req.file);
      if (invalidMsg) return res.status(400).json({ error: invalidMsg });
    }

    const hadImage = Boolean(target.filename);
    const clearImage = req.body?.clearImage === true || req.body?.clearImage === 'true';

    if (req.body?.name !== undefined) {
      const trimmed = String(req.body.name).trim();
      if (trimmed) target.name = trimmed;
    }
    if (req.body?.type !== undefined) {
      target.type = parseAssetType(req.body.type, target.type);
    }
    if (req.body?.description !== undefined) {
      target.description = String(req.body.description).trim();
    }
    target.scope = 'project';

    if ((req.file || clearImage) && target.filename) {
      try {
        const oldPath = resolveMediaFile(project.id, 'assets', target.filename);
        if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch {
        // ignore old file delete error
      }
    }

    if (req.file) {
      target.filename = req.file.filename;
      target.mimeType = req.file.mimetype || 'image/png';
    } else if (clearImage) {
      delete target.filename;
      delete target.mimeType;
    }

    if (hadImage !== Boolean(target.filename)) {
      const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
      project.scenes = project.scenes.map((scene) =>
        scene.assetIds.includes(target.id)
          ? {
              ...scene,
              shots: reconcileSceneShots(scene, project.styleBible, () => nanoid(8), availableAssets),
            }
          : scene,
      );
    }

    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.post('/api/projects/:id/assets/:assetId/generate-image', async (req, res, next) => {
    try {
      const project = getProject(String(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found' });

      const target = project.assets.find((a) => a.id === String(req.params.assetId));
      if (!target) return res.status(404).json({ error: 'Asset not found' });

      const settings = getSettings();
      const provider = getProvider(settings.activeProvider, settings);
      const { prompt, negativePrompt } = buildAssetReferencePrompt(target, project.styleBible);

      const assetsDir = getProjectCategoryDir(project.id, 'assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      const filename = `asset-${nanoid(8)}.png`;
      const outputPath = resolveMediaFile(project.id, 'assets', filename);

      const genRes = await provider.generateKeyframe({
        outputPath,
        prompt,
        negativePrompt,
        aspectRatio: project.styleBible.aspectRatio,
        resolution: project.styleBible.defaultResolution,
        tier: project.styleBible.defaultTier,
        seed: Math.floor(Math.random() * 99999) + 1,
        sceneIndex: 0,
        shotIndex: 0,
        totalShots: 1,
        title: target.name,
        lyrics: '',
        description: target.description || target.name,
        mood: `${target.type} reference`,
        cameraMove: 'static',
        durationSec: 4,
        onRateLimit: (untilMs, reason) => jobManager.recordRateLimitCooldown(untilMs, reason),
      });

      const fresh = getProject(project.id);
      if (!fresh) return res.status(404).json({ error: 'Project deleted' });
      const freshTarget = fresh.assets.find((a) => a.id === target.id);
      if (!freshTarget) return res.status(404).json({ error: 'Asset deleted' });

      const hadImage = Boolean(freshTarget.filename);
      if (freshTarget.filename) {
        try {
          const oldPath = resolveMediaFile(fresh.id, 'assets', freshTarget.filename);
          if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
        } catch {
          // ignore old file delete error
        }
      }

      freshTarget.filename = filename;
      freshTarget.mimeType = 'image/png';
      freshTarget.scope = 'project';

      if (!hadImage) {
        const availableAssets = mergeAvailableAssets(fresh.assets, listSharedAssets());
        fresh.scenes = fresh.scenes.map((scene) =>
          scene.assetIds.includes(freshTarget.id)
            ? {
                ...scene,
                shots: reconcileSceneShots(scene, fresh.styleBible, () => nanoid(8), availableAssets),
              }
            : scene,
        );
      }

      const saved = saveProject(fresh);
      jobManager.notifyProjectUpdated(saved);
      res.json({ project: saved, asset: freshTarget, costUsd: genRes.costUsd });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/projects/:id/assets/:assetId/share', (req, res) => {
    const project = getProject(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const target = project.assets.find((a) => a.id === String(req.params.assetId));
    if (!target) return res.status(404).json({ error: 'Asset not found' });

    let sharedFilename: string | undefined;
    let sharedMimeType: string | undefined;
    if (target.filename) {
      const oldPath = resolveMediaFile(project.id, 'assets', target.filename);
      if (fs.existsSync(oldPath)) {
        fs.mkdirSync(getLibraryAssetsDir(), { recursive: true });
        const ext = safeExt(target.filename, '.png');
        sharedFilename = `asset-${nanoid(8)}${ext}`;
        sharedMimeType = target.mimeType || 'image/png';
        fs.copyFileSync(oldPath, resolveLibraryAssetFile(sharedFilename));
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // ignore cleanup error
        }
      }
    }

    // Preserve exact asset ID so all scenes referencing it stay linked seamlessly.
    const sharedAsset = createSharedAsset({
      id: target.id,
      name: target.name,
      type: target.type,
      description: target.description,
      scope: 'shared',
      ...(sharedFilename ? { filename: sharedFilename, mimeType: sharedMimeType } : {}),
      createdAt: target.createdAt,
    });

    project.assets = project.assets.filter((a) => a.id !== target.id);
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json({ project: saved, sharedAsset });
  });

  app.post('/api/projects/:id/assets/from-library/:assetId', (req, res) => {
    const project = getProject(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const shared = getSharedAsset(String(req.params.assetId));
    if (!shared) return res.status(404).json({ error: 'Shared asset not found' });

    let localFilename: string | undefined;
    let localMimeType: string | undefined;
    if (shared.filename) {
      const srcPath = resolveLibraryAssetFile(shared.filename);
      if (fs.existsSync(srcPath)) {
        const assetsDir = getProjectCategoryDir(project.id, 'assets');
        fs.mkdirSync(assetsDir, { recursive: true });
        const ext = safeExt(shared.filename, '.png');
        localFilename = `asset-${nanoid(8)}${ext}`;
        localMimeType = shared.mimeType || 'image/png';
        fs.copyFileSync(srcPath, resolveMediaFile(project.id, 'assets', localFilename));
      }
    }

    const copied: AssetRef = {
      id: nanoid(8),
      name: shared.name,
      type: shared.type,
      description: shared.description,
      scope: 'project',
      ...(localFilename ? { filename: localFilename, mimeType: localMimeType } : {}),
      createdAt: new Date().toISOString(),
    };

    project.assets.push(copied);
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.status(201).json({ project: saved, asset: copied });
  });

  app.delete('/api/projects/:id/assets/:assetId', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const target = project.assets.find((a) => a.id === req.params.assetId);
    if (!target) return res.status(404).json({ error: 'Asset not found' });

    project.assets = project.assets.filter((a) => a.id !== req.params.assetId);
    const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
    project.scenes = project.scenes.map((scene) => {
      const next = {
        ...scene,
        assetIds: scene.assetIds.filter((id) => id !== req.params.assetId),
      };
      return {
        ...next,
        shots: reconcileSceneShots(next, project.styleBible, () => nanoid(8), availableAssets),
      };
    });

    if (target.filename) {
      try {
        const filePath = resolveMediaFile(project.id, 'assets', target.filename);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // ignore file delete error
      }
    }

    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  // Scenes update & lyric import
  app.put('/api/projects/:id/scenes', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const schema = z.object({ scenes: z.array(SceneSchema) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.message });
    }

    const existingById = new Map(project.scenes.map((s) => [s.id, s]));
    const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());

    const sortedScenes = [...parsed.data.scenes].sort((a, b) => a.startSec - b.startSec);
    const lastIdx = sortedScenes.length - 1;

    project.scenes = sortedScenes.map((raw, idx): Scene => {
      const existing = existingById.get(raw.id);
      const startSec = Math.round(Math.max(0, raw.startSec) * 100) / 100;
      const endSec = Math.round(Math.max(startSec + 0.5, raw.endSec) * 100) / 100;
      let transitionIn: Scene['transitionIn'];
      if (idx === 0) {
        const firstAllowed =
          raw.transitionIn === 'cut' ||
          raw.transitionIn === 'fade-from-black' ||
          raw.transitionIn === 'fade-from-white';
        transitionIn = firstAllowed ? raw.transitionIn : 'cut';
      } else if (raw.transitionIn === 'fade-from-black') {
        transitionIn = 'fade-black';
      } else if (raw.transitionIn === 'fade-from-white') {
        transitionIn = 'fade-white';
      } else {
        transitionIn = raw.transitionIn;
      }
      const transitionDurationSec =
        transitionIn === 'cut' ? 0 : Math.round(Math.max(0, raw.transitionDurationSec) * 100) / 100;
      const transitionOut = idx === lastIdx ? (raw.transitionOut ?? 'none') : 'none';
      const transitionOutDurationSec =
        transitionOut === 'none'
          ? 0
          : Math.round(Math.max(0, raw.transitionOutDurationSec ?? 1) * 100) / 100;
      const merged: Scene = {
        ...raw,
        startSec,
        endSec,
        transitionIn,
        transitionDurationSec,
        transitionOut,
        transitionOutDurationSec,
        assetIds: normalizeSceneAssetIds(raw.assetIds, availableAssets),
        tierOverride: raw.tierOverride ?? null,
        shots: existing ? existing.shots : (raw.shots ?? []),
      };
      return {
        ...merged,
        shots: reconcileSceneShots(merged, project.styleBible, () => nanoid(8), availableAssets),
      };
    });
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.post('/api/projects/:id/scenes/import-lyrics', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const schema = z.object({
      mode: z.enum(['lrc', 'plain']),
      text: z.string(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.message });

    const totalDur = project.audio?.durationSec ?? 24;
    const drafts =
      parsed.data.mode === 'lrc'
        ? buildScenesFromLrc(parseLrc(parsed.data.text), totalDur, () => nanoid(8))
        : buildScenesFromPlainLyrics(parsed.data.text, totalDur, () => nanoid(8));

    const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
    project.scenes = drafts.map((scene) => ({
      ...scene,
      shots: reconcileSceneShots(scene, project.styleBible, () => nanoid(8), availableAssets),
    }));

    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.post('/api/projects/:id/scenes/:sceneId/split-shots', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const sceneIdx = project.scenes.findIndex((s) => s.id === req.params.sceneId);
    if (sceneIdx < 0) return res.status(404).json({ error: 'Scene not found' });

    const target = project.scenes[sceneIdx];
    if ((target.shots?.length ?? 0) < 2) {
      return res.status(400).json({ error: 'Scene must have at least 2 shots to split by shots.' });
    }

    const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
    const splitScenes = splitSceneIntoShotScenes(
      target,
      project.styleBible,
      () => nanoid(8),
      () => nanoid(8),
      availableAssets,
    );

    if (sceneIdx !== project.scenes.length - 1 && splitScenes.length > 0) {
      const lastSplit = splitScenes[splitScenes.length - 1];
      splitScenes[splitScenes.length - 1] = {
        ...lastSplit,
        transitionOut: 'none',
        transitionOutDurationSec: 0,
      };
    }

    project.scenes.splice(sceneIdx, 1, ...splitScenes);
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.post('/api/projects/:id/scenes/:sceneId/merge-next', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const sceneIdx = project.scenes.findIndex((s) => s.id === req.params.sceneId);
    if (sceneIdx < 0) return res.status(404).json({ error: 'Scene not found' });

    if (sceneIdx >= project.scenes.length - 1) {
      return res.status(400).json({ error: 'Scene has no following scene to merge with.' });
    }

    if (
      typeof req.body?.nextSceneId === 'string' &&
      req.body.nextSceneId &&
      project.scenes[sceneIdx + 1].id !== req.body.nextSceneId
    ) {
      return res.status(409).json({ error: 'Adjacent scene changed; please refresh and try again.' });
    }

    const availableAssets = mergeAvailableAssets(project.assets, listSharedAssets());
    let mergedScene = mergeAdjacentScenes(
      project.scenes[sceneIdx],
      project.scenes[sceneIdx + 1],
      project.styleBible,
      () => nanoid(8),
      availableAssets,
    );

    if (sceneIdx + 1 !== project.scenes.length - 1) {
      mergedScene = {
        ...mergedScene,
        transitionOut: 'none',
        transitionOutDurationSec: 0,
      };
    }

    project.scenes.splice(sceneIdx, 2, mergedScene);
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.post('/api/projects/:id/scenes/:sceneId/enhance', async (req, res, next) => {
    try {
      const project = getProject(req.params.id);
      if (!project) return res.status(404).json({ error: 'Project not found' });
      const scene = project.scenes.find((s) => s.id === req.params.sceneId);
      if (!scene) return res.status(404).json({ error: 'Scene not found' });

      const result = await enhanceScenePrompt({
        project,
        scene,
        settings: getSettings(),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/projects/:id/transcribe', (req, res) => {
    const schema = z.object({
      engine: z.enum(['local-whisper', 'gemini-audio']),
      whisperModelId: z
        .enum(['tiny', 'base', 'small', 'medium', 'large-v3-turbo-q5_0', 'large-v3-turbo'])
        .optional(),
      language: z.string().max(12).optional(),
      pacing: z.enum(['dynamic', 'fast', 'standard', 'cinematic']).optional(),
      generateVisualPrompts: z.boolean().optional(),
      enhancePromptsWithGemini: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.message });
    }
    try {
      const job = jobManager.enqueueTranscribe(req.params.id, parsed.data);
      res.status(202).json(job);
    } catch (err) {
      const msg = (err as Error).message;
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // Shot updates & generation jobs
  app.patch('/api/projects/:id/shots/:shotId', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    let found = false;
    for (const scene of project.scenes) {
      const shot = scene.shots.find((s) => s.id === req.params.shotId);
      if (!shot) continue;
      found = true;

      if (typeof req.body?.promptOverride === 'string') {
        shot.promptOverride = req.body.promptOverride.trim() || undefined;
      }
      if (req.body?.continuityMode === 'independent' || req.body?.continuityMode === 'last-frame') {
        shot.continuityMode = req.body.continuityMode;
      }
      if (req.body?.lipSyncMode === 'none' || req.body?.lipSyncMode === 'vocal-pass') {
        shot.lipSyncMode = req.body.lipSyncMode;
      }
      if (typeof req.body?.replaceClip === 'boolean') {
        shot.replaceClip = req.body.replaceClip;
      }
      if (
        typeof req.body?.activeKeyframeTakeId === 'string' &&
        shot.keyframeTakes.some((t) => t.id === req.body.activeKeyframeTakeId)
      ) {
        shot.activeKeyframeTakeId = req.body.activeKeyframeTakeId;
      }
      if (
        typeof req.body?.activeClipTakeId === 'string' &&
        shot.clipTakes.some((t) => t.id === req.body.activeClipTakeId)
      ) {
        shot.activeClipTakeId = req.body.activeClipTakeId;
      }
      break;
    }

    if (!found) return res.status(404).json({ error: 'Shot not found' });
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.delete('/api/projects/:id/shots/:shotId/takes/:takeId', (req, res) => {
    const project = getProject(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const shotId = String(req.params.shotId);
    const takeId = String(req.params.takeId);

    let foundShot = false;
    let deletedKind: 'keyframe' | 'clip' | null = null;
    let deletedFilename: string | null = null;

    for (const scene of project.scenes) {
      const shot = scene.shots.find((s) => s.id === shotId);
      if (!shot) continue;
      foundShot = true;

      const kfTarget = shot.keyframeTakes.find((t) => t.id === takeId);
      if (kfTarget) {
        deletedKind = 'keyframe';
        deletedFilename = kfTarget.filename;
        shot.keyframeTakes = shot.keyframeTakes.filter((t) => t.id !== takeId);
        if (shot.activeKeyframeTakeId === takeId) {
          shot.activeKeyframeTakeId = shot.keyframeTakes[shot.keyframeTakes.length - 1]?.id;
        }
        break;
      }

      const clipTarget = shot.clipTakes.find((t) => t.id === takeId);
      if (clipTarget) {
        deletedKind = 'clip';
        deletedFilename = clipTarget.filename;
        shot.clipTakes = shot.clipTakes.filter((t) => t.id !== takeId);
        if (shot.activeClipTakeId === takeId) {
          shot.activeClipTakeId = shot.clipTakes[shot.clipTakes.length - 1]?.id;
        }
        if (shot.clipTakes.length === 0) {
          shot.stale = false;
          shot.replaceClip = false;
        }
        break;
      }
      break;
    }

    if (!foundShot) return res.status(404).json({ error: 'Shot not found' });
    if (!deletedKind || !deletedFilename) return res.status(404).json({ error: 'Take not found' });

    try {
      const filePath = resolveMediaFile(
        project.id,
        deletedKind === 'keyframe' ? 'keyframes' : 'clips',
        deletedFilename,
      );
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore missing/unlink error
    }

    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.json(saved);
  });

  app.post('/api/projects/:id/shots/:shotId/generate-keyframe', (req, res) => {
    try {
      const job = jobManager.enqueueKeyframe(req.params.id, req.params.shotId);
      res.status(202).json(job);
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/shots/:shotId/generate-clip', (req, res) => {
    try {
      const job = jobManager.enqueueClip(req.params.id, req.params.shotId);
      res.status(202).json(job);
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/generate-all', (req, res) => {
    const schema = z.object({
      kind: z.enum(['keyframes', 'clips']),
      onlyMissing: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
    try {
      const jobs = jobManager.enqueueBatch(req.params.id, parsed.data.kind, parsed.data.onlyMissing ?? true);
      res.status(202).json({ jobs, count: jobs.length });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.post('/api/projects/:id/assemble', (req, res) => {
    const schema = z.object({
      resolution: z.enum(['720p', '1080p']).default('720p'),
      fps: z.union([z.literal(24), z.literal(30)]).default(24),
      burnLyrics: z.boolean().default(true),
      includeTransitions: z.boolean().default(true),
      allowPlaceholders: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
    try {
      const job = jobManager.enqueueAssemble(req.params.id, parsed.data);
      res.status(202).json(job);
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  // Jobs & SSE event stream
  app.get('/api/projects/:id/jobs', (req, res) => {
    res.json(jobManager.listJobs(req.params.id));
  });

  app.post('/api/jobs/:jobId/cancel', (req, res) => {
    const ok = jobManager.cancelJob(req.params.jobId);
    if (!ok) return res.status(404).json({ error: 'Active job not found' });
    res.json({ ok: true });
  });

  app.get('/api/session/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    activeSessionClients += 1;
    options?.onSessionClientCountChange?.(activeSessionClients);
    res.write(`event: connected\ndata: ${JSON.stringify({ clients: activeSessionClients })}\n\n`);

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 20_000);

    let closed = false;
    req.on('close', () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      activeSessionClients = Math.max(0, activeSessionClients - 1);
      options?.onSessionClientCountChange?.(activeSessionClients);
    });
  });

  app.get('/api/projects/:id/events', (req, res) => {
    const projectId = req.params.id;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    send('connected', { projectId, ts: Date.now() });
    send('ratelimit', jobManager.getRateLimitState());

    const unsubscribe = jobManager.subscribe(projectId, (evt) => {
      if (evt.event === 'job') send('job', evt.job);
      else if (evt.event === 'ratelimit') send('ratelimit', evt.state);
      else send('project', evt);
    });

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 20_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // Serve shared library asset media safely
  app.get('/media/library/:filename', (req, res) => {
    try {
      const filePath = resolveLibraryAssetFile(req.params.filename);
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Library media file not found' });
      }
      res.sendFile(filePath);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Safe media file serving (supports Range requests for audio/video scrubbing)
  app.get('/media/:projectId/:category/:filename', (req, res) => {
    const { projectId, category, filename } = req.params;
    if (!isValidMediaCategory(category)) {
      return res.status(400).json({ error: 'Invalid media category' });
    }
    try {
      const filePath = resolveMediaFile(projectId, category, filename);
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Media file not found' });
      }
      if (req.query.download === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${path.basename(filePath)}"`);
      }
      res.sendFile(filePath);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Serve built client when available
  const clientDist = path.join(REPO_ROOT, 'client', 'dist');
  const clientIndex = path.join(clientDist, 'index.html');
  if (fs.existsSync(clientIndex)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api|\/media).*/, (_req, res) => {
      res.sendFile(clientIndex);
    });
  }

  // Error handler
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[SonorReel Error]', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  });

  return app;
}
