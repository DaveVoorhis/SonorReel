import fs from 'node:fs';
import {
  GoogleGenAI,
  VideoGenerationReferenceType,
  type GenerateImagesConfig,
  type GenerateVideosConfig,
  type VideoGenerationReferenceImage,
} from '@google/genai';
import {
  KEYFRAME_IMAGE_COST_USD,
  getPerSecondRate,
  type ProviderSettings,
  type Resolution,
  type VeoTier,
} from '@sonorreel/shared';
import { probeMedia } from '../utils/ffmpeg.js';
import type {
  GenerateClipInput,
  GenerateClipResult,
  GenerateKeyframeInput,
  GenerateKeyframeResult,
  ReferenceImageInput,
  VideoProvider,
} from './types.js';

export function detectImageMimeType(buf: Buffer, fallback = 'image/png'): string {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return fallback;
}

export function resolveVertexLocationForModel(
  model: string,
  configuredLocation?: string,
): string {
  const loc = (configuredLocation ?? '').trim() || 'us-central1';
  if (/^gemini-3/i.test(model) && loc !== 'global' && loc !== 'us' && loc !== 'eu') {
    return 'global';
  }
  return loc;
}

export function resolveReferenceType(
  assetType: ReferenceImageInput['type'],
  model: string,
): VideoGenerationReferenceType {
  // Veo 3.1 rejects STYLE reference images; only ASSET is supported on 3.1 models.
  if (assetType === 'style' && !model.startsWith('veo-3.1')) {
    return VideoGenerationReferenceType.STYLE;
  }
  return VideoGenerationReferenceType.ASSET;
}

export function buildGeminiKeyframeContents(
  prompt: string,
  negativePrompt: string,
  referenceImages: ReferenceImageInput[] = [],
):
  | string
  | Array<{
      role: 'user';
      parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }>;
    }> {
  const basePrompt = negativePrompt?.trim()
    ? `${prompt}\n\nAvoid: ${negativePrompt.trim()}.`
    : prompt;
  const validRefs = referenceImages.filter((r) => fs.existsSync(r.filePath)).slice(0, 3);
  if (validRefs.length === 0) {
    return basePrompt;
  }

  const names = validRefs
    .map((r) => (r.name?.trim() ? `${r.name.trim()} (${r.type})` : r.type))
    .join(', ');
  const instruction = `Use the attached reference image(s) to preserve the visual appearance of: ${names}.\n\n${basePrompt}`;
  const parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }> = [
    { text: instruction },
  ];
  for (const ref of validRefs) {
    const buf = fs.readFileSync(ref.filePath);
    parts.push({
      inlineData: {
        data: buf.toString('base64'),
        mimeType: detectImageMimeType(buf, ref.mimeType || 'image/png'),
      },
    });
  }
  return [{ role: 'user', parts }];
}

export function buildGenerateImagesConfig(
  providerId: 'veo-gemini' | 'veo-vertex',
  input: Pick<GenerateKeyframeInput, 'aspectRatio' | 'negativePrompt' | 'signal'>,
): GenerateImagesConfig {
  const config: GenerateImagesConfig = {
    numberOfImages: 1,
    aspectRatio: input.aspectRatio,
    outputMimeType: 'image/png',
    abortSignal: input.signal,
  };
  // @google/genai throws if negativePrompt is passed on the Gemini Developer API.
  if (providerId === 'veo-vertex' && input.negativePrompt) {
    config.negativePrompt = input.negativePrompt;
  }
  return config;
}

export function buildGenerateVideosConfig(
  providerId: 'veo-gemini' | 'veo-vertex',
  input: Pick<GenerateClipInput, 'aspectRatio' | 'durationSec' | 'negativePrompt' | 'seed' | 'signal'>,
  resolution: Resolution,
  generateAudio: boolean,
): GenerateVideosConfig {
  const config: GenerateVideosConfig = {
    numberOfVideos: 1,
    aspectRatio: input.aspectRatio,
    resolution,
    durationSeconds: input.durationSec,
    negativePrompt: input.negativePrompt || undefined,
    abortSignal: input.signal,
  };
  // @google/genai throws if seed or generateAudio are passed on the Gemini Developer API.
  if (providerId === 'veo-vertex') {
    config.seed = input.seed;
    config.generateAudio = generateAudio;
  }
  return config;
}

