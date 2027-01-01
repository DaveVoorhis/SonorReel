import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type {
  AssembleOptions,
  Project,
  RenderRecord,
  Scene,
  TransitionOutType,
  TransitionType,
} from '@sonorreel/shared';
import { resolveMediaFile } from '../storage/projectStore.js';
import { probeMedia, runFfmpeg } from '../utils/ffmpeg.js';
import { dimensionsFor, renderLyricOverlayPng } from '../utils/svgRender.js';

type XfadeTransitionType =
  | 'crossfade'
  | 'fade-black'
  | 'fade-white'
  | 'wipe-left'
  | 'wipe-right'
  | 'dissolve';

const XFADE_MAP: Record<XfadeTransitionType, string> = {
  crossfade: 'fade',
  'fade-black': 'fadeblack',
  'fade-white': 'fadewhite',
  'wipe-left': 'wipeleft',
  'wipe-right': 'wiperight',
  dissolve: 'dissolve',
};

function isXfadeTransition(t: TransitionType): t is XfadeTransitionType {
  return (
    t === 'crossfade' ||
    t === 'fade-black' ||
    t === 'fade-white' ||
    t === 'wipe-left' ||
    t === 'wipe-right' ||
    t === 'dissolve'
  );
}

export function buildClipFadeFilters(opts: {
  targetDurationSec: number;
  fps: number;
  includeTransitions: boolean;
  transitionIn: TransitionType;
  transitionDurationSec: number;
  transitionOut?: TransitionOutType;
  transitionOutDurationSec?: number;
}): string[] {
  if (!opts.includeTransitions) return [];

  const filters: string[] = [];
  const hasFadeIn =
    (opts.transitionIn === 'fade-from-black' || opts.transitionIn === 'fade-from-white') &&
    opts.transitionDurationSec > 0;
  const outType = opts.transitionOut ?? 'none';
  const outDurRaw = opts.transitionOutDurationSec ?? 0;
  const hasFadeOut =
    (outType === 'fade-to-black' || outType === 'fade-to-white') && outDurRaw > 0;

  const maxShare = hasFadeIn && hasFadeOut ? 0.45 : 0.85;

  if (hasFadeIn) {
    const d = Math.min(opts.transitionDurationSec, opts.targetDurationSec * maxShare);
    if (d > 0.01) {
      const color = opts.transitionIn === 'fade-from-white' ? 'white' : 'black';
      filters.push(`fade=t=in:st=0:d=${d.toFixed(4)}:color=${color}`);
    }
  }

  if (hasFadeOut) {
    const d = Math.min(outDurRaw, opts.targetDurationSec * maxShare);
    if (d > 0.01) {
      const st = Math.max(0, opts.targetDurationSec - d);
      // Reach pure black/white on the last visible frame at Dk - 1/fps.
      const effectiveD = Math.max(0.04, d - 1 / Math.max(1, opts.fps));
      const color = outType === 'fade-to-white' ? 'white' : 'black';
      filters.push(`fade=t=out:st=${st.toFixed(4)}:d=${effectiveD.toFixed(4)}:color=${color}`);
    }
  }

  return filters;
}

export async function extractLastFrame(clipPath: string, outPngPath: string): Promise<void> {
  try {
    await runFfmpeg([
      '-sseof',
      '-0.15',
      '-i',
      clipPath,
      '-frames:v',
      '1',
      '-y',
      outPngPath,
    ]);
    if (fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 0) {
      return;
    }
  } catch {
    // Fallback below for very short clips.
  }
  await runFfmpeg(['-i', clipPath, '-frames:v', '1', '-y', outPngPath]);
}

interface TimelineItem {
  clipPath: string;
  targetDurationSec: number;
  scene: Scene;
  transitionIn: TransitionType;
  transitionDurationSec: number;
  transitionOut: TransitionOutType;
  transitionOutDurationSec: number;
}

