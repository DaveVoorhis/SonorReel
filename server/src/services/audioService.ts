import fs from 'node:fs';
import path from 'node:path';
import type { AudioPeaks, AudioTrack } from '@sonorreel/shared';
import { extractAudioPcm8k, probeMedia, runFfmpeg } from '../utils/ffmpeg.js';

const VIDEO_CONTAINER_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv']);

export async function analyzeAudio(
  audioPath: string,
  originalName: string,
  mimeType: string,
  peaksOutputPath: string,
): Promise<AudioTrack> {
  let probe = await probeMedia(audioPath);
  if (!probe.hasAudio || probe.durationSec <= 0) {
    throw new Error('Uploaded file does not contain a valid audio stream');
  }

  let effectivePath = audioPath;
  let effectiveMime = mimeType;
  const ext = path.extname(audioPath).toLowerCase();

  if (probe.hasVideo || VIDEO_CONTAINER_EXTS.has(ext)) {
    const dir = path.dirname(audioPath);
    const base = path.basename(audioPath, ext);
    const extractedPath = path.join(dir, `${base}-audio.m4a`);
    const codecArgs = probe.audioCodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k'];

    try {
      await runFfmpeg([
        '-i',
        audioPath,
        '-vn',
        ...codecArgs,
        '-movflags',
        '+faststart',
        '-y',
        extractedPath,
      ]);
    } catch (err) {
      if (probe.audioCodec === 'aac') {
        // Fallback to re-encoding AAC if direct stream copy fails on an unusual MP4 variant.
        await runFfmpeg([
          '-i',
          audioPath,
          '-vn',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
          '-y',
          extractedPath,
        ]);
      } else {
        throw err;
      }
    }

    if (fs.existsSync(audioPath)) {
      fs.unlinkSync(audioPath);
    }
    effectivePath = extractedPath;
    effectiveMime = 'audio/mp4';
    probe = await probeMedia(effectivePath);
    if (!probe.hasAudio || probe.durationSec <= 0) {
      throw new Error('Failed to extract a valid audio stream from the uploaded video container');
    }
  }

  const samples = await extractAudioPcm8k(effectivePath);
  const bucketCount = 1000;
  const peaks: number[] = [];

  if (samples.length === 0) {
    for (let i = 0; i < bucketCount; i++) peaks.push(0.05);
  } else {
    const bucketSize = samples.length / bucketCount;
    let maxPeak = 0.001;
    for (let i = 0; i < bucketCount; i++) {
      const start = Math.floor(i * bucketSize);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * bucketSize)));
      let localMax = 0;
      for (let j = start; j < end; j++) {
        const v = Math.abs(samples[j]) / 32768;
        if (v > localMax) localMax = v;
      }
      if (localMax > maxPeak) maxPeak = localMax;
      peaks.push(localMax);
    }
    for (let i = 0; i < peaks.length; i++) {
      peaks[i] = Math.round((peaks[i] / maxPeak) * 1000) / 1000;
    }
  }

  // Detect simple rhythmic/section energy spikes spaced >= 1.5s apart.
  const energyMarkers: number[] = [];
  const minGapBuckets = Math.max(1, Math.round((1.5 / Math.max(1, probe.durationSec)) * bucketCount));
  let lastMarker = -minGapBuckets;
  for (let i = 4; i < bucketCount - 4; i++) {
    const prevAvg = (peaks[i - 4] + peaks[i - 3] + peaks[i - 2] + peaks[i - 1]) / 4;
    if (peaks[i] > 0.72 && peaks[i] - prevAvg > 0.18 && i - lastMarker >= minGapBuckets) {
      const sec = Math.round(((i / bucketCount) * probe.durationSec) * 100) / 100;
      energyMarkers.push(sec);
      lastMarker = i;
      if (energyMarkers.length >= 24) break;
    }
  }

  const peakPayload: AudioPeaks = {
    durationSec: Math.round(probe.durationSec * 1000) / 1000,
    sampleRate: probe.sampleRate ?? 44100,
    peaks,
    energyMarkers,
  };
  fs.writeFileSync(peaksOutputPath, JSON.stringify(peakPayload), 'utf8');

  return {
    originalName,
    filename: path.basename(effectivePath),
    mimeType: effectiveMime,
    durationSec: Math.round(probe.durationSec * 1000) / 1000,
    sampleRate: probe.sampleRate ?? 44100,
    channels: probe.channels ?? 2,
    peaksFilename: path.basename(peaksOutputPath),
  };
}
