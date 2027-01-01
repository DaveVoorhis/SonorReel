import dotenv from 'dotenv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ProviderId,
  ProviderSettings,
  PublicSettings,
  TranscriptionEngine,
  WhisperModelId,
} from '@sonorreel/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

dotenv.config({ path: path.join(REPO_ROOT, '.env') });
dotenv.config();

export function expandHomeDir(
  rawPath: string,
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') {
    return homeDir;
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const p = platform === 'win32' ? path.win32 : path.posix;
    return p.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export function getDefaultDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir = os.homedir(),
): string {
  if (platform === 'darwin') {
    return path.posix.join(homeDir, 'Library', 'Application Support', 'SonorReel');
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(homeDir, 'AppData', 'Local');
    return path.win32.join(localAppData, 'SonorReel');
  }
  const xdgDataHome = env.XDG_DATA_HOME?.trim();
  if (xdgDataHome) {
    return path.posix.join(expandHomeDir(xdgDataHome, homeDir, platform), 'sonorreel');
  }
  return path.posix.join(homeDir, '.local', 'share', 'sonorreel');
}

export function getDataDir(): string {
  const raw = process.env.SONORREEL_DATA_DIR?.trim();
  return raw ? path.resolve(expandHomeDir(raw)) : getDefaultDataDir();
}

export function getSettingsPath(): string {
  return path.join(getDataDir(), 'settings.json');
}

export function getModelsDir(): string {
  return path.join(getDataDir(), 'models');
}

export function getFxCachePath(): string {
  return path.join(getDataDir(), 'fx-cache.json');
}

const VALID_PROVIDERS: ProviderId[] = ['mock', 'veo-gemini', 'veo-vertex'];

