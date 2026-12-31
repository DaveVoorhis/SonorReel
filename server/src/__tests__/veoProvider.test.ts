import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VideoGenerationReferenceType } from '@google/genai';
import { describe, expect, it } from 'vitest';
import type { ProviderSettings } from '@sonorreel/shared';
import {
  buildGeminiKeyframeContents,
  buildGenerateImagesConfig,
  buildGenerateVideosConfig,
  computeBackoffDelayMs,
  detectImageMimeType,
  extractRetryAfterMs,
  isRateLimitError,
  resolveReferenceType,
  resolveVertexLocationForModel,
  withRateLimitRetry,
} from '../providers/veoProvider.js';
import { createAssistClient } from '../services/aiAssistService.js';

function makeSettings(overrides: Partial<ProviderSettings> = {}): ProviderSettings {
  return {
    activeProvider: 'mock',
    geminiApiKey: '',
    vertexProject: '',
    vertexLocation: 'us-central1',
    preferVideoOnlyOnVertex: true,
    veoLiteModel: 'veo-3.1-lite-generate-001',
    veoFastModel: 'veo-3.1-fast-generate-001',
    veoStandardModel: 'veo-3.1-generate-001',
    imageModel: 'gemini-3.1-flash-image',
    geminiTextModel: 'gemini-3.5-flash',
    defaultTranscriptionEngine: 'local-whisper',
    defaultWhisperModel: 'large-v3-turbo-q5_0',
    displayCurrency: 'USD',
    customFxRate: null,
    ...overrides,
  };
}

