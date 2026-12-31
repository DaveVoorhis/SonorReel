import React, { useEffect, useRef, useState } from 'react';
import {
  Copy,
  Folder,
  Globe,
  Loader2,
  Palette,
  Pencil,
  Sparkles,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  formatMoney,
  type AspectRatio,
  type AssetRef,
  type AssetScope,
  type AssetType,
  type CurrencyDisplayConfig,
  type Project,
  type Resolution,
  type StyleBible,
  type VeoTier,
} from '@sonorreel/shared';
import { assetMediaUrl } from '../api/client';

interface StyleCastViewProps {
  project: Project;
  sharedAssets: AssetRef[];
  currencyConfig: CurrencyDisplayConfig;
  cooldownRemainingSec?: number;
  onSaveStyleBible: (patch: Partial<StyleBible>) => Promise<void>;
  onAddAsset: (opts: {
    scope: AssetScope;
    file?: File | null;
    name: string;
    type: AssetType;
    description: string;
  }) => Promise<void>;
  onUpdateAsset: (
    asset: AssetRef,
    patch: {
      name: string;
      type: AssetType;
      description: string;
      file?: File | null;
      clearImage?: boolean;
    },
  ) => Promise<void>;
  onGenerateAssetImage: (asset: AssetRef) => Promise<void>;
  onShareAsset: (assetId: string) => Promise<void>;
  onCopySharedAsset: (assetId: string) => Promise<void>;
  onDeleteAsset: (asset: AssetRef) => Promise<void>;
}

interface AssetCardProps {
  projectId: string;
  asset: AssetRef;
  isShared: boolean;
  generating: boolean;
  busy: boolean;
  cooldownRemainingSec?: number;
  onUpdate: (
    asset: AssetRef,
    patch: {
      name: string;
      type: AssetType;
      description: string;
      file?: File | null;
      clearImage?: boolean;
    },
  ) => Promise<void>;
  onGenerateImage: (asset: AssetRef) => Promise<void>;
  onShare?: (assetId: string) => Promise<void>;
  onCopyToProject?: (assetId: string) => Promise<void>;
  onDelete: (asset: AssetRef) => Promise<void>;
}

