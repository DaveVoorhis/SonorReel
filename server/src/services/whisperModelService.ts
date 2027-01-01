import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  WhisperCatalogResponse,
  WhisperModelId,
  WhisperModelInfo,
} from '@sonorreel/shared';
import { getModelsDir } from '../config.js';

interface CatalogEntry {
  id: WhisperModelId;
  filename: string;
  label: string;
  description: string;
  sizeLabel: string;
  estimatedBytes: number;
  recommended?: boolean;
}

export const WHISPER_MODEL_CATALOG: CatalogEntry[] = [
  {
    id: 'tiny',
    filename: 'ggml-tiny.bin',
    label: 'Tiny',
    description: 'Ultra-fast rough test transcription; minimal vocal accuracy.',
    sizeLabel: '75 MB',
    estimatedBytes: 77_691_713,
  },
  {
    id: 'base',
    filename: 'ggml-base.bin',
    label: 'Base',
    description: 'Fast lightweight multilingual model for quick drafts.',
    sizeLabel: '148 MB',
    estimatedBytes: 147_951_465,
  },
  {
    id: 'small',
    filename: 'ggml-small.bin',
    label: 'Small',
    description: 'Balanced speed and accuracy for clear vocals.',
    sizeLabel: '488 MB',
    estimatedBytes: 487_601_967,
  },
  {
    id: 'large-v3-turbo-q5_0',
    filename: 'ggml-large-v3-turbo-q5_0.bin',
    label: 'Large v3 Turbo (q5_0)',
    description: 'Best speed-to-accuracy balance for singing on Apple Silicon.',
    sizeLabel: '574 MB',
    estimatedBytes: 574_041_195,
    recommended: true,
  },
  {
    id: 'medium',
    filename: 'ggml-medium.bin',
    label: 'Medium',
    description: 'High multilingual accuracy; slower than Turbo q5_0.',
    sizeLabel: '1.5 GB',
    estimatedBytes: 1_533_774_781,
  },
  {
    id: 'large-v3-turbo',
    filename: 'ggml-large-v3-turbo.bin',
    label: 'Large v3 Turbo (Full)',
    description: 'Unquantized Large v3 Turbo for maximum local vocal fidelity.',
    sizeLabel: '1.6 GB',
    estimatedBytes: 1_624_555_275,
  },
];

const DEFAULT_BASE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';

