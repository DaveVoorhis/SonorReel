import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Loader2,
  Mic,
  Settings,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import {
  buildScenesFromLrc,
  mergeAvailableAssets,
  parseLrc,
  reconcileSceneShots,
  type AssetRef,
  type Job,
  type Project,
  type PublicSettings,
  type Scene,
  type ScenePacing,
  type TranscriptionEngine,
  type TranscriptionResult,
  type WhisperCatalogResponse,
  type WhisperModelId,
} from '@sonorreel/shared';
import { api, formatTime } from '../api/client';
import { WhisperModelsPanel } from './WhisperModelsPanel';

const LANGUAGES = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'ja', label: 'Japanese' },
  { value: 'ko', label: 'Korean' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'it', label: 'Italian' },
];

const PACING_OPTIONS: Array<{ value: ScenePacing; label: string; maxSec: number }> = [
  { value: 'fast', label: 'Fast cuts (~4–7s)', maxSec: 7 },
  { value: 'standard', label: 'Standard (~6–10s)', maxSec: 10 },
  { value: 'dynamic', label: 'Dynamic (~4–11s)', maxSec: 11 },
  { value: 'cinematic', label: 'Cinematic (~8–14s)', maxSec: 14 },
];

interface TranscribeModalProps {
  project: Project;
  sharedAssets?: AssetRef[];
  settings: PublicSettings | null;
  jobs: Job[];
  onClose: () => void;
  onOpenSettings: () => void;
  onApplyScenes: (scenes: Scene[]) => Promise<void>;
  onJobQueued: (job: Job) => void;
  onCancelJob: (jobId: string) => void;
}

