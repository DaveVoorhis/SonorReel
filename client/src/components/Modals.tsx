import React, { useMemo, useRef, useState } from 'react';
import { FileText, Music, RefreshCw, Settings, Trash2, X } from 'lucide-react';
import {
  POPULAR_CURRENCIES,
  buildScenesFromLrc,
  buildScenesFromPlainLyrics,
  formatMoney,
  parseLrc,
  resolveCurrencyRate,
  type FxRatesPayload,
  type ProviderId,
  type PublicSettings,
  type TranscriptionEngine,
  type WhisperModelId,
} from '@sonorreel/shared';
import { WhisperModelsPanel } from './WhisperModelsPanel';

interface CreateProjectModalProps {
  onClose: () => void;
  onCreate: (name: string, audioFile: File | null) => Promise<void>;
}

export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({
  onClose,
  onCreate,
}) => {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onCreate(name.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : 'New Music Video'), file);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-[#2a3040] bg-[#141720] p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Music className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-semibold text-white">New Music Video Project</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 transition hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-slate-300">Project Name</span>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Midnight Drive"
              className="rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2 text-sm text-white outline-none focus:border-indigo-500"
            />
          </label>

          <div
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const dropped = e.dataTransfer.files?.[0];
              if (dropped) setFile(dropped);
            }}
            className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#3b4358] bg-[#0b0d12] px-4 py-6 text-center transition hover:border-amber-500/70"
          >
            <input
              ref={fileRef}
              type="file"
              accept="audio/*,video/mp4,.mp3,.wav,.flac,.m4a,.mp4,.ogg,.aac,.opus,.mov,.webm"
              className="hidden"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setError(null);
              }}
            />
            <Music className="h-6 w-6 text-indigo-400" />
            <div className="text-xs text-slate-200">
              {file ? file.name : 'Drop MP3, WAV, FLAC, M4A, or MP4 here (optional)'}
            </div>
            <div className="text-[11px] text-slate-500">Click to browse local audio</div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <div className="mt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-lg border border-[#2a3040] px-3 text-xs text-slate-300 transition hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="h-9 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
            >
              {busy ? 'Creating…' : 'Create Project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface DeleteProjectModalProps {
  projectName: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export const DeleteProjectModal: React.FC<DeleteProjectModalProps> = ({
  projectName,
  onClose,
  onConfirm,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-[#2a3040] bg-[#141720] p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trash2 className="h-5 w-5 text-rose-400" />
            <h2 className="text-base font-semibold text-white">Delete Project</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 transition hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-slate-300">
          Are you sure you want to permanently delete{' '}
          <span className="font-semibold text-white">&ldquo;{projectName}&rdquo;</span>? This removes
          its audio file, scenes, generated keyframes/clips, reference assets, and rendered MP4s from
          local storage. This cannot be undone.
        </p>

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-9 rounded-lg border border-[#2a3040] px-3 text-xs text-slate-300 transition hover:text-white disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className="h-9 rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
          >
            {busy ? 'Deleting…' : 'Delete Project'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ImportLyricsModalProps {
  totalDurationSec: number;
  onClose: () => void;
  onImport: (mode: 'lrc' | 'plain', text: string) => Promise<void>;
}

const SAMPLE_LRC = `[00:00.00] Neon droplets fall on glass
[00:06.00] Every shadow knows my name
[00:12.00] We own the midnight sky tonight
[00:18.00] Let the morning wash the rain`;

export const ImportLyricsModal: React.FC<ImportLyricsModalProps> = ({
  totalDurationSec,
  onClose,
  onImport,
}) => {
  const [mode, setMode] = useState<'lrc' | 'plain'>('lrc');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  const previewScenes = useMemo(() => {
    if (!text.trim()) return [];
    let i = 0;
    const makeId = () => `preview-${++i}`;
    return mode === 'lrc'
      ? buildScenesFromLrc(parseLrc(text), totalDurationSec, makeId)
      : buildScenesFromPlainLyrics(text, totalDurationSec, makeId);
  }, [mode, text, totalDurationSec]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex w-full max-w-2xl flex-col gap-4 rounded-2xl border border-[#2a3040] bg-[#141720] p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-indigo-400" />
            <h2 className="text-base font-semibold text-white">Import Lyrics → Auto-Create Scenes</h2>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between">
          <div className="inline-flex rounded-lg border border-[#2a3040] bg-[#0b0d12] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode('lrc')}
              className={`rounded-md px-3 py-1 font-medium transition ${
                mode === 'lrc' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Timestamped .LRC
            </button>
            <button
              type="button"
              onClick={() => setMode('plain')}
              className={`rounded-md px-3 py-1 font-medium transition ${
                mode === 'plain' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Plain Stanzas
            </button>
          </div>

          <button
            type="button"
            onClick={() => setText(mode === 'lrc' ? SAMPLE_LRC : SAMPLE_LRC.replace(/\[\d+:\d+\.\d+]\s*/g, '').replace(/\n/g, '\n\n'))}
            className="text-xs text-amber-300 hover:underline"
          >
            Insert example
          </button>
        </div>

        <textarea
          rows={7}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            mode === 'lrc'
              ? '[00:00.00] First lyric line\n[00:06.50] Second lyric line…'
              : 'Paste verse one lines here\n\nSeparate stanzas with a blank line…'
          }
          className="rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500"
        />

        <div className="rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 text-xs">
          <div className="mb-1.5 font-semibold text-slate-300">
            Preview: {previewScenes.length} scene(s) across {totalDurationSec.toFixed(1)}s
          </div>
          {previewScenes.length === 0 ? (
            <div className="text-slate-500">Paste lyrics above to preview timeline cuts.</div>
          ) : (
            <div className="flex max-h-28 flex-col gap-1 overflow-y-auto text-[11px] font-mono-time">
              {previewScenes.map((s, idx) => (
                <div key={s.id} className="flex gap-2 text-slate-400">
                  <span className="text-amber-300">
                    {s.startSec.toFixed(1)}–{s.endSec.toFixed(1)}s
                  </span>
                  <span className="truncate font-sans text-slate-200">
                    {idx + 1}. {s.lyrics.split('\n')[0] || s.title}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-[#2a3040] px-3 text-xs text-slate-300 hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || previewScenes.length === 0}
            onClick={async () => {
              setBusy(true);
              try {
                await onImport(mode, text);
                onClose();
              } finally {
                setBusy(false);
              }
            }}
            className="h-9 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-45"
          >
            {busy ? 'Importing…' : `Replace with ${previewScenes.length} Scenes`}
          </button>
        </div>
      </div>
    </div>
  );
};

interface SettingsModalProps {
  settings: PublicSettings;
  fxRates: FxRatesPayload | null;
  onRefreshFxRates: (currency?: string) => Promise<void>;
  onClose: () => void;
  onSave: (patch: {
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
    defaultTranscriptionEngine?: TranscriptionEngine;
    defaultWhisperModel?: WhisperModelId;
    displayCurrency?: string;
    customFxRate?: number | null;
  }) => Promise<void>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  fxRates,
  onRefreshFxRates,
  onClose,
  onSave,
}) => {
  const [provider, setProvider] = useState<ProviderId>(settings.activeProvider);
  const [geminiKey, setGeminiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [vertexProject, setVertexProject] = useState(settings.vertexProject);
  const [vertexLocation, setVertexLocation] = useState(settings.vertexLocation);
  const [preferVideoOnly, setPreferVideoOnly] = useState(settings.preferVideoOnlyOnVertex);
  const [veoLiteModel, setVeoLiteModel] = useState(settings.veoLiteModel);
  const [veoFastModel, setVeoFastModel] = useState(settings.veoFastModel);
  const [veoStandardModel, setVeoStandardModel] = useState(settings.veoStandardModel);
  const [imageModel, setImageModel] = useState(settings.imageModel);
  const [defaultTranscriptionEngine, setDefaultTranscriptionEngine] = useState<TranscriptionEngine>(
    settings.defaultTranscriptionEngine,
  );
  const [defaultWhisperModel, setDefaultWhisperModel] = useState<WhisperModelId>(
    settings.defaultWhisperModel,
  );
  const [displayCurrency, setDisplayCurrency] = useState(settings.displayCurrency || 'USD');
  const [customFxRateInput, setCustomFxRateInput] = useState(
    settings.customFxRate ? String(settings.customFxRate) : '',
  );
  const [refreshingFx, setRefreshingFx] = useState(false);
  const [saving, setSaving] = useState(false);

  const parsedCustomRate =
    customFxRateInput.trim() && Number.isFinite(Number(customFxRateInput)) && Number(customFxRateInput) > 0
      ? Number(customFxRateInput)
      : null;

  const previewCurrencyConfig = resolveCurrencyRate(
    displayCurrency,
    fxRates?.rates,
    parsedCustomRate,
  );

  const extraCurrencyCodes = useMemo(() => {
    const popularSet = new Set(POPULAR_CURRENCIES.map((c) => c.code));
    return Object.keys(fxRates?.rates ?? {})
      .filter((code) => !popularSet.has(code))
      .sort();
  }, [fxRates?.rates]);

  const handleRefreshFx = async () => {
    setRefreshingFx(true);
    try {
      await onRefreshFxRates(displayCurrency);
    } finally {
      setRefreshingFx(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        activeProvider: provider,
        ...(geminiKey.trim() ? { geminiApiKey: geminiKey.trim() } : {}),
        ...(clearKey ? { clearGeminiApiKey: true } : {}),
        vertexProject,
        vertexLocation,
        preferVideoOnlyOnVertex: preferVideoOnly,
        veoLiteModel,
        veoFastModel,
        veoStandardModel,
        imageModel,
        defaultTranscriptionEngine,
        defaultWhisperModel,
        displayCurrency,
        customFxRate: displayCurrency === 'USD' ? null : parsedCustomRate,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <form
        onSubmit={handleSave}
        className="flex max-h-[90vh] w-full max-w-xl flex-col gap-4 overflow-y-auto rounded-2xl border border-[#2a3040] bg-[#141720] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-semibold text-white">Generator Provider & API Settings</h2>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {(
            [
              { id: 'mock', title: 'Mock Studio', sub: `Offline · ${formatMoney(0, previewCurrencyConfig)}` },
              { id: 'veo-gemini', title: 'Veo 3.1 Gemini', sub: 'AI Studio API key' },
              { id: 'veo-vertex', title: 'Veo 3.1 Vertex', sub: 'Video-only (50% less)' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setProvider(opt.id)}
              className={`rounded-xl border p-2.5 text-left transition ${
                provider === opt.id
                  ? 'border-indigo-500 bg-indigo-500/15 text-white'
                  : 'border-[#2a3040] bg-[#0b0d12] text-slate-400 hover:text-slate-200'
              }`}
            >
              <div className="text-xs font-semibold">{opt.title}</div>
              <div className="mt-0.5 text-[10px] opacity-80">{opt.sub}</div>
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-200">Gemini API Key</span>
            {settings.hasGeminiApiKey && !clearKey ? (
              <span className="text-[11px] font-mono-time text-emerald-300">
                Saved (••••{settings.geminiKeyLast4})
              </span>
            ) : (
              <span className="text-[11px] text-slate-500">Not set</span>
            )}
          </div>
          <input
            type="password"
            value={geminiKey}
            onChange={(e) => {
              setGeminiKey(e.target.value);
              setClearKey(false);
            }}
            placeholder={
              settings.hasGeminiApiKey ? 'Enter new key to replace…' : 'AIza… (stored locally only)'
            }
            className="rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
          />
          {settings.hasGeminiApiKey && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-rose-300">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(e) => setClearKey(e.target.checked)}
                className="accent-rose-500"
              />
              Remove saved Gemini API key
            </label>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-slate-400">Vertex AI Project ID</span>
            <input
              type="text"
              value={vertexProject}
              onChange={(e) => setVertexProject(e.target.value)}
              placeholder="my-gcp-project"
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-slate-400">Vertex Location</span>
            <input
              type="text"
              value={vertexLocation}
              onChange={(e) => setVertexLocation(e.target.value)}
              placeholder="us-central1"
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white outline-none focus:border-indigo-500"
            />
          </label>
        </div>

        <div className="flex flex-col gap-2.5 rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-200">
              Display Currency &amp; Exchange Rate
            </span>
            <button
              type="button"
              onClick={() => void handleRefreshFx()}
              disabled={refreshingFx}
              className="inline-flex items-center gap-1 rounded-md border border-[#2a3040] bg-[#141720] px-2 py-0.5 text-[11px] text-slate-300 transition hover:border-indigo-500/60 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${refreshingFx ? 'animate-spin' : ''}`} />
              Refresh rates
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-slate-400">Currency (billing stored in USD)</span>
              <select
                value={displayCurrency}
                onChange={(e) => {
                  setDisplayCurrency(e.target.value);
                  setCustomFxRateInput('');
                }}
                className="rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
              >
                <optgroup label="Popular">
                  {POPULAR_CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </optgroup>
                {extraCurrencyCodes.length > 0 && (
                  <optgroup label="All Available">
                    {extraCurrencyCodes.map((code) => (
                      <option key={code} value={code}>
                        {code}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>

            {displayCurrency !== 'USD' && (
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-slate-400">
                  Custom rate override (1 USD = {displayCurrency})
                </span>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={customFxRateInput}
                  onChange={(e) => setCustomFxRateInput(e.target.value)}
                  placeholder={
                    fxRates?.rates[displayCurrency]
                      ? `Live: ${fxRates.rates[displayCurrency].toFixed(4)}`
                      : 'Optional manual rate'
                  }
                  className="rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-xs font-mono-time text-white outline-none focus:border-indigo-500"
                />
              </label>
            )}
          </div>

          {displayCurrency !== 'USD' && (
            <div className="text-[11px] text-slate-400">
              {parsedCustomRate ? (
                <span>
                  Using custom override:{' '}
                  <span className="font-mono-time text-amber-300">
                    1 USD = {parsedCustomRate.toFixed(4)} {displayCurrency}
                  </span>
                </span>
              ) : previewCurrencyConfig.available ? (
                <span>
                  Live rate:{' '}
                  <span className="font-mono-time text-emerald-300">
                    1 USD = {previewCurrencyConfig.rate.toFixed(4)} {displayCurrency}
                  </span>
                  {fxRates && (
                    <span className="text-slate-500">
                      {' '}
                      · {fxRates.source === 'frankfurter' ? 'Frankfurter (ECB)' : fxRates.source} ·{' '}
                      {fxRates.date}
                      {fxRates.stale ? ' · cached offline' : ''}
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-amber-300">
                  No live rate found for {displayCurrency} — showing USD until refreshed or a custom rate is entered.
                </span>
              )}
            </div>
          )}
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={preferVideoOnly}
            onChange={(e) => setPreferVideoOnly(e.target.checked)}
            className="h-3.5 w-3.5 accent-emerald-500"
          />
          Force video-only billing on Vertex AI (saves 50% on Standard 1080p)
        </label>

        <details className="rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 text-xs">
          <summary className="cursor-pointer font-medium text-slate-300">
            Lyrics Transcription &amp; Local Whisper Models (ggml-*.bin)
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-slate-400">Default Transcription Engine</span>
              <select
                value={defaultTranscriptionEngine}
                onChange={(e) => setDefaultTranscriptionEngine(e.target.value as TranscriptionEngine)}
                className="rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-xs text-slate-100 outline-none"
              >
                <option value="local-whisper">Local Whisper (whisper-cli · Offline · $0)</option>
                <option value="gemini-audio">Gemini Audio (3.5 Flash · &lt;$0.01/song)</option>
              </select>
            </label>
            <WhisperModelsPanel
              selectedModelId={defaultWhisperModel}
              onSelectModel={setDefaultWhisperModel}
              compact
            />
          </div>
        </details>

        <details className="rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 text-xs">
          <summary className="cursor-pointer font-medium text-slate-300">
            Advanced Model IDs
          </summary>
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-500">Veo Lite Model</span>
              <input
                type="text"
                value={veoLiteModel}
                onChange={(e) => setVeoLiteModel(e.target.value)}
                className="rounded border border-[#2a3040] bg-[#141720] px-2 py-1 text-[11px] font-mono text-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-500">Veo Fast Model</span>
              <input
                type="text"
                value={veoFastModel}
                onChange={(e) => setVeoFastModel(e.target.value)}
                className="rounded border border-[#2a3040] bg-[#141720] px-2 py-1 text-[11px] font-mono text-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-500">Veo Standard Model</span>
              <input
                type="text"
                value={veoStandardModel}
                onChange={(e) => setVeoStandardModel(e.target.value)}
                className="rounded border border-[#2a3040] bg-[#141720] px-2 py-1 text-[11px] font-mono text-slate-100"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-slate-500">Keyframe Image Model</span>
              <input
                type="text"
                value={imageModel}
                onChange={(e) => setImageModel(e.target.value)}
                className="rounded border border-[#2a3040] bg-[#141720] px-2 py-1 text-[11px] font-mono text-slate-100"
              />
            </label>
          </div>
        </details>

        <div className="flex flex-col gap-1 rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2.5">
          <span className="text-[11px] font-medium text-slate-400">Data Storage Directory</span>
          <span
            title={settings.dataDir}
            className="select-all truncate font-mono text-[11px] text-slate-200"
          >
            {settings.dataDir}
          </span>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-[#2a3040] px-3 text-xs text-slate-300 hover:text-white"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="h-9 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Settings'}
          </button>
        </div>
      </form>
    </div>
  );
};