function getBaseUrl(): string {
  const override = process.env.SONORREEL_WHISPER_BASE_URL?.trim();
  return (override || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function getCatalogEntry(modelId: WhisperModelId): CatalogEntry {
  const entry = WHISPER_MODEL_CATALOG.find((m) => m.id === modelId);
  if (!entry) {
    throw new Error(`Unknown Whisper model ID: ${modelId}`);
  }
  return entry;
}

export function resolveWhisperCliPath(): string | null {
  if (process.platform !== 'win32') {
    const candidates = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  }
  const lookupCmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const res = spawnSync(lookupCmd, ['whisper-cli'], { encoding: 'utf8' });
    if (res.status === 0 && res.stdout) {
      for (const line of res.stdout.split(/\r?\n/)) {
        const found = line.trim();
        if (found && fs.existsSync(found)) {
          return found;
        }
      }
    }
  } catch {
    // ignore lookup failure
  }
  return null;
}

interface DownloadState {
  controller: AbortController;
  bytesDownloaded: number;
  totalBytes: number;
  progress: number;
  status: 'downloading' | 'failed';
  error?: string;
}

const activeDownloads = new Map<WhisperModelId, DownloadState>();
const failedDownloads = new Map<WhisperModelId, string>();

function buildModelInfo(entry: CatalogEntry): WhisperModelInfo {
  const modelsDir = getModelsDir();
  const finalPath = path.join(modelsDir, entry.filename);
  const dl = activeDownloads.get(entry.id);

  if (dl && dl.status === 'downloading') {
    return {
      ...entry,
      status: 'downloading',
      bytesDownloaded: dl.bytesDownloaded,
      totalBytes: dl.totalBytes,
      progress: dl.progress,
    };
  }

  if (fs.existsSync(finalPath)) {
    const stat = fs.statSync(finalPath);
    if (stat.size > 0) {
      return {
        ...entry,
        status: 'installed',
        fileSizeBytes: stat.size,
        progress: 1,
      };
    }
  }

  const err = failedDownloads.get(entry.id);
  if (err) {
    return {
      ...entry,
      status: 'failed',
      error: err,
    };
  }

  return {
    ...entry,
    status: 'not_installed',
  };
}

export function getWhisperCatalog(): WhisperCatalogResponse {
  const cliPath = resolveWhisperCliPath();
  return {
    whisperCliAvailable: Boolean(cliPath),
    whisperCliPath: cliPath,
    modelsDir: getModelsDir(),
    models: WHISPER_MODEL_CATALOG.map(buildModelInfo),
  };
}

export function getInstalledModelPath(modelId: WhisperModelId): string | null {
  const entry = getCatalogEntry(modelId);
  const finalPath = path.join(getModelsDir(), entry.filename);
  if (fs.existsSync(finalPath) && fs.statSync(finalPath).size > 0) {
    return finalPath;
  }
  return null;
}

export function isValidWhisperModelId(id: string): id is WhisperModelId {
  return WHISPER_MODEL_CATALOG.some((m) => m.id === id);
}

export function startModelDownload(modelId: WhisperModelId): WhisperModelInfo {
  const entry = getCatalogEntry(modelId);

  const existingInstalled = getInstalledModelPath(modelId);
  if (existingInstalled) {
    return buildModelInfo(entry);
  }

  const existingDl = activeDownloads.get(modelId);
  if (existingDl && existingDl.status === 'downloading') {
    return buildModelInfo(entry);
  }

  const modelsDir = getModelsDir();
  fs.mkdirSync(modelsDir, { recursive: true });
  const finalPath = path.join(modelsDir, entry.filename);
  const partPath = `${finalPath}.part`;

  failedDownloads.delete(modelId);

  const controller = new AbortController();
  const state: DownloadState = {
    controller,
    bytesDownloaded: 0,
    totalBytes: entry.estimatedBytes,
    progress: 0,
    status: 'downloading',
  };
  activeDownloads.set(modelId, state);

  const url = `${getBaseUrl()}/${entry.filename}`;

  void (async () => {
    let writeStream: fs.WriteStream | null = null;
    const cleanup = (errorMessage?: string): void => {
      if (writeStream) {
        try {
          writeStream.destroy();
        } catch {
          // ignore
        }
        writeStream = null;
      }
      if (fs.existsSync(partPath)) {
        try {
          fs.unlinkSync(partPath);
        } catch {
          // ignore
        }
      }
      activeDownloads.delete(modelId);
      if (!controller.signal.aborted && errorMessage) {
        failedDownloads.set(modelId, errorMessage);
      }
    };

    try {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        cleanup(`Download failed with HTTP ${response.status}`);
        return;
      }

      const contentLength = Number.parseInt(response.headers.get('content-length') ?? '0', 10);
      if (Number.isFinite(contentLength) && contentLength > 0) {
        state.totalBytes = contentLength;
      }

      writeStream = fs.createWriteStream(partPath);
      const reader = response.body.getReader();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted) {
          cleanup();
          return;
        }
        const chunk = Buffer.from(value);
        state.bytesDownloaded += chunk.length;
        state.progress =
          state.totalBytes > 0
            ? Math.min(0.99, state.bytesDownloaded / state.totalBytes)
            : 0;

        await new Promise<void>((resolve, reject) => {
          writeStream!.write(chunk, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });
      }

      await new Promise<void>((resolve, reject) => {
        writeStream!.end((err?: Error | null) => {
          if (err) reject(err);
          else resolve();
        });
      });
      writeStream = null;

      if (controller.signal.aborted) {
        cleanup();
        return;
      }

      fs.renameSync(partPath, finalPath);
      activeDownloads.delete(modelId);
      failedDownloads.delete(modelId);
    } catch (err) {
      cleanup(err instanceof Error ? err.message : String(err));
    }
  })();

  return buildModelInfo(entry);
}

export function cancelModelDownload(modelId: WhisperModelId): boolean {
  const dl = activeDownloads.get(modelId);
  if (!dl) return false;
  dl.controller.abort();
  activeDownloads.delete(modelId);
  failedDownloads.delete(modelId);

  const entry = getCatalogEntry(modelId);
  const partPath = path.join(getModelsDir(), `${entry.filename}.part`);
  if (fs.existsSync(partPath)) {
    try {
      fs.unlinkSync(partPath);
    } catch {
      // ignore
    }
  }
  return true;
}

export function deleteWhisperModel(modelId: WhisperModelId): boolean {
  const entry = getCatalogEntry(modelId);
  const wasDownloading = cancelModelDownload(modelId);
  failedDownloads.delete(modelId);

  const modelsDir = getModelsDir();
  const finalPath = path.join(modelsDir, entry.filename);
  const partPath = `${finalPath}.part`;
  let deleted = wasDownloading;

  for (const p of [finalPath, partPath]) {
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      deleted = true;
    }
  }
  return deleted;
}
