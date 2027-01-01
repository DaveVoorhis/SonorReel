import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  FoldHorizontal,
  Globe,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  RefreshCw,
  Sparkles,
  SquareSplitHorizontal,
  Wand2,
  X,
} from 'lucide-react';
import {
  composeShotPrompt,
  estimateShotCost,
  formatMoney,
  mergeAvailableAssets,
  type AssetRef,
  type CameraMove,
  type CurrencyDisplayConfig,
  type Job,
  type Project,
  type ProviderId,
  type Scene,
  type Shot,
  type TransitionOutType,
  type TransitionType,
  type VeoTier,
} from '@sonorreel/shared';
import { formatTime } from '../api/client';
import { SceneTextZoomModal, type SceneTextField } from './SceneTextZoomModal';

const CAMERA_OPTIONS: Array<{ value: CameraMove; label: string }> = [
  { value: 'static', label: 'Static Tripod' },
  { value: 'slow-push-in', label: 'Slow Push-In' },
  { value: 'slow-pull-out', label: 'Slow Pull-Out' },
  { value: 'pan-left', label: 'Pan Left' },
  { value: 'pan-right', label: 'Pan Right' },
  { value: 'tracking', label: 'Tracking Shot' },
  { value: 'orbit', label: 'Orbital Arc' },
  { value: 'handheld', label: 'Handheld' },
  { value: 'aerial-crane', label: 'Aerial Crane' },
];

const TRANSITION_IN_OPTIONS: Array<{ value: TransitionType; label: string }> = [
  { value: 'cut', label: 'Hard Cut' },
  { value: 'fade-from-black', label: 'Fade from Black' },
  { value: 'fade-from-white', label: 'Fade from White' },
];

const TRANSITION_BETWEEN_OPTIONS: Array<{ value: TransitionType; label: string }> = [
  { value: 'cut', label: 'Hard Cut' },
  { value: 'crossfade', label: 'Crossfade' },
  { value: 'fade-black', label: 'Dip through Black' },
  { value: 'fade-white', label: 'Dip through White' },
  { value: 'wipe-left', label: 'Wipe Left' },
  { value: 'wipe-right', label: 'Wipe Right' },
  { value: 'dissolve', label: 'Dissolve' },
];

const TRANSITION_OUT_OPTIONS: Array<{ value: TransitionOutType; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'fade-to-black', label: 'Fade to Black' },
  { value: 'fade-to-white', label: 'Fade to White' },
];

interface SceneEditorProps {
  project: Project;
  sharedAssets: AssetRef[];
  scene: Scene;
  sceneIndex: number;
  selectedShotId: string | null;
  provider: ProviderId;
  currencyConfig: CurrencyDisplayConfig;
  jobs: Job[];
  cooldownRemainingSec?: number;
  cooldownReason?: string;
  flushDraftRef?: React.RefObject<(() => Promise<void>) | null>;
  isEditingDraftRef?: React.RefObject<(() => boolean) | null>;
  onSelectShot: (shotId: string) => void;
  onUpdateScene: (scene: Scene) => void | Promise<void>;
  onEnhanceScene: (sceneId: string) => Promise<string | null>;
  onSplitByShots: () => void;
  isSplittingByShots?: boolean;
  onMergeWithNext: () => void;
  isMergingScenes?: boolean;
  onGenerateKeyframe: (shotId: string) => void;
  onGenerateClip: (shotId: string) => void;
  onSelectTake: (shotId: string, kind: 'keyframe' | 'clip', takeId: string) => void;
  onDeleteTake: (shotId: string, kind: 'keyframe' | 'clip', takeId: string) => void;
  onUpdateShot: (shotId: string, patch: { promptOverride?: string; continuityMode?: 'independent' | 'last-frame'; replaceClip?: boolean }) => void | Promise<void>;
}