export async function assembleProjectVideo(
  project: Project,
  options: AssembleOptions,
  onProgress?: (fraction: number, message: string) => void,
  signal?: AbortSignal,
): Promise<RenderRecord> {
  if (!project.audio) {
    throw new Error('Project has no audio track uploaded.');
  }
  const audioPath = resolveMediaFile(project.id, 'audio', project.audio.filename);
  if (!fs.existsSync(audioPath)) {
    throw new Error('Master audio file is missing on disk.');
  }

  const orderedScenes = [...project.scenes].sort((a, b) => a.startSec - b.startSec);
  if (orderedScenes.length === 0) {
    throw new Error('Project has no scenes to assemble.');
  }

  const missing: string[] = [];
  const items: TimelineItem[] = [];

  for (let sIdx = 0; sIdx < orderedScenes.length; sIdx++) {
    const scene = orderedScenes[sIdx];
    const scenePlayable: Array<{ clipPath: string; targetDurationSec: number }> = [];
    for (let shIdx = 0; shIdx < scene.shots.length; shIdx++) {
      const shot = scene.shots[shIdx];
      const activeTake = shot.clipTakes.find((t) => t.id === shot.activeClipTakeId);
      if (!activeTake) {
        missing.push(`${scene.title} · Shot ${shIdx + 1}`);
        continue;
      }
      const clipPath = resolveMediaFile(project.id, 'clips', activeTake.filename);
      if (!fs.existsSync(clipPath)) {
        missing.push(`${scene.title} · Shot ${shIdx + 1} (file missing)`);
        continue;
      }
      scenePlayable.push({
        clipPath,
        targetDurationSec: Math.max(0.5, shot.targetDurationSec),
      });
    }
    const isFirstScene = sIdx === 0;
    const isLastScene = sIdx === orderedScenes.length - 1;
    let sceneTransitionIn: TransitionType;
    let sceneTransitionDurationSec: number;
    if (isFirstScene) {
      const firstAllowed =
        scene.transitionIn === 'cut' ||
        scene.transitionIn === 'fade-from-black' ||
        scene.transitionIn === 'fade-from-white';
      sceneTransitionIn = firstAllowed ? scene.transitionIn : 'cut';
      sceneTransitionDurationSec =
        sceneTransitionIn === 'cut' ? 0 : scene.transitionDurationSec;
    } else {
      sceneTransitionIn =
        scene.transitionIn === 'fade-from-black'
          ? 'fade-black'
          : scene.transitionIn === 'fade-from-white'
            ? 'fade-white'
            : scene.transitionIn;
      sceneTransitionDurationSec =
        sceneTransitionIn === 'cut' ? 0 : scene.transitionDurationSec;
    }
    const sceneTransitionOut: TransitionOutType = isLastScene
      ? (scene.transitionOut ?? 'none')
      : 'none';
    const sceneTransitionOutDurationSec =
      isLastScene && sceneTransitionOut !== 'none'
        ? (scene.transitionOutDurationSec ?? 0)
        : 0;

    for (let i = 0; i < scenePlayable.length; i++) {
      const playable = scenePlayable[i];
      const isFirstInScene = i === 0;
      const isLastInScene = i === scenePlayable.length - 1;
      items.push({
        clipPath: playable.clipPath,
        targetDurationSec: playable.targetDurationSec,
        scene,
        transitionIn: isFirstInScene ? sceneTransitionIn : 'cut',
        transitionDurationSec: isFirstInScene ? sceneTransitionDurationSec : 0,
        transitionOut: isLastInScene ? sceneTransitionOut : 'none',
        transitionOutDurationSec: isLastInScene ? sceneTransitionOutDurationSec : 0,
      });
    }
  }

  if (missing.length > 0 && !options.allowPlaceholders) {
    throw new Error(
      `Missing active video clips for ${missing.length} shot(s): ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}`,
    );
  }
  if (items.length === 0) {
    throw new Error('No playable video clips found to assemble.');
  }

  const { width, height } = dimensionsFor(project.styleBible.aspectRatio, options.resolution);
  const fps = options.fps;
  const tempFiles: string[] = [];

  try {
    onProgress?.(0.05, `Inspecting ${items.length} clip(s)…`);

    // Probe actual duration of every source clip so we can safely tpad when needed.
    const sourceDurations: number[] = [];
    for (const item of items) {
      const info = await probeMedia(item.clipPath);
      sourceDurations.push(info.durationSec > 0 ? info.durationSec : item.targetDurationSec);
    }

    // Compute zero-drift transition overlaps d_k between item k and item k+1.
    const transitionAfter: number[] = new Array(items.length).fill(0);
    for (let k = 0; k < items.length - 1; k++) {
      const nextItem = items[k + 1];
      if (
        !options.includeTransitions ||
        !isXfadeTransition(nextItem.transitionIn) ||
        nextItem.transitionDurationSec <= 0
      ) {
        transitionAfter[k] = 0;
      } else {
        transitionAfter[k] = Math.round(
          Math.min(
            nextItem.transitionDurationSec,
            items[k].targetDurationSec * 0.4,
            nextItem.targetDurationSec * 0.4,
          ) * 1000,
        ) / 1000;
      }
    }

    const args: string[] = [];
    const filterParts: string[] = [];

    // Add video clip inputs and normalize each to L_k = D_k + d_k.
    for (let k = 0; k < items.length; k++) {
      args.push('-i', items[k].clipPath);
      const Dk = items[k].targetDurationSec;
      const dk = transitionAfter[k];
      const Lk = Dk + dk;
      const Sk = sourceDurations[k];

      const chain: string[] = [
        `scale=${width}:${height}:force_original_aspect_ratio=increase`,
        `crop=${width}:${height}`,
        'setsar=1',
        `fps=${fps}`,
        'format=yuv420p',
      ];
      if (Sk < Lk - 0.01) {
        const padSec = Lk - Sk + 0.15;
        chain.push(`tpad=stop_mode=clone:stop_duration=${padSec.toFixed(3)}`);
      }
      chain.push(
        `trim=start=0:duration=${Lk.toFixed(4)}`,
        'setpts=PTS-STARTPTS',
        ...buildClipFadeFilters({
          targetDurationSec: Dk,
          fps,
          includeTransitions: options.includeTransitions,
          transitionIn: items[k].transitionIn,
          transitionDurationSec: items[k].transitionDurationSec,
          transitionOut: items[k].transitionOut,
          transitionOutDurationSec: items[k].transitionOutDurationSec,
        }),
        'settb=AVTB',
      );
      filterParts.push(`[${k}:v]${chain.join(',')}[v${k}]`);
    }

    // Fold clips sequentially with exact cursor offset = sum(D_0 .. D_{k-1}).
    let acc = 'v0';
    let cursor = items[0].targetDurationSec;

    for (let k = 1; k < items.length; k++) {
      const dk = transitionAfter[k - 1];
      const outLabel = `m${k}`;
      if (dk > 0) {
        const tType = items[k].transitionIn as XfadeTransitionType;
        const xfadeType = XFADE_MAP[tType] ?? 'fade';
        filterParts.push(
          `[${acc}][v${k}]xfade=transition=${xfadeType}:duration=${dk.toFixed(4)}:offset=${cursor.toFixed(4)},settb=AVTB[${outLabel}]`,
        );
      } else {
        filterParts.push(
          `[${acc}][v${k}]concat=n=2:v=1:a=0,setpts=PTS-STARTPTS,settb=AVTB[${outLabel}]`,
        );
      }
      acc = outLabel;
      cursor += items[k].targetDurationSec;
    }

    // Optional burned-in lyrics via pre-rendered @resvg/resvg-js transparent PNG overlays.
    let nextInputIndex = items.length;
    if (options.burnLyrics) {
      onProgress?.(0.12, 'Rendering lyric overlay cards…');
      let lyricIdx = 0;
      for (const scene of orderedScenes) {
        if (!scene.lyrics.trim()) continue;
        const pngBuf = renderLyricOverlayPng({ width, height, lyrics: scene.lyrics });
        const tmpPng = path.join(os.tmpdir(), `sonorreel-lyric-${nanoid(8)}.png`);
        fs.writeFileSync(tmpPng, pngBuf);
        tempFiles.push(tmpPng);

        args.push('-i', tmpPng);
        const outLabel = `l${lyricIdx}`;
        filterParts.push(
          `[${acc}][${nextInputIndex}:v]overlay=0:0:enable='between(t,${scene.startSec.toFixed(3)},${scene.endSec.toFixed(3)})'[${outLabel}]`,
        );
        acc = outLabel;
        nextInputIndex += 1;
        lyricIdx += 1;
      }
    }

    // Final audio input.
    const audioInputIndex = nextInputIndex;
    args.push('-i', audioPath);

    const renderId = nanoid(8);
    const filename = `render-${renderId}.mp4`;
    const outputPath = resolveMediaFile(project.id, 'renders', filename);

    // Match the exact timeline cursor duration (or audio duration if shorter).
    const finalDurationSec = Math.round(cursor * 1000) / 1000;

    onProgress?.(0.2, `Encoding final ${options.resolution} MP4 (${finalDurationSec.toFixed(1)}s)…`);

    args.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      `[${acc}]`,
      '-map',
      `${audioInputIndex}:a:0`,
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      '-t',
      finalDurationSec.toFixed(4),
      '-y',
      outputPath,
    );

    await runFfmpeg(args, {
      totalDurationSec: finalDurationSec,
      signal,
      onProgress: (frac) => {
        onProgress?.(0.2 + frac * 0.76, `Assembling video (${Math.round(frac * 100)}%)…`);
      },
    });

    const outProbe = await probeMedia(outputPath);
    const stat = fs.statSync(outputPath);

    onProgress?.(1, 'Assembly complete');

    return {
      id: renderId,
      filename,
      createdAt: stat.mtime.toISOString(),
      durationSec: Math.round(outProbe.durationSec * 1000) / 1000,
      resolution: options.resolution,
      fps: options.fps,
      burnLyrics: options.burnLyrics,
      includeTransitions: options.includeTransitions,
      fileSizeBytes: stat.size,
    };
  } finally {
    for (const f of tempFiles) {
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
