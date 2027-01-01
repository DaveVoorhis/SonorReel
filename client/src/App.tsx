import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clapperboard, Film, Layers, Palette, Plus } from 'lucide-react';
import {
  estimateProjectCost,
  hasAnyGeneratedKeyframes,
  resolveCurrencyRate,
  resolvePlaybackPosition,
  type AssembleOptions,
  type AssetRef,
  type AssetScope,
  type AssetType,
  type AudioPeaks,
  type FxRatesPayload,
  type Job,
  type Project,
  type ProjectSummary,
  type PublicSettings,
  type RateLimitState,
  type Scene,
  type StyleBible,
} from '@sonorreel/shared';
import { api, useProjectEvents, useSessionStream } from './api/client';
import { AudioTimeline } from './components/AudioTimeline';
import { ExportView } from './components/ExportView';
import { Header, type StudioTab } from './components/Header';
import {
  CreateProjectModal,
  DeleteProjectModal,
  ImportLyricsModal,
  SettingsModal,
} from './components/Modals';
import { PreviewMonitor } from './components/PreviewMonitor';
import { SceneEditor } from './components/SceneEditor';
import { StyleCastView } from './components/StyleCastView';
import { TranscribeModal } from './components/TranscribeModal';

export function App() {
  useSessionStream();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  const [sharedAssets, setSharedAssets] = useState<AssetRef[]>([]);
  const [peaks, setPeaks] = useState<AudioPeaks | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [fxRates, setFxRates] = useState<FxRatesPayload | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [rateLimit, setRateLimit] = useState<RateLimitState>({ cooldownUntilMs: 0, reason: '' });
  const [cooldownNowMs, setCooldownNowMs] = useState(() => Date.now());

  const [activeTab, setActiveTab] = useState<StudioTab>('timeline');
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [previewMediaMode, setPreviewMediaMode] = useState<'clip' | 'keyframe'>('clip');

  const [playheadSec, setPlayheadSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopScene, setLoopScene] = useState(false);
  const [isSyncedClipPreview, setIsSyncedClipPreview] = useState(false);

  const [showNewModal, setShowNewModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showTranscribeModal, setShowTranscribeModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isSplittingByShots, setIsSplittingByShots] = useState(false);
  const [isMergingScenes, setIsMergingScenes] = useState(false);
  const [toast, setToast] = useState<{ kind: 'error' | 'info'; message: string } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeProjectRef = useRef<Project | null>(activeProject);
  activeProjectRef.current = activeProject;
  const selectedSceneIdRef = useRef<string | null>(selectedSceneId);
  selectedSceneIdRef.current = selectedSceneId;
  const selectedShotIdRef = useRef<string | null>(selectedShotId);
  selectedShotIdRef.current = selectedShotId;
  const loopSceneRef = useRef(loopScene);
  loopSceneRef.current = loopScene;
  const syncedClipPreviewRef = useRef(false);
  const isEditingDraftRef = useRef<(() => boolean) | null>(null);
  const splittingByShotsRef = useRef(false);
  const mergingScenesRef = useRef(false);
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingSavesRef = useRef(0);
  const flushDraftRef = useRef<(() => Promise<void>) | null>(null);

  const enqueueSave = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    pendingSavesRef.current += 1;
    const next = saveChainRef.current.then(fn, fn);
    saveChainRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    return next.finally(() => {
      pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
    });
  }, []);

  const flushPendingSaves = useCallback(async (): Promise<void> => {
    if (flushDraftRef.current) {
      await flushDraftRef.current();
    }
    await saveChainRef.current;
  }, []);

  const showError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setToast({ kind: 'error', message: msg });
    setTimeout(() => setToast((t) => (t?.message === msg ? null : t)), 5000);
  }, []);

  const showInfo = useCallback((message: string) => {
    setToast({ kind: 'info', message });
    setTimeout(() => setToast((t) => (t?.message === message ? null : t)), 3500);
  }, []);

  const loadProject = useCallback(async (id: string) => {
    try {
      const [proj, jobList] = await Promise.all([api.getProject(id), api.listJobs(id)]);
      if (activeProjectRef.current?.id !== proj.id) {
        setPlayheadSec(0);
        setIsPlaying(false);
        syncedClipPreviewRef.current = false;
        setIsSyncedClipPreview(false);
      }
      setActiveProject(proj);
      setJobs(jobList);
      setSelectedSceneId((prev) =>
        prev && proj.scenes.some((s) => s.id === prev) ? prev : proj.scenes[0]?.id ?? null,
      );
      if (proj.audio) {
        api.getPeaks(id).then(setPeaks).catch(() => setPeaks(null));
      } else {
        setPeaks(null);
      }
    } catch (err) {
      showError(err);
    }
  }, [showError]);

  const refreshProjectsList = useCallback(async () => {
    try {
      const list = await api.listProjects();
      setProjects(list);
      return list;
    } catch (err) {
      showError(err);
      return [];
    }
  }, [showError]);

  const refreshSharedAssets = useCallback(async () => {
    try {
      const list = await api.listSharedAssets();
      setSharedAssets(list);
      return list;
    } catch (err) {
      showError(err);
      return [];
    }
  }, [showError]);

  useEffect(() => {
    void (async () => {
      try {
        const [s, list, shared] = await Promise.all([
          api.getSettings(),
          api.listProjects(),
          api.listSharedAssets(),
        ]);
        setSettings(s);
        setProjects(list);
        setSharedAssets(shared);
        api
          .getFxRates(false, s.displayCurrency !== 'USD' ? s.displayCurrency : undefined)
          .then(setFxRates)
          .catch(() => {});
        api.getRateLimit().then(setRateLimit).catch(() => {});
        if (list.length > 0) {
          await loadProject(list[0].id);
        }
      } catch (err) {
        showError(err);
      }
    })();
  }, [loadProject, showError]);

  // Real-time SSE updates for jobs & project changes
  const handleJobEvent = useCallback((job: Job) => {
    setJobs((prev) => {
      const idx = prev.findIndex((j) => j.id === job.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = job;
        return next;
      }
      return [job, ...prev].slice(0, 60);
    });
    if (job.status === 'completed' && job.shotId && job.shotId === selectedShotIdRef.current) {
      if (job.type === 'keyframe') setPreviewMediaMode('keyframe');
      else if (job.type === 'clip') setPreviewMediaMode('clip');
    }
  }, []);

  const handleProjectChanged = useCallback(() => {
    const projectId = activeProjectRef.current?.id;
    if (!projectId || pendingSavesRef.current > 0) return;
    void api.getProject(projectId).then((proj) => {
      if (pendingSavesRef.current > 0) return;
      const current = activeProjectRef.current;
      if (!current || current.id !== proj.id) return;
      if (current.updatedAt && proj.updatedAt < current.updatedAt) return;
      activeProjectRef.current = proj;
      setActiveProject(proj);
      void refreshProjectsList();
      void refreshSharedAssets();
    });
  }, [refreshProjectsList, refreshSharedAssets]);

  useProjectEvents(activeProject?.id ?? null, handleJobEvent, handleProjectChanged, setRateLimit);

  useEffect(() => {
    if (rateLimit.cooldownUntilMs <= Date.now()) return;
    setCooldownNowMs(Date.now());
    const timer = setInterval(() => {
      const now = Date.now();
      setCooldownNowMs(now);
      if (now >= rateLimit.cooldownUntilMs) {
        clearInterval(timer);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [rateLimit.cooldownUntilMs]);

  const cooldownRemainingSec =
    rateLimit.cooldownUntilMs > cooldownNowMs
      ? Math.max(1, Math.ceil((rateLimit.cooldownUntilMs - cooldownNowMs) / 1_000))
      : 0;

  // Sync selected shot whenever selected scene changes
  const selectedScene = useMemo(
    () => activeProject?.scenes.find((s) => s.id === selectedSceneId) ?? activeProject?.scenes[0] ?? null,
    [activeProject, selectedSceneId],
  );
  const selectedSceneRef = useRef<Scene | null>(selectedScene);
  selectedSceneRef.current = selectedScene;
  const hasAnyKeyframes = useMemo(
    () => (activeProject ? hasAnyGeneratedKeyframes(activeProject.scenes) : false),
    [activeProject],
  );
  const hasAnyKeyframesRef = useRef(hasAnyKeyframes);
  hasAnyKeyframesRef.current = hasAnyKeyframes;

  useEffect(() => {
    if (!selectedScene) {
      setSelectedShotId(null);
      return;
    }
    if (!selectedShotId || !selectedScene.shots.some((sh) => sh.id === selectedShotId)) {
      setSelectedShotId(selectedScene.shots[0]?.id ?? null);
    }
  }, [selectedScene, selectedShotId]);

  const selectedShot = useMemo(
    () => selectedScene?.shots.find((sh) => sh.id === selectedShotId) ?? selectedScene?.shots[0] ?? null,
    [selectedScene, selectedShotId],
  );

  const handleSyncedClipPreviewChange = useCallback((active: boolean) => {
    syncedClipPreviewRef.current = active;
    setIsSyncedClipPreview(active);
  }, []);

  const syncSelectionToPlayback = useCallback((timeSec: number) => {
    const project = activeProjectRef.current;
    if (!project || syncedClipPreviewRef.current || !hasAnyKeyframesRef.current) return;

    const isLooping = loopSceneRef.current;
    const currentSelectedScene = selectedSceneRef.current;
    const constrainedSceneId =
      isLooping && currentSelectedScene && timeSec >= currentSelectedScene.startSec
        ? currentSelectedScene.id
        : null;
    const target = resolvePlaybackPosition(project.scenes, timeSec, { constrainedSceneId });
    if (!target) return;

    const isEditing = isEditingDraftRef.current?.() ?? false;
    if (isEditing) return;

    if (!isLooping && target.scene.id !== selectedSceneIdRef.current) {
      selectedSceneIdRef.current = target.scene.id;
      setSelectedSceneId(target.scene.id);
    }

    const activeSceneId = isLooping ? currentSelectedScene?.id : target.scene.id;
    if (
      target.shot &&
      target.scene.id === activeSceneId &&
      target.shot.id !== selectedShotIdRef.current
    ) {
      selectedShotIdRef.current = target.shot.id;
      setSelectedShotId(target.shot.id);
    }
  }, []);

  // Audio playback events, scene looping & keyframe-synced progression
  useEffect(() => {
    if (activeTab !== 'timeline') {
      setIsPlaying(false);
      syncedClipPreviewRef.current = false;
      setIsSyncedClipPreview(false);
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;

    let rafId: number | null = null;
    let lastUiUpdateMs = 0;
    let lastTargetKey = '';

    const stopRaf = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const handleActivePlayback = (forceUiUpdate: boolean) => {
      if (audio.paused || audio.ended) return;

      let t = audio.currentTime;
      let shouldForce = forceUiUpdate;

      if (loopSceneRef.current && selectedSceneRef.current && t >= selectedSceneRef.current.endSec) {
        t = selectedSceneRef.current.startSec;
        audio.currentTime = t;
        lastTargetKey = '';
        shouldForce = true;
      }

      const project = activeProjectRef.current;
      if (project && !syncedClipPreviewRef.current && hasAnyKeyframesRef.current) {
        const isLooping = loopSceneRef.current;
        const currentSelectedScene = selectedSceneRef.current;
        const constrainedSceneId =
          isLooping && currentSelectedScene && t >= currentSelectedScene.startSec
            ? currentSelectedScene.id
            : null;
        const target = resolvePlaybackPosition(project.scenes, t, { constrainedSceneId });
        const targetKey = target ? `${target.scene.id}:${target.shot?.id ?? ''}` : '';
        if (targetKey !== lastTargetKey) {
          lastTargetKey = targetKey;
          syncSelectionToPlayback(t);
          shouldForce = true;
        }
      }

      const now = performance.now();
      if (shouldForce || now - lastUiUpdateMs >= 33) {
        lastUiUpdateMs = now;
        setPlayheadSec(t);
      }
    };

    const tick = () => {
      rafId = null;
      if (audio.paused || audio.ended) return;
      handleActivePlayback(false);
      rafId = requestAnimationFrame(tick);
    };

    const startRaf = () => {
      if (rafId === null) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onTimeUpdate = () => {
      if (!audio.paused && !audio.ended) {
        handleActivePlayback(false);
      } else {
        setPlayheadSec(audio.currentTime);
      }
    };
    const onSeeked = () => {
      if (!audio.paused && !audio.ended) {
        lastTargetKey = '';
        handleActivePlayback(true);
      } else {
        setPlayheadSec(audio.currentTime);
      }
    };
    const onPlay = () => {
      setIsPlaying(true);
      lastTargetKey = '';
      if (!syncedClipPreviewRef.current && hasAnyKeyframesRef.current) {
        setPreviewMediaMode('keyframe');
      }
      handleActivePlayback(true);
      startRaf();
    };
    const onPause = () => {
      stopRaf();
      setIsPlaying(false);
      setPlayheadSec(audio.currentTime);
    };
    const onEnded = () => {
      stopRaf();
      setIsPlaying(false);
      setPlayheadSec(audio.currentTime);
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('seeked', onSeeked);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);

    if (!audio.paused && !audio.ended) {
      setIsPlaying(true);
      handleActivePlayback(true);
      startRaf();
    }

    return () => {
      stopRaf();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('seeked', onSeeked);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
    };
  }, [activeTab, activeProject?.id, activeProject?.audio?.filename, syncSelectionToPlayback]);

  const isKeyframePlaybackActive = isPlaying && !isSyncedClipPreview && hasAnyKeyframes;

  const playbackTarget = useMemo(() => {
    if (!isKeyframePlaybackActive || !activeProject) return null;
    const constrainedSceneId =
      loopScene && selectedScene && playheadSec >= selectedScene.startSec
        ? selectedScene.id
        : null;
    return resolvePlaybackPosition(activeProject.scenes, playheadSec, { constrainedSceneId });
  }, [isKeyframePlaybackActive, activeProject, loopScene, selectedScene, playheadSec]);

  const monitorScene = isKeyframePlaybackActive ? (playbackTarget?.scene ?? null) : selectedScene;
  const monitorShot = isKeyframePlaybackActive ? (playbackTarget?.shot ?? null) : selectedShot;

  const playingSceneId = useMemo(
    () =>
      isPlaying && activeProject
        ? (resolvePlaybackPosition(activeProject.scenes, playheadSec)?.scene.id ?? null)
        : null,
    [isPlaying, activeProject, playheadSec],
  );

  const handleSeek = useCallback((sec: number) => {
    setPlayheadSec(sec);
    if (audioRef.current) {
      audioRef.current.currentTime = sec;
    }
  }, []);

  const handleTogglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play();
    } else {
      audio.pause();
    }
  }, []);

  const commitScenes = useCallback(
    async (scenes: Scene[]): Promise<Project | null> =>
      enqueueSave(async () => {
        const current = activeProjectRef.current;
        if (!current) return null;
        try {
          const optimistic = { ...current, scenes };
          activeProjectRef.current = optimistic;
          setActiveProject(optimistic);
          const updated = await api.saveScenes(current.id, scenes);
          activeProjectRef.current = updated;
          setActiveProject(updated);
          return updated;
        } catch (err) {
          showError(err);
          return null;
        }
      }),
    [enqueueSave, showError],
  );

  const handleSplitAtPlayhead = useCallback(() => {
    if (!activeProject) return;
    const idx = activeProject.scenes.findIndex(
      (s) => playheadSec > s.startSec + 0.8 && playheadSec < s.endSec - 0.8,
    );
    if (idx < 0) {
      showInfo('Move playhead at least 0.8s inside a scene to split.');
      return;
    }
    const target = activeProject.scenes[idx];
    const cut = Math.round(playheadSec * 10) / 10;
    const newScene: Scene = {
      ...target,
      id: `sc-${Date.now().toString(36)}`,
      title: `${target.title} (Part 2)`,
      startSec: cut,
      endSec: target.endSec,
      transitionIn: 'crossfade',
      transitionDurationSec: 0.5,
      transitionOut: target.transitionOut ?? 'none',
      transitionOutDurationSec: target.transitionOutDurationSec ?? 0,
      shots: [],
    };
    const next = [...activeProject.scenes];
    next[idx] = {
      ...target,
      endSec: cut,
      transitionOut: 'none',
      transitionOutDurationSec: 0,
    };
    next.splice(idx + 1, 0, newScene);
    setSelectedSceneId(newScene.id);
    void commitScenes(next);
  }, [activeProject, playheadSec, commitScenes, showInfo]);

  const handleSplitSceneByShots = useCallback(
    async (sceneId?: string) => {
      if (splittingByShotsRef.current || mergingScenesRef.current) return;
      splittingByShotsRef.current = true;
      setIsSplittingByShots(true);
      try {
        await flushPendingSaves();
        const current = activeProjectRef.current;
        const targetId = sceneId ?? selectedSceneId ?? current?.scenes[0]?.id;
        const target = current?.scenes.find((s) => s.id === targetId);
        if (!current || !target) return;
        if (target.shots.length < 2) {
          showInfo('Select a scene with 2 or more shots to split into 1-shot scenes.');
          return;
        }
        await enqueueSave(async () => {
          try {
            const updated = await api.splitSceneByShots(current.id, target.id);
            activeProjectRef.current = updated;
            setActiveProject(updated);
            setSelectedSceneId(target.id);
            void refreshProjectsList();
            showInfo(
              `Split "${target.title || 'Scene'}" into ${target.shots.length} scenes (1 shot each).`,
            );
          } catch (err) {
            showError(err);
          }
        });
      } finally {
        splittingByShotsRef.current = false;
        setIsSplittingByShots(false);
      }
    },
    [flushPendingSaves, selectedSceneId, enqueueSave, refreshProjectsList, showInfo, showError],
  );

  const handleMergeWithNextScene = useCallback(
    async (sceneId?: string) => {
      if (mergingScenesRef.current || splittingByShotsRef.current) return;
      mergingScenesRef.current = true;
      setIsMergingScenes(true);
      try {
        await flushPendingSaves();
        const current = activeProjectRef.current;
        const targetId = sceneId ?? selectedSceneId ?? current?.scenes[0]?.id;
        if (!current || !targetId) return;
        const idx = current.scenes.findIndex((s) => s.id === targetId);
        if (idx < 0) return;
        if (idx >= current.scenes.length - 1) {
          showInfo('Select a scene with a following scene to merge into one scene.');
          return;
        }
        const first = current.scenes[idx];
        const second = current.scenes[idx + 1];
        await enqueueSave(async () => {
          try {
            const updated = await api.mergeSceneWithNext(current.id, first.id, second.id);
            activeProjectRef.current = updated;
            setActiveProject(updated);
            setSelectedSceneId(first.id);
            void refreshProjectsList();
            const merged = updated.scenes.find((s) => s.id === first.id);
            showInfo(
              `Merged "${first.title || 'Scene'}" and "${second.title || 'Scene'}" into 1 scene (${merged?.shots.length ?? first.shots.length + second.shots.length} shots).`,
            );
          } catch (err) {
            showError(err);
          }
        });
      } finally {
        mergingScenesRef.current = false;
        setIsMergingScenes(false);
      }
    },
    [flushPendingSaves, selectedSceneId, enqueueSave, refreshProjectsList, showInfo, showError],
  );

  // Keyboard shortcuts: Space (play/pause) and S (split at playhead)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space' && activeProject?.audio) {
        e.preventDefault();
        handleTogglePlay();
      } else if ((e.key === 's' || e.key === 'S') && activeTab === 'timeline' && activeProject) {
        e.preventDefault();
        handleSplitAtPlayhead();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeProject, activeTab, handleTogglePlay, handleSplitAtPlayhead]);

  const handleCreateProject = async (name: string, audioFile: File | null) => {
    const proj = await api.createProject(name);
    if (audioFile) {
      try {
        await api.uploadAudio(proj.id, audioFile);
      } catch (err) {
        await api.deleteProject(proj.id).catch(() => {});
        throw err;
      }
    }
    await refreshProjectsList();
    await loadProject(proj.id);
    setActiveTab('timeline');
  };

  const handleDeleteProject = useCallback(async () => {
    if (!activeProject) return;
    const deletedId = activeProject.id;
    const deletedName = activeProject.name;
    await api.deleteProject(deletedId);
    const remaining = await refreshProjectsList();
    setPlayheadSec(0);
    setIsPlaying(false);
    if (remaining.length > 0) {
      await loadProject(remaining[0].id);
    } else {
      setActiveProject(null);
      setPeaks(null);
      setJobs([]);
      setSelectedSceneId(null);
      setSelectedShotId(null);
    }
    showInfo(`Deleted "${deletedName}".`);
  }, [activeProject, refreshProjectsList, loadProject, showInfo]);

  const handleAddScene = () => {
    if (!activeProject) return;
    const last = activeProject.scenes[activeProject.scenes.length - 1];
    const startSec = last ? last.endSec : 0;
    const endSec = Math.round((startSec + 6) * 10) / 10;
    const nextScene: Scene = {
      id: `sc-${Date.now().toString(36)}`,
      title: `Scene ${activeProject.scenes.length + 1}`,
      startSec,
      endSec,
      lyrics: '',
      description: '',
      mood: 'Cinematic',
      cameraMove: 'slow-push-in',
      transitionIn: activeProject.scenes.length === 0 ? 'cut' : 'crossfade',
      transitionDurationSec: activeProject.scenes.length === 0 ? 0 : 0.6,
      transitionOut: 'none',
      transitionOutDurationSec: 0,
      tierOverride: null,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [],
    };
    setSelectedSceneId(nextScene.id);
    const updatedScenes = activeProject.scenes.map((s, idx) =>
      idx === activeProject.scenes.length - 1
        ? { ...s, transitionOut: 'none' as const, transitionOutDurationSec: 0 }
        : s,
    );
    void commitScenes([...updatedScenes, nextScene]);
  };

  const handleDeleteScene = () => {
    if (!activeProject || !selectedScene || activeProject.scenes.length <= 1) return;
    const idx = activeProject.scenes.findIndex((s) => s.id === selectedScene.id);
    const next = activeProject.scenes.filter((s) => s.id !== selectedScene.id);
    // Close gap smoothly
    if (idx > 0 && next[idx - 1]) {
      next[idx - 1] = { ...next[idx - 1], endSec: selectedScene.endSec };
    } else if (next[0]) {
      const nextFirst = next[0];
      const keepTransitionIn =
        nextFirst.transitionIn === 'cut' ||
        nextFirst.transitionIn === 'fade-from-black' ||
        nextFirst.transitionIn === 'fade-from-white';
      next[0] = {
        ...nextFirst,
        startSec: selectedScene.startSec,
        ...(keepTransitionIn
          ? {}
          : { transitionIn: 'cut' as const, transitionDurationSec: 0 }),
      };
    }
    setSelectedSceneId(next[Math.max(0, idx - 1)]?.id ?? null);
    void commitScenes(next);
  };

  const handleUpdateSingleScene = useCallback(
    (updatedScene: Scene): Promise<void> =>
      enqueueSave(async () => {
        const current = activeProjectRef.current;
        if (!current) return;
        const next = current.scenes.map((s) => (s.id === updatedScene.id ? updatedScene : s));
        try {
          const optimistic = { ...current, scenes: next };
          activeProjectRef.current = optimistic;
          setActiveProject(optimistic);
          const updated = await api.saveScenes(current.id, next);
          activeProjectRef.current = updated;
          setActiveProject(updated);
        } catch (err) {
          showError(err);
        }
      }).then(() => undefined),
    [enqueueSave, showError],
  );

  const handleUpdateShot = useCallback(
    (
      shotId: string,
      patch: {
        promptOverride?: string;
        continuityMode?: 'independent' | 'last-frame';
        activeKeyframeTakeId?: string;
        activeClipTakeId?: string;
        replaceClip?: boolean;
      },
    ): Promise<void> =>
      enqueueSave(async () => {
        const current = activeProjectRef.current;
        if (!current) return;
        try {
          const updated = await api.updateShot(current.id, shotId, patch);
          activeProjectRef.current = updated;
          setActiveProject(updated);
        } catch (err) {
          showError(err);
        }
      }),
    [enqueueSave, showError],
  );

  const handleDeleteTake = useCallback(
    (shotId: string, kind: 'keyframe' | 'clip', takeId: string): Promise<void> =>
      enqueueSave(async () => {
        const current = activeProjectRef.current;
        if (!current) return;
        try {
          const updated = await api.deleteTake(current.id, shotId, takeId);
          activeProjectRef.current = updated;
          setActiveProject(updated);
          showInfo(kind === 'keyframe' ? 'Deleted keyframe take.' : 'Deleted clip take.');
        } catch (err) {
          showError(err);
        }
      }),
    [enqueueSave, showError, showInfo],
  );

  const handleEnhanceScene = async (sceneId: string): Promise<string | null> => {
    await flushPendingSaves();
    const current = activeProjectRef.current;
    if (!current) return null;
    try {
      const enhanced = await api.enhanceScene(current.id, sceneId);
      const saved = await enqueueSave(async () => {
        const latest = activeProjectRef.current;
        if (!latest || latest.id !== current.id) return null;
        const next = latest.scenes.map((s) =>
          s.id === sceneId ? { ...s, description: enhanced.description, mood: enhanced.mood } : s,
        );
        const optimistic = { ...latest, scenes: next };
        activeProjectRef.current = optimistic;
        setActiveProject(optimistic);
        const updated = await api.saveScenes(latest.id, next);
        activeProjectRef.current = updated;
        setActiveProject(updated);
        return updated;
      });
      showInfo(enhanced.usedGemini ? 'Enhanced with Gemini!' : 'Enhanced with offline cinematic director.');
      return saved ? enhanced.description : null;
    } catch (err) {
      showError(err);
      return null;
    }
  };

  const handleRefreshFxRates = useCallback(async (currency?: string) => {
    try {
      const updated = await api.getFxRates(true, currency);
      setFxRates(updated);
      showInfo(
        updated.stale
          ? 'Could not reach FX API — using cached rates.'
          : `Updated exchange rates (${updated.source}, ${updated.date}).`,
      );
    } catch (err) {
      showError(err);
    }
  }, [showInfo, showError]);

  const provider = settings?.activeProvider ?? 'mock';
  const currencyConfig = useMemo(
    () =>
      resolveCurrencyRate(
        settings?.displayCurrency ?? 'USD',
        fxRates?.rates,
        settings?.customFxRate,
      ),
    [settings?.displayCurrency, settings?.customFxRate, fxRates?.rates],
  );
  const costSummary = useMemo(
    () => (activeProject ? estimateProjectCost(activeProject, provider) : null),
    [activeProject, provider],
  );
  const veoFastCost = useMemo(
    () => (activeProject ? estimateProjectCost(activeProject, 'veo-vertex').byTierComparison.fastVideoOnly : 0),
    [activeProject],
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0b0d12] text-slate-100">
      <Header
        projects={projects}
        activeProject={activeProject}
        settings={settings}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onSelectProject={(id) => void loadProject(id)}
        onOpenNewProject={() => setShowNewModal(true)}
        onOpenDeleteProject={() => setShowDeleteModal(true)}
        onOpenSettings={() => setShowSettingsModal(true)}
        estimatedActiveCost={costSummary?.totalEstimatedUsd ?? 0}
        estimatedVeoFastCost={veoFastCost}
        currencyConfig={currencyConfig}
      />

      {/* Mobile / narrow tab bar */}
      <div className="flex items-center justify-center gap-1 border-b border-[#2a3040] bg-[#141720] p-1.5 lg:hidden">
        {(
          [
            { id: 'timeline', label: 'Timeline', icon: <Layers className="h-3.5 w-3.5" /> },
            { id: 'style', label: 'Style & Cast', icon: <Palette className="h-3.5 w-3.5" /> },
            { id: 'export', label: 'Export', icon: <Clapperboard className="h-3.5 w-3.5" /> },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium ${
              activeTab === tab.id ? 'bg-indigo-600 text-white' : 'text-slate-400'
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {/* Main Content */}
      {!activeProject ? (
        <main className="flex flex-1 flex-col items-center justify-center gap-6 p-8 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-amber-500 shadow-2xl shadow-indigo-500/20">
            <Film className="h-8 w-8 text-white" />
          </div>
          <div className="max-w-lg">
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Welcome to Sonor<span className="text-amber-400">Reel</span>
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              Annotate songs with lyrics & scene descriptions, plan Veo 3.1 shots with live cost estimates, test the entire pipeline free in <span className="text-emerald-300">Mock Studio</span> mode, and assemble finished MP4 music videos synced to your track.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowNewModal(true)}
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-amber-500 px-5 text-sm font-semibold text-slate-950 shadow-lg shadow-amber-900/30 transition hover:bg-amber-400"
            >
              <Plus className="h-4 w-4" />
              Create New Project
            </button>
          </div>
        </main>
      ) : activeTab === 'timeline' ? (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <AudioTimeline
            project={activeProject}
            peaks={peaks}
            selectedSceneId={selectedScene?.id ?? null}
            playingSceneId={playingSceneId}
            playheadSec={playheadSec}
            isPlaying={isPlaying}
            loopScene={loopScene}
            audioRef={audioRef}
            jobs={jobs}
            onSeek={handleSeek}
            onTogglePlay={handleTogglePlay}
            onToggleLoopScene={() => setLoopScene((v) => !v)}
            onSelectScene={(sceneId) => {
              void flushPendingSaves().then(() => setSelectedSceneId(sceneId));
            }}
            onCommitScenes={(scenes) => void commitScenes(scenes)}
            onAddScene={handleAddScene}
            onSplitAtPlayhead={handleSplitAtPlayhead}
            onSplitByShots={() => void handleSplitSceneByShots()}
            isSplittingByShots={isSplittingByShots}
            onMergeWithNext={() => void handleMergeWithNextScene()}
            isMergingScenes={isMergingScenes}
            onDeleteScene={handleDeleteScene}
            onOpenImportLyrics={() => setShowImportModal(true)}
            onOpenTranscribe={() => setShowTranscribeModal(true)}
            onUploadAudio={(file) => {
              void api
                .uploadAudio(activeProject.id, file)
                .then(async (updated) => {
                  setActiveProject(updated);
                  const p = await api.getPeaks(updated.id);
                  setPeaks(p);
                  showInfo('Audio uploaded & waveform analyzed.');
                })
                .catch(showError);
            }}
          />

          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-1 2xl:grid-cols-[minmax(0,1fr)_420px]">
            <div className="h-full min-h-0 overflow-hidden">
              {selectedScene ? (
                <SceneEditor
                  project={activeProject}
                  sharedAssets={sharedAssets}
                  scene={selectedScene}
                  sceneIndex={activeProject.scenes.findIndex((s) => s.id === selectedScene.id)}
                  selectedShotId={selectedShot?.id ?? null}
                  provider={provider}
                  currencyConfig={currencyConfig}
                  jobs={jobs}
                  cooldownRemainingSec={cooldownRemainingSec}
                  cooldownReason={rateLimit.reason}
                  flushDraftRef={flushDraftRef}
                  isEditingDraftRef={isEditingDraftRef}
                  onSelectShot={setSelectedShotId}
                  onUpdateScene={handleUpdateSingleScene}
                  onEnhanceScene={handleEnhanceScene}
                  onSplitByShots={() => void handleSplitSceneByShots(selectedScene.id)}
                  isSplittingByShots={isSplittingByShots}
                  onMergeWithNext={() => void handleMergeWithNextScene(selectedScene.id)}
                  isMergingScenes={isMergingScenes}
                  onGenerateKeyframe={(shotId) => {
                    setSelectedShotId(shotId);
                    void flushPendingSaves().then(() => {
                      const current = activeProjectRef.current;
                      if (!current) return;
                      void api.generateKeyframe(current.id, shotId).catch(showError);
                    });
                  }}
                  onGenerateClip={(shotId) => {
                    setSelectedShotId(shotId);
                    void flushPendingSaves().then(() => {
                      const current = activeProjectRef.current;
                      if (!current) return;
                      void api.generateClip(current.id, shotId).catch(showError);
                    });
                  }}
                  onSelectTake={(shotId, kind, takeId) => {
                    setSelectedShotId(shotId);
                    setPreviewMediaMode(kind);
                    const patch =
                      kind === 'keyframe'
                        ? { activeKeyframeTakeId: takeId }
                        : { activeClipTakeId: takeId };
                    void handleUpdateShot(shotId, patch);
                  }}
                  onDeleteTake={(shotId, kind, takeId) => {
                    void handleDeleteTake(shotId, kind, takeId);
                  }}
                  onUpdateShot={handleUpdateShot}
                />
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-slate-500">
                  Add a scene on the timeline to begin annotating.
                </div>
              )}
            </div>

            <div className="h-full min-h-0 overflow-hidden">
              <PreviewMonitor
                project={activeProject}
                scene={monitorScene}
                shot={monitorShot}
                jobs={jobs}
                audioRef={audioRef}
                previewMode={previewMediaMode}
                cooldownRemainingSec={cooldownRemainingSec}
                isKeyframePlaybackActive={isKeyframePlaybackActive}
                playbackTarget={playbackTarget}
                playheadSec={playheadSec}
                onPreviewModeChange={setPreviewMediaMode}
                onSyncedClipPreviewChange={handleSyncedClipPreviewChange}
                onGenerateAllKeyframes={() => {
                  void flushPendingSaves().then(() => {
                    const current = activeProjectRef.current;
                    if (!current) return;
                    void api
                      .generateAll(current.id, 'keyframes', true)
                      .then((res) => showInfo(`Queued ${res.count} keyframe job(s).`))
                      .catch(showError);
                  });
                }}
                onGenerateAllClips={() => {
                  void flushPendingSaves().then(() => {
                    const current = activeProjectRef.current;
                    if (!current) return;
                    void api
                      .generateAll(current.id, 'clips', true)
                      .then((res) => showInfo(`Queued ${res.count} clip job(s).`))
                      .catch(showError);
                  });
                }}
                onGoToExport={() => setActiveTab('export')}
                onCancelJob={(jobId) => {
                  void api.cancelJob(jobId).catch(showError);
                }}
              />
            </div>
          </div>
        </main>
      ) : activeTab === 'style' ? (
        <main className="flex-1 overflow-y-auto">
          <StyleCastView
            project={activeProject}
            sharedAssets={sharedAssets}
            currencyConfig={currencyConfig}
            cooldownRemainingSec={cooldownRemainingSec}
            onSaveStyleBible={async (patch: Partial<StyleBible>) => {
              const updated = await api.updateProject(activeProject.id, { styleBible: patch });
              setActiveProject(updated);
              showInfo('Style Bible saved.');
            }}
            onAddAsset={async (opts: {
              scope: AssetScope;
              file?: File | null;
              name: string;
              type: AssetType;
              description: string;
            }) => {
              try {
                if (opts.scope === 'shared') {
                  await api.createSharedAsset({
                    file: opts.file,
                    name: opts.name,
                    type: opts.type,
                    description: opts.description,
                  });
                  await refreshSharedAssets();
                  showInfo(`Added shared reference "${opts.name}".`);
                } else {
                  const updated = await api.uploadAsset(activeProject.id, {
                    file: opts.file,
                    name: opts.name,
                    type: opts.type,
                    description: opts.description,
                  });
                  activeProjectRef.current = updated;
                  setActiveProject(updated);
                  showInfo(`Added reference "${opts.name}".`);
                }
              } catch (err) {
                showError(err);
                throw err;
              }
            }}
            onUpdateAsset={async (asset, patch) => {
              try {
                if (asset.scope === 'shared') {
                  await api.updateSharedAsset(asset.id, patch);
                  await refreshSharedAssets();
                  const freshProj = await api.getProject(activeProject.id);
                  activeProjectRef.current = freshProj;
                  setActiveProject(freshProj);
                  showInfo(`Updated shared reference "${patch.name}".`);
                } else {
                  const updated = await api.updateAsset(activeProject.id, asset.id, patch);
                  activeProjectRef.current = updated;
                  setActiveProject(updated);
                  showInfo(`Updated reference "${patch.name}".`);
                }
              } catch (err) {
                showError(err);
                throw err;
              }
            }}
            onGenerateAssetImage={async (asset) => {
              try {
                if (asset.scope === 'shared') {
                  await api.generateSharedAssetImage(asset.id, activeProject.id);
                  await refreshSharedAssets();
                  const freshProj = await api.getProject(activeProject.id);
                  activeProjectRef.current = freshProj;
                  setActiveProject(freshProj);
                  showInfo(`Generated reference image for "${asset.name}".`);
                } else {
                  const res = await api.generateAssetImage(activeProject.id, asset.id);
                  activeProjectRef.current = res.project;
                  setActiveProject(res.project);
                  showInfo(`Generated reference image for "${asset.name}".`);
                }
              } catch (err) {
                showError(err);
              }
            }}
            onShareAsset={async (assetId: string) => {
              try {
                const res = await api.shareAsset(activeProject.id, assetId);
                activeProjectRef.current = res.project;
                setActiveProject(res.project);
                await refreshSharedAssets();
                showInfo(`Shared "${res.sharedAsset.name}" across all projects.`);
              } catch (err) {
                showError(err);
              }
            }}
            onCopySharedAsset={async (sharedAssetId: string) => {
              try {
                const res = await api.copySharedAssetToProject(activeProject.id, sharedAssetId);
                activeProjectRef.current = res.project;
                setActiveProject(res.project);
                showInfo(`Copied "${res.asset.name}" into this project.`);
              } catch (err) {
                showError(err);
              }
            }}
            onDeleteAsset={async (asset) => {
              try {
                if (asset.scope === 'shared') {
                  await api.deleteSharedAsset(asset.id);
                  await refreshSharedAssets();
                  const freshProj = await api.getProject(activeProject.id);
                  activeProjectRef.current = freshProj;
                  setActiveProject(freshProj);
                  showInfo(`Deleted shared reference "${asset.name}".`);
                } else {
                  const updated = await api.deleteAsset(activeProject.id, asset.id);
                  activeProjectRef.current = updated;
                  setActiveProject(updated);
                  showInfo(`Deleted reference "${asset.name}".`);
                }
              } catch (err) {
                showError(err);
              }
            }}
          />
        </main>
      ) : (
        <main className="flex-1 overflow-y-auto">
          <ExportView
            project={activeProject}
            provider={provider}
            currencyConfig={currencyConfig}
            fxRates={fxRates}
            jobs={jobs}
            onAssemble={async (options: AssembleOptions) => {
              try {
                await flushPendingSaves();
                const current = activeProjectRef.current;
                if (!current) return;
                await api.assemble(current.id, options);
                showInfo('Video assembly started…');
              } catch (err) {
                showError(err);
              }
            }}
          />
        </main>
      )}

      {/* Modals */}
      {showNewModal && (
        <CreateProjectModal
          onClose={() => setShowNewModal(false)}
          onCreate={handleCreateProject}
        />
      )}

      {showDeleteModal && activeProject && (
        <DeleteProjectModal
          projectName={activeProject.name}
          onClose={() => setShowDeleteModal(false)}
          onConfirm={handleDeleteProject}
        />
      )}

      {showImportModal && activeProject && (
        <ImportLyricsModal
          totalDurationSec={activeProject.audio?.durationSec ?? 24}
          onClose={() => setShowImportModal(false)}
          onImport={async (mode, text) => {
            const updated = await api.importLyrics(activeProject.id, mode, text);
            setActiveProject(updated);
            setSelectedSceneId(updated.scenes[0]?.id ?? null);
            showInfo(`Imported ${updated.scenes.length} scenes from lyrics.`);
          }}
        />
      )}

      {showTranscribeModal && activeProject && (
        <TranscribeModal
          project={activeProject}
          sharedAssets={sharedAssets}
          settings={settings}
          jobs={jobs}
          onClose={() => setShowTranscribeModal(false)}
          onOpenSettings={() => setShowSettingsModal(true)}
          onApplyScenes={async (scenes) => {
            const updated = await api.saveScenes(activeProject.id, scenes);
            setActiveProject(updated);
            setSelectedSceneId(updated.scenes[0]?.id ?? null);
            showInfo(`Applied ${updated.scenes.length} transcribed scenes to timeline.`);
          }}
          onJobQueued={(job) => handleJobEvent(job)}
          onCancelJob={(jobId) => {
            void api.cancelJob(jobId).catch(showError);
          }}
        />
      )}

      {showSettingsModal && settings && (
        <SettingsModal
          settings={settings}
          fxRates={fxRates}
          onRefreshFxRates={handleRefreshFxRates}
          onClose={() => setShowSettingsModal(false)}
          onSave={async (patch) => {
            const updated = await api.updateSettings(patch);
            setSettings(updated);
            if (
              updated.displayCurrency !== 'USD' &&
              !updated.customFxRate &&
              !fxRates?.rates[updated.displayCurrency]
            ) {
              api
                .getFxRates(true, updated.displayCurrency)
                .then(setFxRates)
                .catch(() => {});
            }
            showInfo(
              `Saved settings (${updated.activeProvider}, ${updated.displayCurrency}).`,
            );
          }}
        />
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 max-w-sm rounded-xl border px-4 py-2.5 text-xs font-medium shadow-2xl ${
            toast.kind === 'error'
              ? 'border-rose-500/50 bg-rose-950/90 text-rose-100'
              : 'border-indigo-500/50 bg-[#1c202c]/95 text-slate-100'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
export default App;