function defaultSettings(): ProviderSettings {
  const envProvider = process.env.DEFAULT_PROVIDER as ProviderId | undefined;
  return {
    activeProvider: envProvider && VALID_PROVIDERS.includes(envProvider) ? envProvider : 'mock',
    geminiApiKey: process.env.GEMINI_API_KEY ?? '',
    vertexProject: process.env.GOOGLE_CLOUD_PROJECT ?? '',
    vertexLocation: process.env.GOOGLE_CLOUD_LOCATION ?? 'us-central1',
    preferVideoOnlyOnVertex: true,
    veoLiteModel: process.env.VEO_LITE_MODEL ?? 'veo-3.1-lite-generate-001',
    veoFastModel: process.env.VEO_FAST_MODEL ?? 'veo-3.1-fast-generate-001',
    veoStandardModel: process.env.VEO_STANDARD_MODEL ?? 'veo-3.1-generate-001',
    imageModel: process.env.IMAGEN_MODEL ?? 'gemini-3.1-flash-image',
    geminiTextModel: process.env.GEMINI_TEXT_MODEL ?? 'gemini-3.5-flash',
    defaultTranscriptionEngine: 'local-whisper',
    defaultWhisperModel: 'large-v3-turbo-q5_0',
    displayCurrency: 'USD',
    customFxRate: null,
  };
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function getSettings(): ProviderSettings {
  const defaults = defaultSettings();
  const settingsPath = getSettingsPath();
  if (!fs.existsSync(settingsPath)) {
    return defaults;
  }
  try {
    const raw = fs.readFileSync(settingsPath, 'utf8');
    const saved = JSON.parse(raw) as Partial<ProviderSettings>;
    return {
      ...defaults,
      ...saved,
      geminiApiKey: saved.geminiApiKey !== undefined ? saved.geminiApiKey : defaults.geminiApiKey,
      vertexProject: saved.vertexProject !== undefined ? saved.vertexProject : defaults.vertexProject,
      vertexLocation: saved.vertexLocation || defaults.vertexLocation,
    };
  } catch {
    return defaults;
  }
}

export function getPublicSettings(): PublicSettings {
  const s = getSettings();
  const key = s.geminiApiKey ?? '';
  return {
    activeProvider: s.activeProvider,
    hasGeminiApiKey: key.length > 0,
    geminiKeyLast4: key.length >= 4 ? key.slice(-4) : key.length > 0 ? '••••' : '',
    vertexProject: s.vertexProject,
    vertexLocation: s.vertexLocation,
    preferVideoOnlyOnVertex: s.preferVideoOnlyOnVertex,
    veoLiteModel: s.veoLiteModel,
    veoFastModel: s.veoFastModel,
    veoStandardModel: s.veoStandardModel,
    imageModel: s.imageModel,
    geminiTextModel: s.geminiTextModel,
    defaultTranscriptionEngine: s.defaultTranscriptionEngine,
    defaultWhisperModel: s.defaultWhisperModel,
    displayCurrency: s.displayCurrency || 'USD',
    customFxRate: s.customFxRate ?? null,
    dataDir: getDataDir(),
  };
}

export interface UpdateSettingsPatch {
  activeProvider?: ProviderId;
  geminiApiKey?: string;
  clearGeminiApiKey?: boolean;
  vertexProject?: string;
  vertexLocation?: string;
  preferVideoOnlyOnVertex?: boolean;
  veoLiteModel?: string;
  veoFastModel?: string;
  veoStandardModel?: string;
  imageModel?: string;
  geminiTextModel?: string;
  defaultTranscriptionEngine?: TranscriptionEngine;
  defaultWhisperModel?: WhisperModelId;
  displayCurrency?: string;
  customFxRate?: number | null;
}

export function updateSettings(patch: UpdateSettingsPatch): PublicSettings {
  const current = getSettings();
  const normalizedCurrency =
    typeof patch.displayCurrency === 'string' && /^[A-Za-z]{3}$/.test(patch.displayCurrency.trim())
      ? patch.displayCurrency.trim().toUpperCase()
      : undefined;

  const next: ProviderSettings = {
    ...current,
    ...(patch.activeProvider !== undefined ? { activeProvider: patch.activeProvider } : {}),
    ...(patch.vertexProject !== undefined ? { vertexProject: patch.vertexProject.trim() } : {}),
    ...(patch.vertexLocation !== undefined ? { vertexLocation: patch.vertexLocation.trim() || 'us-central1' } : {}),
    ...(patch.preferVideoOnlyOnVertex !== undefined ? { preferVideoOnlyOnVertex: patch.preferVideoOnlyOnVertex } : {}),
    ...(patch.veoLiteModel !== undefined && patch.veoLiteModel.trim() ? { veoLiteModel: patch.veoLiteModel.trim() } : {}),
    ...(patch.veoFastModel !== undefined && patch.veoFastModel.trim() ? { veoFastModel: patch.veoFastModel.trim() } : {}),
    ...(patch.veoStandardModel !== undefined && patch.veoStandardModel.trim() ? { veoStandardModel: patch.veoStandardModel.trim() } : {}),
    ...(patch.imageModel !== undefined && patch.imageModel.trim() ? { imageModel: patch.imageModel.trim() } : {}),
    ...(patch.geminiTextModel !== undefined && patch.geminiTextModel.trim() ? { geminiTextModel: patch.geminiTextModel.trim() } : {}),
    ...(patch.defaultTranscriptionEngine !== undefined ? { defaultTranscriptionEngine: patch.defaultTranscriptionEngine } : {}),
    ...(patch.defaultWhisperModel !== undefined ? { defaultWhisperModel: patch.defaultWhisperModel } : {}),
    ...(normalizedCurrency !== undefined ? { displayCurrency: normalizedCurrency } : {}),
    ...(patch.customFxRate !== undefined
      ? {
          customFxRate:
            typeof patch.customFxRate === 'number' &&
            Number.isFinite(patch.customFxRate) &&
            patch.customFxRate > 0
              ? patch.customFxRate
              : null,
        }
      : {}),
  };

  if (patch.clearGeminiApiKey) {
    next.geminiApiKey = '';
  } else if (typeof patch.geminiApiKey === 'string' && patch.geminiApiKey.trim().length > 0) {
    next.geminiApiKey = patch.geminiApiKey.trim();
  }

  const settingsPath = getSettingsPath();
  ensureDir(path.dirname(settingsPath));
  const tmpPath = `${settingsPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmpPath, settingsPath);
  return getPublicSettings();
}