const AssetCard: React.FC<AssetCardProps> = ({
  projectId,
  asset,
  isShared,
  generating,
  busy,
  cooldownRemainingSec = 0,
  onUpdate,
  onGenerateImage,
  onShare,
  onCopyToProject,
  onDelete,
}) => {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editName, setEditName] = useState(asset.name);
  const [editType, setEditType] = useState<AssetType>(asset.type);
  const [editDesc, setEditDesc] = useState(asset.description);
  const [editFile, setEditFile] = useState<File | null>(null);
  const [clearImage, setClearImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const editFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editing) {
      setEditName(asset.name);
      setEditType(asset.type);
      setEditDesc(asset.description);
      setEditFile(null);
      setClearImage(false);
    }
  }, [asset, editing]);

  const imgUrl = assetMediaUrl(projectId, asset);

  const handleSaveEdit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editName.trim()) return;
    setSaving(true);
    try {
      await onUpdate(asset, {
        name: editName.trim(),
        type: editType,
        description: editDesc.trim(),
        file: editFile,
        clearImage: !editFile && clearImage,
      });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form
        onSubmit={(e) => void handleSaveEdit(e)}
        className="flex flex-col gap-2 rounded-xl border border-indigo-500/60 bg-[#0b0d12] p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-indigo-300">
            Edit {isShared ? 'Shared ' : ''}Reference
          </span>
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="text-slate-400 hover:text-white"
            aria-label="Cancel edit"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input
            type="text"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            placeholder="Name"
            className="rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500 sm:col-span-2"
          />
          <select
            value={editType}
            onChange={(e) => setEditType(e.target.value as AssetType)}
            className="rounded-lg border border-[#2a3040] bg-[#141720] px-2 py-1.5 text-xs text-slate-100 outline-none"
          >
            <option value="character">Character</option>
            <option value="location">Location</option>
            <option value="style">Style</option>
          </select>
        </div>

        <textarea
          rows={3}
          value={editDesc}
          onChange={(e) => setEditDesc(e.target.value)}
          placeholder="Concise visual traits (hair, wardrobe, lighting, architecture)…"
          className="resize-none rounded-lg border border-[#2a3040] bg-[#141720] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <input
            ref={editFileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              setEditFile(e.target.files?.[0] ?? null);
              setClearImage(false);
            }}
            className="max-w-full text-[11px] text-slate-400 file:mr-2 file:rounded-md file:border-0 file:bg-[#1c202c] file:px-2 file:py-1 file:text-[11px] file:text-slate-200"
          />
          {asset.filename && !editFile && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-rose-300">
              <input
                type="checkbox"
                checked={clearImage}
                onChange={(e) => setClearImage(e.target.checked)}
                className="accent-rose-500"
              />
              Remove image
            </label>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="h-7 rounded-md border border-[#2a3040] px-2.5 text-[11px] text-slate-300 hover:text-white"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!editName.trim() || saving}
            className="h-7 rounded-md bg-indigo-600 px-3 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-45"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-[#2a3040] bg-[#0b0d12]">
      {imgUrl ? (
        <div className="relative aspect-square w-full overflow-hidden bg-[#141720]">
          <img src={imgUrl} alt={asset.name} className="h-full w-full object-cover" />
          <div className="absolute left-2 top-2 flex items-center gap-1">
            <span className="rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium uppercase text-slate-200">
              {asset.type}
            </span>
            {isShared && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-950/90 px-2 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/40">
                <Globe className="h-2.5 w-2.5" />
                Shared
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between border-b border-dashed border-[#2a3040] bg-[#141720]/70 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-[#1c202c] px-2 py-0.5 text-[10px] font-medium uppercase text-slate-300">
              {asset.type}
            </span>
            {isShared && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-950/90 px-2 py-0.5 text-[10px] font-medium text-sky-300 ring-1 ring-sky-500/40">
                <Globe className="h-2.5 w-2.5" />
                Shared
              </span>
            )}
          </div>
          <span className="text-[10px] text-slate-400">Text-only · prompt traits</span>
        </div>
      )}

      <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
        <div>
          <div className="truncate text-xs font-semibold text-white">{asset.name}</div>
          <div className="mt-0.5 line-clamp-3 text-[11px] leading-relaxed text-slate-400">
            {asset.description || 'No description provided'}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-[#2a3040]/70 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => setEditing(true)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-[#2a3040] bg-[#141720] px-2 text-[10px] font-medium text-slate-300 transition hover:border-slate-500 hover:text-white disabled:opacity-45"
          >
            <Pencil className="h-3 w-3" />
            Edit
          </button>

          <button
            type="button"
            disabled={busy || generating || cooldownRemainingSec > 0}
            title={
              cooldownRemainingSec > 0 ? `Quota cooldown (${cooldownRemainingSec}s)` : undefined
            }
            onClick={() => void onGenerateImage(asset)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 text-[10px] font-medium text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-45"
          >
            {generating ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Sparkles className="h-3 w-3" />
            )}
            {generating
              ? 'Generating…'
              : cooldownRemainingSec > 0
                ? `Wait ${cooldownRemainingSec}s`
                : asset.filename
                  ? 'Regen Image'
                  : 'Gen Image'}
          </button>

          {!isShared && onShare && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onShare(asset.id)}
              title="Share across all projects"
              className="inline-flex h-6 items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 text-[10px] font-medium text-sky-300 transition hover:bg-sky-500/20 disabled:opacity-45"
            >
              <Globe className="h-3 w-3" />
              Share
            </button>
          )}

          {isShared && onCopyToProject && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onCopyToProject(asset.id)}
              title="Create a project-only copy"
              className="inline-flex h-6 items-center gap-1 rounded-md border border-[#2a3040] bg-[#141720] px-2 text-[10px] font-medium text-slate-300 transition hover:border-indigo-500/50 hover:text-indigo-200 disabled:opacity-45"
            >
              <Copy className="h-3 w-3" />
              Copy to Project
            </button>
          )}

          {isShared && confirmDelete ? (
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmDelete(false);
                  void onDelete(asset);
                }}
                className="inline-flex h-6 items-center rounded-md bg-rose-600 px-2 text-[10px] font-semibold text-white hover:bg-rose-500"
              >
                Delete everywhere?
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="inline-flex h-6 items-center rounded-md border border-[#2a3040] px-1.5 text-[10px] text-slate-400 hover:text-white"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (isShared) setConfirmDelete(true);
                else void onDelete(asset);
              }}
              title={isShared ? 'Delete shared asset from all projects' : 'Delete asset'}
              className="ml-auto inline-flex h-6 items-center justify-center rounded-md border border-[#2a3040] bg-[#141720] px-1.5 text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-45"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export const StyleCastView: React.FC<StyleCastViewProps> = ({
  project,
  sharedAssets,
  currencyConfig,
  cooldownRemainingSec = 0,
  onSaveStyleBible,
  onAddAsset,
  onUpdateAsset,
  onGenerateAssetImage,
  onShareAsset,
  onCopySharedAsset,
  onDeleteAsset,
}) => {
  const [style, setStyle] = useState<StyleBible>(project.styleBible);
  const [saving, setSaving] = useState(false);

  const [assetScope, setAssetScope] = useState<AssetScope>('project');
  const [assetName, setAssetName] = useState('');
  const [assetType, setAssetType] = useState<AssetType>('character');
  const [assetDesc, setAssetDesc] = useState('');
  const [assetFile, setAssetFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [generatingAssetId, setGeneratingAssetId] = useState<string | null>(null);
  const [busyAssetId, setBusyAssetId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setStyle(project.styleBible);
  }, [project.id, project.styleBible]);

  const handleSaveStyle = async () => {
    setSaving(true);
    try {
      await onSaveStyleBible(style);
    } finally {
      setSaving(false);
    }
  };

  const handleAddAsset = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const resolvedName = assetName.trim() || assetFile?.name.replace(/\.[^.]+$/, '') || '';
    if (!resolvedName && !assetFile) return;
    setUploading(true);
    try {
      await onAddAsset({
        scope: assetScope,
        file: assetFile,
        name: resolvedName,
        type: assetType,
        description: assetDesc.trim(),
      });
      setAssetName('');
      setAssetDesc('');
      setAssetFile(null);
      if (fileRef.current) fileRef.current.value = '';
    } finally {
      setUploading(false);
    }
  };

  const handleGenerateImage = async (asset: AssetRef) => {
    setGeneratingAssetId(asset.id);
    try {
      await onGenerateAssetImage(asset);
    } finally {
      setGeneratingAssetId(null);
    }
  };

  const wrapAssetAction = async (id: string, fn: () => Promise<void>) => {
    setBusyAssetId(id);
    try {
      await fn();
    } finally {
      setBusyAssetId(null);
    }
  };

  const canAdd = Boolean(assetName.trim() || assetFile) && !uploading;

  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-6 p-6 lg:grid-cols-2">
      {/* Global Style Bible */}
      <section className="flex flex-col gap-4 rounded-2xl border border-[#2a3040] bg-[#141720] p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Palette className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-semibold text-white">Style Bible</h2>
          </div>
          <button
            type="button"
            onClick={handleSaveStyle}
            disabled={saving}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Style'}
          </button>
        </div>

        <p className="text-xs text-slate-400">
          Injected automatically into every composed Veo 3.1 prompt to keep your whole music video visually cohesive.
        </p>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-slate-300">Visual Style</span>
          <textarea
            rows={2}
            value={style.visualStyle}
            onChange={(e) => setStyle({ ...style, visualStyle: e.target.value })}
            className="rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2 text-xs text-slate-100 outline-none focus:border-indigo-500"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-slate-300">Color Palette</span>
          <input
            type="text"
            value={style.colorPalette}
            onChange={(e) => setStyle({ ...style, colorPalette: e.target.value })}
            className="rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2 text-xs text-slate-100 outline-none focus:border-indigo-500"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-slate-300">Cinematography &amp; Lens</span>
          <input
            type="text"
            value={style.cinematography}
            onChange={(e) => setStyle({ ...style, cinematography: e.target.value })}
            className="rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2 text-xs text-slate-100 outline-none focus:border-indigo-500"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-slate-300">Negative Prompt</span>
          <input
            type="text"
            value={style.negativePrompt}
            onChange={(e) => setStyle({ ...style, negativePrompt: e.target.value })}
            className="rounded-xl border border-[#2a3040] bg-[#0b0d12] px-3 py-2 text-xs text-slate-100 outline-none focus:border-indigo-500"
          />
        </label>

        <div className="grid grid-cols-3 gap-3 pt-1">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Aspect Ratio</span>
            <select
              value={style.aspectRatio}
              onChange={(e) => setStyle({ ...style, aspectRatio: e.target.value as AspectRatio })}
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-xs text-slate-100 outline-none"
            >
              <option value="16:9">16:9 Landscape</option>
              <option value="9:16">9:16 Vertical</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Default Res</span>
            <select
              value={style.defaultResolution}
              onChange={(e) => setStyle({ ...style, defaultResolution: e.target.value as Resolution })}
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-xs text-slate-100 outline-none"
            >
              <option value="720p">720p (4/6/8s clips)</option>
              <option value="1080p">1080p (8s clips)</option>
              <option value="4k">4K (8s clips)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Default Tier</span>
            <select
              value={style.defaultTier}
              onChange={(e) => setStyle({ ...style, defaultTier: e.target.value as VeoTier })}
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-2 text-xs text-slate-100 outline-none"
            >
              <option value="lite">Veo 3.1 Lite</option>
              <option value="fast">Veo 3.1 Fast</option>
              <option value="standard">Veo 3.1 Standard</option>
            </select>
          </label>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3">
          <input
            type="checkbox"
            checked={!style.generateAudio}
            onChange={(e) => setStyle({ ...style, generateAudio: !e.target.checked })}
            className="mt-0.5 h-4 w-4 accent-emerald-500"
          />
          <div>
            <div className="text-xs font-semibold text-emerald-200">
              Video-only generation (Recommended for music videos)
            </div>
            <div className="text-[11px] text-emerald-300/80">
              Disables Veo native audio on Vertex AI since you supply your own song — cutting Standard 1080p cost in half ({formatMoney(0.4, currencyConfig)}/s → {formatMoney(0.2, currencyConfig)}/s).
            </div>
          </div>
        </label>
      </section>

      {/* Cast & Reference Asset Library */}
      <section className="flex flex-col gap-4 rounded-2xl border border-[#2a3040] bg-[#141720] p-5">
        <div className="flex items-center gap-2">
          <User className="h-5 w-5 text-indigo-400" />
          <h2 className="text-base font-semibold text-white">Cast &amp; Reference Assets</h2>
        </div>

        <p className="text-xs text-slate-400">
          Save characters, locations, or styles as project-only or shared across all projects. Reference images are optional — then click a character&apos;s pill in{' '}
          <strong className="text-slate-200">Timeline Studio → Cast &amp; Refs</strong> to attach it to any scene.
        </p>

        <form
          onSubmit={(e) => void handleAddAsset(e)}
          className="flex flex-col gap-2.5 rounded-xl border border-[#2a3040] bg-[#1c202c] p-3.5"
        >
          <div className="inline-flex w-fit rounded-lg border border-[#2a3040] bg-[#0b0d12] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setAssetScope('project')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                assetScope === 'project'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Folder className="h-3 w-3" />
              Project Only
            </button>
            <button
              type="button"
              onClick={() => setAssetScope('shared')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                assetScope === 'shared'
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Globe className="h-3 w-3" />
              Shared (All Projects)
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={assetName}
              onChange={(e) => setAssetName(e.target.value)}
              placeholder="Name (e.g. Head Potter)"
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500 sm:col-span-2"
            />
            <select
              value={assetType}
              onChange={(e) => setAssetType(e.target.value as AssetType)}
              className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2 py-1.5 text-xs text-slate-100 outline-none"
            >
              <option value="character">Character</option>
              <option value="location">Location</option>
              <option value="style">Style</option>
            </select>
          </div>

          <textarea
            rows={2}
            value={assetDesc}
            onChange={(e) => setAssetDesc(e.target.value)}
            placeholder="Concise visual traits (hair, wardrobe, lighting, architecture)…"
            className="resize-none rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="flex flex-col gap-0.5 text-[10px] text-slate-400">
              <span>Reference image (optional)</span>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => setAssetFile(e.target.files?.[0] ?? null)}
                className="text-[11px] text-slate-400 file:mr-2 file:rounded-md file:border-0 file:bg-[#0b0d12] file:px-2.5 file:py-1 file:text-[11px] file:text-slate-200"
              />
            </label>
            <button
              type="submit"
              disabled={!canAdd}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" />
              {uploading
                ? 'Saving…'
                : assetType === 'character'
                  ? 'Add Character'
                  : 'Add Reference'}
            </button>
          </div>
        </form>

        {/* Project Assets Section */}
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <Folder className="h-3.5 w-3.5 text-indigo-400" />
            This Project ({project.assets.length})
          </div>
          {project.assets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#2a3040] px-3 py-4 text-center text-[11px] text-slate-500">
              No project-only cast or references yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {project.assets.map((asset) => (
                <AssetCard
                  key={asset.id}
                  projectId={project.id}
                  asset={{ ...asset, scope: 'project' }}
                  isShared={false}
                  generating={generatingAssetId === asset.id}
                  busy={busyAssetId === asset.id}
                  cooldownRemainingSec={cooldownRemainingSec}
                  onUpdate={(a, patch) => wrapAssetAction(a.id, () => onUpdateAsset(a, patch))}
                  onGenerateImage={handleGenerateImage}
                  onShare={(id) => wrapAssetAction(id, () => onShareAsset(id))}
                  onDelete={(a) => wrapAssetAction(a.id, () => onDeleteAsset(a))}
                />
              ))}
            </div>
          )}
        </div>

        {/* Shared Library Section */}
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <Globe className="h-3.5 w-3.5 text-sky-400" />
            Shared Across All Projects ({sharedAssets.length})
          </div>
          {sharedAssets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#2a3040] px-3 py-4 text-center text-[11px] text-slate-500">
              No shared references yet. Toggle &ldquo;Shared (All Projects)&rdquo; above or click Share on any project card.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {sharedAssets.map((asset) => (
                <AssetCard
                  key={asset.id}
                  projectId={project.id}
                  asset={{ ...asset, scope: 'shared' }}
                  isShared
                  generating={generatingAssetId === asset.id}
                  busy={busyAssetId === asset.id}
                  cooldownRemainingSec={cooldownRemainingSec}
                  onUpdate={(a, patch) => wrapAssetAction(a.id, () => onUpdateAsset(a, patch))}
                  onGenerateImage={handleGenerateImage}
                  onCopyToProject={(id) => wrapAssetAction(id, () => onCopySharedAsset(id))}
                  onDelete={(a) => wrapAssetAction(a.id, () => onDeleteAsset(a))}
                />
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
