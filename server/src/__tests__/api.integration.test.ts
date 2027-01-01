import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Job, Project } from '@sonorreel/shared';
import { createApp } from '../app.js';
import { resolveMediaFile } from '../storage/projectStore.js';
import { probeMedia, runFfmpeg } from '../utils/ffmpeg.js';

let tempDataDir = '';
const app = createApp();

async function waitForJobs(projectId: string, jobIds: string[], timeoutMs = 90_000): Promise<Job[]> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await request(app).get(`/api/projects/${projectId}/jobs`).expect(200);
    const jobs = res.body as Job[];
    const tracked = jobIds.map((id) => jobs.find((j) => j.id === id)).filter((j): j is Job => Boolean(j));
    if (tracked.length === jobIds.length && tracked.every((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled')) {
      return tracked;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for jobs: ${jobIds.join(', ')}`);
}

beforeAll(() => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorreel-test-'));
  process.env.SONORREEL_DATA_DIR = tempDataDir;
});

afterAll(() => {
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

describe('SonorReel API end-to-end (Mock Studio)', () => {
  it('masks Gemini API keys and never echoes raw secrets', async () => {
    const secret = 'AIzaSyTEST_SECRET_KEY_1234';
    const patchRes = await request(app)
      .patch('/api/settings')
      .send({ geminiApiKey: secret, activeProvider: 'mock' })
      .expect(200);

    expect(patchRes.body.hasGeminiApiKey).toBe(true);
    expect(patchRes.body.geminiKeyLast4).toBe('1234');
    expect(JSON.stringify(patchRes.body)).not.toContain(secret);

    const getRes = await request(app).get('/api/settings').expect(200);
    expect(getRes.body.hasGeminiApiKey).toBe(true);
    expect(getRes.body.geminiKeyLast4).toBe('1234');
    expect(getRes.body.displayCurrency).toBe('USD');
    expect(getRes.body.customFxRate).toBeNull();
    expect(JSON.stringify(getRes.body)).not.toContain(secret);

    const fxSettingRes = await request(app)
      .patch('/api/settings')
      .send({ displayCurrency: 'gbp', customFxRate: 0.79 })
      .expect(200);
    expect(fxSettingRes.body.displayCurrency).toBe('GBP');
    expect(fxSettingRes.body.customFxRate).toBe(0.79);

    const fxRes = await request(app).get('/api/fx/rates').expect(200);
    expect(fxRes.body.base).toBe('USD');
    expect(fxRes.body.rates.USD).toBe(1);

    // Reset currency back to default USD for subsequent tests
    await request(app)
      .patch('/api/settings')
      .send({ displayCurrency: 'USD', customFxRate: null })
      .expect(200);
  });

  it('creates project, uploads audio, sets scenes, generates keyframes + clips, and assembles zero-drift MP4 with transitions and burned lyrics', async () => {
    // 1. Synthesize a temporary 24s test WAV file and upload it via the real workflow
    const tmpWav = path.join(tempDataDir, 'test-track.wav');
    await runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=24',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      '-y',
      tmpWav,
    ]);

    const createRes = await request(app)
      .post('/api/projects')
      .send({ name: 'Integration Test Song' })
      .expect(201);
    const created = createRes.body as Project;
    expect(created.name).toBe('Integration Test Song');

    const audioRes = await request(app)
      .post(`/api/projects/${created.id}/audio`)
      .attach('audio', tmpWav)
      .expect(200);
    let project = audioRes.body as Project;
    expect(project.audio).not.toBeNull();
    expect(project.audio!.durationSec).toBeCloseTo(24, 0);

    const scenesRes = await request(app)
      .put(`/api/projects/${project.id}/scenes`)
      .send({
        scenes: [
          {
            id: 'sc-1',
            title: 'Opening Skyline',
            startSec: 0,
            endSec: 6,
            lyrics: 'First verse begins',
            description: 'Wide establishing city shot at night',
            mood: 'Cyan rain',
            cameraMove: 'aerial-crane',
            transitionIn: 'cut',
            transitionDurationSec: 0,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
          {
            id: 'sc-2',
            title: 'Verse Sequence',
            startSec: 6,
            endSec: 12,
            lyrics: 'Shadows fade away',
            description: 'Tracking shot down a wet street',
            mood: 'Warm amber',
            cameraMove: 'slow-push-in',
            transitionIn: 'crossfade',
            transitionDurationSec: 0.6,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
          {
            id: 'sc-3',
            title: 'Chorus Burst',
            startSec: 12,
            endSec: 18,
            lyrics: 'Lights glow bright tonight',
            description: 'Dynamic orbiting rooftop shot',
            mood: 'Electric violet',
            cameraMove: 'orbit',
            transitionIn: 'fade-black',
            transitionDurationSec: 0.6,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
          {
            id: 'sc-4',
            title: 'Outro Dawn',
            startSec: 18,
            endSec: 24,
            lyrics: 'Morning clears the sky',
            description: 'Pull-out over calm horizon',
            mood: 'Calm dawn emerald',
            cameraMove: 'slow-pull-out',
            transitionIn: 'wipe-left',
            transitionDurationSec: 0.6,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: true,
          },
        ],
      })
      .expect(200);
    project = scenesRes.body as Project;
    expect(project.scenes).toHaveLength(4);

    // Waveform peaks available
    const peaksRes = await request(app).get(`/api/projects/${project.id}/audio/peaks`).expect(200);
    expect(peaksRes.body.peaks.length).toBe(1000);

    // 2. Generate keyframe for shot 0
    const firstShotId = project.scenes[0].shots[0].id;
    const kfJobRes = await request(app)
      .post(`/api/projects/${project.id}/shots/${firstShotId}/generate-keyframe`)
      .expect(202);
    const [kfDone] = await waitForJobs(project.id, [kfJobRes.body.id]);
    expect(kfDone.status).toBe('completed');

    project = (await request(app).get(`/api/projects/${project.id}`).expect(200)).body as Project;
    const kfTake = project.scenes[0].shots[0].keyframeTakes[0];
    expect(kfTake).toBeDefined();
    const kfPath = resolveMediaFile(project.id, 'keyframes', kfTake.filename);
    expect(fs.existsSync(kfPath)).toBe(true);
    expect(fs.statSync(kfPath).size).toBeGreaterThan(5000);

    // 3. Batch generate all mock clips
    const batchRes = await request(app)
      .post(`/api/projects/${project.id}/generate-all`)
      .send({ kind: 'clips', onlyMissing: true })
      .expect(202);
    const clipJobIds = (batchRes.body.jobs as Job[]).map((j) => j.id);
    expect(clipJobIds.length).toBeGreaterThanOrEqual(4);

    const clipDone = await waitForJobs(project.id, clipJobIds, 120_000);
    for (const j of clipDone) {
      expect(j.status, j.error).toBe('completed');
    }

    project = (await request(app).get(`/api/projects/${project.id}`).expect(200)).body as Project;
    for (const scene of project.scenes) {
      for (const shot of scene.shots) {
        const take = shot.clipTakes.find((t) => t.id === shot.activeClipTakeId);
        expect(take).toBeDefined();
        const clipPath = resolveMediaFile(project.id, 'clips', take!.filename);
        const probe = await probeMedia(clipPath);
        expect(probe.hasVideo).toBe(true);
        expect(probe.videoCodec).toBe('h264');
        expect(probe.width).toBe(1280);
        expect(probe.height).toBe(720);
      }
    }

    // 4. Assemble final MP4 with mixed transitions + burned-in lyrics
    const assembleRes = await request(app)
      .post(`/api/projects/${project.id}/assemble`)
      .send({
        resolution: '720p',
        fps: 24,
        burnLyrics: true,
        includeTransitions: true,
      })
      .expect(202);
    const [asmDone] = await waitForJobs(project.id, [assembleRes.body.id], 120_000);
    expect(asmDone.status, asmDone.error).toBe('completed');

    project = (await request(app).get(`/api/projects/${project.id}`).expect(200)).body as Project;
    expect(project.renders).toHaveLength(1);
    const render = project.renders[0];
    const renderPath = resolveMediaFile(project.id, 'renders', render.filename);
    const finalProbe = await probeMedia(renderPath);

    expect(finalProbe.hasVideo).toBe(true);
    expect(finalProbe.hasAudio).toBe(true);
    expect(finalProbe.videoCodec).toBe('h264');
    expect(finalProbe.audioCodec).toBe('aac');
    expect(finalProbe.width).toBe(1280);
    expect(finalProbe.height).toBe(720);
    // Zero-drift invariant: output duration must match 24.0s test track within +/-0.25s!
    expect(Math.abs(finalProbe.durationSec - 24.0)).toBeLessThanOrEqual(0.25);

    // 5. Reject path traversal on media route
    await request(app).get(`/media/${project.id}/renders/..%2Fproject.json`).expect(400);
  }, 150_000);

  it('extracts audio-only m4a and peaks when uploading an MP4 container', async () => {
    const tmpMp4 = path.join(tempDataDir, 'sample.mp4');
    await runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=320x240:d=4:r=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-shortest',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-y',
      tmpMp4,
    ]);

    const createRes = await request(app)
      .post('/api/projects')
      .send({ name: 'MP4 Audio Test' })
      .expect(201);
    const created = createRes.body as Project;

    const audioRes = await request(app)
      .post(`/api/projects/${created.id}/audio`)
      .attach('audio', tmpMp4)
      .expect(200);
    const project = audioRes.body as Project;

    expect(project.audio).not.toBeNull();
    expect(project.audio!.durationSec).toBeCloseTo(4, 0);
    expect(project.audio!.filename.endsWith('.m4a')).toBe(true);
    expect(project.audio!.mimeType).toBe('audio/mp4');

    const extractedPath = resolveMediaFile(project.id, 'audio', project.audio!.filename);
    expect(fs.existsSync(extractedPath)).toBe(true);
    const probed = await probeMedia(extractedPath);
    expect(probed.hasAudio).toBe(true);
    expect(probed.hasVideo).toBe(false);

    const peaksRes = await request(app).get(`/api/projects/${project.id}/audio/peaks`).expect(200);
    expect(peaksRes.body.peaks.length).toBe(1000);
  }, 30_000);

  it('exposes Whisper model catalog and returns actionable failure when selected model is not installed', async () => {
    const catalogRes = await request(app).get('/api/whisper/models').expect(200);
    expect(catalogRes.body.models).toHaveLength(6);
    expect(typeof catalogRes.body.whisperCliAvailable).toBe('boolean');

    // Create project with short audio
    const tmpWav = path.join(tempDataDir, 'short-tr.wav');
    await runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=4',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      '-y',
      tmpWav,
    ]);
    const proj = (
      await request(app).post('/api/projects').send({ name: 'Transcribe Test' }).expect(201)
    ).body as Project;
    await request(app).post(`/api/projects/${proj.id}/audio`).attach('audio', tmpWav).expect(200);

    const jobRes = await request(app)
      .post(`/api/projects/${proj.id}/transcribe`)
      .send({ engine: 'local-whisper', whisperModelId: 'tiny', language: 'en' })
      .expect(202);
    const [done] = await waitForJobs(proj.id, [jobRes.body.id], 15_000);
    expect(done.status).toBe('failed');
    expect(done.error ?? '').toMatch(/not downloaded|whisper-cli is not installed/i);
  });

  it('uses updated scene description immediately in subsequent keyframe promptUsed', async () => {
    const createRes = await request(app)
      .post('/api/projects')
      .send({ name: 'Prompt Update Test' })
      .expect(201);
    const created = createRes.body as Project;

    const initialRes = await request(app)
      .put(`/api/projects/${created.id}/scenes`)
      .send({
        scenes: [
          {
            id: 'sc-prompt-1',
            title: 'Opening',
            startSec: 0,
            endSec: 6,
            lyrics: '',
            description: 'Old stale scene wording.',
            mood: 'Warm amber',
            cameraMove: 'static',
            transitionIn: 'cut',
            transitionDurationSec: 0,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
        ],
      })
      .expect(200);
    const initialProject = initialRes.body as Project;
    const shotId = initialProject.scenes[0].shots[0].id;

    const updatedRes = await request(app)
      .put(`/api/projects/${created.id}/scenes`)
      .send({
        scenes: [
          {
            ...initialProject.scenes[0],
            description: 'Brand new revised scene wording.',
          },
        ],
      })
      .expect(200);
    expect(updatedRes.body.scenes[0].description).toBe('Brand new revised scene wording.');

    const kfJobRes = await request(app)
      .post(`/api/projects/${created.id}/shots/${shotId}/generate-keyframe`)
      .expect(202);
    const [kfDone] = await waitForJobs(created.id, [kfJobRes.body.id], 30_000);
    expect(kfDone.status, kfDone.error).toBe('completed');

    const fresh = (await request(app).get(`/api/projects/${created.id}`).expect(200)).body as Project;
    const take = fresh.scenes[0].shots[0].keyframeTakes[0];
    expect(take).toBeDefined();
    expect(take.promptUsed).toContain('Brand new revised scene wording.');
    expect(take.promptUsed).not.toContain('Old stale scene wording');
  });

  it('supports text-only, editable, image-generated, and cross-project shared cast assets', async () => {
    // 1. Create Project A with a 6s scene
    const projA = (await request(app).post('/api/projects').send({ name: 'Cast Project A' }).expect(201)).body as Project;
    await request(app)
      .put(`/api/projects/${projA.id}/scenes`)
      .send({
        scenes: [
          {
            id: 'sc-cast-a',
            title: 'Opening',
            startSec: 0,
            endSec: 6,
            lyrics: '',
            description: 'Head Potter enters the workshop',
            mood: 'Warm sepia',
            cameraMove: 'static',
            transitionIn: 'cut',
            transitionDurationSec: 0,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
        ],
      })
      .expect(200);

    // Add text-only character (no image uploaded!)
    const addedRes = await request(app)
      .post(`/api/projects/${projA.id}/assets`)
      .send({
        name: 'Head Potter',
        type: 'character',
        description: 'Wears a teacup hat',
      })
      .expect(201);
    const addedProj = addedRes.body as Project;
    expect(addedProj.assets).toHaveLength(1);
    const assetId = addedProj.assets[0].id;
    expect(addedProj.assets[0].filename).toBeUndefined();

    // Attach text-only character: 720p 6s shot must NOT be locked to 8s
    const attachedRes = await request(app)
      .put(`/api/projects/${projA.id}/scenes`)
      .send({
        scenes: [{ ...addedProj.scenes[0], assetIds: [assetId] }],
      })
      .expect(200);
    expect(attachedRes.body.scenes[0].assetIds).toEqual([assetId]);
    expect(attachedRes.body.scenes[0].shots[0].requestDurationSec).toBe(6);

    // 2. Edit character traits via PATCH
    const patchedRes = await request(app)
      .patch(`/api/projects/${projA.id}/assets/${assetId}`)
      .send({ description: 'Wears an upside-down teacup hat and dish-patterned robe' })
      .expect(200);
    expect(patchedRes.body.assets[0].description).toBe(
      'Wears an upside-down teacup hat and dish-patterned robe',
    );

    // 3. Generate reference image via Mock Studio ($0) -> shot now locks to 8s
    const genRes = await request(app)
      .post(`/api/projects/${projA.id}/assets/${assetId}/generate-image`)
      .expect(200);
    expect(genRes.body.asset.filename).toBeTruthy();
    expect(genRes.body.project.scenes[0].shots[0].requestDurationSec).toBe(8);
    const projImgPath = resolveMediaFile(projA.id, 'assets', genRes.body.asset.filename);
    expect(fs.existsSync(projImgPath)).toBe(true);

    // 4. Share asset across all projects (preserves exact ID & scene link)
    const shareRes = await request(app)
      .post(`/api/projects/${projA.id}/assets/${assetId}/share`)
      .expect(200);
    expect(shareRes.body.project.assets).toHaveLength(0);
    expect(shareRes.body.project.scenes[0].assetIds).toEqual([assetId]);
    expect(shareRes.body.sharedAsset.id).toBe(assetId);
    expect(shareRes.body.sharedAsset.scope).toBe('shared');
    const sharedFilename = shareRes.body.sharedAsset.filename as string;
    expect(sharedFilename).toBeTruthy();

    const libRes = await request(app).get('/api/library/assets').expect(200);
    expect(libRes.body.some((a: { id: string }) => a.id === assetId)).toBe(true);
    await request(app).get(`/media/library/${encodeURIComponent(sharedFilename)}`).expect(200);

    // 5. Create Project B, attach shared asset ID, generate keyframe, check promptUsed
    const projB = (await request(app).post('/api/projects').send({ name: 'Cast Project B' }).expect(201)).body as Project;
    const projBScenes = (
      await request(app)
        .put(`/api/projects/${projB.id}/scenes`)
        .send({
          scenes: [
            {
              id: 'sc-cast-b',
              title: 'Cameo',
              startSec: 0,
              endSec: 6,
              lyrics: '',
              description: 'Head Potter visits the garden',
              mood: 'Daylight',
              cameraMove: 'static',
              transitionIn: 'cut',
              transitionDurationSec: 0,
              tierOverride: null,
              assetIds: [assetId],
              continuityFromPrevious: false,
            },
          ],
        })
        .expect(200)
    ).body as Project;
    expect(projBScenes.scenes[0].shots[0].requestDurationSec).toBe(8);

    const kfJobRes = await request(app)
      .post(`/api/projects/${projB.id}/shots/${projBScenes.scenes[0].shots[0].id}/generate-keyframe`)
      .expect(202);
    const [kfDone] = await waitForJobs(projB.id, [kfJobRes.body.id], 30_000);
    expect(kfDone.status, kfDone.error).toBe('completed');

    const freshB = (await request(app).get(`/api/projects/${projB.id}`).expect(200)).body as Project;
    const take = freshB.scenes[0].shots[0].keyframeTakes[0];
    expect(take.promptUsed).toContain('Head Potter (character: Wears an upside-down teacup hat and dish-patterned robe)');

    // 6. Copy shared asset into Project B as project-only copy, then delete shared asset globally
    const copyRes = await request(app)
      .post(`/api/projects/${projB.id}/assets/from-library/${assetId}`)
      .expect(201);
    expect(copyRes.body.asset.id).not.toBe(assetId);
    expect(copyRes.body.asset.scope).toBe('project');

    await request(app).delete(`/api/library/assets/${assetId}`).expect(200);
    const afterA = (await request(app).get(`/api/projects/${projA.id}`).expect(200)).body as Project;
    const afterB = (await request(app).get(`/api/projects/${projB.id}`).expect(200)).body as Project;
    expect(afterA.scenes[0].assetIds).toEqual([]);
    expect(afterA.scenes[0].shots[0].requestDurationSec).toBe(6);
    expect(afterB.scenes[0].assetIds).toEqual([]);
    expect(afterB.assets).toHaveLength(1);
  });

  it('deletes keyframe and clip takes, updates active take fallback, removes files, and clears stale on empty clips', async () => {
    const proj = (
      await request(app).post('/api/projects').send({ name: 'Delete Take Test' }).expect(201)
    ).body as Project;

    const withScene = (
      await request(app)
        .put(`/api/projects/${proj.id}/scenes`)
        .send({
          scenes: [
            {
              id: 'sc-del-1',
              title: 'Shot Test',
              startSec: 0,
              endSec: 6,
              lyrics: '',
              description: 'Testing take deletion',
              mood: 'Warm',
              cameraMove: 'static',
              transitionIn: 'cut',
              transitionDurationSec: 0,
              tierOverride: null,
              assetIds: [],
              continuityFromPrevious: false,
            },
          ],
        })
        .expect(200)
    ).body as Project;
    const shotId = withScene.scenes[0].shots[0].id;

    // Generate 2 keyframes and 1 clip
    const kf1Job = (
      await request(app).post(`/api/projects/${proj.id}/shots/${shotId}/generate-keyframe`).expect(202)
    ).body as Job;
    const [kf1Done] = await waitForJobs(proj.id, [kf1Job.id], 30_000);
    expect(kf1Done.status, kf1Done.error).toBe('completed');

    const kf2Job = (
      await request(app).post(`/api/projects/${proj.id}/shots/${shotId}/generate-keyframe`).expect(202)
    ).body as Job;
    const [kf2Done] = await waitForJobs(proj.id, [kf2Job.id], 30_000);
    expect(kf2Done.status, kf2Done.error).toBe('completed');

    const clipJob = (
      await request(app).post(`/api/projects/${proj.id}/shots/${shotId}/generate-clip`).expect(202)
    ).body as Job;
    const [clipDone] = await waitForJobs(proj.id, [clipJob.id], 60_000);
    expect(clipDone.status, clipDone.error).toBe('completed');

    const before = (await request(app).get(`/api/projects/${proj.id}`).expect(200)).body as Project;
    const shot = before.scenes[0].shots[0];
    expect(shot.keyframeTakes).toHaveLength(2);
    expect(shot.clipTakes).toHaveLength(1);
    const [kf1, kf2] = shot.keyframeTakes;
    const [clip1] = shot.clipTakes;
    expect(shot.activeKeyframeTakeId).toBe(kf2.id);

    const kf2Path = resolveMediaFile(proj.id, 'keyframes', kf2.filename);
    const clip1Path = resolveMediaFile(proj.id, 'clips', clip1.filename);
    expect(fs.existsSync(kf2Path)).toBe(true);
    expect(fs.existsSync(clip1Path)).toBe(true);

    // Delete active keyframe (KF 2) -> active falls back to KF 1 and PNG is removed
    const afterKfDel = (
      await request(app)
        .delete(`/api/projects/${proj.id}/shots/${shotId}/takes/${kf2.id}`)
        .expect(200)
    ).body as Project;
    expect(afterKfDel.scenes[0].shots[0].keyframeTakes).toHaveLength(1);
    expect(afterKfDel.scenes[0].shots[0].activeKeyframeTakeId).toBe(kf1.id);
    expect(fs.existsSync(kf2Path)).toBe(false);

    // Delete clip -> clipTakes empty, activeClipTakeId undefined, stale false, MP4 removed
    const afterClipDel = (
      await request(app)
        .delete(`/api/projects/${proj.id}/shots/${shotId}/takes/${clip1.id}`)
        .expect(200)
    ).body as Project;
    expect(afterClipDel.scenes[0].shots[0].clipTakes).toHaveLength(0);
    expect(afterClipDel.scenes[0].shots[0].activeClipTakeId).toBeUndefined();
    expect(afterClipDel.scenes[0].shots[0].stale).toBe(false);
    expect(fs.existsSync(clip1Path)).toBe(false);
  }, 90_000);

  it('batches marked-to-replace clips non-destructively and clears replaceClip on completion', async () => {
    const proj = (
      await request(app).post('/api/projects').send({ name: 'Replace Clip Test' }).expect(201)
    ).body as Project;

    const withScene = (
      await request(app)
        .put(`/api/projects/${proj.id}/scenes`)
        .send({
          scenes: [
            {
              id: 'sc-rep-1',
              title: 'Two-Shot Scene',
              startSec: 0,
              endSec: 12,
              lyrics: '',
              description: 'Testing replaceClip flag',
              mood: 'Warm',
              cameraMove: 'static',
              transitionIn: 'cut',
              transitionDurationSec: 0,
              tierOverride: null,
              assetIds: [],
              continuityFromPrevious: false,
            },
          ],
        })
        .expect(200)
    ).body as Project;
    expect(withScene.scenes[0].shots).toHaveLength(2);
    const [shot1, shot2] = withScene.scenes[0].shots;

    const initialBatch = (
      await request(app)
        .post(`/api/projects/${proj.id}/generate-all`)
        .send({ kind: 'clips', onlyMissing: true })
        .expect(202)
    ).body as { jobs: Job[]; count: number };
    expect(initialBatch.count).toBe(2);
    const initialDone = await waitForJobs(
      proj.id,
      initialBatch.jobs.map((j) => j.id),
      90_000,
    );
    for (const j of initialDone) expect(j.status, j.error).toBe('completed');

    // Mark only Shot 1 for replacement
    await request(app)
      .patch(`/api/projects/${proj.id}/shots/${shot1.id}`)
      .send({ replaceClip: true })
      .expect(200);

    const replaceBatch = (
      await request(app)
        .post(`/api/projects/${proj.id}/generate-all`)
        .send({ kind: 'clips', onlyMissing: true })
        .expect(202)
    ).body as { jobs: Job[]; count: number };
    expect(replaceBatch.count).toBe(1);
    expect(replaceBatch.jobs[0].shotId).toBe(shot1.id);

    const [repDone] = await waitForJobs(proj.id, [replaceBatch.jobs[0].id], 60_000);
    expect(repDone.status, repDone.error).toBe('completed');

    const fresh = (await request(app).get(`/api/projects/${proj.id}`).expect(200)).body as Project;
    const freshShot1 = fresh.scenes[0].shots.find((s) => s.id === shot1.id)!;
    const freshShot2 = fresh.scenes[0].shots.find((s) => s.id === shot2.id)!;
    expect(freshShot1.clipTakes).toHaveLength(2);
    expect(freshShot1.activeClipTakeId).toBe(freshShot1.clipTakes[1].id);
    expect(freshShot1.replaceClip).toBe(false);
    expect(freshShot2.clipTakes).toHaveLength(1);
  }, 120_000);

  it('exposes empty initial rate-limit cooldown state via GET /api/ratelimit', async () => {
    const res = await request(app).get('/api/ratelimit').expect(200);
    expect(res.body).toEqual({ cooldownUntilMs: 0, reason: '' });
  });

  it('normalizes scene boundary transitions and assembles zero-drift MP4 with fade, dip-white, and wipe-right', async () => {
    const tmpWav = path.join(tempDataDir, 'fade-track.wav');
    await runFfmpeg([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=12',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      '-y',
      tmpWav,
    ]);

    const created = (
      await request(app).post('/api/projects').send({ name: 'Fade Transitions Test' }).expect(201)
    ).body as Project;
    await request(app).post(`/api/projects/${created.id}/audio`).attach('audio', tmpWav).expect(200);

    // Crossfade on Scene 1 -> cut (0s); transitionOut on non-last Scene 1 -> none (0s); fade-from-white on Scene 2 -> fade-white.
    const normRes = await request(app)
      .put(`/api/projects/${created.id}/scenes`)
      .send({
        scenes: [
          {
            id: 'sc-fade-1',
            title: 'Opening',
            startSec: 0,
            endSec: 4,
            lyrics: '',
            description: 'First scene',
            mood: 'Calm',
            cameraMove: 'static',
            transitionIn: 'crossfade',
            transitionDurationSec: 0.6,
            transitionOut: 'fade-to-white',
            transitionOutDurationSec: 0.8,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
          {
            id: 'sc-fade-2',
            title: 'Middle',
            startSec: 4,
            endSec: 8,
            lyrics: '',
            description: 'Middle scene',
            mood: 'Bright',
            cameraMove: 'static',
            transitionIn: 'fade-from-white',
            transitionDurationSec: 0.8,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
          {
            id: 'sc-fade-3',
            title: 'Ending',
            startSec: 8,
            endSec: 12,
            lyrics: '',
            description: 'Final scene',
            mood: 'Warm',
            cameraMove: 'static',
            transitionIn: 'cut',
            transitionDurationSec: 0,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
        ],
      })
      .expect(200);
    expect(normRes.body.scenes[0].transitionIn).toBe('cut');
    expect(normRes.body.scenes[0].transitionDurationSec).toBe(0);
    expect(normRes.body.scenes[0].transitionOut).toBe('none');
    expect(normRes.body.scenes[0].transitionOutDurationSec).toBe(0);
    expect(normRes.body.scenes[1].transitionIn).toBe('fade-white');
    expect(normRes.body.scenes[1].transitionDurationSec).toBe(0.8);

    // Save fade-from-black (S1), dip through white (S2), wipe-right + fade-to-black (S3).
    const fadeRes = await request(app)
      .put(`/api/projects/${created.id}/scenes`)
      .send({
        scenes: [
          {
            ...normRes.body.scenes[0],
            transitionIn: 'fade-from-black',
            transitionDurationSec: 1.0,
          },
          {
            ...normRes.body.scenes[1],
            transitionIn: 'fade-white',
            transitionDurationSec: 0.8,
          },
          {
            ...normRes.body.scenes[2],
            transitionIn: 'wipe-right',
            transitionDurationSec: 0.6,
            transitionOut: 'fade-to-black',
            transitionOutDurationSec: 1.0,
          },
        ],
      })
      .expect(200);
    expect(fadeRes.body.scenes[0].transitionIn).toBe('fade-from-black');
    expect(fadeRes.body.scenes[0].transitionDurationSec).toBe(1.0);
    expect(fadeRes.body.scenes[0].transitionOut).toBe('none');
    expect(fadeRes.body.scenes[1].transitionIn).toBe('fade-white');
    expect(fadeRes.body.scenes[1].transitionDurationSec).toBe(0.8);
    expect(fadeRes.body.scenes[1].transitionOut).toBe('none');
    expect(fadeRes.body.scenes[2].transitionIn).toBe('wipe-right');
    expect(fadeRes.body.scenes[2].transitionDurationSec).toBe(0.6);
    expect(fadeRes.body.scenes[2].transitionOut).toBe('fade-to-black');
    expect(fadeRes.body.scenes[2].transitionOutDurationSec).toBe(1.0);

    const batchRes = (
      await request(app)
        .post(`/api/projects/${created.id}/generate-all`)
        .send({ kind: 'clips', onlyMissing: true })
        .expect(202)
    ).body as { jobs: Job[]; count: number };
    const clipDone = await waitForJobs(
      created.id,
      batchRes.jobs.map((j) => j.id),
      90_000,
    );
    for (const j of clipDone) expect(j.status, j.error).toBe('completed');

    const assembleRes = await request(app)
      .post(`/api/projects/${created.id}/assemble`)
      .send({
        resolution: '720p',
        fps: 24,
        burnLyrics: false,
        includeTransitions: true,
      })
      .expect(202);
    const [asmDone] = await waitForJobs(created.id, [assembleRes.body.id], 90_000);
    expect(asmDone.status, asmDone.error).toBe('completed');

    const fresh = (await request(app).get(`/api/projects/${created.id}`).expect(200)).body as Project;
    expect(fresh.renders).toHaveLength(1);
    const renderPath = resolveMediaFile(created.id, 'renders', fresh.renders[0].filename);
    const finalProbe = await probeMedia(renderPath);
    expect(finalProbe.hasVideo).toBe(true);
    expect(finalProbe.hasAudio).toBe(true);
    expect(finalProbe.videoCodec).toBe('h264');
    expect(finalProbe.audioCodec).toBe('aac');
    expect(Math.abs(finalProbe.durationSec - 12.0)).toBeLessThanOrEqual(0.25);
  }, 120_000);

  it('splits a multi-shot scene into contiguous 1-shot scenes while preserving takes, transitions, and prompt overrides', async () => {
    const created = (
      await request(app).post('/api/projects').send({ name: 'Split Shots Test' }).expect(201)
    ).body as Project;

    const putRes = await request(app)
      .put(`/api/projects/${created.id}/scenes`)
      .send({
        scenes: [
          {
            id: 'sc-multi',
            title: 'Epic Chorus',
            startSec: 0,
            endSec: 14,
            lyrics: 'Soaring through the night',
            description: 'Base chorus visual description',
            mood: 'Electric blue',
            cameraMove: 'orbit',
            transitionIn: 'fade-from-black',
            transitionDurationSec: 1.0,
            transitionOut: 'fade-to-black',
            transitionOutDurationSec: 0.9,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
        ],
      })
      .expect(200);
    const initial = putRes.body as Project;
    expect(initial.scenes).toHaveLength(1);
    expect(initial.scenes[0].shots).toHaveLength(2);
    const [shot1, shot2] = initial.scenes[0].shots;

    // Generate keyframes for both shots.
    const kf1 = (
      await request(app)
        .post(`/api/projects/${created.id}/shots/${shot1.id}/generate-keyframe`)
        .expect(202)
    ).body as Job;
    const kf2 = (
      await request(app)
        .post(`/api/projects/${created.id}/shots/${shot2.id}/generate-keyframe`)
        .expect(202)
    ).body as Job;
    const kfDone = await waitForJobs(created.id, [kf1.id, kf2.id], 60_000);
    for (const j of kfDone) expect(j.status, j.error).toBe('completed');

    // Set promptOverride and continuityMode: 'independent' on shot 2.
    await request(app)
      .patch(`/api/projects/${created.id}/shots/${shot2.id}`)
      .send({
        promptOverride: 'Tight close-up of rain hitting glass',
        continuityMode: 'independent',
      })
      .expect(200);

    // Split by shots.
    const splitRes = await request(app)
      .post(`/api/projects/${created.id}/scenes/sc-multi/split-shots`)
      .expect(200);
    const afterSplit = splitRes.body as Project;
    expect(afterSplit.scenes).toHaveLength(2);

    const [part1, part2] = afterSplit.scenes;
    expect(part1.id).toBe('sc-multi');
    expect(part1.startSec).toBe(0);
    expect(part1.endSec).toBe(part2.startSec);
    expect(part2.endSec).toBe(14);

    expect(part1.transitionIn).toBe('fade-from-black');
    expect(part1.transitionDurationSec).toBe(1.0);
    expect(part1.transitionOut).toBe('none');
    expect(part1.transitionOutDurationSec).toBe(0);
    expect(part1.description).toBe('Base chorus visual description');
    expect(part1.shots).toHaveLength(1);
    expect(part1.shots[0].id).toBe(shot1.id);
    expect(part1.shots[0].keyframeTakes).toHaveLength(1);
    expect(
      fs.existsSync(
        resolveMediaFile(created.id, 'keyframes', part1.shots[0].keyframeTakes[0].filename),
      ),
    ).toBe(true);

    expect(part2.transitionIn).toBe('cut');
    expect(part2.transitionDurationSec).toBe(0);
    expect(part2.transitionOut).toBe('fade-to-black');
    expect(part2.transitionOutDurationSec).toBe(0.9);
    expect(part2.continuityFromPrevious).toBe(false);
    expect(part2.description).toBe('Tight close-up of rain hitting glass');
    expect(part2.shots).toHaveLength(1);
    expect(part2.shots[0].id).toBe(shot2.id);
    expect(part2.shots[0].promptOverride).toBeUndefined();
    expect(part2.shots[0].keyframeTakes).toHaveLength(1);
    expect(
      fs.existsSync(
        resolveMediaFile(created.id, 'keyframes', part2.shots[0].keyframeTakes[0].filename),
      ),
    ).toBe(true);

    // Splitting a 1-shot scene returns 400; unknown scene returns 404.
    await request(app)
      .post(`/api/projects/${created.id}/scenes/${part1.id}/split-shots`)
      .expect(400);
    await request(app)
      .post(`/api/projects/${created.id}/scenes/does-not-exist/split-shots`)
      .expect(404);
  }, 90_000);

  it('merges two adjacent scenes back into one multi-shot scene and preserves shots across subsequent edits', async () => {
    const created = (
      await request(app).post('/api/projects').send({ name: 'Merge Scenes Test' }).expect(201)
    ).body as Project;

    const putRes = await request(app)
      .put(`/api/projects/${created.id}/scenes`)
      .send({
        scenes: [
          {
            id: 'sc-merge-rt',
            title: 'Chorus',
            startSec: 0,
            endSec: 14,
            lyrics: 'Soaring through the night',
            description: 'Base chorus visual description',
            mood: 'Electric blue',
            cameraMove: 'orbit',
            transitionIn: 'fade-from-black',
            transitionDurationSec: 1.0,
            transitionOut: 'fade-to-black',
            transitionOutDurationSec: 0.9,
            tierOverride: null,
            assetIds: [],
            continuityFromPrevious: false,
          },
        ],
      })
      .expect(200);
    const [shot1, shot2] = (putRes.body as Project).scenes[0].shots;

    const kf1 = (
      await request(app)
        .post(`/api/projects/${created.id}/shots/${shot1.id}/generate-keyframe`)
        .expect(202)
    ).body as Job;
    const kf2 = (
      await request(app)
        .post(`/api/projects/${created.id}/shots/${shot2.id}/generate-keyframe`)
        .expect(202)
    ).body as Job;
    const kfDone = await waitForJobs(created.id, [kf1.id, kf2.id], 60_000);
    for (const j of kfDone) expect(j.status, j.error).toBe('completed');

    await request(app)
      .patch(`/api/projects/${created.id}/shots/${shot2.id}`)
      .send({
        promptOverride: 'Close-up on rain droplets',
        continuityMode: 'last-frame',
      })
      .expect(200);

    // Split then merge back.
    const splitProj = (
      await request(app)
        .post(`/api/projects/${created.id}/scenes/sc-merge-rt/split-shots`)
        .expect(200)
    ).body as Project;
    expect(splitProj.scenes).toHaveLength(2);
    const [part1, part2] = splitProj.scenes;

    // Stale nextSceneId returns 409; last scene returns 400; unknown scene returns 404.
    await request(app)
      .post(`/api/projects/${created.id}/scenes/${part1.id}/merge-next`)
      .send({ nextSceneId: 'wrong-id' })
      .expect(409);
    await request(app)
      .post(`/api/projects/${created.id}/scenes/${part2.id}/merge-next`)
      .expect(400);
    await request(app)
      .post(`/api/projects/${created.id}/scenes/does-not-exist/merge-next`)
      .expect(404);

    const mergeRes = await request(app)
      .post(`/api/projects/${created.id}/scenes/${part1.id}/merge-next`)
      .send({ nextSceneId: part2.id })
      .expect(200);
    const mergedProj = mergeRes.body as Project;
    expect(mergedProj.scenes).toHaveLength(1);
    const merged = mergedProj.scenes[0];
    expect(merged.id).toBe('sc-merge-rt');
    expect(merged.title).toBe('Chorus');
    expect(merged.lyrics).toBe('Soaring through the night');
    expect(merged.description).toBe('Base chorus visual description');
    expect(merged.transitionIn).toBe('fade-from-black');
    expect(merged.transitionDurationSec).toBe(1.0);
    expect(merged.transitionOut).toBe('fade-to-black');
    expect(merged.transitionOutDurationSec).toBe(0.9);
    expect(merged.shots).toHaveLength(2);
    expect(merged.shots[0].id).toBe(shot1.id);
    expect(merged.shots[1].id).toBe(shot2.id);
    expect(merged.shots[1].promptOverride).toBe('Close-up on rain droplets');
    expect(merged.shots[1].continuityMode).toBe('last-frame');
    expect(
      fs.existsSync(
        resolveMediaFile(created.id, 'keyframes', merged.shots[0].keyframeTakes[0].filename),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        resolveMediaFile(created.id, 'keyframes', merged.shots[1].keyframeTakes[0].filename),
      ),
    ).toBe(true);

    // Merging two 4s scenes produces an 8s 2-shot scene that survives PUT edits,
    // and transitionOut is cleared when merging two non-last scenes.
    const threeScenesProj = (
      await request(app)
        .put(`/api/projects/${created.id}/scenes`)
        .send({
          scenes: [
            {
              id: 's4-1',
              title: 'Shot A',
              startSec: 0,
              endSec: 4,
              lyrics: 'Line A',
              description: 'Desc A',
              mood: 'Warm',
              cameraMove: 'static',
              transitionIn: 'cut',
              transitionDurationSec: 0,
              transitionOut: 'none',
              transitionOutDurationSec: 0,
              tierOverride: null,
              assetIds: [],
              continuityFromPrevious: false,
            },
            {
              id: 's4-2',
              title: 'Shot B',
              startSec: 4,
              endSec: 8,
              lyrics: 'Line B',
              description: 'Desc B',
              mood: 'Cool',
              cameraMove: 'static',
              transitionIn: 'crossfade',
              transitionDurationSec: 0.5,
              transitionOut: 'fade-to-white',
              transitionOutDurationSec: 0.7,
              tierOverride: null,
              assetIds: [],
              continuityFromPrevious: false,
            },
            {
              id: 's4-3',
              title: 'Outro',
              startSec: 8,
              endSec: 12,
              lyrics: 'Line C',
              description: 'Desc C',
              mood: 'Calm',
              cameraMove: 'static',
              transitionIn: 'cut',
              transitionDurationSec: 0,
              transitionOut: 'fade-to-black',
              transitionOutDurationSec: 0.8,
              tierOverride: null,
              assetIds: [],
              continuityFromPrevious: false,
            },
          ],
        })
        .expect(200)
    ).body as Project;

    const mergedShort = (
      await request(app)
        .post(`/api/projects/${created.id}/scenes/s4-1/merge-next`)
        .send({ nextSceneId: threeScenesProj.scenes[1].id })
        .expect(200)
    ).body as Project;
    expect(mergedShort.scenes).toHaveLength(2);
    expect(mergedShort.scenes[0].startSec).toBe(0);
    expect(mergedShort.scenes[0].endSec).toBe(8);
    expect(mergedShort.scenes[0].transitionOut).toBe('none');
    expect(mergedShort.scenes[0].transitionOutDurationSec).toBe(0);
    expect(mergedShort.scenes[0].shots).toHaveLength(2);
    const [combinedS1, combinedS2] = mergedShort.scenes[0].shots;
    expect(combinedS1.targetDurationSec).toBe(4);
    expect(combinedS2.targetDurationSec).toBe(4);
    expect(combinedS2.promptOverride).toBe('Desc B');

    // Subsequent PUT edit (e.g. changing title/lyrics) preserves both shots.
    const editedProj = (
      await request(app)
        .put(`/api/projects/${created.id}/scenes`)
        .send({
          scenes: [
            {
              ...mergedShort.scenes[0],
              title: 'Combined A+B',
              lyrics: 'Updated lyrics',
            },
            mergedShort.scenes[1],
          ],
        })
        .expect(200)
    ).body as Project;
    expect(editedProj.scenes[0].shots).toHaveLength(2);
    expect(editedProj.scenes[0].shots[0].id).toBe(combinedS1.id);
    expect(editedProj.scenes[0].shots[1].id).toBe(combinedS2.id);
    expect(editedProj.scenes[0].shots[0].targetDurationSec).toBe(4);
    expect(editedProj.scenes[0].shots[1].targetDurationSec).toBe(4);
  }, 90_000);
});
