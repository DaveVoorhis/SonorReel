import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';
import {
  composeShotPrompt,
  mergeAvailableAssets,
  resolveEffectiveTier,
  type AssembleOptions,
  type AssetRef,
  type Job,
  type JobType,
  type Project,
  type RateLimitState,
  type Take,
  type TranscriptionRequest,
} from '@sonorreel/shared';
import { getSettings } from '../config.js';
import { getProvider, type ReferenceImageInput } from '../providers/providerFactory.js';
import { listSharedAssets, resolveAssetFilePath } from '../storage/libraryStore.js';
import { getProject, resolveMediaFile, saveProject } from '../storage/projectStore.js';
import { assembleProjectVideo, extractLastFrame } from './assemblyService.js';
import { transcribeProjectAudio } from './transcriptionService.js';

export type JobEvent =
  | { event: 'job'; job: Job }
  | { event: 'project'; projectId: string; updatedAt: string }
  | { event: 'ratelimit'; state: RateLimitState };

interface QueuedTask {
  job: Job;
  controller: AbortController;
  run: (
    signal: AbortSignal,
    update: (progress: number, message: string) => void,
  ) => Promise<Record<string, unknown> | undefined>;
  lane: 'gen' | 'assemble';
}

function resolveShotReferenceImages(
  projectId: string,
  referencedAssetIds: string[],
  availableAssets: AssetRef[],
): ReferenceImageInput[] {
  const byId = new Map(availableAssets.map((a) => [a.id, a]));
  const result: ReferenceImageInput[] = [];
  for (const id of referencedAssetIds) {
    const asset = byId.get(id);
    if (!asset?.filename) continue;
    const filePath = resolveAssetFilePath(projectId, asset);
    if (!filePath || !fs.existsSync(filePath)) continue;
    result.push({
      filePath,
      mimeType: asset.mimeType || 'image/png',
      type: asset.type,
      name: asset.name,
    });
  }
  return result;
}

function findShotLocation(project: Project, shotId: string): {
  sceneIndex: number;
  shotIndex: number;
} | null {
  for (let s = 0; s < project.scenes.length; s++) {
    const shIdx = project.scenes[s].shots.findIndex((sh) => sh.id === shotId);
    if (shIdx >= 0) {
      return { sceneIndex: s, shotIndex: shIdx };
    }
  }
  return null;
}

class JobManager {
  private readonly emitter = new EventEmitter();
  private readonly jobs = new Map<string, Job>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly genQueue: QueuedTask[] = [];
  private readonly assembleQueue: QueuedTask[] = [];
  private activeGen = 0;
  private activeAssemble = 0;
  private readonly maxGenConcurrency = 2;
  private cooldownUntilMs = 0;
  private cooldownReason = '';
  private lastCloudGenFinishedAt = 0;
  private readonly cloudMinGapMs = 2_500;

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  getRateLimitState(): RateLimitState {
    if (Date.now() >= this.cooldownUntilMs) {
      return { cooldownUntilMs: 0, reason: '' };
    }
    return {
      cooldownUntilMs: this.cooldownUntilMs,
      reason: this.cooldownReason,
    };
  }

  recordRateLimitCooldown(untilMs: number, reason: string): void {
    if (!Number.isFinite(untilMs) || untilMs <= Date.now()) return;
    if (untilMs <= this.cooldownUntilMs) return;
    this.cooldownUntilMs = Math.round(untilMs);
    this.cooldownReason = reason;
    this.emitter.emit('ratelimit', {
      event: 'ratelimit',
      state: this.getRateLimitState(),
    } satisfies JobEvent);
  }

