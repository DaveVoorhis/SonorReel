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
  detectImageMimeType,
  resolveReferenceType,
  resolveVertexLocationForModel,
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
