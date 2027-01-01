import { useEffect, useState } from 'react';
import type {
  AssembleOptions,
  AssetRef,
  AssetType,
  AudioPeaks,
  FxRatesPayload,
  Job,
  Project,
  ProjectSummary,
  ProviderId,
  PublicSettings,
  RateLimitState,
  Scene,
  StyleBible,
  TranscriptionEngine,
  TranscriptionRequest,
  WhisperCatalogResponse,
  WhisperModelId,
  WhisperModelInfo,
} from '@sonorreel/shared';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore parse error
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function mediaUrl(projectId: string, category: 'audio' | 'assets' | 'keyframes' | 'clips' | 'renders', filename: string, download = false): string {
  const base = `/media/${encodeURIComponent(projectId)}/${category}/${encodeURIComponent(filename)}`;
  return download ? `${base}?download=1` : base;
}

export function assetMediaUrl(
  projectId: string,
  asset: Pick<AssetRef, 'filename' | 'scope'>,
): string | null {
  if (!asset.filename) return null;
  if (asset.scope === 'shared') {
    return `/media/library/${encodeURIComponent(asset.filename)}`;
  }
  return mediaUrl(projectId, 'assets', asset.filename);
}

export function formatTime(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const api = {
  health: () => requestJson<{ ok: boolean; ffmpegVersion: string; dataDir: string }>('/api/health'),
  getRateLimit: () => requestJson<RateLimitState>('/api/ratelimit'),
  getSettings: () => requestJson<PublicSettings>('/api/settings'),
  updateSettings: (patch: {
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
  }) =>
    requestJson<PublicSettings>('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),

  getFxRates: (refresh = false, currency?: string) => {
    const params = new URLSearchParams();
    if (refresh) params.set('refresh', '1');
    if (currency) params.set('currency', currency);
    const qs = params.toString();
    return requestJson<FxRatesPayload>(`/api/fx/rates${qs ? `?${qs}` : ''}`);
  },
  getWhisperModels: () => requestJson<WhisperCatalogResponse>('/api/whisper/models'),
  downloadWhisperModel: (id: WhisperModelId) =>
    requestJson<WhisperModelInfo>(`/api/whisper/models/${encodeURIComponent(id)}/download`, {
      method: 'POST',
    }),
  cancelWhisperModelDownload: (id: WhisperModelId) =>
    requestJson<{ ok: boolean }>(`/api/whisper/models/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    }),
  deleteWhisperModel: (id: WhisperModelId) =>
    requestJson<{ ok: boolean }>(`/api/whisper/models/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  transcribeProject: (projectId: string, req: TranscriptionRequest) =>
    requestJson<Job>(`/api/projects/${encodeURIComponent(projectId)}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    }),

  listProjects: () => requestJson<ProjectSummary[]>('/api/projects'),
  getProject: (id: string) => requestJson<Project>(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (name: string) =>
    requestJson<Project>('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  updateProject: (id: string, patch: { name?: string; styleBible?: Partial<StyleBible> }) =>
    requestJson<Project>(`/api/projects/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  deleteProject: (id: string) =>
    requestJson<void>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  uploadAudio: (projectId: string, file: File) => {
    const fd = new FormData();
    fd.append('audio', file);
    return requestJson<Project>(`/api/projects/${encodeURIComponent(projectId)}/audio`, {
      method: 'POST',
      body: fd,
    });
  },
  getPeaks: (projectId: string) =>
    requestJson<AudioPeaks>(`/api/projects/${encodeURIComponent(projectId)}/audio/peaks`),

  uploadAsset: (
    projectId: string,
    opts: { file?: File | null; name: string; type: AssetType; description: string },
  ) => {
    const url = `/api/projects/${encodeURIComponent(projectId)}/assets`;
    if (opts.file) {
      const fd = new FormData();
      fd.append('image', opts.file);
      fd.append('name', opts.name);
      fd.append('type', opts.type);
      fd.append('description', opts.description);
      return requestJson<Project>(url, { method: 'POST', body: fd });
    }
    return requestJson<Project>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: opts.name,
        type: opts.type,
        description: opts.description,
      }),
    });
  },
  updateAsset: (
    projectId: string,
    assetId: string,
    patch: {
      name?: string;
      type?: AssetType;
      description?: string;
      file?: File | null;
      clearImage?: boolean;
    },
  ) => {
    const url = `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`;
    if (patch.file) {
      const fd = new FormData();
      fd.append('image', patch.file);
      if (patch.name !== undefined) fd.append('name', patch.name);
      if (patch.type !== undefined) fd.append('type', patch.type);
      if (patch.description !== undefined) fd.append('description', patch.description);
      return requestJson<Project>(url, { method: 'PATCH', body: fd });
    }
    return requestJson<Project>(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.clearImage ? { clearImage: true } : {}),
      }),
    });
  },
  generateAssetImage: (projectId: string, assetId: string) =>
    requestJson<{ project: Project; asset: AssetRef; costUsd: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/generate-image`,
      { method: 'POST' },
    ),
  shareAsset: (projectId: string, assetId: string) =>
    requestJson<{ project: Project; sharedAsset: AssetRef }>(
      `/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/share`,
      { method: 'POST' },
    ),
  copySharedAssetToProject: (projectId: string, sharedAssetId: string) =>
    requestJson<{ project: Project; asset: AssetRef }>(
      `/api/projects/${encodeURIComponent(projectId)}/assets/from-library/${encodeURIComponent(sharedAssetId)}`,
      { method: 'POST' },
    ),
  deleteAsset: (projectId: string, assetId: string) =>
    requestJson<Project>(`/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`, {
      method: 'DELETE',
    }),

  listSharedAssets: () => requestJson<AssetRef[]>('/api/library/assets'),
  createSharedAsset: (opts: { file?: File | null; name: string; type: AssetType; description: string }) => {
    if (opts.file) {
      const fd = new FormData();
      fd.append('image', opts.file);
      fd.append('name', opts.name);
      fd.append('type', opts.type);
      fd.append('description', opts.description);
      return requestJson<AssetRef>('/api/library/assets', { method: 'POST', body: fd });
    }
    return requestJson<AssetRef>('/api/library/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: opts.name,
        type: opts.type,
        description: opts.description,
      }),
    });
  },
  updateSharedAsset: (
    assetId: string,
    patch: {
      name?: string;
      type?: AssetType;
      description?: string;
      file?: File | null;
      clearImage?: boolean;
    },
  ) => {
    const url = `/api/library/assets/${encodeURIComponent(assetId)}`;
    if (patch.file) {
      const fd = new FormData();
      fd.append('image', patch.file);
      if (patch.name !== undefined) fd.append('name', patch.name);
      if (patch.type !== undefined) fd.append('type', patch.type);
      if (patch.description !== undefined) fd.append('description', patch.description);
      return requestJson<AssetRef>(url, { method: 'PATCH', body: fd });
    }
    return requestJson<AssetRef>(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.clearImage ? { clearImage: true } : {}),
      }),
    });
  },
  generateSharedAssetImage: (assetId: string, projectId?: string) =>
    requestJson<{ asset: AssetRef; costUsd: number }>(
      `/api/library/assets/${encodeURIComponent(assetId)}/generate-image`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(projectId ? { projectId } : {}),
      },
    ),
  deleteSharedAsset: (assetId: string) =>
    requestJson<{ ok: boolean }>(`/api/library/assets/${encodeURIComponent(assetId)}`, {
      method: 'DELETE',
    }),

  saveScenes: (projectId: string, scenes: Scene[]) =>
    requestJson<Project>(`/api/projects/${encodeURIComponent(projectId)}/scenes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenes }),
    }),
  splitSceneByShots: (projectId: string, sceneId: string) =>
    requestJson<Project>(
      `/api/projects/${encodeURIComponent(projectId)}/scenes/${encodeURIComponent(sceneId)}/split-shots`,
      { method: 'POST' },
    ),
  mergeSceneWithNext: (projectId: string, sceneId: string, nextSceneId?: string) =>
    requestJson<Project>(
      `/api/projects/${encodeURIComponent(projectId)}/scenes/${encodeURIComponent(sceneId)}/merge-next`,
      {
        method: 'POST',
        ...(nextSceneId
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ nextSceneId }),
            }
          : {}),
      },
    ),
  importLyrics: (projectId: string, mode: 'lrc' | 'plain', text: string) =>
    requestJson<Project>(`/api/projects/${encodeURIComponent(projectId)}/scenes/import-lyrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, text }),
    }),
  enhanceScene: (projectId: string, sceneId: string) =>
    requestJson<{ description: string; mood: string; usedGemini: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/scenes/${encodeURIComponent(sceneId)}/enhance`,
      { method: 'POST' },
    ),

  updateShot: (
    projectId: string,
    shotId: string,
    patch: {
      promptOverride?: string;
      continuityMode?: 'independent' | 'last-frame';
      activeKeyframeTakeId?: string;
      activeClipTakeId?: string;
      lipSyncMode?: 'none' | 'vocal-pass';
      replaceClip?: boolean;
    },
  ) =>
    requestJson<Project>(`/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  deleteTake: (projectId: string, shotId: string, takeId: string) =>
    requestJson<Project>(
      `/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}/takes/${encodeURIComponent(takeId)}`,
      { method: 'DELETE' },
    ),
  generateKeyframe: (projectId: string, shotId: string) =>
    requestJson<Job>(
      `/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}/generate-keyframe`,
      { method: 'POST' },
    ),
  generateClip: (projectId: string, shotId: string) =>
    requestJson<Job>(
      `/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}/generate-clip`,
      { method: 'POST' },
    ),
  generateAll: (projectId: string, kind: 'keyframes' | 'clips', onlyMissing = true) =>
    requestJson<{ jobs: Job[]; count: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/generate-all`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, onlyMissing }),
      },
    ),
  assemble: (projectId: string, options: AssembleOptions) =>
    requestJson<Job>(`/api/projects/${encodeURIComponent(projectId)}/assemble`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    }),
  listJobs: (projectId: string) =>
    requestJson<Job[]>(`/api/projects/${encodeURIComponent(projectId)}/jobs`),
  cancelJob: (jobId: string) =>
    requestJson<{ ok: boolean }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
};

