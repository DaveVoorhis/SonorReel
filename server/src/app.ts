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
  parseLrc,
  reconcileSceneShots,
  type AssetRef,
  type Scene,
} from '@sonorreel/shared';
import {
  REPO_ROOT,
  getDataDir,
  getPublicSettings,
  getSettings,
  updateSettings,
} from './config.js';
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
  customFxRate: z.number().positive().finite().nullable().optional(),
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
  transitionIn: z.enum(['cut', 'crossfade', 'fade-black', 'wipe-left', 'dissolve']),
  transitionDurationSec: z.number().min(0).max(3),
  tierOverride: z.enum(['lite', 'fast', 'standard']).nullable().optional(),
  assetIds: z.array(z.string()),
  continuityFromPrevious: z.boolean(),
  shots: z.array(z.any()).optional(),
});

export function createApp(): express.Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', async (_req, res) => {
    const ffmpegVersion = await getFfmpegVersion();
    res.json({
      ok: true,
      ffmpegVersion,
      dataDir: getDataDir(),
    });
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
        project.scenes = project.scenes.map((scene) => ({
          ...scene,
          shots: reconcileSceneShots(scene, project.styleBible, () => nanoid(8)),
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

  // Assets (Cast / Location / Style references)
  app.post('/api/projects/:id/assets', upload.single('image'), (req, res) => {
    const project = getProject(String(req.params.id));
    if (!project) return res.status(404).json({ error: 'Project not found' });
    if (!req.file) return res.status(400).json({ error: 'Missing image file' });

    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext) && !req.file.mimetype.startsWith('image/')) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Unsupported image format. Upload PNG, JPG, or WEBP.' });
    }

    const typeRaw = String(req.body?.type ?? 'character');
    const type: AssetRef['type'] =
      typeRaw === 'location' || typeRaw === 'style' ? typeRaw : 'character';

    const asset: AssetRef = {
      id: nanoid(8),
      name: String(req.body?.name ?? path.basename(req.file.originalname, ext)).trim() || 'Reference Asset',
      type,
      description: String(req.body?.description ?? '').trim(),
      filename: req.file.filename,
      mimeType: req.file.mimetype || 'image/png',
      createdAt: new Date().toISOString(),
    };

    project.assets.push(asset);
    const saved = saveProject(project);
    jobManager.notifyProjectUpdated(saved);
    res.status(201).json(saved);
  });

  app.delete('/api/projects/:id/assets/:assetId', (req, res) => {
    const project = getProject(req.params.id);
    if (!project) return res.status(404).json({ error: 'Project not found' });

    const target = project.assets.find((a) => a.id === req.params.assetId);
    if (!target) return res.status(404).json({ error: 'Asset not found' });

    project.assets = project.assets.filter((a) => a.id !== req.params.assetId);
    project.scenes = project.scenes.map((scene) => {
      const next = {
        ...scene,
        assetIds: scene.assetIds.filter((id) => id !== req.params.assetId),
      };
      return { ...next, shots: reconcileSceneShots(next, project.styleBible, () => nanoid(8)) };
    });

    try {
      const filePath = resolveMediaFile(project.id, 'assets', target.filename);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore file delete error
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

    const reconciled: Scene[] = [...parsed.data.scenes]
      .sort((a, b) => a.startSec - b.startSec)
      .map((raw) => {
        const existing = existingById.get(raw.id);
        const startSec = Math.round(Math.max(0, raw.startSec) * 100) / 100;
        const endSec = Math.round(Math.max(startSec + 0.5, raw.endSec) * 100) / 100;
        const merged: Scene = {
          ...raw,
          startSec,
          endSec,
          assetIds: raw.assetIds.slice(0, 3),
          tierOverride: raw.tierOverride ?? null,
          shots: existing ? existing.shots : (raw.shots ?? []),
        };
        return {
          ...merged,
          shots: reconcileSceneShots(merged, project.styleBible, () => nanoid(8)),
        };
      });

    project.scenes = reconciled;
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

    project.scenes = drafts.map((scene) => ({
      ...scene,
      shots: reconcileSceneShots(scene, project.styleBible, () => nanoid(8)),
    }));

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

    const unsubscribe = jobManager.subscribe(projectId, (evt) => {
      if (evt.event === 'job') send('job', evt.job);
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
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api|\/media).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Error handler
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[SonorReel Error]', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  });

  return app;
}
