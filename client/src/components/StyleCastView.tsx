import React, { useEffect, useRef, useState } from 'react';
import { Palette, Trash2, Upload, User } from 'lucide-react';
import {
  formatMoney,
  type AspectRatio,
  type AssetType,
  type CurrencyDisplayConfig,
  type Project,
  type Resolution,
  type StyleBible,
  type VeoTier,
} from '@sonorreel/shared';
import { mediaUrl } from '../api/client';

interface StyleCastViewProps {
  project: Project;
  currencyConfig: CurrencyDisplayConfig;
  onSaveStyleBible: (patch: Partial<StyleBible>) => Promise<void>;
  onUploadAsset: (opts: { file: File; name: string; type: AssetType; description: string }) => Promise<void>;
  onDeleteAsset: (assetId: string) => Promise<void>;
}

export const StyleCastView: React.FC<StyleCastViewProps> = ({
  project,
  currencyConfig,
  onSaveStyleBible,
  onUploadAsset,
  onDeleteAsset,
}) => {
  const [style, setStyle] = useState<StyleBible>(project.styleBible);
  const [saving, setSaving] = useState(false);

  const [assetName, setAssetName] = useState('');
  const [assetType, setAssetType] = useState<AssetType>('character');
  const [assetDesc, setAssetDesc] = useState('');
  const [assetFile, setAssetFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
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

  const handleAddAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assetFile) return;
    setUploading(true);
    try {
      await onUploadAsset({
        file: assetFile,
        name: assetName.trim() || assetFile.name.replace(/\.[^.]+$/, ''),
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
          <span className="text-[11px] font-medium text-slate-300">Cinematography & Lens</span>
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
          <h2 className="text-base font-semibold text-white">Cast & Reference Assets</h2>
        </div>

        <p className="text-xs text-slate-400">
          Upload reusable character, location, or style reference images. Attach up to <strong>3 references per scene</strong> (Veo 3.1 API limit).
        </p>

        <form
          onSubmit={handleAddAsset}
          className="flex flex-col gap-2.5 rounded-xl border border-[#2a3040] bg-[#1c202c] p-3.5"
        >
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={assetName}
              onChange={(e) => setAssetName(e.target.value)}
              placeholder="Name (e.g. Maya)"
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

          <input
            type="text"
            value={assetDesc}
            onChange={(e) => setAssetDesc(e.target.value)}
            placeholder="Concise visual traits (hair, wardrobe, lighting, architecture)…"
            className="rounded-lg border border-[#2a3040] bg-[#0b0d12] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => setAssetFile(e.target.files?.[0] ?? null)}
              className="text-[11px] text-slate-400 file:mr-2 file:rounded-md file:border-0 file:bg-[#0b0d12] file:px-2.5 file:py-1 file:text-[11px] file:text-slate-200"
            />
            <button
              type="submit"
              disabled={!assetFile || uploading}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" />
              {uploading ? 'Uploading…' : 'Add Reference'}
            </button>
          </div>
        </form>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {project.assets.map((asset) => (
            <div
              key={asset.id}
              className="flex flex-col overflow-hidden rounded-xl border border-[#2a3040] bg-[#0b0d12]"
            >
              <div className="relative aspect-square w-full overflow-hidden bg-[#141720]">
                <img
                  src={mediaUrl(project.id, 'assets', asset.filename)}
                  alt={asset.name}
                  className="h-full w-full object-cover"
                />
                <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium uppercase text-slate-200">
                  {asset.type}
                </span>
                <button
                  type="button"
                  onClick={() => void onDeleteAsset(asset.id)}
                  title="Delete asset"
                  className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-slate-300 transition hover:bg-rose-600 hover:text-white"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="p-2.5">
                <div className="truncate text-xs font-semibold text-white">{asset.name}</div>
                <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">
                  {asset.description || 'No description provided'}
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