export const SceneEditor: React.FC<SceneEditorProps> = ({
  project,
  sharedAssets,
  scene,
  sceneIndex,
  selectedShotId,
  provider,
  currencyConfig,
  jobs,
  cooldownRemainingSec = 0,
  cooldownReason,
  flushDraftRef,
  isEditingDraftRef,
  onSelectShot,
  onUpdateScene,
  onEnhanceScene,
  onSplitByShots,
  isSplittingByShots = false,
  onMergeWithNext,
  isMergingScenes = false,
  onGenerateKeyframe,
  onGenerateClip,
  onSelectTake,
  onDeleteTake,
  onUpdateShot,
}) => {
  const [draft, setDraft] = useState<Scene>(scene);
  const sceneRef = useRef<Scene>(scene);
  sceneRef.current = scene;
  const draftRef = useRef<Scene>(draft);
  draftRef.current = draft;
  const dirtyFieldsRef = useRef<Set<keyof Scene>>(new Set());
  const [shotOverrideDrafts, setShotOverrideDrafts] = useState<Record<string, string>>({});
  const shotOverrideDraftsRef = useRef<Record<string, string>>(shotOverrideDrafts);
  shotOverrideDraftsRef.current = shotOverrideDrafts;
  const onUpdateSceneRef = useRef(onUpdateScene);
  onUpdateSceneRef.current = onUpdateScene;
  const onUpdateShotRef = useRef(onUpdateShot);
  onUpdateShotRef.current = onUpdateShot;
  const [enhancing, setEnhancing] = useState(false);
  const [expandedPromptShotId, setExpandedPromptShotId] = useState<string | null>(null);
  const [zoomedField, setZoomedField] = useState<SceneTextField | null>(null);
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const zoomedFieldRef = useRef<SceneTextField | null>(zoomedField);
  zoomedFieldRef.current = zoomedField;

  useEffect(() => {
    if (scene.id !== draftRef.current.id) {
      dirtyFieldsRef.current.clear();
      draftRef.current = scene;
      setDraft(scene);
      setShotOverrideDrafts({});
      shotOverrideDraftsRef.current = {};
      return;
    }
    if (dirtyFieldsRef.current.size === 0) {
      draftRef.current = scene;
      setDraft(scene);
      return;
    }
    const merged: Scene = { ...scene };
    const mergedRecord = merged as unknown as Record<string, unknown>;
    const localRecord = draftRef.current as unknown as Record<string, unknown>;
    for (const field of dirtyFieldsRef.current) {
      mergedRecord[field] = localRecord[field];
    }
    draftRef.current = merged;
    setDraft(merged);
  }, [scene]);

  useEffect(() => {
    setZoomedField(null);
  }, [scene.id]);

  const updateDraftField = <K extends keyof Scene>(field: K, value: Scene[K]) => {
    dirtyFieldsRef.current.add(field);
    const next: Scene = { ...draftRef.current, [field]: value };
    draftRef.current = next;
    setDraft(next);
  };

  const commit = (next: Scene): Promise<void> => {
    dirtyFieldsRef.current.clear();
    draftRef.current = next;
    setDraft(next);
    return Promise.resolve(onUpdateSceneRef.current(next));
  };

  const commitFieldIfDirty = (field: keyof Scene) => {
    if (!dirtyFieldsRef.current.has(field)) return;
    void commit(draftRef.current);
  };

  const flushPendingEdits = async (): Promise<void> => {
    const tasks: Array<Promise<void>> = [];
    if (dirtyFieldsRef.current.size > 0) {
      tasks.push(commit(draftRef.current));
    }
    const pendingOverrides = { ...shotOverrideDraftsRef.current };
    const overrideIds = Object.keys(pendingOverrides);
    if (overrideIds.length > 0) {
      shotOverrideDraftsRef.current = {};
      setShotOverrideDrafts({});
      for (const id of overrideIds) {
        const val = pendingOverrides[id];
        const existingShot = sceneRef.current.shots.find((s) => s.id === id);
        if (existingShot && val !== (existingShot.promptOverride ?? '')) {
          tasks.push(Promise.resolve(onUpdateShotRef.current(id, { promptOverride: val })));
        }
      }
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  };

  const flushPendingEditsRef = useRef(flushPendingEdits);
  flushPendingEditsRef.current = flushPendingEdits;

  useEffect(() => {
    if (!flushDraftRef) return;
    const fn = () => flushPendingEditsRef.current();
    flushDraftRef.current = fn;
    return () => {
      if (flushDraftRef.current === fn) {
        flushDraftRef.current = null;
      }
    };
  }, [flushDraftRef]);

  useEffect(() => {
    if (!isEditingDraftRef) return;
    const fn = () => {
      if (dirtyFieldsRef.current.size > 0) return true;
      if (Object.keys(shotOverrideDraftsRef.current).length > 0) return true;
      if (zoomedFieldRef.current !== null) return true;
      const active = document.activeElement;
      if (active instanceof HTMLElement && editorRootRef.current?.contains(active)) {
        if (active.isContentEditable) return true;
        if (active.tagName === 'TEXTAREA' || active.tagName === 'SELECT') return true;
        if (active.tagName === 'INPUT' && (active as HTMLInputElement).type !== 'checkbox') {
          return true;
        }
      }
      return false;
    };
    isEditingDraftRef.current = fn;
    return () => {
      if (isEditingDraftRef.current === fn) {
        isEditingDraftRef.current = null;
      }
    };
  }, [isEditingDraftRef]);

  const commitField = async (field: SceneTextField, value: string) => {
    const next: Scene = { ...draftRef.current, [field]: value };
    await commit(next);
  };

  const availableAssets = useMemo(
    () => mergeAvailableAssets(project.assets, sharedAssets),
    [project.assets, sharedAssets],
  );

  const toggleAsset = (assetId: string) => {
    const current = draftRef.current;
    const exists = current.assetIds.includes(assetId);
    let nextIds: string[];
    if (exists) {
      nextIds = current.assetIds.filter((id) => id !== assetId);
    } else {
      const target = availableAssets.find((a) => a.id === assetId);
      const isImageBacked = Boolean(target?.filename);
      const imageBackedIds = current.assetIds.filter((id) =>
        Boolean(availableAssets.find((a) => a.id === id)?.filename),
      );
      if (isImageBacked && imageBackedIds.length >= 3) {
        const dropId = imageBackedIds[0];
        nextIds = [...current.assetIds.filter((id) => id !== dropId), assetId];
      } else {
        nextIds = [...current.assetIds, assetId];
      }
    }
    void commit({ ...current, assetIds: nextIds });
  };

  const activeJobsByShot = useMemo(() => {
    const map = new Map<string, Job>();
    for (const j of jobs) {
      if ((j.status === 'queued' || j.status === 'running') && j.shotId) {
        map.set(j.shotId, j);
      }
    }
    return map;
  }, [jobs]);

  const handleEnhance = async (): Promise<string | null> => {
    setEnhancing(true);
    try {
      await flushPendingEditsRef.current();
      return await onEnhanceScene(scene.id);
    } finally {
      setEnhancing(false);
    }
  };

  const nextScene =
    sceneIndex >= 0 && sceneIndex < project.scenes.length - 1
      ? project.scenes[sceneIndex + 1]
      : null;

  return (
    <div ref={editorRootRef} className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      {/* Scene header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-6 items-center rounded-md bg-amber-500/20 px-2 text-[11px] font-bold font-mono-time text-amber-300">
            SCENE {sceneIndex + 1}
          </span>
          <input
            type="text"
            value={draft.title}
            onChange={(e) => updateDraftField('title', e.target.value)}
            onBlur={() => commitFieldIfDirty('title')}
            aria-label="Scene title"
            className="w-56 rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-base font-semibold text-white outline-none transition hover:border-[#2a3040] focus:border-indigo-500 focus:bg-[#1c202c]"
          />
        </div>

        <div className="flex items-center gap-2 text-xs font-mono-time text-slate-400">
          <label className="flex items-center gap-1">
            <span>In</span>
            <input
              type="number"
              step="0.1"
              min={0}
              value={draft.startSec}
              onChange={(e) => updateDraftField('startSec', Number(e.target.value))}
              onBlur={() => commitFieldIfDirty('startSec')}
              className="w-16 rounded-md border border-[#2a3040] bg-[#0b0d12] px-1.5 py-1 text-xs text-slate-100 outline-none focus:border-amber-500"
            />
          </label>
          <span>→</span>
          <label className="flex items-center gap-1">
            <span>Out</span>
            <input
              type="number"
              step="0.1"
              min={draft.startSec + 0.5}
              value={draft.endSec}
              onChange={(e) => updateDraftField('endSec', Number(e.target.value))}
              onBlur={() => commitFieldIfDirty('endSec')}
              className="w-16 rounded-md border border-[#2a3040] bg-[#0b0d12] px-1.5 py-1 text-xs text-slate-100 outline-none focus:border-amber-500"
            />
          </label>
          <span className="rounded bg-[#1c202c] px-1.5 py-1 text-[11px] text-amber-300">
            {(draft.endSec - draft.startSec).toFixed(1)}s
          </span>
        </div>
      </div>

      {/* Main scene annotation grid */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`scene-lyrics-${scene.id}`}
              className="text-[11px] font-medium uppercase tracking-wider text-slate-400"
            >
              Lyrics in Scene
            </label>
            <button
              type="button"
              onClick={() => setZoomedField('lyrics')}
              title="Expand Lyrics in Scene"
              aria-label="Expand Lyrics in Scene"
              className="inline-flex items-center gap-1 rounded-md border border-[#2a3040] bg-[#141720] px-1.5 py-0.5 text-[11px] font-medium text-slate-400 transition hover:border-amber-500/50 hover:text-amber-200"
            >
              <Maximize2 className="h-3 w-3" />
              <span>Expand</span>
            </button>
          </div>
          <textarea
            id={`scene-lyrics-${scene.id}`}
            rows={3}
            value={draft.lyrics}
            onChange={(e) => updateDraftField('lyrics', e.target.value)}
            onBlur={() => commitFieldIfDirty('lyrics')}
            placeholder="Paste lyrics sung during this segment…"
            className="w-full resize-none rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2 text-xs leading-relaxed text-amber-100 placeholder-slate-600 outline-none focus:border-amber-500/70"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`scene-description-${scene.id}`}
              className="text-[11px] font-medium uppercase tracking-wider text-slate-400"
            >
              Visual Scene Description
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleEnhance}
                disabled={enhancing}
                className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25 disabled:opacity-50"
              >
                {enhancing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                AI Enhance
              </button>
              <button
                type="button"
                onClick={() => setZoomedField('description')}
                title="Expand Visual Scene Description"
                aria-label="Expand Visual Scene Description"
                className="inline-flex items-center gap-1 rounded-md border border-[#2a3040] bg-[#141720] px-1.5 py-0.5 text-[11px] font-medium text-slate-400 transition hover:border-indigo-500/50 hover:text-indigo-200"
              >
                <Maximize2 className="h-3 w-3" />
                <span>Expand</span>
              </button>
            </div>
          </div>
          <textarea
            id={`scene-description-${scene.id}`}
            rows={3}
            value={draft.description}
            onChange={(e) => updateDraftField('description', e.target.value)}
            onBlur={() => commitFieldIfDirty('description')}
            placeholder="Describe subject action, environment, lighting, framing…"
            className="w-full resize-none rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2 text-xs leading-relaxed text-slate-100 placeholder-slate-600 outline-none focus:border-indigo-500"
          />
        </div>
      </div>

      {/* Controls row */}
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Mood / Lighting</span>
            <input
              type="text"
              value={draft.mood}
              onChange={(e) => updateDraftField('mood', e.target.value)}
              onBlur={() => commitFieldIfDirty('mood')}
              placeholder="e.g. cyan rain noir"
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Camera Move</span>
            <select
              value={draft.cameraMove}
              onChange={(e) => void commit({ ...draftRef.current, cameraMove: e.target.value as CameraMove })}
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
            >
              {CAMERA_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Model Tier</span>
            <select
              value={draft.tierOverride ?? ''}
              onChange={(e) =>
                void commit({
                  ...draftRef.current,
                  tierOverride: e.target.value ? (e.target.value as VeoTier) : null,
                })
              }
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
            >
              <option value="">Default ({project.styleBible.defaultTier})</option>
              <option value="lite">Veo 3.1 Lite</option>
              <option value="fast">Veo 3.1 Fast</option>
              <option value="standard">Veo 3.1 Standard</option>
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(() => {
            const isFirstScene = sceneIndex === 0;
            const isLastScene = sceneIndex === project.scenes.length - 1;
            const transitionOptions = isFirstScene
              ? TRANSITION_IN_OPTIONS
              : TRANSITION_BETWEEN_OPTIONS;
            const displayedTransitionIn: TransitionType = isFirstScene
              ? TRANSITION_IN_OPTIONS.some((o) => o.value === draft.transitionIn)
                ? draft.transitionIn
                : 'cut'
              : draft.transitionIn === 'fade-from-black'
                ? 'fade-black'
                : draft.transitionIn === 'fade-from-white'
                  ? 'fade-white'
                  : TRANSITION_BETWEEN_OPTIONS.some((o) => o.value === draft.transitionIn)
                    ? draft.transitionIn
                    : 'crossfade';
            const transitionOut: TransitionOutType = draft.transitionOut ?? 'none';

            return (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                    {isFirstScene ? 'Transition In' : 'Transition'}
                  </span>
                  <div className="flex gap-1.5">
                    <select
                      value={displayedTransitionIn}
                      onChange={(e) => {
                        const t = e.target.value as TransitionType;
                        const isFade =
                          t === 'fade-from-black' ||
                          t === 'fade-from-white' ||
                          t === 'fade-black' ||
                          t === 'fade-white';
                        void commit({
                          ...draftRef.current,
                          transitionIn: t,
                          transitionDurationSec:
                            t === 'cut'
                              ? 0
                              : draftRef.current.transitionDurationSec || (isFade ? 1.0 : 0.6),
                        });
                      }}
                      className="min-w-0 flex-1 rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                    >
                      {transitionOptions.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    {displayedTransitionIn !== 'cut' && (
                      <input
                        type="number"
                        min={0.2}
                        max={5}
                        step={0.1}
                        value={draft.transitionDurationSec}
                        onChange={(e) => updateDraftField('transitionDurationSec', Number(e.target.value))}
                        onBlur={() => commitFieldIfDirty('transitionDurationSec')}
                        title={
                          isFirstScene
                            ? 'Transition in duration (seconds)'
                            : 'Transition duration (seconds)'
                        }
                        className="w-16 rounded-lg border border-[#2a3040] bg-[#0b0d12] px-1.5 py-1.5 text-center text-xs font-mono-time text-slate-100 outline-none"
                      />
                    )}
                  </div>
                </label>

                {isLastScene && (
                  <label className="flex flex-col gap-1">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      Transition Out
                    </span>
                    <div className="flex gap-1.5">
                      <select
                        value={transitionOut}
                        onChange={(e) => {
                          const t = e.target.value as TransitionOutType;
                          void commit({
                            ...draftRef.current,
                            transitionOut: t,
                            transitionOutDurationSec:
                              t === 'none'
                                ? 0
                                : draftRef.current.transitionOutDurationSec || 1.0,
                          });
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
                      >
                        {TRANSITION_OUT_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      {transitionOut !== 'none' && (
                        <input
                          type="number"
                          min={0.2}
                          max={5}
                          step={0.1}
                          value={draft.transitionOutDurationSec ?? 1.0}
                          onChange={(e) =>
                            updateDraftField('transitionOutDurationSec', Number(e.target.value))
                          }
                          onBlur={() => commitFieldIfDirty('transitionOutDurationSec')}
                          title="Transition out duration (seconds)"
                          className="w-16 rounded-lg border border-[#2a3040] bg-[#0b0d12] px-1.5 py-1.5 text-center text-xs font-mono-time text-slate-100 outline-none"
                        />
                      )}
                    </div>
                  </label>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Reference Assets + Continuity */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#2a3040] bg-[#141720] px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
            Cast &amp; Refs (max 3 imgs):
          </span>
          {availableAssets.length === 0 ? (
            <span className="text-xs text-slate-500">Add references in Style &amp; Cast tab</span>
          ) : (
            availableAssets.map((asset) => {
              const active = draft.assetIds.includes(asset.id);
              const isShared = asset.scope === 'shared';
              const hasImage = Boolean(asset.filename);
              const tooltip = [
                `${asset.name} (${asset.type})`,
                isShared ? 'Shared across projects' : 'Project only',
                hasImage ? 'Image attached' : 'Text-only traits',
                asset.description ? `— ${asset.description}` : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <button
                  key={asset.id}
                  type="button"
                  title={tooltip}
                  onClick={() => toggleAsset(asset.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'border-indigo-400 bg-indigo-500/20 text-indigo-100'
                      : hasImage
                        ? 'border-[#2a3040] bg-[#1c202c] text-slate-400 hover:text-slate-200'
                        : 'border-dashed border-[#3b4358] bg-[#141720] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {active && <Check className="h-3 w-3 text-indigo-300" />}
                  {isShared && <Globe className="h-3 w-3 text-sky-400" />}
                  {hasImage && <ImageIcon className="h-3 w-3 text-amber-300/80" />}
                  {asset.name}
                </button>
              );
            })
          )}
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={draft.continuityFromPrevious}
            onChange={(e) => void commit({ ...draftRef.current, continuityFromPrevious: e.target.checked })}
            className="h-3.5 w-3.5 rounded accent-amber-500"
          />
          Continue from previous scene&apos;s last frame
        </label>
      </div>

      {/* Shots Strip */}
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Planned Shots ({scene.shots.length})
            </h3>
            {scene.shots.length >= 2 && (
              <button
                type="button"
                onClick={onSplitByShots}
                disabled={isSplittingByShots || isMergingScenes}
                title={`Split this scene into ${scene.shots.length} separate scenes (1 shot each), preserving existing takes`}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 text-[11px] font-medium text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
              >
                {isSplittingByShots ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <SquareSplitHorizontal className="h-3 w-3" />
                )}
                Split into {scene.shots.length} Scenes
              </button>
            )}
            {nextScene && (
              <button
                type="button"
                onClick={onMergeWithNext}
                disabled={isMergingScenes || isSplittingByShots}
                title={`Combine "${scene.title}" and "${nextScene.title}" into 1 scene (${scene.shots.length + nextScene.shots.length} shots), preserving existing takes`}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-50"
              >
                {isMergingScenes ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <FoldHorizontal className="h-3 w-3" />
                )}
                Merge with Scene {sceneIndex + 2}
              </button>
            )}
          </div>
          <span className="text-[11px] text-slate-500">
            Auto-split into Veo 4s / 6s / 8s segments matching scene length
          </span>
        </div>

        {cooldownRemainingSec > 0 && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              {cooldownReason || 'Vertex AI quota busy (429)'} — pausing new requests for{' '}
              <span className="font-mono-time font-semibold">{cooldownRemainingSec}s</span>{' '}
              (active jobs retry automatically).
            </span>
          </div>
        )}

        <div className="flex flex-col gap-2.5">
          {scene.shots.map((shot: Shot) => {
            const isSelected = shot.id === selectedShotId;
            const job = activeJobsByShot.get(shot.id);
            const effectivePromptOverride = shotOverrideDrafts[shot.id] ?? shot.promptOverride ?? '';
            const hasPromptOverride = effectivePromptOverride.trim().length > 0;
            const effectiveShot: Shot = {
              ...shot,
              promptOverride: effectivePromptOverride.trim() || undefined,
            };
            const activeCost = estimateShotCost(shot, draft, project, provider);
            const veoEstCost = estimateShotCost(shot, draft, project, 'veo-vertex');
            const composed = composeShotPrompt(project, draft, effectiveShot, sharedAssets);
            const isExpanded = expandedPromptShotId === shot.id;
            const hasClip = Boolean(
              shot.activeClipTakeId && shot.clipTakes.some((t) => t.id === shot.activeClipTakeId),
            );
            const hasKf = Boolean(
              shot.activeKeyframeTakeId && shot.keyframeTakes.some((t) => t.id === shot.activeKeyframeTakeId),
            );

            return (
              <div
                key={shot.id}
                onClick={() => onSelectShot(shot.id)}
                className={`cursor-pointer rounded-xl border p-3 transition ${
                  isSelected
                    ? 'border-amber-400/80 bg-[#1a1f2e] shadow-md shadow-black/30'
                    : 'border-[#2a3040] bg-[#141720] hover:border-slate-500'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-[#0b0d12] px-2 py-0.5 text-[11px] font-bold font-mono-time text-slate-100">
                      Shot {shot.index + 1}
                    </span>
                    <span className="text-xs font-mono-time text-slate-300">
                      {shot.targetDurationSec.toFixed(1)}s target
                      <span className="text-slate-500"> (Veo {shot.requestDurationSec}s)</span>
                    </span>
                    {hasClip ? (
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                        Clip Ready
                      </span>
                    ) : hasKf ? (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                        Keyframe Ready
                      </span>
                    ) : (
                      <span className="rounded-full bg-slate-700/50 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                        Pending
                      </span>
                    )}
                    {shot.stale && (
                      <span
                        title="Scene timing changed since this shot was generated"
                        className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-300"
                      >
                        <AlertTriangle className="h-3 w-3" /> Resized
                      </span>
                    )}
                    {hasClip && shot.replaceClip && (
                      <span
                        title="Marked to replace on the next batch run (existing takes are kept)"
                        className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300 ring-1 ring-amber-500/40"
                      >
                        <RefreshCw className="h-2.5 w-2.5" /> Replace
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono-time text-slate-400">
                      {provider === 'mock'
                        ? `${formatMoney(0, currencyConfig)} (Veo ${formatMoney(veoEstCost.costUsd, currencyConfig)})`
                        : formatMoney(activeCost.costUsd, currencyConfig)}
                    </span>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onGenerateKeyframe(shot.id);
                      }}
                      disabled={Boolean(job) || cooldownRemainingSec > 0}
                      title={
                        cooldownRemainingSec > 0
                          ? `Quota cooldown (${cooldownRemainingSec}s)`
                          : undefined
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#2a3040] bg-[#1c202c] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-amber-500/60 hover:text-amber-200 disabled:opacity-45"
                    >
                      <ImageIcon className="h-3.5 w-3.5" />
                      Gen Keyframe
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onGenerateClip(shot.id);
                      }}
                      disabled={Boolean(job) || cooldownRemainingSec > 0}
                      title={
                        cooldownRemainingSec > 0
                          ? `Quota cooldown (${cooldownRemainingSec}s)`
                          : undefined
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11px] font-medium text-white transition hover:bg-indigo-500 disabled:opacity-45"
                    >
                      {job ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Film className="h-3.5 w-3.5" />
                      )}
                      {job ? `${Math.round(job.progress * 100)}%` : 'Gen Clip'}
                    </button>
                  </div>
                </div>

                {/* Live job progress bar */}
                {job && (
                  <div className="mt-2">
                    <div className="mb-1 flex justify-between text-[10px] text-indigo-300">
                      <span>{job.message}</span>
                      <span className="font-mono-time">{Math.round(job.progress * 100)}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#0b0d12]">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-amber-400 transition-all duration-200"
                        style={{ width: `${Math.max(4, Math.round(job.progress * 100))}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* Takes Switcher */}
                {(shot.keyframeTakes.length > 0 || shot.clipTakes.length > 0) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-[#2a3040]/70 pt-2">
                    {shot.keyframeTakes.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="mr-1 text-[10px] text-slate-500">Keyframes:</span>
                        {shot.keyframeTakes.map((t, idx) => (
                          <div
                            key={t.id}
                            className={`inline-flex items-center overflow-hidden rounded transition ${
                              t.id === shot.activeKeyframeTakeId
                                ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/60'
                                : 'bg-[#0b0d12] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTake(shot.id, 'keyframe', t.id);
                              }}
                              className="px-1.5 py-0.5 text-[10px] font-medium"
                            >
                              KF {idx + 1}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteTake(shot.id, 'keyframe', t.id);
                              }}
                              aria-label={`Delete KF ${idx + 1}`}
                              title={`Delete KF ${idx + 1}`}
                              className="pr-1 pl-0.5 py-0.5 text-slate-500 transition hover:text-rose-300"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {shot.clipTakes.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="mr-1 text-[10px] text-slate-500">Clips:</span>
                        {shot.clipTakes.map((t, idx) => (
                          <div
                            key={t.id}
                            className={`inline-flex items-center overflow-hidden rounded transition ${
                              t.id === shot.activeClipTakeId
                                ? 'bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/60'
                                : 'bg-[#0b0d12] text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectTake(shot.id, 'clip', t.id);
                              }}
                              className="px-1.5 py-0.5 text-[10px] font-medium"
                            >
                              Take {idx + 1}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteTake(shot.id, 'clip', t.id);
                              }}
                              aria-label={`Delete Take ${idx + 1}`}
                              title={`Delete Take ${idx + 1}`}
                              className="pr-1 pl-0.5 py-0.5 text-slate-500 transition hover:text-rose-300"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Expandable composed prompt preview & override */}
                <div className="mt-2 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedPromptShotId(isExpanded ? null : shot.id);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-400 transition hover:text-slate-200"
                  >
                    <Wand2 className="h-3 w-3" />
                    Composed Prompt
                    {hasPromptOverride && (
                      <span className="ml-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-amber-300">
                        Override
                      </span>
                    )}
                    {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                  <div className="flex flex-wrap items-center gap-3">
                    {hasClip && (
                      <label
                        onClick={(e) => e.stopPropagation()}
                        title="Keep current clip take and regenerate a new take in the next batch run"
                        className={`inline-flex cursor-pointer items-center gap-1.5 text-[10px] transition ${
                          shot.replaceClip ? 'font-medium text-amber-300' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(shot.replaceClip)}
                          onChange={(e) => void onUpdateShot(shot.id, { replaceClip: e.target.checked })}
                          className="h-3 w-3 accent-amber-500"
                        />
                        Mark to replace
                      </label>
                    )}
                    <label
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex cursor-pointer items-center gap-1.5 text-[10px] text-slate-400"
                    >
                      <input
                        type="checkbox"
                        checked={shot.continuityMode === 'last-frame'}
                        onChange={(e) =>
                          onUpdateShot(shot.id, {
                            continuityMode: e.target.checked ? 'last-frame' : 'independent',
                          })
                        }
                        className="h-3 w-3 accent-amber-500"
                      />
                      Chain from prev shot
                    </label>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mt-2 flex flex-col gap-2 rounded-lg border border-[#2a3040] bg-[#0b0d12] p-2.5 text-[11px]"
                  >
                    <p className="leading-relaxed text-slate-300">{composed.prompt}</p>
                    {composed.negativePrompt && (
                      <p className="text-slate-500">
                        <span className="font-semibold text-slate-400">Negative:</span> {composed.negativePrompt}
                      </p>
                    )}
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={effectivePromptOverride}
                        onChange={(e) => {
                          const val = e.target.value;
                          setShotOverrideDrafts((prev) => ({ ...prev, [shot.id]: val }));
                        }}
                        onBlur={() => {
                          const val = shotOverrideDraftsRef.current[shot.id];
                          if (val === undefined) return;
                          setShotOverrideDrafts((prev) => {
                            const next = { ...prev };
                            delete next[shot.id];
                            return next;
                          });
                          if (val !== (shot.promptOverride ?? '')) {
                            void onUpdateShot(shot.id, { promptOverride: val });
                          }
                        }}
                        placeholder="Optional per-shot visual override…"
                        className="min-w-0 flex-1 rounded-md border border-[#2a3040] bg-[#141720] px-2 py-1 text-[11px] text-slate-100 placeholder-slate-600 outline-none focus:border-indigo-500"
                      />
                      {hasPromptOverride && (
                        <button
                          type="button"
                          onClick={() => {
                            setShotOverrideDrafts((prev) => {
                              const next = { ...prev };
                              delete next[shot.id];
                              return next;
                            });
                            void onUpdateShot(shot.id, { promptOverride: '' });
                          }}
                          className="shrink-0 rounded-md border border-[#2a3040] bg-[#141720] px-2 py-1 text-[10px] font-medium text-slate-300 transition hover:border-amber-500/60 hover:text-amber-200"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {zoomedField !== null && (
        <SceneTextZoomModal
          field={zoomedField}
          sceneNumber={sceneIndex + 1}
          sceneTitle={draft.title}
          timeRangeLabel={`${formatTime(draft.startSec)}–${formatTime(draft.endSec)}`}
          lyricsValue={draft.lyrics}
          descriptionValue={draft.description}
          enhancing={enhancing}
          onChangeField={setZoomedField}
          onCommitField={commitField}
          onEnhance={handleEnhance}
          onClose={() => setZoomedField(null)}
        />
      )}
    </div>
  );
};
