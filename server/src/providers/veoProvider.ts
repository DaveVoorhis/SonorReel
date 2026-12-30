import fs from 'node:fs';
import {
  GoogleGenAI,
  VideoGenerationReferenceType,
  type GenerateVideosConfig,
  type VideoGenerationReferenceImage,
} from '@google/genai';
import {
  KEYFRAME_IMAGE_COST_USD,
  getPerSecondRate,
  type ProviderSettings,
  type VeoTier,
} from '@sonorreel/shared';
import { probeMedia } from '../utils/ffmpeg.js';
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

export class VeoProvider implements VideoProvider {
  readonly id: 'veo-gemini' | 'veo-vertex';
  private readonly settings: ProviderSettings;

  constructor(id: 'veo-gemini' | 'veo-vertex', settings: ProviderSettings) {
    this.id = id;
    this.settings = settings;
  }

  private createClient(): GoogleGenAI {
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
      location: this.settings.vertexLocation || 'us-central1',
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
    const ai = this.createClient();
    input.onProgress?.(0.15, `Requesting keyframe from ${this.settings.imageModel}…`);

    const response = await ai.models.generateImages({
      model: this.settings.imageModel || 'imagen-3.0-generate-002',
      prompt: input.prompt,
      config: {
        numberOfImages: 1,
        aspectRatio: input.aspectRatio,
        negativePrompt: input.negativePrompt || undefined,
      },
    });

    const imageBytes = response.generatedImages?.[0]?.image?.imageBytes;
    if (!imageBytes) {
      throw new Error('Image model returned no image bytes.');
    }

    fs.writeFileSync(input.outputPath, Buffer.from(imageBytes, 'base64'));
    input.onProgress?.(1, 'Keyframe saved');

    return { costUsd: KEYFRAME_IMAGE_COST_USD };
  }

  async generateClip(input: GenerateClipInput): Promise<GenerateClipResult> {
    const ai = this.createClient();
    const model = this.resolveModel(input.tier);

    // Clamp unsupported 4K on Lite tier to 1080p.
    const resolution = input.tier === 'lite' && input.resolution === '4k' ? '1080p' : input.resolution;
    const generateAudio =
      this.id === 'veo-gemini'
        ? true
        : this.settings.preferVideoOnlyOnVertex
          ? false
          : input.generateAudio;

    const config: GenerateVideosConfig = {
      numberOfVideos: 1,
      aspectRatio: input.aspectRatio,
      resolution,
      durationSeconds: input.durationSec,
      negativePrompt: input.negativePrompt || undefined,
      seed: input.seed,
      abortSignal: input.signal,
    };

    if (this.id === 'veo-vertex') {
      config.generateAudio = generateAudio;
    }

    // Per @google/genai docs: referenceImages cannot be combined with image / lastFrame.
    const validRefs = input.referenceImages.filter((r) => fs.existsSync(r.filePath)).slice(0, 3);
    let firstFrameImage: { imageBytes: string; mimeType: string } | undefined;

    if (validRefs.length > 0) {
      const refs: VideoGenerationReferenceImage[] = validRefs.map((ref) => ({
        image: {
          imageBytes: fs.readFileSync(ref.filePath).toString('base64'),
          mimeType: ref.mimeType || 'image/png',
        },
        referenceType:
          ref.type === 'style'
            ? VideoGenerationReferenceType.STYLE
            : VideoGenerationReferenceType.ASSET,
      }));
      config.referenceImages = refs;
    } else if (input.firstFramePath && fs.existsSync(input.firstFramePath)) {
      firstFrameImage = {
        imageBytes: fs.readFileSync(input.firstFramePath).toString('base64'),
        mimeType: input.firstFrameMimeType || 'image/png',
      };
    }

    input.onProgress?.(0.1, `Submitting to ${model} (${input.durationSec}s ${resolution})…`);

    let operation = await ai.models.generateVideos({
      model,
      prompt: input.prompt,
      ...(firstFrameImage ? { image: firstFrameImage } : {}),
      config,
    });

    const operationId = operation.name;
    let pollCount = 0;

    while (!operation.done) {
      pollCount += 1;
      const pct = Math.min(0.88, 0.15 + pollCount * 0.08);
      input.onProgress?.(pct, `Generating video on ${model} (poll #${pollCount})…`);
      await sleep(10_000, input.signal);
      operation = await ai.operations.getVideosOperation({ operation });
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