export function useProjectEvents(
  projectId: string | null,
  onJob: (job: Job) => void,
  onProjectChanged: () => void,
  onRateLimit?: (state: RateLimitState) => void,
): boolean {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!projectId) {
      setConnected(false);
      return;
    }

    const es = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events`);

    es.addEventListener('connected', () => setConnected(true));
    es.addEventListener('job', (evt) => {
      try {
        const job = JSON.parse((evt as MessageEvent).data) as Job;
        onJob(job);
      } catch {
        // ignore malformed event
      }
    });
    es.addEventListener('ratelimit', (evt) => {
      try {
        const state = JSON.parse((evt as MessageEvent).data) as RateLimitState;
        onRateLimit?.(state);
      } catch {
        // ignore malformed event
      }
    });
    es.addEventListener('project', () => {
      onProjectChanged();
    });
    es.onerror = () => {
      setConnected(false);
    };

    return () => {
      es.close();
      setConnected(false);
    };
  }, [projectId, onJob, onProjectChanged, onRateLimit]);

  return connected;
}

export function useSessionStream(): void {
  useEffect(() => {
    const es = new EventSource('/api/session/stream');
    const closeStream = () => {
      es.close();
    };
    window.addEventListener('beforeunload', closeStream);
    return () => {
      window.removeEventListener('beforeunload', closeStream);
      es.close();
    };
  }, []);
}
