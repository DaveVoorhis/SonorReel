import React, { useMemo, useRef, useState } from 'react';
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
import type { Job, Project, Scene, Shot } from '@sonorreel/shared';
import { mediaUrl } from '../api/client';

interface PreviewMonitorProps {
  project: Project;
  scene: Scene | null;
  shot: Shot | null;
  jobs: Job[];
  audioRef: React.RefObject<HTMLAudioElement | null>;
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
  onGenerateAllKeyframes,
  onGenerateAllClips,
  onGoToExport,
  onCancelJob,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [previewingSynced, setPreviewingSynced] = useState(false);

  const activeClip = shot?.clipTakes.find((t) => t.id === shot.activeClipTakeId);
  const activeKf = shot?.keyframeTakes.find((t) => t.id === shot.activeKeyframeTakeId);

  const stats = useMemo(() => {
    let totalShots = 0;
    let readyKfs = 0;
    let readyClips = 0;
    for (const s of project.scenes) {
      for (const sh of s.shots) {
        totalShots += 1;
        if (sh.activeKeyframeTakeId && sh.keyframeTakes.some((t) => t.id === sh.activeKeyframeTakeId)) readyKfs += 1;
        if (sh.activeClipTakeId && sh.clipTakes.some((t) => t.id === sh.activeClipTakeId)) readyClips += 1;
      }
    }
    return { totalShots, readyKfs, readyClips };
  }, [project.scenes]);

  const activeJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  const recentJobs = jobs.slice(0, 6);

  const handleSyncedPreview = () => {
    const vid = videoRef.current;
    const aud = audioRef.current;
    if (!vid || !aud || !scene || !shot) return;

    const offsetBeforeShot = scene.shots
      .slice(0, shot.index)
      .reduce((sum, s) => sum + s.targetDurationSec, 0);
    const startSec = scene.startSec + offsetBeforeShot;

    aud.currentTime = startSec;
    vid.currentTime = 0;
    setPreviewingSynced(true);
    void aud.play();
    void vid.play();

    const stopAt = startSec + shot.targetDurationSec;
    const onTime = () => {
      if (aud.currentTime >= stopAt) {
        aud.pause();
        vid.pause();
        setPreviewingSynced(false);
        aud.removeEventListener('timeupdate', onTime);
      }
    };
    aud.addEventListener('timeupdate', onTime);
    vid.onpause = () => setPreviewingSynced(false);
  };

  return (
    <aside className="flex h-full flex-col gap-3 overflow-y-auto border-l border-[#2a3040] bg-[#141720] p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Preview Monitor
        </h3>
        {shot && scene && (
          <span className="text-[11px] font-mono-time text-slate-400">
            {scene.title} · S{shot.index + 1}
          </span>
        )}
      </div>

      {/* Monitor screen */}
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border border-[#2a3040] bg-[#0b0d12]">
        {activeClip ? (
          <video
            key={activeClip.id}
            ref={videoRef}
            src={mediaUrl(project.id, 'clips', activeClip.filename)}
            controls
            playsInline
            className="h-full w-full object-contain"
          />
        ) : activeKf ? (
          <img
            key={activeKf.id}
            src={mediaUrl(project.id, 'keyframes', activeKf.filename)}
            alt="Shot keyframe preview"
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 px-6 text-center text-slate-500">
            <Film className="h-8 w-8 text-slate-600" />
            <p className="text-xs">
              Generate a <span className="text-amber-300">keyframe</span> or{' '}
              <span className="text-indigo-300">clip</span> to preview this shot.
            </p>
          </div>
        )}
      </div>

      {activeClip && project.audio && (
        <button
          type="button"
          onClick={handleSyncedPreview}
          disabled={previewingSynced}
          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/12 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
        >
          <Volume2 className="h-3.5 w-3.5" />
          {previewingSynced ? 'Playing with song…' : 'Preview with Song Audio'}
        </button>
      )}

      {/* Batch Studio Controls */}
      <div className="rounded-xl border border-[#2a3040] bg-[#1c202c] p-3">
        <div className="mb-2.5 flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-200">Batch Pipeline</span>
          <span className="font-mono-time text-[11px] text-slate-400">
            {stats.readyClips}/{stats.totalShots} clips
          </span>
        </div>

        <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-[#0b0d12]">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all"
            style={{
              width: `${stats.totalShots > 0 ? Math.round((stats.readyClips / stats.totalShots) * 100) : 0}%`,
            }}
          />
        </div>

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={onGenerateAllKeyframes}
            disabled={stats.totalShots === 0}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-[#2a3040] bg-[#141720] text-xs font-medium text-slate-200 transition hover:border-amber-500/60 hover:text-amber-200 disabled:opacity-40"
          >
            <ImageIcon className="h-3.5 w-3.5" />
            Generate All Keyframes ({stats.readyKfs}/{stats.totalShots})
          </button>

          <button
            type="button"
            onClick={onGenerateAllClips}
            disabled={stats.totalShots === 0}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
          >
            <Film className="h-3.5 w-3.5" />
            Generate All Missing Clips
          </button>

          <button
            type="button"
            onClick={onGoToExport}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <Clapperboard className="h-3.5 w-3.5" />
            Assemble Music Video
          </button>
        </div>
      </div>

      {/* Live Job Queue */}
      <div className="flex flex-1 flex-col gap-2">
        <div className="flex items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Activity Queue
          </h4>
          {activeJobs.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[10px] text-indigo-300">
              <Loader2 className="h-3 w-3 animate-spin" /> {activeJobs.length} active
            </span>
          )}
        </div>

        {recentJobs.length === 0 ? (
          <p className="rounded-lg border border-dashed border-[#2a3040] px-3 py-4 text-center text-[11px] text-slate-500">
            No generation jobs yet.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {recentJobs.map((j) => (
              <div
                key={j.id}
                className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-[11px]"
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
                    <span className="truncate text-slate-200">{j.message}</span>
                  </div>
                  {(j.status === 'running' || j.status === 'queued') && (
                    <button
                      type="button"
                      onClick={() => onCancelJob(j.id)}
                      title="Cancel job"
                      className="text-slate-500 transition hover:text-rose-400"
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
