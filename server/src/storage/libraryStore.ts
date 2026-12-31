import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type { AssetRef, AssetType } from '@sonorreel/shared';
import { getDataDir } from '../config.js';
import { resolveMediaFile } from './projectStore.js';

export function getLibraryDir(): string {
  return path.join(getDataDir(), 'library');
}

export function getLibraryAssetsDir(): string {
  return path.join(getLibraryDir(), 'assets');
}

function getLibraryJsonPath(): string {
  return path.join(getLibraryDir(), 'assets.json');
}

function ensureLibraryDirs(): void {
  fs.mkdirSync(getLibraryAssetsDir(), { recursive: true });
}

export function resolveLibraryAssetFile(filename: string): string {
  if (!filename || path.basename(filename) !== filename || filename.includes('..') || filename.includes('\0')) {
    throw new Error('Invalid filename');
  }
  const baseDir = getLibraryAssetsDir();
  const fullPath = path.resolve(baseDir, filename);
  if (!fullPath.startsWith(path.resolve(baseDir) + path.sep)) {
    throw new Error('Path traversal denied');
  }
  return fullPath;
}

export function resolveAssetFilePath(projectId: string, asset: AssetRef): string | null {
  if (!asset.filename) return null;
  if (asset.scope === 'shared') {
    return resolveLibraryAssetFile(asset.filename);
  }
  return resolveMediaFile(projectId, 'assets', asset.filename);
}

function readRawLibrary(): AssetRef[] {
  const jsonPath = getLibraryJsonPath();
  if (!fs.existsSync(jsonPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.map((item) => ({ ...(item as AssetRef), scope: 'shared' as const }));
  } catch {
    return [];
  }
}

function writeRawLibrary(assets: AssetRef[]): void {
  ensureLibraryDirs();
  const jsonPath = getLibraryJsonPath();
  const tmpPath = `${jsonPath}.${nanoid(6)}.tmp`;
  fs.writeFileSync(
    tmpPath,
    JSON.stringify(
      assets.map((a) => ({ ...a, scope: 'shared' as const })),
      null,
      2,
    ),
    'utf8',
  );
  fs.renameSync(tmpPath, jsonPath);
}

export function listSharedAssets(): AssetRef[] {
  return readRawLibrary();
}

export function getSharedAsset(assetId: string): AssetRef | null {
  return readRawLibrary().find((a) => a.id === assetId) ?? null;
}

export function createSharedAsset(asset: AssetRef): AssetRef {
  const assets = readRawLibrary();
  const next: AssetRef = { ...asset, scope: 'shared' };
  const idx = assets.findIndex((a) => a.id === next.id);
  if (idx >= 0) {
    assets[idx] = next;
  } else {
    assets.push(next);
  }
  writeRawLibrary(assets);
  return next;
}

export function updateSharedAsset(
  assetId: string,
  patch: {
    name?: string;
    type?: AssetType;
    description?: string;
    filename?: string | null;
    mimeType?: string | null;
  },
): AssetRef | null {
  const assets = readRawLibrary();
  const idx = assets.findIndex((a) => a.id === assetId);
  if (idx < 0) return null;

  const next: AssetRef = {
    ...assets[idx],
    scope: 'shared',
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.type !== undefined ? { type: patch.type } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
  };

  if (patch.filename === null) {
    delete next.filename;
    delete next.mimeType;
  } else if (patch.filename !== undefined) {
    next.filename = patch.filename;
    if (patch.mimeType !== undefined && patch.mimeType !== null) {
      next.mimeType = patch.mimeType;
    }
  } else if (patch.mimeType !== undefined && patch.mimeType !== null) {
    next.mimeType = patch.mimeType;
  }

  assets[idx] = next;
  writeRawLibrary(assets);
  return next;
}

export function deleteSharedAsset(assetId: string): AssetRef | null {
  const assets = readRawLibrary();
  const target = assets.find((a) => a.id === assetId) ?? null;
  if (!target) return null;

  writeRawLibrary(assets.filter((a) => a.id !== assetId));

  if (target.filename) {
    try {
      const filePath = resolveLibraryAssetFile(target.filename);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore file delete error
    }
  }
  return target;
}
