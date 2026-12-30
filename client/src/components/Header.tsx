import React from 'react';
import {
  ChevronDown,
  Clapperboard,
  Film,
  Layers,
  Palette,
  Plus,
  Settings,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  formatMoney,
  type CurrencyDisplayConfig,
  type Project,
  type ProjectSummary,
  type PublicSettings,
} from '@sonorreel/shared';

export type StudioTab = 'timeline' | 'style' | 'export';

interface HeaderProps {
  projects: ProjectSummary[];
  activeProject: Project | null;
  settings: PublicSettings | null;
  activeTab: StudioTab;
  onTabChange: (tab: StudioTab) => void;
  onSelectProject: (id: string) => void;
  onOpenNewProject: () => void;
  onOpenDeleteProject: () => void;
  onOpenSettings: () => void;
  estimatedActiveCost: number;
  estimatedVeoFastCost: number;
  currencyConfig: CurrencyDisplayConfig;
}

export const Header: React.FC<HeaderProps> = ({
  projects,
  activeProject,
  settings,
  activeTab,
  onTabChange,
  onSelectProject,
  onOpenNewProject,
  onOpenDeleteProject,
  onOpenSettings,
  estimatedActiveCost,
  estimatedVeoFastCost,
  currencyConfig,
}) => {
  const provider = settings?.activeProvider ?? 'mock';
  const providerLabel =
    provider === 'mock'
      ? `Mock Studio · ${formatMoney(0, currencyConfig)}`
      : provider === 'veo-gemini'
        ? 'Veo 3.1 · Gemini API'
        : 'Veo 3.1 · Vertex AI';

  const providerBadgeClass =
    provider === 'mock'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30';

  const tabs: Array<{ id: StudioTab; label: string; icon: React.ReactNode }> = [
    { id: 'timeline', label: 'Timeline Studio', icon: <Layers className="h-4 w-4" /> },
    { id: 'style', label: 'Style & Cast', icon: <Palette className="h-4 w-4" /> },
    { id: 'export', label: 'Assemble & Export', icon: <Clapperboard className="h-4 w-4" /> },
  ];

  return (
    <header className="sticky top-0 z-30 flex h-15 shrink-0 items-center justify-between gap-3 border-b border-[#2a3040] bg-[#141720]/95 px-4 backdrop-blur">
      {/* Left: Brand & Project switcher */}
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-amber-500 shadow-lg shadow-indigo-500/20">
            <Film className="h-4 w-4 text-white" />
          </div>
          <span className="text-base font-bold tracking-tight text-white">
            Sonor<span className="text-amber-400">Reel</span>
          </span>
        </div>

        <div className="h-5 w-px bg-[#2a3040]" />

        <div className="relative flex items-center">
          <select
            aria-label="Select project"
            value={activeProject?.id ?? ''}
            onChange={(e) => {
              if (e.target.value) onSelectProject(e.target.value);
            }}
            className="h-8 max-w-[200px] appearance-none rounded-lg border border-[#2a3040] bg-[#1c202c] pl-3 pr-8 text-xs font-medium text-slate-100 outline-none transition hover:border-slate-500 focus:border-indigo-500"
          >
            {projects.length === 0 && <option value="">No projects yet</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-slate-400" />
        </div>

        <button
          type="button"
          onClick={onOpenNewProject}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#2a3040] bg-[#1c202c] px-2.5 text-xs font-medium text-slate-200 transition hover:border-indigo-500/60 hover:bg-indigo-500/10 hover:text-white"
        >
          <Plus className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">New</span>
        </button>

        {activeProject && (
          <button
            type="button"
            onClick={onOpenDeleteProject}
            aria-label="Delete project"
            title="Delete current project"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#2a3040] bg-[#1c202c] text-slate-400 transition hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Center: Main Studio Tabs */}
      <nav className="hidden shrink-0 items-center gap-1 rounded-xl border border-[#2a3040] bg-[#0b0d12] p-1 lg:flex">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                  : 'text-slate-400 hover:bg-[#1c202c] hover:text-slate-100'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* Right: Provider badge, Cost Estimator pill, Settings */}
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenSettings}
          title="Configure video generation provider"
          className={`hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium transition hover:brightness-110 sm:inline-flex ${providerBadgeClass}`}
        >
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${provider === 'mock' ? 'bg-emerald-400' : 'bg-indigo-400'}`} />
          {providerLabel}
        </button>

        {activeProject && (
          <button
            type="button"
            onClick={() => onTabChange('export')}
            title="View full Veo 3.1 cost estimate breakdown"
            className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#2a3040] bg-[#1c202c] px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-amber-500/50 xl:inline-flex"
          >
            <Wallet className="h-3.5 w-3.5 text-amber-400" />
            <span className="font-mono-time text-slate-100">{formatMoney(estimatedActiveCost, currencyConfig)}</span>
            {provider === 'mock' && (
              <span className="text-slate-400">
                · Veo est <span className="font-mono-time text-amber-300">{formatMoney(estimatedVeoFastCost, currencyConfig)}</span>
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Open Settings"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#2a3040] bg-[#1c202c] text-slate-300 transition hover:border-slate-500 hover:text-white"
        >
          <Settings className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
};
