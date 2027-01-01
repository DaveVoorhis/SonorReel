import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileText,
  FoldHorizontal,
  Mic,
  Pause,
  Play,
  Plus,
  Repeat,
  Scissors,
  SkipBack,
  SkipForward,
  SquareSplitHorizontal,
  Trash2,
  Upload,
  ZoomIn,
} from 'lucide-react';
import type { AudioPeaks, Job, Project, Scene } from '@sonorreel/shared';
import { formatTime, mediaUrl } from '../api/client';

interface AudioTimelineProps {
  project: Project;
  peaks: AudioPeaks | null;
  selectedSceneId: string | null;
  playingSceneId?: string | null;
  playheadSec: number;
  isPlaying: boolean;
  loopScene: boolean;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  jobs: Job[];
  onSeek: (sec: number) => void;
  onTogglePlay: () => void;
  onToggleLoopScene: () => void;
  onSelectScene: (sceneId: string) => void;
  onCommitScenes: (scenes: Scene[]) => void;
  onAddScene: () => void;
  onSplitAtPlayhead: () => void;
  onSplitByShots: () => void;
  isSplittingByShots?: boolean;
  onMergeWithNext: () => void;
  isMergingScenes?: boolean;
  onDeleteScene: () => void;
  onOpenImportLyrics: () => void;
  onOpenTranscribe: () => void;
  onUploadAudio: (file: File) => void;
}