  private async waitForCloudPacing(
    signal: AbortSignal,
    update: (progress: number, message: string) => void,
    labelPrefix: string,
  ): Promise<void> {
    const sleepTick = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Error('Cancelled by user'));
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('Cancelled by user'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });

    while (Date.now() < this.cooldownUntilMs) {
      const remainingMs = this.cooldownUntilMs - Date.now();
      const remainingSec = Math.max(1, Math.ceil(remainingMs / 1_000));
      update(0.02, `${labelPrefix}Waiting for quota cooldown (${remainingSec}s)…`);
      await sleepTick(Math.min(1_000, remainingMs));
    }

    if (this.lastCloudGenFinishedAt > 0) {
      const elapsed = Date.now() - this.lastCloudGenFinishedAt;
      if (elapsed < this.cloudMinGapMs) {
        await sleepTick(this.cloudMinGapMs - elapsed);
      }
    }
  }

  subscribe(projectId: string, listener: (evt: JobEvent) => void): () => void {
    const channel = `project:${projectId}`;
    this.emitter.on(channel, listener);
    this.emitter.on('ratelimit', listener);
    return () => {
      this.emitter.off(channel, listener);
      this.emitter.off('ratelimit', listener);
    };
  }

  private emit(projectId: string, evt: JobEvent): void {
    this.emitter.emit(`project:${projectId}`, evt);
  }

  notifyProjectUpdated(project: Project): void {
    this.emit(project.id, {
      event: 'project',
      projectId: project.id,
      updatedAt: project.updatedAt,
    });
  }

  listJobs(projectId: string): Job[] {
    return [...this.jobs.values()]
      .filter((j) => j.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 60);
  }

  hasActiveJobs(): boolean {
    return (
      this.activeGen > 0 ||
      this.activeAssemble > 0 ||
      this.genQueue.length > 0 ||
      this.assembleQueue.length > 0
    );
  }

  getJob(jobId: string): Job | undefined {
    return this.jobs.get(jobId);
  }

  cancelJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || (job.status !== 'queued' && job.status !== 'running')) {
      return false;
    }
    const controller = this.controllers.get(jobId);
    controller?.abort();
    job.status = 'cancelled';
    job.message = 'Cancelled';
    job.updatedAt = new Date().toISOString();
    this.emit(job.projectId, { event: 'job', job: { ...job } });
    return true;
  }

  private enqueue(
    projectId: string,
    type: JobType,
    message: string,
    lane: 'gen' | 'assemble',
    meta: { sceneId?: string; shotId?: string },
    run: QueuedTask['run'],
  ): Job {
    const now = new Date().toISOString();
    const job: Job = {
      id: nanoid(10),
      projectId,
      type,
      status: 'queued',
      progress: 0,
      message,
      sceneId: meta.sceneId,
      shotId: meta.shotId,
      createdAt: now,
      updatedAt: now,
    };
    const controller = new AbortController();
    this.jobs.set(job.id, job);
    this.controllers.set(job.id, controller);
    this.emit(projectId, { event: 'job', job: { ...job } });

    const task: QueuedTask = { job, controller, run, lane };
    if (lane === 'assemble') {
      this.assembleQueue.push(task);
    } else {
      this.genQueue.push(task);
    }
    this.drain();
    return { ...job };
  }

  private drain(): void {
    const isCloud = getSettings().activeProvider !== 'mock';
    const maxConc = isCloud ? 1 : this.maxGenConcurrency;
    while (this.activeGen < maxConc && this.genQueue.length > 0) {
      const task = this.genQueue.shift()!;
      void this.runTask(task);
    }
    while (this.activeAssemble < 1 && this.assembleQueue.length > 0) {
      const task = this.assembleQueue.shift()!;
      void this.runTask(task);
    }
  }

  private async runTask(task: QueuedTask): Promise<void> {
    const { job, controller, lane } = task;
    if (job.status === 'cancelled') {
      this.controllers.delete(job.id);
      return;
    }

    if (lane === 'assemble') this.activeAssemble += 1;
    else this.activeGen += 1;

    job.status = 'running';
    job.updatedAt = new Date().toISOString();
    this.emit(job.projectId, { event: 'job', job: { ...job } });

    const update = (progress: number, message: string) => {
      if (job.status !== 'running') return;
      job.progress = Math.max(0, Math.min(1, progress));
      job.message = message;
      job.updatedAt = new Date().toISOString();
      this.emit(job.projectId, { event: 'job', job: { ...job } });
    };

    try {
      const result = await task.run(controller.signal, update);
      if (controller.signal.aborted) {
        job.status = 'cancelled';
        job.message = 'Cancelled';
      } else {
        job.status = 'completed';
        job.progress = 1;
        job.result = result;
        job.updatedAt = new Date().toISOString();
      }
    } catch (err) {
      if (controller.signal.aborted) {
        job.status = 'cancelled';
        job.message = 'Cancelled';
      } else {
        job.status = 'failed';
        job.error = err instanceof Error ? err.message : String(err);
        job.message = `Failed: ${job.error}`;
      }
      job.updatedAt = new Date().toISOString();
    } finally {
      this.controllers.delete(job.id);
      this.emit(job.projectId, { event: 'job', job: { ...job } });
      if (lane === 'assemble') this.activeAssemble -= 1;
      else this.activeGen -= 1;
      this.drain();
    }
  }

  enqueueKeyframe(projectId: string, shotId: string): Job {
    const initial = getProject(projectId);
    if (!initial) throw new Error('Project not found');
    const loc = findShotLocation(initial, shotId);
    if (!loc) throw new Error('Shot not found');
    const scene = initial.scenes[loc.sceneIndex];

    return this.enqueue(
      projectId,
      'keyframe',
      `Queued keyframe for ${scene.title} · Shot ${loc.shotIndex + 1}`,
      'gen',
      { sceneId: scene.id, shotId },
      async (signal, update) => {
        const project = getProject(projectId);
        if (!project) throw new Error('Project deleted');
        const curLoc = findShotLocation(project, shotId);
        if (!curLoc) throw new Error('Shot no longer exists');

        const curScene = project.scenes[curLoc.sceneIndex];
        const curShot = curScene.shots[curLoc.shotIndex];
        const settings = getSettings();
        const provider = getProvider(settings.activeProvider, settings);
        const sharedAssets = listSharedAssets();
        const availableAssets = mergeAvailableAssets(project.assets, sharedAssets);
        const composed = composeShotPrompt(project, curScene, curShot, sharedAssets);
        const referenceImages = resolveShotReferenceImages(
          projectId,
          composed.referencedAssetIds,
          availableAssets,
        );
        const tier = resolveEffectiveTier(curScene, project);
        const seed = Math.floor(Math.random() * 99999) + 1;
        const takeId = nanoid(8);
        const filename = `kf-${curShot.id}-${takeId}.png`;
        const outputPath = resolveMediaFile(projectId, 'keyframes', filename);

        const isCloud = settings.activeProvider !== 'mock';
        const labelPrefix = `${curScene.title} · S${curLoc.shotIndex + 1}: `;
        if (isCloud) {
          await this.waitForCloudPacing(signal, update, labelPrefix);
        }
        let res;
        try {
          res = await provider.generateKeyframe({
            outputPath,
            prompt: composed.prompt,
            negativePrompt: composed.negativePrompt,
            aspectRatio: project.styleBible.aspectRatio,
            resolution: project.styleBible.defaultResolution,
            tier,
            seed,
            sceneIndex: curLoc.sceneIndex,
            shotIndex: curLoc.shotIndex,
            totalShots: curScene.shots.length,
            title: curScene.title,
            lyrics: curScene.lyrics,
            description: curShot.promptOverride?.trim() || curScene.description,
            mood: curScene.mood,
            cameraMove: curScene.cameraMove,
            durationSec: curShot.targetDurationSec,
            referenceImages,
            onProgress: (frac, msg) => update(frac, `${labelPrefix}${msg}`),
            onRateLimit: (untilMs, reason) => this.recordRateLimitCooldown(untilMs, reason),
            signal,
          });
        } finally {
          if (isCloud) {
            this.lastCloudGenFinishedAt = Date.now();
          }
        }

        // Re-read fresh project before persisting to avoid overwriting concurrent updates.
        const fresh = getProject(projectId);
        if (!fresh) throw new Error('Project deleted');
        const freshLoc = findShotLocation(fresh, shotId);
        if (!freshLoc) throw new Error('Shot no longer exists');

        const take: Take = {
          id: takeId,
          kind: 'keyframe',
          filename,
          provider: provider.id,
          tier,
          resolution: fresh.styleBible.defaultResolution,
          promptUsed: composed.prompt,
          costUsd: res.costUsd,
          seed,
          createdAt: new Date().toISOString(),
          providerOperationId: res.providerOperationId,
        };

        const targetShot = fresh.scenes[freshLoc.sceneIndex].shots[freshLoc.shotIndex];
        targetShot.keyframeTakes.push(take);
        targetShot.activeKeyframeTakeId = take.id;
        if (targetShot.clipTakes.length === 0) {
          targetShot.stale = false;
        }
        const saved = saveProject(fresh);
        this.notifyProjectUpdated(saved);

        return { takeId: take.id, filename: take.filename };
      },
    );
  }

  enqueueClip(projectId: string, shotId: string): Job {
    const initial = getProject(projectId);
    if (!initial) throw new Error('Project not found');
    const loc = findShotLocation(initial, shotId);
    if (!loc) throw new Error('Shot not found');
    const scene = initial.scenes[loc.sceneIndex];

    return this.enqueue(
      projectId,
      'clip',
      `Queued clip for ${scene.title} · Shot ${loc.shotIndex + 1}`,
      'gen',
      { sceneId: scene.id, shotId },
      async (signal, update) => {
        const project = getProject(projectId);
        if (!project) throw new Error('Project deleted');
        const curLoc = findShotLocation(project, shotId);
        if (!curLoc) throw new Error('Shot no longer exists');

        const curScene = project.scenes[curLoc.sceneIndex];
        const curShot = curScene.shots[curLoc.shotIndex];
        const settings = getSettings();
        const provider = getProvider(settings.activeProvider, settings);
        const sharedAssets = listSharedAssets();
        const availableAssets = mergeAvailableAssets(project.assets, sharedAssets);
        const composed = composeShotPrompt(project, curScene, curShot, sharedAssets);
        const tier = resolveEffectiveTier(curScene, project);
        const seed = Math.floor(Math.random() * 99999) + 1;
        const takeId = nanoid(8);
        const filename = `clip-${curShot.id}-${takeId}.mp4`;
        const outputPath = resolveMediaFile(projectId, 'clips', filename);

        let firstFramePath: string | undefined;
        let firstFrameMimeType = 'image/png';
        let tmpLastFrame: string | undefined;

        try {
          // Determine continuity first frame when requested.
          const wantsPrevFrame =
            curShot.continuityMode === 'last-frame' ||
            (curLoc.shotIndex === 0 && curScene.continuityFromPrevious);

          if (wantsPrevFrame) {
            let prevShot = curLoc.shotIndex > 0 ? curScene.shots[curLoc.shotIndex - 1] : undefined;
            if (!prevShot && curLoc.sceneIndex > 0) {
              const prevScene = project.scenes[curLoc.sceneIndex - 1];
              prevShot = prevScene.shots[prevScene.shots.length - 1];
            }
            const prevClipTake = prevShot?.clipTakes.find((t) => t.id === prevShot.activeClipTakeId);
            if (prevClipTake) {
              const prevClipPath = resolveMediaFile(projectId, 'clips', prevClipTake.filename);
              if (fs.existsSync(prevClipPath)) {
                tmpLastFrame = path.join(os.tmpdir(), `sonorreel-last-${nanoid(8)}.png`);
                update(0.05, 'Extracting continuity frame from previous shot…');
                await extractLastFrame(prevClipPath, tmpLastFrame);
                firstFramePath = tmpLastFrame;
              }
            }
          }

          if (!firstFramePath && curShot.activeKeyframeTakeId) {
            const activeKf = curShot.keyframeTakes.find((t) => t.id === curShot.activeKeyframeTakeId);
            if (activeKf) {
              const kfPath = resolveMediaFile(projectId, 'keyframes', activeKf.filename);
              if (fs.existsSync(kfPath)) {
                firstFramePath = kfPath;
              }
            }
          }

          const referenceImages = resolveShotReferenceImages(
            projectId,
            composed.referencedAssetIds,
            availableAssets,
          );

          const isCloud = settings.activeProvider !== 'mock';
          const labelPrefix = `${curScene.title} · S${curLoc.shotIndex + 1}: `;
          if (isCloud) {
            await this.waitForCloudPacing(signal, update, labelPrefix);
          }
          let res;
          try {
            res = await provider.generateClip({
              outputPath,
              prompt: composed.prompt,
              negativePrompt: composed.negativePrompt,
              aspectRatio: project.styleBible.aspectRatio,
              resolution: project.styleBible.defaultResolution,
              tier,
              durationSec: curShot.requestDurationSec,
              generateAudio: project.styleBible.generateAudio,
              seed,
              sceneIndex: curLoc.sceneIndex,
              shotIndex: curLoc.shotIndex,
              totalShots: curScene.shots.length,
              title: curScene.title,
              lyrics: curScene.lyrics,
              description: curShot.promptOverride?.trim() || curScene.description,
              mood: curScene.mood,
              cameraMove: curScene.cameraMove,
              firstFramePath,
              firstFrameMimeType,
              referenceImages,
              onProgress: (frac, msg) => update(frac, `${labelPrefix}${msg}`),
              onRateLimit: (untilMs, reason) => this.recordRateLimitCooldown(untilMs, reason),
              signal,
            });
          } finally {
            if (isCloud) {
              this.lastCloudGenFinishedAt = Date.now();
            }
          }

          const fresh = getProject(projectId);
          if (!fresh) throw new Error('Project deleted');
          const freshLoc = findShotLocation(fresh, shotId);
          if (!freshLoc) throw new Error('Shot no longer exists');

          const take: Take = {
            id: takeId,
            kind: 'clip',
            filename,
            provider: provider.id,
            tier,
            resolution: fresh.styleBible.defaultResolution,
            durationSec: res.actualDurationSec,
            promptUsed: composed.prompt,
            costUsd: res.costUsd,
            seed,
            createdAt: new Date().toISOString(),
            providerOperationId: res.providerOperationId,
          };

          const targetShot = fresh.scenes[freshLoc.sceneIndex].shots[freshLoc.shotIndex];
          targetShot.clipTakes.push(take);
          targetShot.activeClipTakeId = take.id;
          targetShot.stale = false;
          targetShot.replaceClip = false;
          const saved = saveProject(fresh);
          this.notifyProjectUpdated(saved);

          return { takeId: take.id, filename: take.filename, durationSec: res.actualDurationSec };
        } finally {
          if (tmpLastFrame && fs.existsSync(tmpLastFrame)) {
            try {
              fs.unlinkSync(tmpLastFrame);
            } catch {
              // ignore cleanup failure
            }
          }
        }
      },
    );
  }

  enqueueBatch(projectId: string, kind: 'keyframes' | 'clips', onlyMissing = true): Job[] {
    const project = getProject(projectId);
    if (!project) throw new Error('Project not found');
    const created: Job[] = [];
    for (const scene of project.scenes) {
      for (const shot of scene.shots) {
        if (kind === 'keyframes') {
          if (onlyMissing && shot.activeKeyframeTakeId && shot.keyframeTakes.some((t) => t.id === shot.activeKeyframeTakeId)) {
            continue;
          }
          created.push(this.enqueueKeyframe(projectId, shot.id));
        } else {
          const hasActiveClip = Boolean(
            shot.activeClipTakeId && shot.clipTakes.some((t) => t.id === shot.activeClipTakeId),
          );
          if (onlyMissing && hasActiveClip && !shot.replaceClip) {
            continue;
          }
          created.push(this.enqueueClip(projectId, shot.id));
        }
      }
    }
    return created;
  }

  enqueueAssemble(projectId: string, options: AssembleOptions): Job {
    const initial = getProject(projectId);
    if (!initial) throw new Error('Project not found');

    return this.enqueue(
      projectId,
      'assemble',
      `Queued ${options.resolution} MP4 assembly`,
      'assemble',
      {},
      async (signal, update) => {
        const project = getProject(projectId);
        if (!project) throw new Error('Project deleted');

        const record = await assembleProjectVideo(project, options, update, signal);

        const fresh = getProject(projectId);
        if (!fresh) throw new Error('Project deleted');
        fresh.renders.unshift(record);
        const saved = saveProject(fresh);
        this.notifyProjectUpdated(saved);

        return { renderId: record.id, filename: record.filename, durationSec: record.durationSec };
      },
    );
  }

  enqueueTranscribe(projectId: string, request: TranscriptionRequest): Job {
    const initial = getProject(projectId);
    if (!initial) throw new Error('Project not found');
    if (!initial.audio) throw new Error('Project has no audio track uploaded');

    const engineLabel =
      request.engine === 'gemini-audio' ? 'Gemini Audio' : `Local Whisper (${request.whisperModelId ?? 'default'})`;

    return this.enqueue(
      projectId,
      'transcribe',
      `Queued ${engineLabel} transcription`,
      'gen',
      {},
      async (signal, update) => {
        const project = getProject(projectId);
        if (!project) throw new Error('Project deleted');
        const settings = getSettings();
        const result = await transcribeProjectAudio({
          project,
          request,
          settings,
          onProgress: update,
          signal,
        });
        return result as unknown as Record<string, unknown>;
      },
    );
  }
}

export const jobManager = new JobManager();