function wrapVertexAuthError(providerId: 'veo-gemini' | 'veo-vertex', err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (
    providerId === 'veo-vertex' &&
    /Could not load the default credentials|Unable to detect a Project Id|default credentials/i.test(msg)
  ) {
    return new Error(
      `Vertex AI authentication failed (${msg}). Run \`gcloud auth application-default login\` (or set GOOGLE_APPLICATION_CREDENTIALS to a service account key JSON) and try again.`,
    );
  }
  return err instanceof Error ? err : new Error(msg);
}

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

export function isRateLimitError(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const rec = err as { status?: unknown; code?: unknown; error?: { code?: unknown; status?: unknown } };
    if (rec.status === 429 || rec.code === 429 || rec.error?.code === 429) {
      return true;
    }
    if (rec.error?.status === 'RESOURCE_EXHAUSTED') {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b429\b|RESOURCE_EXHAUSTED|too many requests|rate limit/i.test(msg);
}

function readRetryAfterHeader(headers: unknown): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const h = headers as { get?: (name: string) => string | null | undefined; [k: string]: unknown };
  if (typeof h.get === 'function') {
    const val = h.get('retry-after');
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  for (const key of ['retry-after', 'Retry-After']) {
    const val = h[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return null;
}

export function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as { headers?: unknown; response?: { headers?: unknown } };
  const raw = readRetryAfterHeader(rec.headers) ?? readRetryAfterHeader(rec.response?.headers);
  if (!raw) return null;

  let ms: number | null = null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    ms = seconds * 1_000;
  } else {
    const parsedDate = Date.parse(raw);
    if (Number.isFinite(parsedDate)) {
      const diff = parsedDate - Date.now();
      if (diff > 0) ms = diff;
    }
  }
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return null;
  return Math.max(1_000, Math.min(120_000, Math.round(ms)));
}

export function computeBackoffDelayMs(
  attempt: number,
  retryAfterMs?: number | null,
  rand = Math.random(),
): number {
  const safeAttempt = Math.max(1, attempt);
  const base = Math.min(45_000, 5_000 * 2 ** (safeAttempt - 1));
  const clampedRand = Math.max(0, Math.min(1, rand));
  const jittered = Math.round(base * (1 + clampedRand * 0.25));
  if (retryAfterMs != null && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    const clampedRetryAfter = Math.max(1_000, Math.min(120_000, Math.round(retryAfterMs)));
    if (clampedRetryAfter > jittered) return clampedRetryAfter;
  }
  return jittered;
}

async function sleepWithCountdown(
  delayMs: number,
  signal: AbortSignal | undefined,
  onTick?: (remainingSec: number) => void,
): Promise<void> {
  const deadline = Date.now() + delayMs;
  while (true) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return;
    onTick?.(Math.max(1, Math.ceil(remainingMs / 1_000)));
    await sleep(Math.min(1_000, remainingMs), signal);
  }
}

export interface RateLimitRetryOptions<T> {
  fn: () => Promise<T>;
  maxRetries?: number;
  signal?: AbortSignal;
  onRetryWait?: (delayMs: number, attempt: number, maxRetries: number) => void;
  onCountdownTick?: (remainingSec: number, attempt: number, maxRetries: number) => void;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randFn?: () => number;
}