export const TranscribeModal: React.FC<TranscribeModalProps> = ({
  project,
  sharedAssets,
  settings,
  jobs,
  onClose,
  onOpenSettings,
  onApplyScenes,
  onJobQueued,
  onCancelJob,
}) => {
  const [engine, setEngine] = useState<TranscriptionEngine>(
    settings?.defaultTranscriptionEngine ?? 'local-whisper',
  );
  const [whisperModelId, setWhisperModelId] = useState<WhisperModelId>(
    settings?.defaultWhisperModel ?? 'large-v3-turbo-q5_0',
  );
  const [catalog, setCatalog] = useState<WhisperCatalogResponse | null>(null);
  const [language, setLanguage] = useState('auto');
  const [pacing, setPacing] = useState<ScenePacing>('standard');
  const [generateVisualPrompts, setGenerateVisualPrompts] = useState(true);
  const [enhancePromptsWithGemini, setEnhancePromptsWithGemini] = useState(false);

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [reviewTab, setReviewTab] = useState<'scenes' | 'lrc'>('scenes');
  const [editedLrc, setEditedLrc] = useState('');
  const [editedScenes, setEditedScenes] = useState<Scene[]>([]);
  const [initializedForJobId, setInitializedForJobId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeJob = useMemo(
    () => (activeJobId ? jobs.find((j) => j.id === activeJobId) ?? null : null),
    [activeJobId, jobs],
  );

  const completedResult = useMemo(() => {
    if (activeJob?.status !== 'completed' || !activeJob.result) return null;
    return activeJob.result as unknown as TranscriptionResult;
  }, [activeJob]);

  if (completedResult && activeJobId && initializedForJobId !== activeJobId) {
    setInitializedForJobId(activeJobId);
    setEditedLrc(completedResult.lrcText);
    setEditedScenes(completedResult.scenes);
  }

  const hasGeminiCreds = Boolean(settings?.hasGeminiApiKey || settings?.vertexProject);
  const selectedModel = catalog?.models.find((m) => m.id === whisperModelId);
  const whisperReady = Boolean(catalog?.whisperCliAvailable && selectedModel?.status === 'installed');
  const isRunning = activeJob?.status === 'queued' || activeJob?.status === 'running';

  const canStart =
    !isRunning &&
    !submitting &&
    Boolean(project.audio) &&
    (engine === 'local-whisper' ? whisperReady : hasGeminiCreds);

  const handleStart = async () => {
    setError(null);
    setSubmitting(true);
    try {
      const job = await api.transcribeProject(project.id, {
        engine,
        whisperModelId: engine === 'local-whisper' ? whisperModelId : undefined,
        language,
        pacing,
        generateVisualPrompts,
        enhancePromptsWithGemini: engine === 'local-whisper' && enhancePromptsWithGemini && hasGeminiCreds,
      });
      setActiveJobId(job.id);
      setInitializedForJobId(null);
      onJobQueued(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplyScenes = async () => {
    setApplying(true);
    setError(null);
    try {
      await onApplyScenes(editedScenes);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const handleApplyEditedLrc = async () => {
    const duration = project.audio?.durationSec ?? 24;
    const pacingMax = PACING_OPTIONS.find((p) => p.value === pacing)?.maxSec ?? 10;
    let i = 0;
    const availableAssets = mergeAvailableAssets(project.assets, sharedAssets ?? []);
    const drafts = buildScenesFromLrc(parseLrc(editedLrc), duration, () => `tr-${Date.now().toString(36)}-${++i}`, {
      maxSceneDurationSec: pacingMax,
    }).map((s) => ({
      ...s,
      shots: reconcileSceneShots(s, project.styleBible, () => `sh-${Date.now().toString(36)}-${++i}`, availableAssets),
    }));
    setApplying(true);
    setError(null);
    try {
      await onApplyScenes(drafts);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col gap-4 overflow-hidden rounded-2xl border border-[#2a3040] bg-[#141720] p-5 shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between">
          <div className="flex items-center gap-2">
            <Mic className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-semibold text-white">
              Auto-Transcribe Lyrics &amp; Draft Scenes
            </h2>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto pr-1">
          {!completedResult ? (
            <>
              {/* Engine Selector */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setEngine('local-whisper')}
                  className={`flex flex-col gap-1 rounded-xl border p-3 text-left transition ${
                    engine === 'local-whisper'
                      ? 'border-indigo-500 bg-indigo-500/15 text-white'
                      : 'border-[#2a3040] bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                      <Cpu className="h-4 w-4 text-emerald-400" />
                      Local Whisper (whisper-cli)
                    </span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                      Offline · $0
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Runs on Apple Metal GPU with tight phrase timestamps. Download GGML models on demand below.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setEngine('gemini-audio')}
                  className={`flex flex-col gap-1 rounded-xl border p-3 text-left transition ${
                    engine === 'gemini-audio'
                      ? 'border-indigo-500 bg-indigo-500/15 text-white'
                      : 'border-[#2a3040] bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                      <Sparkles className="h-4 w-4 text-amber-400" />
                      Gemini Audio (3.5 Flash)
                    </span>
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                      &lt;$0.01 / song
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Music-aware vocals over heavy mixes; drafts timed lyrics, scenes, moods &amp; camera moves in one pass.
                  </p>
                </button>
              </div>

              {engine === 'local-whisper' ? (
                <div className="flex flex-col gap-2 rounded-xl border border-[#2a3040] bg-[#1c202c] p-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                    Select / Download GGML Model
                  </div>
                  <WhisperModelsPanel
                    selectedModelId={whisperModelId}
                    onSelectModel={setWhisperModelId}
                    onCatalogChange={setCatalog}
                    compact
                  />
                </div>
              ) : (
                !hasGeminiCreds && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
                    <span>Gemini Audio requires a Gemini API key or Vertex AI Project ID.</span>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSettings();
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                    >
                      <Settings className="h-3.5 w-3.5" />
                      Open Settings
                    </button>
                  </div>
                )
              )}

              {/* Options row */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-400">Language</span>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-xs text-slate-100 outline-none"
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.value} value={l.value}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-400">Scene Pacing</span>
                  <select
                    value={pacing}
                    onChange={(e) => setPacing(e.target.value as ScenePacing)}
                    className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-xs text-slate-100 outline-none"
                  >
                    {PACING_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="flex flex-col gap-2 text-xs text-slate-300">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={generateVisualPrompts}
                    onChange={(e) => setGenerateVisualPrompts(e.target.checked)}
                    className="h-3.5 w-3.5 accent-indigo-500"
                  />
                  Draft visual scene descriptions from transcribed lyrics &amp; Style Bible
                </label>
                {engine === 'local-whisper' && generateVisualPrompts && (
                  <label className="ml-5 inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={enhancePromptsWithGemini && hasGeminiCreds}
                      disabled={!hasGeminiCreds}
                      onChange={(e) => setEnhancePromptsWithGemini(e.target.checked)}
                      className="h-3.5 w-3.5 accent-amber-500"
                    />
                    Enhance drafted scene prompts with Gemini text model
                    {!hasGeminiCreds && ' (add Gemini API key in Settings to enable)'}
                  </label>
                )}
              </div>

              {/* Active job progress */}
              {isRunning && activeJob && (
                <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/35 p-3">
                  <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-indigo-200">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {activeJob.message}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono-time">{Math.round(activeJob.progress * 100)}%</span>
                      <button
                        type="button"
                        onClick={() => onCancelJob(activeJob.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-rose-300 hover:text-rose-200"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Cancel
                      </button>
                    </div>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0b0d12]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-amber-400 transition-all duration-300"
                      style={{ width: `${Math.max(4, Math.round(activeJob.progress * 100))}%` }}
                    />
                  </div>
                </div>
              )}

              {activeJob?.status === 'failed' && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
                  {activeJob.error || activeJob.message}
                </div>
              )}
            </>
          ) : (
            /* Stage 2: Review & Edit */
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-[#2a3040] bg-[#0b0d12] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setReviewTab('scenes')}
                    className={`rounded-md px-3 py-1 font-medium transition ${
                      reviewTab === 'scenes'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Proposed Scenes ({editedScenes.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReviewTab('lrc')}
                    className={`rounded-md px-3 py-1 font-medium transition ${
                      reviewTab === 'lrc'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Editable .LRC ({completedResult.lines.length} lines)
                  </button>
                </div>

                <span className="rounded-full border border-[#2a3040] bg-[#0b0d12] px-2.5 py-0.5 text-[11px] font-mono-time text-slate-300">
                  {completedResult.engine === 'local-whisper' ? 'Whisper' : 'Gemini'} ·{' '}
                  {completedResult.modelUsed}
                </span>
              </div>

              {completedResult.warnings.length > 0 && (
                <div className="flex flex-col gap-1 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                  {completedResult.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-1.5">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {reviewTab === 'scenes' ? (
                <div className="flex max-h-[46vh] flex-col gap-2 overflow-y-auto pr-1">
                  {editedScenes.map((scene, idx) => (
                    <div
                      key={scene.id}
                      className="flex flex-col gap-2 rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono-time text-[10px] font-bold text-amber-300">
                            {idx + 1}. {formatTime(scene.startSec)}–{formatTime(scene.endSec)}
                          </span>
                          <input
                            type="text"
                            value={scene.title}
                            onChange={(e) => {
                              const next = [...editedScenes];
                              next[idx] = { ...scene, title: e.target.value };
                              setEditedScenes(next);
                            }}
                            className="rounded border border-transparent bg-transparent px-1 font-semibold text-white outline-none focus:border-indigo-500 focus:bg-[#141720]"
                          />
                        </div>
                        <span className="text-[10px] font-mono-time text-slate-500">
                          {scene.cameraMove} · {idx === 0 ? 'in' : 'trans'}: {scene.transitionIn}
                          {idx === editedScenes.length - 1 &&
                          scene.transitionOut &&
                          scene.transitionOut !== 'none'
                            ? ` · out: ${scene.transitionOut}`
                            : ''}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <textarea
                          rows={2}
                          value={scene.lyrics}
                          onChange={(e) => {
                            const next = [...editedScenes];
                            next[idx] = { ...scene, lyrics: e.target.value };
                            setEditedScenes(next);
                          }}
                          placeholder="Lyrics in this scene…"
                          className="resize-none rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-[11px] text-amber-100 outline-none focus:border-amber-500/70"
                        />
                        <textarea
                          rows={2}
                          value={scene.description}
                          onChange={(e) => {
                            const next = [...editedScenes];
                            next[idx] = { ...scene, description: e.target.value };
                            setEditedScenes(next);
                          }}
                          placeholder="Visual prompt description…"
                          className="resize-none rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-[11px] text-slate-200 outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <textarea
                  rows={12}
                  value={editedLrc}
                  onChange={(e) => setEditedLrc(e.target.value)}
                  className="rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500"
                />
              )}
            </>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#2a3040] pt-3">
          {!completedResult ? (
            <>
              <span className="text-[11px] text-slate-500">
                Existing scenes won&apos;t be overwritten until you review and click Apply.
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 rounded-lg border border-[#2a3040] px-3 text-xs text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={() => void handleStart()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isRunning || submitting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Transcribing…
                    </>
                  ) : (
                    <>
                      <Mic className="h-3.5 w-3.5" />
                      Transcribe &amp; Draft Scenes
                    </>
                  )}
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setActiveJobId(null);
                  setInitializedForJobId(null);
                }}
                className="h-9 rounded-lg border border-[#2a3040] px-3 text-xs text-slate-300 hover:text-white"
              >
                Re-run
              </button>
              <div className="flex gap-2">
                {reviewTab === 'lrc' && (
                  <button
                    type="button"
                    disabled={applying}
                    onClick={() => void handleApplyEditedLrc()}
                    className="h-9 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 text-xs font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-45"
                  >
                    Apply Edited .LRC
                  </button>
                )}
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleApplyScenes()}
                  className="h-9 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-45"
                >
                  {applying ? 'Applying…' : `Apply ${editedScenes.length} Scenes to Timeline`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
