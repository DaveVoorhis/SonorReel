export type ProviderId = 'mock' | 'veo-gemini' | 'veo-vertex';
export type VeoTier = 'lite' | 'fast' | 'standard';
export type Resolution = '720p' | '1080p' | '4k';
export type AspectRatio = '16:9' | '9:16';
export type TransitionType =
  | 'cut'
  | 'crossfade'
  | 'fade-black'
  | 'fade-white'
  | 'fade-from-black'
  | 'fade-from-white'
  | 'wipe-left'
  | 'wipe-right'
  | 'dissolve';
export type TransitionOutType = 'none' | 'fade-to-black' | 'fade-to-white';
export type ContinuityMode = 'independent' | 'last-frame';
export type CameraMove =
  | 'static'
  | 'slow-push-in'
  | 'slow-pull-out'
  | 'pan-left'
  | 'pan-right'
  | 'tracking'
  | 'orbit'
  | 'handheld'
  | 'aerial-crane';
export type AssetType = 'character' | 'location' | 'style';
export type AssetScope = 'project' | 'shared';

export interface AssetRef {
  id: string;
  name: string;
  type: AssetType;
  description: string;
  filename?: string;
  mimeType?: string;
  scope?: AssetScope;
  createdAt: string;
}

export interface StyleBible {
  visualStyle: string;
  colorPalette: string;
  cinematography: string;
  negativePrompt: string;
  aspectRatio: AspectRatio;
  defaultResolution: Resolution;
  defaultTier: VeoTier;
  generateAudio: boolean;
}

export interface Take {
  id: string;
  kind: 'keyframe' | 'clip';
  filename: string;
  provider: ProviderId;
  tier: VeoTier;
  resolution: Resolution;
  durationSec?: number;
  promptUsed: string;
  costUsd: number;
  seed: number;
  createdAt: string;
  providerOperationId?: string;
  metadata?: Record<string, unknown>;
}

export interface Shot {
  id: string;
  index: number;
  targetDurationSec: number;
  requestDurationSec: 4 | 6 | 8;
  promptOverride?: string;
  continuityMode: ContinuityMode;
  keyframeTakes: Take[];
  activeKeyframeTakeId?: string;
  clipTakes: Take[];
  activeClipTakeId?: string;
  stale?: boolean;
  replaceClip?: boolean;
  lipSyncMode?: 'none' | 'vocal-pass';
}

export interface Scene {
  id: string;
  title: string;
  startSec: number;
  endSec: number;
  lyrics: string;
  description: string;
  mood: string;
  cameraMove: CameraMove;
  transitionIn: TransitionType;
  transitionDurationSec: number;
  transitionOut?: TransitionOutType;
  transitionOutDurationSec?: number;
  tierOverride?: VeoTier | null;
  assetIds: string[];
  continuityFromPrevious: boolean;
  shots: Shot[];
}

export interface AudioTrack {
  originalName: string;
  filename: string;
  mimeType: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  peaksFilename: string;
}

export interface AudioPeaks {
  durationSec: number;
  sampleRate: number;
  peaks: number[];
  energyMarkers: number[];
}

export interface RenderRecord {
  id: string;
  filename: string;
  createdAt: string;
  durationSec: number;
  resolution: '720p' | '1080p';
  fps: 24 | 30;
  burnLyrics: boolean;
  includeTransitions: boolean;
  fileSizeBytes: number;
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  audio: AudioTrack | null;
  styleBible: StyleBible;
  assets: AssetRef[];
  scenes: Scene[];
  renders: RenderRecord[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  durationSec: number;
  sceneCount: number;
  shotCount: number;
  readyClipCount: number;
  renderCount: number;
  hasAudio: boolean;
}

export type JobType = 'keyframe' | 'clip' | 'batch-keyframes' | 'batch-clips' | 'assemble' | 'transcribe';
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export type TranscriptionEngine = 'local-whisper' | 'gemini-audio';
export type ScenePacing = 'dynamic' | 'fast' | 'standard' | 'cinematic';
export type WhisperModelId =
  | 'tiny'
  | 'base'
  | 'small'
  | 'medium'
  | 'large-v3-turbo-q5_0'
  | 'large-v3-turbo';
export type WhisperModelDownloadStatus = 'not_installed' | 'downloading' | 'installed' | 'failed';

export interface WhisperModelInfo {
  id: WhisperModelId;
  filename: string;
  label: string;
  description: string;
  sizeLabel: string;
  estimatedBytes: number;
  recommended?: boolean;
  status: WhisperModelDownloadStatus;
  fileSizeBytes?: number;
  bytesDownloaded?: number;
  totalBytes?: number;
  progress?: number;
  error?: string;
}

export interface WhisperCatalogResponse {
  whisperCliAvailable: boolean;
  whisperCliPath: string | null;
  modelsDir: string;
  models: WhisperModelInfo[];
}

export interface TranscribedLine {
  startSec: number;
  endSec?: number;
  text: string;
}

export interface TranscriptionRequest {
  engine: TranscriptionEngine;
  whisperModelId?: WhisperModelId;
  language?: string;
  pacing?: ScenePacing;
  generateVisualPrompts?: boolean;
  enhancePromptsWithGemini?: boolean;
}

export interface TranscriptionResult {
  engine: TranscriptionEngine;
  modelUsed: string;
  lines: TranscribedLine[];
  lrcText: string;
  scenes: Scene[];
  warnings: string[];
}

export interface Job {
  id: string;
  projectId: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  message: string;
  sceneId?: string;
  shotId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  result?: Record<string, unknown>;
}

export interface ProviderSettings {
  activeProvider: ProviderId;
  geminiApiKey: string;
  vertexProject: string;
  vertexLocation: string;
  preferVideoOnlyOnVertex: boolean;
  veoLiteModel: string;
  veoFastModel: string;
  veoStandardModel: string;
  imageModel: string;
  geminiTextModel: string;
  defaultTranscriptionEngine: TranscriptionEngine;
  defaultWhisperModel: WhisperModelId;
  displayCurrency: string;
  customFxRate: number | null;
}

export interface PublicSettings {
  activeProvider: ProviderId;
  hasGeminiApiKey: boolean;
  geminiKeyLast4: string;
  vertexProject: string;
  vertexLocation: string;
  preferVideoOnlyOnVertex: boolean;
  veoLiteModel: string;
  veoFastModel: string;
  veoStandardModel: string;
  imageModel: string;
  geminiTextModel: string;
  defaultTranscriptionEngine: TranscriptionEngine;
  defaultWhisperModel: WhisperModelId;
  displayCurrency: string;
  customFxRate: number | null;
  dataDir: string;
}

export interface FxRatesPayload {
  base: 'USD';
  date: string;
  source: 'frankfurter' | 'open-er-api' | 'fallback';
  fetchedAt: string;
  rates: Record<string, number>;
  stale?: boolean;
}

export interface CurrencyDisplayConfig {
  currency: string;
  rate: number;
  isCustom: boolean;
  available: boolean;
}

export interface AssembleOptions {
  resolution: '720p' | '1080p';
  fps: 24 | 30;
  burnLyrics: boolean;
  includeTransitions: boolean;
  allowPlaceholders?: boolean;
}

export interface RateLimitState {
  cooldownUntilMs: number;
  reason: string;
}