export const AudioTimeline: React.FC<AudioTimelineProps> = ({
  project,
  peaks,
  selectedSceneId,
  playingSceneId = null,
  playheadSec,
  isPlaying,
  loopScene,
  audioRef,
  jobs,
  onSeek,
  onTogglePlay,
  onToggleLoopScene,
  onSelectScene,
  onCommitScenes,
  onAddScene,
  onSplitAtPlayhead,
  onSplitByShots,
  isSplittingByShots = false,
  onMergeWithNext,
  isMergingScenes = false,
  onDeleteScene,
  onOpenImportLyrics,
  onOpenTranscribe,
  onUploadAudio,
}) => {
  const [zoom, setZoom] = useState(1);
  const [dragState, setDragState] = useState<{
    index: number;
    startX: number;
    initialCutSec: number;
    minSec: number;
    maxSec: number;
    trackWidthPx: number;
    draftScenes: Scene[];
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const totalDuration = Math.max(
    4,
    project.audio?.durationSec ??
      project.scenes.reduce((max, s) => Math.max(max, s.endSec), 24),
  );

  const displayScenes = dragState ? dragState.draftScenes : project.scenes;
  const selectedSceneIndex = project.scenes.findIndex((s) => s.id === selectedSceneId);
  const selectedScene = selectedSceneIndex >= 0 ? project.scenes[selectedSceneIndex] : null;
  const nextScene =
    selectedSceneIndex >= 0 && selectedSceneIndex < project.scenes.length - 1
      ? project.scenes[selectedSceneIndex + 1]
      : null;

  const activeJobSceneIds = useMemo(() => {
    const set = new Set<string>();
    for (const j of jobs) {
      if ((j.status === 'queued' || j.status === 'running') && j.sceneId) {
        set.add(j.sceneId);
      }
    }
    return set;
  }, [jobs]);

  // Draw crisp high-DPI waveform canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 800;
    const height = canvas.clientHeight || 84;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Subtle background grid lines every 2s or 5s
    const stepSec = totalDuration > 90 ? 10 : totalDuration > 30 ? 5 : 2;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = 'rgba(148, 163, 184, 0.48)';
    for (let s = 0; s <= totalDuration; s += stepSec) {
      const x = (s / totalDuration) * width;
      if (width - x < 52) continue;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.fillText(formatTime(s), x + 3, 11);
    }

    // Center baseline
    const midY = height * 0.56;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    // Waveform peaks
    const bars = peaks?.peaks ?? [];
    if (bars.length > 0) {
      const playFrac = Math.max(0, Math.min(1, playheadSec / totalDuration));
      const maxBarH = height * 0.72;
      const barStep = width / bars.length;

      for (let i = 0; i < bars.length; i++) {
        const amp = bars[i];
        const x = i * barStep;
        const barH = Math.max(2, amp * maxBarH);
        const passed = i / bars.length <= playFrac;
        ctx.fillStyle = passed ? 'rgba(245, 158, 11, 0.85)' : 'rgba(99, 102, 241, 0.52)';
        ctx.fillRect(x, midY - barH / 2, Math.max(1.2, barStep * 0.75), barH);
      }

      // Beat / energy peak ticks
      if (peaks?.energyMarkers) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.45)';
        for (const t of peaks.energyMarkers) {
          const x = (t / totalDuration) * width;
          ctx.fillRect(x, height - 6, 1.5, 6);
        }
      }
    } else {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.font = '12px sans-serif';
      ctx.fillText('Upload an audio file to render waveform', 16, midY + 4);
    }

    // Playhead line
    const px = Math.max(0, Math.min(width, (playheadSec / totalDuration) * width));
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
    ctx.stroke();

    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.moveTo(px - 5, 0);
    ctx.lineTo(px + 5, 0);
    ctx.lineTo(px, 7);
    ctx.closePath();
    ctx.fill();
  }, [peaks, playheadSec, totalDuration, zoom]);

  // Drag handle pointer listeners for adjusting adjacent scene boundaries
  useEffect(() => {
    if (!dragState) return;
    const handleMove = (e: MouseEvent) => {
      const dx = e.clientX - dragState.startX;
      const deltaSec = (dx / dragState.trackWidthPx) * totalDuration;
      const clamped = Math.max(
        dragState.minSec,
        Math.min(dragState.maxSec, Math.round((dragState.initialCutSec + deltaSec) * 10) / 10),
      );
      const next = dragState.draftScenes.map((s, idx) => {
        if (idx === dragState.index) return { ...s, endSec: clamped };
        if (idx === dragState.index + 1) return { ...s, startSec: clamped };
        return s;
      });
      setDragState((prev) => (prev ? { ...prev, draftScenes: next } : null));
    };
    const handleUp = () => {
      if (dragState) {
        onCommitScenes(dragState.draftScenes);
      }
      setDragState(null);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [dragState, totalDuration, onCommitScenes]);

  useEffect(() => {
    if (!isPlaying || zoom <= 1) return;
    const container = scrollContainerRef.current;
    const track = trackRef.current;
    if (!container || !track || totalDuration <= 0) return;

    const px = (playheadSec / totalDuration) * track.clientWidth;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth - 24;
    if (px < viewLeft || px > viewRight) {
      container.scrollTo({
        left: Math.max(0, px - container.clientWidth * 0.25),
        behavior: 'smooth',
      });
    }
  }, [isPlaying, playheadSec, totalDuration, zoom]);

  const handleWaveformClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(frac * totalDuration);
  };

  const sceneStatusStyle = (scene: Scene, isSelected: boolean, isPlayingScene = false): string => {
    const isBusy = activeJobSceneIds.has(scene.id);
    const totalShots = scene.shots.length;
    const readyClips = scene.shots.filter(
      (sh) => sh.activeClipTakeId && sh.clipTakes.some((t) => t.id === sh.activeClipTakeId),
    ).length;
    const markedReplace = scene.shots.filter(
      (sh) =>
        sh.replaceClip &&
        sh.activeClipTakeId &&
        sh.clipTakes.some((t) => t.id === sh.activeClipTakeId),
    ).length;
    const readyKfs = scene.shots.filter(
      (sh) => sh.activeKeyframeTakeId && sh.keyframeTakes.some((t) => t.id === sh.activeKeyframeTakeId),
    ).length;

    let base = 'bg-[#1c202c] border-[#2e3548]';
    if (isBusy) base = 'bg-indigo-950/70 border-indigo-400/70';
    else if (markedReplace > 0) base = 'bg-amber-950/45 border-amber-500/55';
    else if (totalShots > 0 && readyClips === totalShots) base = 'bg-emerald-950/55 border-emerald-500/50';
    else if (totalShots > 0 && readyKfs === totalShots) base = 'bg-amber-950/45 border-amber-500/45';

    return `${base} ${
      isSelected
        ? 'ring-2 ring-amber-400/90 border-amber-400 z-10'
        : isPlayingScene
          ? 'ring-1 ring-sky-400/80 border-sky-400/70 z-10'
          : 'hover:border-slate-400'
    }`;
  };

  return (
    <section className="flex shrink-0 flex-col gap-2 border-b border-[#2a3040] bg-[#141720] px-4 py-3">
      {/* Hidden native audio element driving playback */}
      {project.audio && (
        <audio
          ref={audioRef}
          src={mediaUrl(project.id, 'audio', project.audio.filename)}
          preload="metadata"
        />
      )}

      {/* Transport & Timeline Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSeek(Math.max(0, playheadSec - 5))}
            disabled={!project.audio}
            aria-label="Skip back 5 seconds"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#2a3040] bg-[#1c202c] text-slate-300 transition hover:text-white disabled:opacity-40"
          >
            <SkipBack className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!project.audio}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="flex h-8 w-9 items-center justify-center rounded-lg bg-amber-500 text-slate-950 shadow-sm transition hover:bg-amber-400 disabled:opacity-40"
          >
            {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
          </button>

          <button
            type="button"
            onClick={() => onSeek(Math.min(totalDuration, playheadSec + 5))}
            disabled={!project.audio}
            aria-label="Skip forward 5 seconds"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#2a3040] bg-[#1c202c] text-slate-300 transition hover:text-white disabled:opacity-40"
          >
            <SkipForward className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={onToggleLoopScene}
            title="Loop selected scene during playback"
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition ${
              loopScene
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                : 'border-[#2a3040] bg-[#1c202c] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            Loop
          </button>

          <div className="ml-1 rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-1 text-xs font-mono-time">
            <span className="text-amber-400">{formatTime(playheadSec)}</span>
            <span className="mx-1.5 text-slate-600">/</span>
            <span className="text-slate-400">{formatTime(totalDuration)}</span>
          </div>

          {project.audio ? (
            <span className="hidden truncate text-xs text-slate-400 xl:inline max-w-[200px]">
              {project.audio.originalName}
            </span>
          ) : (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,video/mp4,.mp3,.wav,.flac,.m4a,.mp4,.ogg,.aac,.opus,.mov,.webm"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUploadAudio(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white transition hover:bg-indigo-500"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Audio
              </button>
            </>
          )}
        </div>

        {/* Scene editing actions & zoom */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onAddScene}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2a3040] bg-[#1c202c] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/60 hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Scene
          </button>

          <button
            type="button"
            onClick={onSplitAtPlayhead}
            title="Split scene at current playhead (Shortcut: S)"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2a3040] bg-[#1c202c] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-amber-500/60 hover:text-amber-200"
          >
            <Scissors className="h-3.5 w-3.5" />
            Split (S)
          </button>

          <button
            type="button"
            onClick={onSplitByShots}
            disabled={!selectedScene || selectedScene.shots.length < 2 || isSplittingByShots || isMergingScenes}
            title={
              selectedScene && selectedScene.shots.length >= 2
                ? `Split "${selectedScene.title}" into ${selectedScene.shots.length} scenes (1 shot each)`
                : 'Select a scene with 2 or more shots to split into 1-shot scenes'
            }
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2a3040] bg-[#1c202c] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-amber-500/60 hover:text-amber-200 disabled:opacity-40"
          >
            <SquareSplitHorizontal className="h-3.5 w-3.5" />
            Split Shots
          </button>

          <button
            type="button"
            onClick={onMergeWithNext}
            disabled={!selectedScene || !nextScene || isMergingScenes || isSplittingByShots}
            title={
              selectedScene && nextScene
                ? `Combine "${selectedScene.title}" and "${nextScene.title}" into 1 scene (${selectedScene.shots.length + nextScene.shots.length} shots)`
                : 'Select a scene with a following scene to combine into one scene'
            }
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2a3040] bg-[#1c202c] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/60 hover:text-indigo-200 disabled:opacity-40"
          >
            <FoldHorizontal className="h-3.5 w-3.5" />
            Merge Next
          </button>

          <button
            type="button"
            onClick={onOpenTranscribe}
            disabled={!project.audio}
            title="Auto-transcribe vocals to time-aligned lyrics & draft scene prompts"
            className="inline-flex h-7 items-center gap-1 rounded-md border border-indigo-500/45 bg-indigo-500/15 px-2.5 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-40"
          >
            <Mic className="h-3.5 w-3.5" />
            Auto-Transcribe
          </button>

          <button
            type="button"
            onClick={onOpenImportLyrics}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2a3040] bg-[#1c202c] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-indigo-500/60 hover:text-white"
          >
            <FileText className="h-3.5 w-3.5" />
            Import Lyrics / LRC
          </button>

          <button
            type="button"
            onClick={onDeleteScene}
            disabled={!selectedSceneId || project.scenes.length <= 1}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#2a3040] bg-[#1c202c] px-2 text-[11px] font-medium text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-35"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>

          <div className="ml-2 hidden items-center gap-1.5 sm:flex">
            <ZoomIn className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="range"
              min={1}
              max={6}
              step={0.5}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              aria-label="Timeline zoom"
              className="w-20 accent-amber-500"
            />
            <span className="w-7 text-[10px] font-mono-time text-slate-400">{zoom.toFixed(1)}x</span>
          </div>
        </div>
      </div>

      {/* Scrollable Waveform + Aligned Scene Track */}
      <div
        ref={scrollContainerRef}
        className="relative overflow-x-auto rounded-xl border border-[#2a3040] bg-[#0b0d12] p-2"
      >
        <div style={{ width: `${zoom * 100}%`, minWidth: '100%' }} className="flex flex-col gap-1.5">
          <canvas
            ref={canvasRef}
            onClick={handleWaveformClick}
            className="block h-[76px] w-full cursor-pointer rounded-lg bg-[#0e1118]"
          />

          {/* Scene Blocks */}
          <div ref={trackRef} className="relative h-[54px] w-full select-none">
            {displayScenes.map((scene, idx) => {
              const leftPct = (scene.startSec / totalDuration) * 100;
              const widthPct = Math.max(0.5, ((scene.endSec - scene.startSec) / totalDuration) * 100);
              const isSelected = scene.id === selectedSceneId;
              const isBusy = activeJobSceneIds.has(scene.id);
              const readyClips = scene.shots.filter(
                (sh) => sh.activeClipTakeId && sh.clipTakes.some((t) => t.id === sh.activeClipTakeId),
              ).length;
              const markedReplace = scene.shots.filter(
                (sh) =>
                  sh.replaceClip &&
                  sh.activeClipTakeId &&
                  sh.clipTakes.some((t) => t.id === sh.activeClipTakeId),
              ).length;

              return (
                <React.Fragment key={scene.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectScene(scene.id);
                      onSeek(scene.startSec);
                    }}
                    style={{ left: `${leftPct}%`, width: `calc(${widthPct}% - 2px)` }}
                    className={`absolute top-0 flex h-full flex-col justify-between overflow-hidden rounded-lg border px-2 py-1 text-left transition ${sceneStatusStyle(scene, isSelected, scene.id === playingSceneId)}`}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="truncate text-[11px] font-semibold text-slate-100">
                        {idx + 1}. {scene.title}
                      </span>
                      <span className="shrink-0 flex items-center gap-1 rounded bg-black/40 px-1 text-[9px] font-mono-time text-slate-300">
                        {isBusy ? '…' : `${readyClips}/${scene.shots.length}`}
                        {!isBusy && markedReplace > 0 && (
                          <span
                            title={`${markedReplace} clip(s) marked to replace`}
                            className="text-amber-300"
                          >
                            ↻{markedReplace}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="truncate text-[10px] text-slate-400">
                        {scene.lyrics ? scene.lyrics.split('\n')[0] : `${(scene.endSec - scene.startSec).toFixed(1)}s`}
                      </span>
                      <span className="shrink-0 text-[9px] font-mono-time text-slate-500">
                        {(scene.endSec - scene.startSec).toFixed(1)}s
                      </span>
                    </div>
                  </button>

                  {/* Draggable divider handle between adjacent scenes */}
                  {idx < displayScenes.length - 1 && (
                    <div
                      title="Drag to adjust cut timing"
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        const trackW = trackRef.current?.clientWidth || 800;
                        const nextScene = displayScenes[idx + 1];
                        setDragState({
                          index: idx,
                          startX: e.clientX,
                          initialCutSec: scene.endSec,
                          minSec: Math.round((scene.startSec + 1.0) * 10) / 10,
                          maxSec: Math.round((nextScene.endSec - 1.0) * 10) / 10,
                          trackWidthPx: trackW,
                          draftScenes: displayScenes,
                        });
                      }}
                      style={{ left: `calc(${(scene.endSec / totalDuration) * 100}% - 5px)` }}
                      className="group absolute top-0 z-20 flex h-full w-[10px] cursor-col-resize items-center justify-center"
                    >
                      <div className="h-7 w-[2px] rounded-full bg-slate-500/40 transition group-hover:bg-amber-400" />
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
};