describe('veoProvider helpers', () => {
  it('detectImageMimeType identifies PNG, JPEG, WEBP headers and falls back for unknown bytes', () => {
    expect(detectImageMimeType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe('image/png');
    expect(detectImageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImageMimeType(Buffer.from('RIFF\x00\x00\x00\x00WEBPextra', 'latin1'))).toBe('image/webp');
    expect(detectImageMimeType(Buffer.from('unknown bytes'), 'image/jpeg')).toBe('image/jpeg');
    expect(detectImageMimeType(Buffer.alloc(0))).toBe('image/png');
  });

  it('buildGenerateImagesConfig sets PNG output and passes negativePrompt only on Vertex AI', () => {
    const vertexCfg = buildGenerateImagesConfig('veo-vertex', {
      aspectRatio: '16:9',
      negativePrompt: 'blurry, watermark',
    });
    expect(vertexCfg.outputMimeType).toBe('image/png');
    expect(vertexCfg.negativePrompt).toBe('blurry, watermark');

    const geminiCfg = buildGenerateImagesConfig('veo-gemini', {
      aspectRatio: '16:9',
      negativePrompt: 'blurry, watermark',
    });
    expect(geminiCfg.outputMimeType).toBe('image/png');
    expect('negativePrompt' in geminiCfg).toBe(false);
    expect(geminiCfg.negativePrompt).toBeUndefined();
  });

  it('buildGenerateVideosConfig passes seed and generateAudio only on Vertex AI', () => {
    const vertexCfg = buildGenerateVideosConfig(
      'veo-vertex',
      {
        aspectRatio: '16:9',
        durationSec: 6,
        negativePrompt: 'blurry',
        seed: 42,
      },
      '720p',
      false,
    );
    expect(vertexCfg.seed).toBe(42);
    expect(vertexCfg.generateAudio).toBe(false);

    const geminiCfg = buildGenerateVideosConfig(
      'veo-gemini',
      {
        aspectRatio: '16:9',
        durationSec: 6,
        negativePrompt: 'blurry',
        seed: 42,
      },
      '720p',
      true,
    );
    expect('seed' in geminiCfg).toBe(false);
    expect('generateAudio' in geminiCfg).toBe(false);
    expect(geminiCfg.seed).toBeUndefined();
    expect(geminiCfg.generateAudio).toBeUndefined();
  });

  it('resolveReferenceType maps style refs to ASSET on Veo 3.1 and STYLE on older models', () => {
    expect(resolveReferenceType('style', 'veo-3.1-fast-generate-001')).toBe(
      VideoGenerationReferenceType.ASSET,
    );
    expect(resolveReferenceType('style', 'veo-2.0-generate-exp')).toBe(
      VideoGenerationReferenceType.STYLE,
    );
    expect(resolveReferenceType('character', 'veo-2.0-generate-exp')).toBe(
      VideoGenerationReferenceType.ASSET,
    );
  });

  it('resolveVertexLocationForModel routes Gemini 3.x models to global unless multi-region is set', () => {
    expect(resolveVertexLocationForModel('veo-3.1-fast-generate-001', 'us-central1')).toBe(
      'us-central1',
    );
    expect(resolveVertexLocationForModel('gemini-3.5-flash', 'us-central1')).toBe('global');
    expect(resolveVertexLocationForModel('gemini-3.1-flash-image', 'us-central1')).toBe('global');
    expect(resolveVertexLocationForModel('gemini-3.5-flash', 'eu')).toBe('eu');
    expect(resolveVertexLocationForModel('imagen-4.0-generate-001', 'us-central1')).toBe(
      'us-central1',
    );
  });

  it('buildGeminiKeyframeContents returns plain text without images and multimodal parts with reference images', () => {
    expect(buildGeminiKeyframeContents('A sunny kiln.', 'blurry', [])).toBe(
      'A sunny kiln.\n\nAvoid: blurry.',
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorreel-kf-refs-'));
    try {
      const pngPath = path.join(tmpDir, 'ref.png');
      fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

      const contents = buildGeminiKeyframeContents('A sunny kiln.', 'blurry', [
        { filePath: pngPath, mimeType: 'image/jpeg', type: 'character', name: 'Head Potter' },
      ]);
      expect(Array.isArray(contents)).toBe(true);
      if (Array.isArray(contents)) {
        const parts = contents[0].parts;
        expect(parts).toHaveLength(2);
        expect('text' in parts[0] && parts[0].text).toContain('Head Potter (character)');
        expect('inlineData' in parts[1] && parts[1].inlineData.mimeType).toBe('image/png');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('aiAssistService createAssistClient', () => {
  it('returns null in mock mode', () => {
    expect(createAssistClient(makeSettings({ activeProvider: 'mock', vertexProject: 'my-proj' }))).toBeNull();
  });

  it('returns a Vertex-backed client for veo-vertex without a Gemini API key', () => {
    const client = createAssistClient(
      makeSettings({
        activeProvider: 'veo-vertex',
        vertexProject: 'my-gcp-project',
        vertexLocation: 'us-central1',
        geminiApiKey: '',
      }),
    );
    expect(client).not.toBeNull();
    expect(client!.vertexai).toBe(true);
  });

  it('returns an API-key client for veo-gemini', () => {
    const client = createAssistClient(
      makeSettings({
        activeProvider: 'veo-gemini',
        geminiApiKey: 'AIzaTestKey123456',
        vertexProject: '',
      }),
    );
    expect(client).not.toBeNull();
    expect(client!.vertexai).toBe(false);
  });
});

describe('veoProvider rate-limit retry helpers', () => {
  it('isRateLimitError detects status 429, code 429, RESOURCE_EXHAUSTED, and ignores unrelated errors', () => {
    expect(isRateLimitError({ status: 429 })).toBe(true);
    expect(isRateLimitError({ code: 429 })).toBe(true);
    expect(isRateLimitError({ error: { code: 429 } })).toBe(true);
    expect(isRateLimitError({ error: { status: 'RESOURCE_EXHAUSTED' } })).toBe(true);
    expect(isRateLimitError(new Error('HTTP 429: Resource exhausted. Please try again later.'))).toBe(true);
    expect(isRateLimitError(new Error('Too Many Requests'))).toBe(true);
    expect(isRateLimitError(new Error('rate limit exceeded'))).toBe(true);
    expect(isRateLimitError(new Error('400 Bad Request: invalid argument'))).toBe(false);
    expect(isRateLimitError({ status: 500, message: 'Internal error' })).toBe(false);
  });

  it('extractRetryAfterMs parses numeric seconds, HTTP dates, and clamps to [1s, 120s]', () => {
    expect(extractRetryAfterMs({ headers: new Headers({ 'retry-after': '12' }) })).toBe(12_000);
    expect(extractRetryAfterMs({ response: { headers: { 'Retry-After': '0.2' } } })).toBe(1_000);
    expect(extractRetryAfterMs({ headers: { 'retry-after': '999' } })).toBe(120_000);

    const futureDate = new Date(Date.now() + 15_000).toUTCString();
    const parsedMs = extractRetryAfterMs({ headers: { 'retry-after': futureDate } });
    expect(parsedMs).not.toBeNull();
    expect(parsedMs!).toBeGreaterThanOrEqual(10_000);
    expect(parsedMs!).toBeLessThanOrEqual(20_000);

    expect(extractRetryAfterMs(new Error('no headers'))).toBeNull();
  });

  it('computeBackoffDelayMs scales exponentially with jitter and honors larger Retry-After', () => {
    expect(computeBackoffDelayMs(1, null, 0)).toBe(5_000);
    expect(computeBackoffDelayMs(2, null, 0)).toBe(10_000);
    expect(computeBackoffDelayMs(3, null, 0)).toBe(20_000);
    expect(computeBackoffDelayMs(4, null, 0)).toBe(40_000);
    expect(computeBackoffDelayMs(5, null, 0)).toBe(45_000);
    expect(computeBackoffDelayMs(1, null, 1)).toBe(6_250);
    expect(computeBackoffDelayMs(1, 18_000, 0)).toBe(18_000);
    expect(computeBackoffDelayMs(2, 2_000, 0)).toBe(10_000);
    expect(computeBackoffDelayMs(1, 500_000, 0)).toBe(120_000);
  });

  it('withRateLimitRetry succeeds after two 429s, skips retry for non-429, honors AbortSignal, and throws on exhaustion', async () => {
    const waits: Array<{ delayMs: number; attempt: number; maxRetries: number }> = [];
    const ticks: number[] = [];
    let calls = 0;

    const okResult = await withRateLimitRetry({
      maxRetries: 4,
      randFn: () => 0,
      sleepFn: async () => {},
      onRetryWait: (delayMs, attempt, maxRetries) => {
        waits.push({ delayMs, attempt, maxRetries });
      },
      onCountdownTick: (remSec) => ticks.push(remSec),
      fn: async () => {
        calls += 1;
        if (calls <= 2) {
          throw new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}');
        }
        return 'ok';
      },
    });
    expect(okResult).toBe('ok');
    expect(calls).toBe(3);
    expect(waits).toEqual([
      { delayMs: 5_000, attempt: 1, maxRetries: 4 },
      { delayMs: 10_000, attempt: 2, maxRetries: 4 },
    ]);
    expect(ticks).toEqual([5, 10]);

    // Does not retry non-429 errors
    let non429Calls = 0;
    await expect(
      withRateLimitRetry({
        sleepFn: async () => {},
        fn: async () => {
          non429Calls += 1;
          throw new Error('Invalid prompt');
        },
      }),
    ).rejects.toThrow('Invalid prompt');
    expect(non429Calls).toBe(1);

    // Respects AbortSignal
    const controller = new AbortController();
    let abortedCalls = 0;
    await expect(
      withRateLimitRetry({
        signal: controller.signal,
        sleepFn: async () => {
          controller.abort();
        },
        fn: async () => {
          abortedCalls += 1;
          throw new Error('429 RESOURCE_EXHAUSTED');
        },
      }),
    ).rejects.toThrow('Cancelled by user');
    expect(abortedCalls).toBe(1);

    // Exhausts retries with actionable error message
    let exhaustCalls = 0;
    await expect(
      withRateLimitRetry({
        maxRetries: 2,
        sleepFn: async () => {},
        fn: async () => {
          exhaustCalls += 1;
          throw new Error('429 RESOURCE_EXHAUSTED');
        },
      }),
    ).rejects.toThrow(/429 RESOURCE_EXHAUSTED.*3 attempts/i);
    expect(exhaustCalls).toBe(3);
  });
});