export async function withRateLimitRetry<T>(opts: RateLimitRetryOptions<T>): Promise<T> {
  const maxRetries = opts.maxRetries ?? 4;
  const randFn = opts.randFn ?? Math.random;

  for (let attempt = 0; ; attempt += 1) {
    if (opts.signal?.aborted) {
      throw new Error('Cancelled by user');
    }
    try {
      return await opts.fn();
    } catch (err) {
      if (opts.signal?.aborted) {
        throw new Error('Cancelled by user');
      }
      if (!isRateLimitError(err)) {
        throw err;
      }
      if (attempt >= maxRetries) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Vertex AI quota busy (429 RESOURCE_EXHAUSTED) after ${maxRetries + 1} attempts. Please wait a moment and try again. (${detail})`,
        );
      }
      const retryAttempt = attempt + 1;
      const delayMs = computeBackoffDelayMs(retryAttempt, extractRetryAfterMs(err), randFn());
      opts.onRetryWait?.(delayMs, retryAttempt, maxRetries);
      if (opts.sleepFn) {
        opts.onCountdownTick?.(Math.max(1, Math.ceil(delayMs / 1_000)), retryAttempt, maxRetries);
        await opts.sleepFn(delayMs, opts.signal);
      } else {
        await sleepWithCountdown(delayMs, opts.signal, (remainingSec) =>
          opts.onCountdownTick?.(remainingSec, retryAttempt, maxRetries),
        );
      }
    }
  }
}

export class VeoProvider implements VideoProvider {
  readonly id: 'veo-gemini' | 'veo-vertex';
  private readonly settings: ProviderSettings;

  constructor(id: 'veo-gemini' | 'veo-vertex', settings: ProviderSettings) {
    this.id = id;
    this.settings = settings;
  }

  private createClient(model = ''): GoogleGenAI {
    if (this.id === 'veo-gemini') {
      if (!this.settings.geminiApiKey) {
        throw new Error(
          'Gemini API key is missing. Open Settings and enter your GEMINI_API_KEY, or switch to Mock Studio.',
        );
      }
      return new GoogleGenAI({ apiKey: this.settings.geminiApiKey });
    }

    if (!this.settings.vertexProject) {
      throw new Error(
        'Vertex AI Project ID is missing. Open Settings and enter your Google Cloud Project ID, or switch to Mock Studio.',
      );
    }
    return new GoogleGenAI({
      vertexai: true,
      project: this.settings.vertexProject,
      location: resolveVertexLocationForModel(model, this.settings.vertexLocation),
    });
  }

  private resolveModel(tier: VeoTier): string {
    switch (tier) {
      case 'lite':
        return this.settings.veoLiteModel || 'veo-3.1-lite-generate-001';
      case 'standard':
        return this.settings.veoStandardModel || 'veo-3.1-generate-001';
      case 'fast':
      default:
        return this.settings.veoFastModel || 'veo-3.1-fast-generate-001';
    }
  }

  async generateKeyframe(input: GenerateKeyframeInput): Promise<GenerateKeyframeResult> {
    const model = this.settings.imageModel || 'gemini-3.1-flash-image';
    const ai = this.createClient(model);
    input.onProgress?.(0.15, `Requesting keyframe from ${model}…`);

    let imageBytes: string | undefined;
    try {
      imageBytes = await withRateLimitRetry({
        signal: input.signal,
        onRetryWait: (delayMs) => {
          input.onRateLimit?.(Date.now() + delayMs, 'Vertex AI quota busy (429)');
        },
        onCountdownTick: (remSec, attempt, maxRetries) => {
          input.onProgress?.(
            0.15,
            `Vertex busy (429) — retrying in ${remSec}s (attempt ${attempt}/${maxRetries})…`,
          );
        },
        fn: async () => {
          if (model.startsWith('gemini-')) {
            const contents = buildGeminiKeyframeContents(
              input.prompt,
              input.negativePrompt,
              input.referenceImages ?? [],
            );
            const response = await ai.models.generateContent({
              model,
              contents,
              config: {
                responseModalities: ['TEXT', 'IMAGE'],
                imageConfig: { aspectRatio: input.aspectRatio },
                abortSignal: input.signal,
              },
            });
            const parts = response.candidates?.[0]?.content?.parts ?? [];
            const imgPart = parts.find((p) => p.inlineData?.data);
            return imgPart?.inlineData?.data;
          }
          const response = await ai.models.generateImages({
            model,
            prompt: input.prompt,
            config: buildGenerateImagesConfig(this.id, input),
          });
          return response.generatedImages?.[0]?.image?.imageBytes;
        },
      });
    } catch (err) {
      throw wrapVertexAuthError(this.id, err);
    }

    if (!imageBytes) {
      throw new Error('Image model returned no image bytes.');
    }

    fs.writeFileSync(input.outputPath, Buffer.from(imageBytes, 'base64'));
    input.onProgress?.(1, 'Keyframe saved');

    return { costUsd: KEYFRAME_IMAGE_COST_USD };
  }

  async generateClip(input: GenerateClipInput): Promise<GenerateClipResult> {
    const model = this.resolveModel(input.tier);
    const ai = this.createClient(model);

    // Clamp unsupported 4K on Lite tier to 1080p.
    const resolution = input.tier === 'lite' && input.resolution === '4k' ? '1080p' : input.resolution;
    const generateAudio =
      this.id === 'veo-gemini'
        ? true
        : this.settings.preferVideoOnlyOnVertex
          ? false
          : input.generateAudio;

    const config = buildGenerateVideosConfig(this.id, input, resolution, generateAudio);

    // Per @google/genai docs: referenceImages cannot be combined with image / lastFrame.
    const validRefs = input.referenceImages.filter((r) => fs.existsSync(r.filePath)).slice(0, 3);
    let firstFrameImage: { imageBytes: string; mimeType: string } | undefined;

    if (validRefs.length > 0) {
      config.referenceImages = validRefs.map((ref): VideoGenerationReferenceImage => {
        const buf = fs.readFileSync(ref.filePath);
        return {
          image: {
            imageBytes: buf.toString('base64'),
            mimeType: detectImageMimeType(buf, ref.mimeType || 'image/png'),
          },
          referenceType: resolveReferenceType(ref.type, model),
        };
      });
    } else if (input.firstFramePath && fs.existsSync(input.firstFramePath)) {
      const buf = fs.readFileSync(input.firstFramePath);
      firstFrameImage = {
        imageBytes: buf.toString('base64'),
        mimeType: detectImageMimeType(buf, input.firstFrameMimeType || 'image/png'),
      };
    }

    input.onProgress?.(0.1, `Submitting to ${model} (${input.durationSec}s ${resolution})…`);

    let operation: Awaited<ReturnType<typeof ai.models.generateVideos>>;
    try {
      operation = await withRateLimitRetry({
        signal: input.signal,
        onRetryWait: (delayMs) => {
          input.onRateLimit?.(Date.now() + delayMs, 'Vertex AI quota busy (429)');
        },
        onCountdownTick: (remSec, attempt, maxRetries) => {
          input.onProgress?.(
            0.1,
            `Vertex busy (429) — retrying in ${remSec}s (attempt ${attempt}/${maxRetries})…`,
          );
        },
        fn: () =>
          ai.models.generateVideos({
            model,
            prompt: input.prompt,
            ...(firstFrameImage ? { image: firstFrameImage } : {}),
            config,
          }),
      });
    } catch (err) {
      throw wrapVertexAuthError(this.id, err);
    }

    const operationId = operation.name;
    let pollCount = 0;

    while (!operation.done) {
      pollCount += 1;
      const pct = Math.min(0.88, 0.15 + pollCount * 0.08);
      input.onProgress?.(pct, `Generating video on ${model} (poll #${pollCount})…`);
      await sleep(10_000, input.signal);
      try {
        const currentOperation = operation;
        operation = await withRateLimitRetry({
          signal: input.signal,
          onRetryWait: (delayMs) => {
            input.onRateLimit?.(Date.now() + delayMs, 'Vertex AI quota busy (429)');
          },
          onCountdownTick: (remSec, attempt, maxRetries) => {
            input.onProgress?.(
              pct,
              `Vertex busy (429) — retrying poll in ${remSec}s (attempt ${attempt}/${maxRetries})…`,
            );
          },
          fn: () => ai.operations.getVideosOperation({ operation: currentOperation }),
        });
      } catch (err) {
        throw wrapVertexAuthError(this.id, err);
      }
    }

    if (operation.error) {
      throw new Error(`Veo generation failed: ${JSON.stringify(operation.error)}`);
    }

    const generated = operation.response?.generatedVideos?.[0]?.video;
    if (!generated) {
      const raiReasons = operation.response?.raiMediaFilteredReasons?.join('; ');
      throw new Error(
        raiReasons
          ? `Veo filtered the generated video: ${raiReasons}`
          : 'Veo operation completed but returned no video.',
      );
    }

    input.onProgress?.(0.92, 'Downloading generated video…');

    if (generated.videoBytes) {
      fs.writeFileSync(input.outputPath, Buffer.from(generated.videoBytes, 'base64'));
    } else if (this.id === 'veo-gemini') {
      await ai.files.download({
        file: generated,
        downloadPath: input.outputPath,
      });
    } else if (generated.uri) {
      throw new Error(
        `Vertex returned a remote URI (${generated.uri}) without inline bytes; GCS download is not configured in this build.`,
      );
    } else {
      throw new Error('Veo video response contained neither bytes nor downloadable file reference.');
    }

    const probe = await probeMedia(input.outputPath);
    const billedSeconds = input.durationSec;
    const rate = getPerSecondRate(input.tier, resolution, generateAudio, this.id);
    const costUsd = Math.round(rate * billedSeconds * 10000) / 10000;

    input.onProgress?.(1, 'Clip ready');
    return {
      costUsd,
      actualDurationSec: probe.durationSec || input.durationSec,
      providerOperationId: operationId,
    };
  }
}
