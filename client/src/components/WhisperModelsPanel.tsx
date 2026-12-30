import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Loader2,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  WhisperCatalogResponse,
  WhisperModelId,
  WhisperModelInfo,
} from '@sonorreel/shared';
import { api, formatBytes } from '../api/client';

interface WhisperModelsPanelProps {
  selectedModelId?: WhisperModelId;
  onSelectModel?: (id: WhisperModelId) => void;
  onCatalogChange?: (catalog: WhisperCatalogResponse) => void;
  compact?: boolean;
}

export const WhisperModelsPanel: React.FC<WhisperModelsPanelProps> = ({
  selectedModelId,
  onSelectModel,
  onCatalogChange,
  compact = false,
}) => {
  const [catalog, setCatalog] = useState<WhisperCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    try {
      const data = await api.getWhisperModels();
      setCatalog(data);
      onCatalogChange?.(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onCatalogChange]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const anyDownloading = Boolean(catalog?.models.some((m) => m.status === 'downloading'));

  useEffect(() => {
    if (!anyDownloading) return;
    const timer = setInterval(() => {
      void loadCatalog();
    }, 800);
    return () => clearInterval(timer);
  }, [anyDownloading, loadCatalog]);

  const handleDownload = async (id: WhisperModelId) => {
    setError(null);
    try {
      await api.downloadWhisperModel(id);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancel = async (id: WhisperModelId) => {
    try {
      await api.cancelWhisperModelDownload(id);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: WhisperModelId) => {
    try {
      await api.deleteWhisperModel(id);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (loading && !catalog) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 text-xs text-slate-400">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Checking local Whisper models…
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5">
          {catalog?.whisperCliAvailable ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              whisper-cli ready
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/12 px-2 py-0.5 text-rose-300">
              <AlertCircle className="h-3 w-3" />
              whisper-cli missing (brew install whisper-cpp)
            </span>
          )}
        </div>
        {catalog?.modelsDir && (
          <span className="truncate font-mono text-[10px] text-slate-500 max-w-[260px]" title={catalog.modelsDir}>
            {catalog.modelsDir}
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/60 px-2.5 py-1.5 text-[11px] text-rose-200">
          {error}
        </div>
      )}

      <div className={`flex flex-col gap-1.5 ${compact ? 'max-h-56 overflow-y-auto pr-1' : ''}`}>
        {catalog?.models.map((model: WhisperModelInfo) => {
          const isSelected = selectedModelId === model.id;
          const pct = Math.round((model.progress ?? 0) * 100);
          return (
            <div
              key={model.id}
              onClick={() => onSelectModel?.(model.id)}
              className={`rounded-xl border px-3 py-2 text-xs transition ${
                onSelectModel ? 'cursor-pointer' : ''
              } ${
                isSelected
                  ? 'border-indigo-500 bg-indigo-500/12'
                  : 'border-[#2a3040] bg-[#0b0d12] hover:border-slate-500'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {onSelectModel && (
                    <input
                      type="radio"
                      name="whisper-model"
                      checked={isSelected}
                      onChange={() => onSelectModel(model.id)}
                      className="accent-indigo-500"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-slate-100">{model.label}</span>
                      <span className="rounded bg-[#1c202c] px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        {model.sizeLabel}
                      </span>
                      {model.recommended && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                          Recommended
                        </span>
                      )}
                      {model.status === 'installed' && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          Installed
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">{model.description}</div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  {model.status === 'downloading' ? (
                    <button
                      type="button"
                      onClick={() => void handleCancel(model.id)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/12 px-2 text-[11px] text-rose-200 hover:bg-rose-500/20"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Cancel
                    </button>
                  ) : model.status === 'installed' ? (
                    <button
                      type="button"
                      onClick={() => void handleDelete(model.id)}
                      title={`Delete ${model.filename}`}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#2a3040] bg-[#141720] text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleDownload(model.id)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-medium text-white transition hover:bg-indigo-500"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </button>
                  )}
                </div>
              </div>

              {model.status === 'downloading' && (
                <div className="mt-2">
                  <div className="mb-1 flex justify-between text-[10px] font-mono-time text-indigo-300">
                    <span>Downloading {model.filename}…</span>
                    <span>
                      {pct}% · {formatBytes(model.bytesDownloaded ?? 0)} /{' '}
                      {formatBytes(model.totalBytes ?? model.estimatedBytes)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1c202c]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-amber-400 transition-all duration-200"
                      style={{ width: `${Math.max(3, pct)}%` }}
                    />
                  </div>
                </div>
              )}

              {model.status === 'failed' && model.error && (
                <div className="mt-1.5 text-[10px] text-rose-300">Error: {model.error}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
