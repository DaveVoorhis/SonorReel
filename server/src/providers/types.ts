import type {
  AspectRatio,
  AssetType,
  CameraMove,
  ProviderId,
  Resolution,
  VeoTier,
} from '@sonorreel/shared';

export interface ReferenceImageInput {
  filePath: string;
  mimeType: string;
  type: AssetType;
  name?: string;
}

export interface GenerateKeyframeInput {
  outputPath: string;
  prompt: string;
  negativePrompt: string;
  aspectRatio: AspectRatio;
  resolution: Resolution;
  tier: VeoTier;
  seed: number;
  sceneIndex: number;
  shotIndex: number;
  totalShots: number;
  title: string;
  lyrics: string;
  description: string;
  mood: string;
  cameraMove: CameraMove;
  durationSec: number;
  referenceImages?: ReferenceImageInput[];
  onProgress?: (fraction: number, message: string) => void;
  onRateLimit?: (cooldownUntilMs: number, reason: string) => void;
  signal?: AbortSignal;
}

export interface GenerateKeyframeResult {
  costUsd: number;
  providerOperationId?: string;
}

export interface GenerateClipInput {
  outputPath: string;
  prompt: string;
  negativePrompt: string;
  aspectRatio: AspectRatio;
  resolution: Resolution;
  tier: VeoTier;
  durationSec: 4 | 6 | 8;
  generateAudio: boolean;
  seed: number;
  sceneIndex: number;
  shotIndex: number;
  totalShots: number;
  title: string;
  lyrics: string;
  description: string;
  mood: string;
  cameraMove: CameraMove;
  firstFramePath?: string;
  firstFrameMimeType?: string;
  referenceImages: ReferenceImageInput[];
  onProgress?: (fraction: number, message: string) => void;
  onRateLimit?: (cooldownUntilMs: number, reason: string) => void;
  signal?: AbortSignal;
}

export interface GenerateClipResult {
  costUsd: number;
  actualDurationSec: number;
  providerOperationId?: string;
}

export interface VideoProvider {
  readonly id: ProviderId;
  generateKeyframe(input: GenerateKeyframeInput): Promise<GenerateKeyframeResult>;
  generateClip(input: GenerateClipInput): Promise<GenerateClipResult>;
}
