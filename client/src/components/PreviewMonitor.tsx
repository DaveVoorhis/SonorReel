import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clapperboard,
  Film,
  Image as ImageIcon,
  Loader2,
  Volume2,
  XCircle,
} from 'lucide-react';
import {
  buildSceneShotTimings,
  getActiveKeyframeTake,
  type Job,
  type PlaybackTarget,
  type Project,
  type Scene,
  type Shot,
} from '@sonorreel/shared';
import { mediaUrl } from '../api/client';

interface PreviewMonitorProps {
  project: Project;
  scene: Scene | null;
  shot: Shot | null;
  jobs: Job[];
  audioRef: React.RefObject<HTMLAudioElement | null>;
  previewMode: 'clip' | 'keyframe';
  cooldownRemainingSec?: number;
  isKeyframePlaybackActive?: boolean;
  playbackTarget?: PlaybackTarget | null;
  playheadSec?: number;
  onPreviewModeChange: (mode: 'clip' | 'keyframe') => void;
  onSyncedClipPreviewChange?: (active: boolean) => void;
  onGenerateAllKeyframes: () => void;
  onGenerateAllClips: () => void;
  onGoToExport: () => void;
  onCancelJob: (jobId: string) => void;
}

export const PreviewMonitor: React.FC<PreviewMonitorProps> = ({
  project,
  scene,
  shot,
  jobs,
  audioRef,
  previewMode,
  cooldownRemainingSec = 0,
  isKeyframePlaybackActive = false,
  playbackTarget = null,
  playheadSec,
  onPreviewModeChange,
  onSyncedClipPreviewChange,
  onGenerateAllKeyframes,
  onGenerateAllClips,
  onGoToExport,
  onCancelJob,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const preloadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const syncedCleanupRef = useRef<(() => void) | null>(null);
  const onSyncedClipPreviewChangeRef = useRef(onSyncedClipPreviewChange);
  onSyncedClipPreviewChangeRef.current = onSyncedClipPreviewChange;
  const [previewingSynced, setPreviewingSynced] = useState(false);

  const activeKeyframeUrls = useMemo(() => {
    const urls = new Set<string>();
    for (const s of project.scenes) {
      for (const sh of s.shots) {
        const kf = getActiveKeyframeTake(sh);
        if (kf) {
          urls.add(mediaUrl(project.id, 'keyframes', kf.filename));
        }
      }
    }
    return Array.from(urls);
  }, [project.id, project.scenes]);

  useEffect(() => {
    const map = preloadedImagesRef.current;
    const valid = new Set(activeKeyframeUrls);
    for (const url of map.keys()) {
      if (!valid.has(url)) {
        map.delete(url);
      }
    }
    for (const url of activeKeyframeUrls) {
      if (!map.has(url)) {
        const img = new Image();
        img.src = url;
        void img.decode?.().catch(() => {});
        map.set(url, img);
      }
    }
  }, [activeKeyframeUrls]);

  useEffect(() => {
    const map = preloadedImagesRef.current;
    return () => {
      map.clear();
    };
  }, []);

  const activeClip = shot?.clipTakes.find((t) => t.id === shot.activeClipTakeId);
  const activeClipIndex = activeClip && shot ? shot.clipTakes.findIndex((t) => t.id === activeClip.id) : -1;
  const activeKf = shot?.keyframeTakes.find((t) => t.id === shot.activeKeyframeTakeId);
  const activeKfIndex = activeKf && shot ? shot.keyframeTakes.findIndex((t) => t.id === activeKf.id) : -1;
  const effectiveMode: 'clip' | 'keyframe' | 'empty' =
    isKeyframePlaybackActive && previewMode === 'keyframe'
      ? activeKf
        ? 'keyframe'
        : 'empty'
      : previewMode === 'keyframe' && activeKf
        ? 'keyframe'
        : previewMode === 'clip' && activeClip
          ? 'clip'
          : activeClip
            ? 'clip'
            : activeKf
              ? 'keyframe'
              : 'empty';

  useEffect(() => {
    return () => {
      syncedCleanupRef.current?.();
      syncedCleanupRef.current = null;
    };
  }, [activeClip?.id]);

  const stats = useMemo(() => {
    let totalShots = 0;
    let readyKfs = 0;
    let readyClips = 0;
    let missingClips = 0;
    let markedReplaceClips = 0;
    for (const s of project.scenes) {
      for (const sh of s.shots) {
        totalShots += 1;
        if (sh.activeKeyframeTakeId && sh.keyframeTakes.some((t) => t.id === sh.activeKeyframeTakeId)) readyKfs += 1;
        const hasActiveClip = Boolean(
          sh.activeClipTakeId && sh.clipTakes.some((t) => t.id === sh.activeClipTakeId),
        );
        if (hasActiveClip) {
          readyClips += 1;
          if (sh.replaceClip) markedReplaceClips += 1;
        } else {
          missingClips += 1;
        }
      }
    }
    const clipsToGenerate = missingClips + markedReplaceClips;
    return { totalShots, readyKfs, readyClips, missingClips, markedReplaceClips, clipsToGenerate };
  }, [project.scenes]);

  const activeJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'running');

  const handleSyncedPreview = () => {
    const vid = videoRef.current;
    const aud = audioRef.current;
    if (!vid || !aud || !scene || !shot) return;

    syncedCleanupRef.current?.();

    const timing = buildSceneShotTimings(scene, 0).find((e) => e.shot.id === shot.id);
    const startSec = timing ? timing.startSec : scene.startSec;
    const stopAt = timing ? timing.endSec : scene.startSec + shot.targetDurationSec;

    let cleaned = false;
    const cleanup = (pauseMedia: boolean) => {
      if (cleaned) return;
      cleaned = true;
      aud.removeEventListener('timeupdate', onAudTime);
      aud.removeEventListener('pause', onStop);
      aud.removeEventListener('ended', onStop);
      vid.removeEventListener('pause', onStop);
      vid.removeEventListener('ended', onStop);
      if (syncedCleanupRef.current === cleanup) {
        syncedCleanupRef.current = null;
      }
      if (pauseMedia) {
        aud.pause();
        vid.pause();
      }
      setPreviewingSynced(false);
      onSyncedClipPreviewChangeRef.current?.(false);
    };

    const onAudTime = () => {
      if (aud.currentTime >= stopAt) {
        cleanup(true);
      }
    };
    const onStop = () => {
      cleanup(true);
    };

    syncedCleanupRef.current = () => cleanup(true);
    aud.addEventListener('timeupdate', onAudTime);
    aud.addEventListener('pause', onStop);
    aud.addEventListener('ended', onStop);
    vid.addEventListener('pause', onStop);
    vid.addEventListener('ended', onStop);

    aud.currentTime = startSec;
    vid.currentTime = 0;
    setPreviewingSynced(true);
    onSyncedClipPreviewChangeRef.current?.(true);
    void aud.play();
    void vid.play();
  };

  return (
    <aside className="flex h-full min-h-0 flex-col gap-2.5 overflow-y-auto border-l border-[#2a3040] bg-[#141720] p-3">
      <div className="flex shrink-0 items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Preview Monitor
          </h3>
          {isKeyframePlaybackActive && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300 ring-1 ring-amber-500/35">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
              Synced
            </span>
          )}
        </div>
        {shot && scene && (
          <span className="text-[11px] font-mono-time text-slate-400">
            {scene.title} · S{shot.index + 1}
          </span>
        )}
      </div>

      {/* Clip / Keyframe mode toggle when both exist */}
      {activeClip && activeKf && (
        <div className="inline-flex w-full shrink-0 rounded-lg border border-[#2a3040] bg-[#0b0d12] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onPreviewModeChange('clip')}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
              effectiveMode === 'clip'
                ? 'bg-emerald-600/80 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Film className="h-3.5 w-3.5" />
            Clip (Take {activeClipIndex + 1})
          </button>
          <button
            type="button"
            onClick={() => onPreviewModeChange('keyframe')}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
              effectiveMode === 'keyframe'
                ? 'bg-amber-500/85 text-slate-950'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            Keyframe (KF {activeKfIndex + 1})
          </button>
        </div>
      )}

      {/* Monitor screen */}
      <div className="relative flex aspect-video w-full shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#2a3040] bg-[#0b0d12]">
        {effectiveMode === 'clip' && activeClip ? (
          <video
            key={activeClip.id}
            ref={videoRef}
            src={mediaUrl(project.id, 'clips', activeClip.filename)}
            controls
            playsInline
            className="absolute inset-0 h-full w-full object-contain"
          />
        ) : effectiveMode === 'keyframe' && activeKf ? (
          <img
            src={mediaUrl(project.id, 'keyframes', activeKf.filename)}
            alt="Shot keyframe preview"
            className="absolute inset-0 h-full w-full object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 px-6 text-center text-slate-500">
            <Film className="h-8 w-8 text-slate-600" />
            <p className="text-xs">
              {isKeyframePlaybackActive && !scene ? (
                'No scene at current playhead.'
              ) : isKeyframePlaybackActive && scene && shot && !activeKf ? (
                <>
                  No keyframe generated for {scene.title} · S{shot.index + 1} yet.
                </>
              ) : (
                <>
                  Generate a <span className="text-amber-300">keyframe</span> or{' '}
                  <span className="text-indigo-300">clip</span> to preview this shot.
                </>
              )}
            </p>
          </div>
        )}
        {isKeyframePlaybackActive && playbackTarget && playbackTarget.endSec > playbackTarget.startSec && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-1 bg-black/50">
            <div
              className="h-full bg-amber-400"
              style={{
                width: `${
                  Math.max(
                    0,
                    Math.min(
                      1,
                      ((playheadSec ?? playbackTarget.startSec) - playbackTarget.startSec) /
                        (playbackTarget.endSec - playbackTarget.startSec),
                    ),
                  ) * 100
                }%`,
              }}
            />
          </div>
        )}
      </div>

      {effectiveMode === 'clip' && activeClip && project.audio && (
        <button
          type="button"
          onClick={handleSyncedPreview}
          disabled={previewingSynced}
          className="inline-flex h-7 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/12 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
        >
          <Volume2 className="h-3.5 w-3.5" />
          {previewingSynced ? 'Playing with song…' : 'Preview with Song Audio'}
        </button>
      )}

      {/* Batch Studio Controls */}
      <div className="shrink-0 rounded-xl border border-[#2a3040] bg-[#1c202c] p-2.5">
        <div className="mb-2 flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-200">Batch Pipeline</span>
          <span className="font-mono-time text-[11px] text-slate-400">
            {stats.readyClips}/{stats.totalShots} clips
            {stats.markedReplaceClips > 0 && (
              <span className="text-amber-300"> · {stats.markedReplaceClips} to replace</span>
            )}
          </span>
        </div>

        <div className="mb-2 h-1.5 w-full overflow-hidden rounded-full bg-[#0b0d12]">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all"
            style={{
              width: `${stats.totalShots > 0 ? Math.round((stats.readyClips / stats.totalShots) * 100) : 0}%`,
            }}
          />
        </div>

        {cooldownRemainingSec > 0 && (
          <div
            role="status"
            className="mb-2 flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>Quota cooldown ({cooldownRemainingSec}s)…</span>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={onGenerateAllKeyframes}
            disabled={stats.totalShots === 0 || cooldownRemainingSec > 0}
            title={
              cooldownRemainingSec > 0 ? `Quota cooldown (${cooldownRemainingSec}s)` : undefined
            }
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-lg border border-[#2a3040] bg-[#141720] text-xs font-medium text-slate-200 transition hover:border-amber-500/60 hover:text-amber-200 disabled:opacity-40"
          >
            <ImageIcon className="h-3.5 w-3.5" />
            Generate All Keyframes ({stats.readyKfs}/{stats.totalShots})
          </button>

          <button
            type="button"
            onClick={onGenerateAllClips}
            disabled={stats.totalShots === 0 || stats.clipsToGenerate === 0 || cooldownRemainingSec > 0}
            title={
              cooldownRemainingSec > 0 ? `Quota cooldown (${cooldownRemainingSec}s)` : undefined
            }
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
          >
            <Film className="h-3.5 w-3.5" />
            {stats.markedReplaceClips > 0 && stats.missingClips > 0
              ? `Generate Missing & Marked Clips (${stats.clipsToGenerate})`
              : stats.markedReplaceClips > 0
                ? `Regenerate Marked Clips (${stats.markedReplaceClips})`
                : stats.missingClips > 0
                  ? `Generate All Missing Clips (${stats.missingClips})`
                  : 'All Clips Ready'}
          </button>

          <button
            type="button"
            onClick={onGoToExport}
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <Clapperboard className="h-3.5 w-3.5" />
            Assemble Music Video
          </button>
        </div>
      </div>

      {/* Live Job Queue */}
      <div className="flex min-h-[76px] flex-1 flex-col gap-1.5 overflow-hidden">
        <div className="flex shrink-0 items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Activity Queue
          </h4>
          {activeJobs.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[10px] text-indigo-300">
              <Loader2 className="h-3 w-3 animate-spin" /> {activeJobs.length} active
            </span>
          )}
        </div>

        {jobs.length === 0 ? (
          <p className="flex min-h-0 flex-1 items-center justify-center rounded-lg border border-dashed border-[#2a3040] px-3 py-4 text-center text-[11px] text-slate-500">
            No generation jobs yet.
          </p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-1">
            {jobs.map((j) => (
              <div
                key={j.id}
                className="shrink-0 rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {j.status === 'running' || j.status === 'queued' ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
                    ) : j.status === 'completed' ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                    )}
                    <span title={j.message} className="truncate text-slate-200">{j.message}</span>
                  </div>
                  {(j.status === 'running' || j.status === 'queued') && (
                    <button
                      type="button"
                      onClick={() => onCancelJob(j.id)}
                      title="Cancel job"
                      className="shrink-0 text-slate-500 transition hover:text-rose-400"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {(j.status === 'running' || j.status === 'queued') && (
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#1c202c]">
                    <div
                      className="h-full rounded-full bg-indigo-500 transition-all"
                      style={{ width: `${Math.max(5, Math.round(j.progress * 100))}%` }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
};
