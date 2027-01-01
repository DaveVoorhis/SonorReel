import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Clock,
  Download,
  Loader2,
  Wallet,
} from 'lucide-react';
import {
  estimateProjectCost,
  formatMoney,
  type AssembleOptions,
  type CurrencyDisplayConfig,
  type FxRatesPayload,
  type Job,
  type Project,
  type ProviderId,
} from '@sonorreel/shared';
import { formatBytes, formatDateTime, formatTime, mediaUrl } from '../api/client';

interface ExportViewProps {
  project: Project;
  provider: ProviderId;
  currencyConfig: CurrencyDisplayConfig;
  fxRates: FxRatesPayload | null;
  jobs: Job[];
  onAssemble: (options: AssembleOptions) => Promise<void>;
}

export const ExportView: React.FC<ExportViewProps> = ({
  project,
  provider,
  currencyConfig,
  fxRates,
  jobs,
  onAssemble,
}) => {
  const [resolution, setResolution] = useState<'720p' | '1080p'>('720p');
  const [fps, setFps] = useState<24 | 30>(24);
  const [burnLyrics, setBurnLyrics] = useState(true);
  const [includeTransitions, setIncludeTransitions] = useState(true);
  const sortedRenders = useMemo(
    () =>
      [...project.renders].sort((a, b) => {
        const aMs = Date.parse(a.createdAt);
        const bMs = Date.parse(b.createdAt);
        if (Number.isFinite(aMs) && Number.isFinite(bMs) && bMs !== aMs) {
          return bMs - aMs;
        }
        return b.createdAt.localeCompare(a.createdAt);
      }),
    [project.renders],
  );
  const newestRenderId = sortedRenders[0]?.id ?? null;
  const [selectedRenderId, setSelectedRenderId] = useState<string | null>(newestRenderId);
  const prevProjectIdRef = useRef(project.id);
  const prevNewestRenderIdRef = useRef<string | null>(newestRenderId);

  useEffect(() => {
    const projectChanged = prevProjectIdRef.current !== project.id;
    const newRenderAdded = newestRenderId !== null && prevNewestRenderIdRef.current !== newestRenderId;
    if (projectChanged || newRenderAdded) {
      setSelectedRenderId(newestRenderId);
    }
    prevProjectIdRef.current = project.id;
    prevNewestRenderIdRef.current = newestRenderId;
  }, [project.id, newestRenderId]);

  const activeAssembleJob = jobs.find(
    (j) => j.type === 'assemble' && (j.status === 'queued' || j.status === 'running'),
  );

  const cost = useMemo(() => estimateProjectCost(project, provider), [project, provider]);

  const readiness = useMemo(() => {
    let totalShots = 0;
    let readyClips = 0;
    const missing: string[] = [];
    for (const s of project.scenes) {
      for (const sh of s.shots) {
        totalShots += 1;
        if (sh.activeClipTakeId && sh.clipTakes.some((t) => t.id === sh.activeClipTakeId)) {
          readyClips += 1;
        } else {
          missing.push(`${s.title} · Shot ${sh.index + 1}`);
        }
      }
    }
    const totalTimelineSec = project.scenes.reduce((sum, s) => sum + (s.endSec - s.startSec), 0);
    return { totalShots, readyClips, missing, totalTimelineSec };
  }, [project.scenes]);

  const activeRender =
    sortedRenders.find((r) => r.id === selectedRenderId) ?? sortedRenders[0] ?? null;

  const canAssemble =
    Boolean(project.audio) &&
    readiness.totalShots > 0 &&
    readiness.missing.length === 0 &&
    !activeAssembleJob;

  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 p-6 lg:grid-cols-12">
      {/* Left column: Readiness + Assembly controls + Cost breakdown */}
      <div className="flex flex-col gap-5 lg:col-span-5">
        <section className="flex flex-col gap-3 rounded-2xl border border-[#2a3040] bg-[#141720] p-5">
          <div className="flex items-center gap-2">
            <Clapperboard className="h-5 w-5 text-emerald-400" />
            <h2 className="text-base font-semibold text-white">Assemble Final MP4</h2>
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-[#2a3040] bg-[#0b0d12] p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Master Audio</span>
              <span className={project.audio ? 'text-emerald-300' : 'text-rose-300'}>
                {project.audio ? `Ready (${formatTime(project.audio.durationSec)})` : 'Missing'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Active Video Clips</span>
              <span
                className={
                  readiness.readyClips === readiness.totalShots && readiness.totalShots > 0
                    ? 'text-emerald-300 font-mono-time'
                    : 'text-amber-300 font-mono-time'
                }
              >
                {readiness.readyClips} / {readiness.totalShots}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Timeline Length</span>
              <span className="font-mono-time text-slate-100">
                {formatTime(readiness.totalTimelineSec)}
              </span>
            </div>
          </div>

          {readiness.missing.length > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div>
                Missing active clips for {readiness.missing.length} shot(s). Generate them on the Timeline Studio tab first.
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 pt-1">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Resolution</span>
              <select
                value={resolution}
                onChange={(e) => setResolution(e.target.value as '720p' | '1080p')}
                className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-xs text-slate-100 outline-none"
              >
                <option value="720p">720p HD</option>
                <option value="1080p">1080p Full HD</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Frame Rate</span>
              <select
                value={fps}
                onChange={(e) => setFps(Number(e.target.value) as 24 | 30)}
                className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-xs text-slate-100 outline-none"
              >
                <option value={24}>24 fps (Cinema)</option>
                <option value={30}>30 fps (Smooth)</option>
              </select>
            </label>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={includeTransitions}
              onChange={(e) => setIncludeTransitions(e.target.checked)}
              className="h-4 w-4 accent-indigo-500"
            />
            Include scene transitions (zero-drift xfade)
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={burnLyrics}
              onChange={(e) => setBurnLyrics(e.target.checked)}
              className="h-4 w-4 accent-amber-500"
            />
            Burn in styled lyric captions (SVG overlay)
          </label>

          <button
            type="button"
            disabled={!canAssemble}
            onClick={() =>
              void onAssemble({ resolution, fps, burnLyrics, includeTransitions })
            }
            className="mt-1 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 text-sm font-semibold text-white shadow-lg shadow-emerald-900/30 transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {activeAssembleJob ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {activeAssembleJob.message} ({Math.round(activeAssembleJob.progress * 100)}%)
              </>
            ) : (
              <>
                <Clapperboard className="h-4 w-4" />
                Assemble Final MP4
              </>
            )}
          </button>

          {activeAssembleJob && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#0b0d12]">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all"
                style={{ width: `${Math.max(5, Math.round(activeAssembleJob.progress * 100))}%` }}
              />
            </div>
          )}
        </section>

        {/* Veo 3.1 Cost Estimator Table */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[#2a3040] bg-[#141720] p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Wallet className="h-5 w-5 text-amber-400" />
              <h2 className="text-base font-semibold text-white">Veo 3.1 Cost Estimator</h2>
            </div>
            <span className="rounded-full bg-[#0b0d12] px-2 py-0.5 text-[11px] font-mono-time text-slate-300">
              {cost.totalGeneratedSeconds}s planned
            </span>
          </div>

          {cost.has4kLiteWarning && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
              Note: Veo 3.1 Lite does not support 4K; estimate clamped to 1080p rates.
            </div>
          )}

          <div className="overflow-hidden rounded-xl border border-[#2a3040] bg-[#0b0d12]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#2a3040] text-[10px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-3 py-2">Option ({project.styleBible.defaultResolution})</th>
                  <th className="px-3 py-2 text-right">Video-Only</th>
                  <th className="px-3 py-2 text-right">With Audio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2a3040]/60 font-mono-time">
                <tr>
                  <td className="px-3 py-2 font-sans text-slate-200">Mock Studio (offline)</td>
                  <td className="px-3 py-2 text-right text-emerald-300">{formatMoney(0, currencyConfig)}</td>
                  <td className="px-3 py-2 text-right text-emerald-300">{formatMoney(0, currencyConfig)}</td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-sans text-slate-200">Veo 3.1 Lite</td>
                  <td className="px-3 py-2 text-right text-slate-200">{formatMoney(cost.byTierComparison.liteVideoOnly, currencyConfig)}</td>
                  <td className="px-3 py-2 text-right text-slate-400">{formatMoney(cost.byTierComparison.liteWithAudio, currencyConfig)}</td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-sans text-slate-200">Veo 3.1 Fast</td>
                  <td className="px-3 py-2 text-right text-amber-300">{formatMoney(cost.byTierComparison.fastVideoOnly, currencyConfig)}</td>
                  <td className="px-3 py-2 text-right text-slate-400">{formatMoney(cost.byTierComparison.fastWithAudio, currencyConfig)}</td>
                </tr>
                <tr>
                  <td className="px-3 py-2 font-sans text-slate-200">Veo 3.1 Standard</td>
                  <td className="px-3 py-2 text-right text-indigo-300">{formatMoney(cost.byTierComparison.standardVideoOnly, currencyConfig)}</td>
                  <td className="px-3 py-2 text-right text-slate-400">{formatMoney(cost.byTierComparison.standardWithAudio, currencyConfig)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Actual spent across generated takes</span>
            <span className="font-mono-time font-semibold text-white">
              {formatMoney(cost.actualSpentUsd, currencyConfig)}
            </span>
          </div>

          {currencyConfig.currency !== 'USD' && (
            <div className="text-[11px] text-slate-500">
              Converted at{' '}
              <span className="font-mono-time text-slate-400">
                1 USD = {currencyConfig.rate.toFixed(4)} {currencyConfig.currency}
              </span>{' '}
              {currencyConfig.isCustom
                ? '(custom override)'
                : fxRates
                  ? `(${fxRates.source === 'frankfurter' ? 'Frankfurter / ECB' : fxRates.source}, ${fxRates.date}${fxRates.stale ? ', cached offline' : ''})`
                  : ''}
            </div>
          )}
        </section>
      </div>

      {/* Right column: Finished video player & render history */}
      <div className="flex flex-col gap-5 lg:col-span-7">
        <section className="flex flex-col gap-4 rounded-2xl border border-[#2a3040] bg-[#141720] p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white">Master Export Preview</h2>
            {activeRender && (
              <a
                href={mediaUrl(project.id, 'renders', activeRender.filename, true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white transition hover:bg-indigo-500"
              >
                <Download className="h-3.5 w-3.5" />
                Download MP4
              </a>
            )}
          </div>

          <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl border border-[#2a3040] bg-[#0b0d12]">
            {activeRender ? (
              <video
                key={activeRender.id}
                src={mediaUrl(project.id, 'renders', activeRender.filename)}
                controls
                playsInline
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-center text-slate-500">
                <Clapperboard className="h-10 w-10 text-slate-600" />
                <p className="text-sm">No renders yet. Click Assemble Final MP4 to build your video.</p>
              </div>
            )}
          </div>

          {sortedRenders.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Render History ({sortedRenders.length})
              </h3>
              <div className="flex flex-col gap-1.5">
                {sortedRenders.map((r) => {
                  const selected = activeRender?.id === r.id;
                  const formattedCreatedAt = formatDateTime(r.createdAt);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setSelectedRenderId(r.id)}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left text-xs transition ${
                        selected
                          ? 'border-emerald-500/60 bg-emerald-500/10 text-white'
                          : 'border-[#2a3040] bg-[#0b0d12] text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                        <span className="font-mono-time font-medium">{r.resolution} · {r.fps}fps</span>
                        <span className="text-slate-400">{formatTime(r.durationSec)}</span>
                        {r.burnLyrics && (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                            Lyrics
                          </span>
                        )}
                        {r.includeTransitions && (
                          <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-300">
                            Transitions
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-3 text-[11px] font-mono-time text-slate-400">
                        {formattedCreatedAt && (
                          <span
                            title={new Date(r.createdAt).toLocaleString()}
                            className="inline-flex items-center gap-1 text-slate-400"
                          >
                            <Clock className="h-3 w-3 text-slate-500" />
                            {formattedCreatedAt}
                          </span>
                        )}
                        <span>{formatBytes(r.fileSizeBytes)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
