import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { probeMedia, runFfmpeg } from '../utils/ffmpeg.js';
import { dimensionsFor, pickMoodPalette, renderStoryboardCardPng } from '../utils/svgRender.js';
import type {
  GenerateClipInput,
  GenerateClipResult,
  GenerateKeyframeInput,
  GenerateKeyframeResult,
  VideoProvider,
} from './types.js';

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Cancelled by user'));
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Cancelled by user'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function hexTo0x(hex: string): string {
  return `0x${hex.replace('#', '')}`;
}

export class MockProvider implements VideoProvider {
  readonly id = 'mock' as const;

  async generateKeyframe(input: GenerateKeyframeInput): Promise<GenerateKeyframeResult> {
    input.onProgress?.(0.2, 'Rendering storyboard keyframe…');
    await sleep(120, input.signal);

    const { width, height } = dimensionsFor(input.aspectRatio, input.resolution);
    const png = renderStoryboardCardPng({
      width,
      height,
      sceneIndex: input.sceneIndex,
      shotIndex: input.shotIndex,
      totalShots: input.totalShots,
      title: input.title,
      lyrics: input.lyrics,
      description: input.description,
      mood: input.mood,
      cameraMove: input.cameraMove,
      durationSec: input.durationSec,
      tier: input.tier,
      resolution: input.resolution,
      seed: input.seed,
      isKeyframe: true,
    });

    input.onProgress?.(0.85, 'Saving keyframe PNG…');
    fs.writeFileSync(input.outputPath, png);
    await sleep(100, input.signal);
    input.onProgress?.(1, 'Keyframe ready');

    return { costUsd: 0 };
  }

  async generateClip(input: GenerateClipInput): Promise<GenerateClipResult> {
    input.onProgress?.(0.1, 'Preparing animated storyboard overlay…');
    const { width, height } = dimensionsFor(input.aspectRatio, input.resolution);
    const pal = pickMoodPalette(input.mood, input.seed);

    const tmpOverlayPath = path.join(os.tmpdir(), `sonorreel-mock-${nanoid(8)}.png`);
    const cardPng = renderStoryboardCardPng({
      width,
      height,
      sceneIndex: input.sceneIndex,
      shotIndex: input.shotIndex,
      totalShots: input.totalShots,
      title: input.title,
      lyrics: input.lyrics,
      description: input.description,
      mood: input.mood,
      cameraMove: input.cameraMove,
      durationSec: input.durationSec,
      tier: input.tier,
      resolution: input.resolution,
      seed: input.seed,
      isKeyframe: false,
      transparentBg: true,
    });
    fs.writeFileSync(tmpOverlayPath, cardPng);

    try {
      input.onProgress?.(0.3, `Encoding ${input.durationSec}s ${width}×${height} mock clip…`);

      const speed = 0.04 + (Math.abs(input.seed) % 5) * 0.015;
      const barHeight = Math.max(4, Math.round(height * 0.008));
      const filterComplex = [
        `[0:v]format=yuv420p,setsar=1[bg]`,
        `[bg][1:v]overlay=0:0:shortest=1[card]`,
        `[card][2:v]overlay=x='-w+(w*t/${input.durationSec.toFixed(3)})':y=H-${barHeight}:shortest=1[outv]`,
      ].join(';');

      await runFfmpeg(
        [
          '-f',
          'lavfi',
          '-i',
          `gradients=s=${width}x${height}:c0=${hexTo0x(pal.c1)}:c1=${hexTo0x(pal.c2)}:c2=${hexTo0x(pal.accent)}:c3=${hexTo0x(pal.c1)}:r=24:d=${input.durationSec}:speed=${speed.toFixed(3)}:seed=${Math.abs(input.seed) % 9999}`,
          '-loop',
          '1',
          '-t',
          String(input.durationSec),
          '-i',
          tmpOverlayPath,
          '-f',
          'lavfi',
          '-i',
          `color=c=${hexTo0x(pal.accent)}:s=${width}x${barHeight}:r=24:d=${input.durationSec}`,
          '-filter_complex',
          filterComplex,
          '-map',
          '[outv]',
          '-t',
          String(input.durationSec),
          '-r',
          '24',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '26',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          '-y',
          input.outputPath,
        ],
        {
          totalDurationSec: input.durationSec,
          signal: input.signal,
          onProgress: (frac) => {
            input.onProgress?.(0.3 + frac * 0.65, `Rendering frames (${Math.round(frac * 100)}%)…`);
          },
        },
      );

      const probe = await probeMedia(input.outputPath);
      input.onProgress?.(1, 'Mock clip ready');

      return {
        costUsd: 0,
        actualDurationSec: probe.durationSec || input.durationSec,
      };
    } finally {
      if (fs.existsSync(tmpOverlayPath)) {
        fs.unlinkSync(tmpOverlayPath);
      }
    }
  }
}
