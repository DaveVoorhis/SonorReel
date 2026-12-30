import { spawn } from 'node:child_process';
import fs from 'node:fs';

function resolveBinary(name: 'ffmpeg' | 'ffprobe'): string {
  const homebrew = `/opt/homebrew/bin/${name}`;
  if (fs.existsSync(homebrew)) return homebrew;
  const usrLocal = `/usr/local/bin/${name}`;
  if (fs.existsSync(usrLocal)) return usrLocal;
  return name;
}

export const FFMPEG_BIN = resolveBinary('ffmpeg');
export const FFPROBE_BIN = resolveBinary('ffprobe');

export interface MediaProbeResult {
  durationSec: number;
  hasVideo: boolean;
  hasAudio: boolean;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  sampleRate?: number;
  channels?: number;
}

let cachedFfmpegVersion: string | null = null;

export async function getFfmpegVersion(): Promise<string> {
  if (cachedFfmpegVersion) return cachedFfmpegVersion;
  return new Promise((resolve) => {
    const proc = spawn(FFMPEG_BIN, ['-version']);
    let out = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    proc.on('close', () => {
      const firstLine = out.split('\n')[0]?.trim() || 'unknown';
      cachedFfmpegVersion = firstLine;
      resolve(firstLine);
    });
    proc.on('error', () => resolve('unavailable'));
  });
}

export async function probeMedia(filePath: string): Promise<MediaProbeResult> {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath];
    const proc = spawn(FFPROBE_BIN, args);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', (err) => reject(new Error(`Failed to run ffprobe: ${err.message}`)));
    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`ffprobe exited with code ${code}: ${stderr.slice(-500)}`));
      }
      try {
        const parsed = JSON.parse(stdout) as {
          format?: { duration?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
            avg_frame_rate?: string;
            r_frame_rate?: string;
            sample_rate?: string;
            channels?: number;
            duration?: string;
          }>;
        };
        const streams = parsed.streams ?? [];
        const videoStream = streams.find((s) => s.codec_type === 'video');
        const audioStream = streams.find((s) => s.codec_type === 'audio');

        const parseRate = (rate?: string): number | undefined => {
          if (!rate || !rate.includes('/')) return undefined;
          const [n, d] = rate.split('/').map(Number);
          if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return undefined;
          return Math.round((n / d) * 100) / 100;
        };

        const rawDuration =
          parsed.format?.duration ?? videoStream?.duration ?? audioStream?.duration ?? '0';
        const durationSec = Math.max(0, Number.parseFloat(rawDuration) || 0);

        resolve({
          durationSec,
          hasVideo: Boolean(videoStream),
          hasAudio: Boolean(audioStream),
          width: videoStream?.width,
          height: videoStream?.height,
          fps: parseRate(videoStream?.avg_frame_rate) ?? parseRate(videoStream?.r_frame_rate),
          videoCodec: videoStream?.codec_name,
          audioCodec: audioStream?.codec_name,
          sampleRate: audioStream?.sample_rate ? Number.parseInt(audioStream.sample_rate, 10) : undefined,
          channels: audioStream?.channels,
        });
      } catch (err) {
        reject(new Error(`Failed to parse ffprobe output: ${(err as Error).message}`));
      }
    });
  });
}

export interface RunFfmpegOptions {
  totalDurationSec?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export async function runFfmpeg(args: string[], opts: RunFfmpegOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const finalArgs = opts.onProgress
      ? ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', ...args]
      : ['-hide_banner', '-loglevel', 'error', ...args];

    const proc = spawn(FFMPEG_BIN, finalArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let progressBuf = '';
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      proc.kill('SIGTERM');
    };
    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
      } else {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    proc.stdout.on('data', (chunk: Buffer) => {
      if (!opts.onProgress || !opts.totalDurationSec || opts.totalDurationSec <= 0) return;
      progressBuf += chunk.toString('utf8');
      const lines = progressBuf.split('\n');
      progressBuf = lines.pop() ?? '';
      for (const line of lines) {
        const match = line.match(/^out_time_us=(\d+)/);
        if (match) {
          const outSec = Number.parseInt(match[1], 10) / 1_000_000;
          const fraction = Math.max(0, Math.min(0.99, outSec / opts.totalDurationSec));
          opts.onProgress(fraction);
        } else if (line.trim() === 'progress=end') {
          opts.onProgress(1);
        }
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 8000) {
        stderr = stderr.slice(-6000);
      }
    });

    proc.on('error', (err) => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      reject(new Error(`Failed to spawn ffmpeg: ${err.message}`));
    });

    proc.on('close', (code) => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      if (aborted) {
        return reject(new Error('Cancelled by user'));
      }
      if (code !== 0) {
        return reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim().slice(-1200)}`));
      }
      if (opts.onProgress) opts.onProgress(1);
      resolve();
    });
  });
}

export async function extractAudioPcm8k(audioPath: string): Promise<Int16Array> {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG_BIN, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      audioPath,
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      's16le',
      'pipe:1',
    ]);
    const chunks: Buffer[] = [];
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', (err) => reject(new Error(`Failed to decode audio PCM: ${err.message}`)));
    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`ffmpeg PCM decode failed (${code}): ${stderr.slice(-500)}`));
      }
      const buffer = Buffer.concat(chunks);
      const sampleCount = Math.floor(buffer.length / 2);
      const samples = new Int16Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        samples[i] = buffer.readInt16LE(i * 2);
      }
      resolve(samples);
    });
  });
}
