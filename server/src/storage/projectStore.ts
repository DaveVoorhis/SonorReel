import fs from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type { Project, ProjectSummary, RenderRecord, StyleBible } from '@sonorreel/shared';
import { getDataDir } from '../config.js';

export const MEDIA_CATEGORIES = ['audio', 'assets', 'keyframes', 'clips', 'renders'] as const;
export type MediaCategory = (typeof MEDIA_CATEGORIES)[number];

export function isValidMediaCategory(cat: string): cat is MediaCategory {
  return (MEDIA_CATEGORIES as readonly string[]).includes(cat);
}

export function getProjectsRoot(): string {
  return path.join(getDataDir(), 'projects');
}

export function getProjectDir(projectId: string): string {
  if (!projectId || path.basename(projectId) !== projectId || projectId.includes('..')) {
    throw new Error('Invalid project ID');
  }
  return path.join(getProjectsRoot(), projectId);
}

export function getProjectCategoryDir(projectId: string, category: MediaCategory): string {
  return path.join(getProjectDir(projectId), category);
}

export function resolveMediaFile(projectId: string, category: string, filename: string): string {
  if (!isValidMediaCategory(category)) {
    throw new Error(`Invalid media category: ${category}`);
  }
  if (!filename || path.basename(filename) !== filename || filename.includes('..') || filename.includes('\0')) {
    throw new Error('Invalid filename');
  }
  const baseDir = getProjectCategoryDir(projectId, category);
  const fullPath = path.resolve(baseDir, filename);
  if (!fullPath.startsWith(path.resolve(baseDir) + path.sep)) {
    throw new Error('Path traversal denied');
  }
  return fullPath;
}

export function ensureProjectDirs(projectId: string): void {
  const dir = getProjectDir(projectId);
  fs.mkdirSync(dir, { recursive: true });
  for (const cat of MEDIA_CATEGORIES) {
    fs.mkdirSync(path.join(dir, cat), { recursive: true });
  }
}

export function defaultStyleBible(): StyleBible {
  return {
    visualStyle: 'Atmospheric cinematic music video, rich film grain, expressive lighting',
    colorPalette: 'Deep slate shadows, electric cyan highlights, warm amber accents',
    cinematography: '35mm anamorphic lens, shallow depth of field, subtle halation',
    negativePrompt: 'blurry, distorted faces, watermark, garbled text, low resolution, jerky motion',
    aspectRatio: '16:9',
    defaultResolution: '720p',
    defaultTier: 'fast',
    generateAudio: false,
  };
}

function projectJsonPath(projectId: string): string {
  return path.join(getProjectDir(projectId), 'project.json');
}

export function saveProject(project: Project): Project {
  ensureProjectDirs(project.id);
  const updated: Project = {
    ...project,
    updatedAt: new Date().toISOString(),
  };
  const filePath = projectJsonPath(project.id);
  const tmpPath = `${filePath}.${nanoid(6)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
  return updated;
}

export function createProject(name: string, styleBible?: Partial<StyleBible>): Project {
  const id = nanoid(10);
  const now = new Date().toISOString();
  const project: Project = {
    id,
    name: name.trim() || 'Untitled Music Video',
    createdAt: now,
    updatedAt: now,
    audio: null,
    styleBible: { ...defaultStyleBible(), ...styleBible },
    assets: [],
    scenes: [],
    renders: [],
  };
  return saveProject(project);
}

export function sortRendersNewestFirst(renders: RenderRecord[]): RenderRecord[] {
  return [...renders].sort((a, b) => {
    const aMs = Date.parse(a.createdAt);
    const bMs = Date.parse(b.createdAt);
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && bMs !== aMs) {
      return bMs - aMs;
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export function getProject(projectId: string): Project | null {
  try {
    const filePath = projectJsonPath(projectId);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const project = JSON.parse(raw) as Project;
    if (Array.isArray(project.renders) && project.renders.length > 0) {
      const hydrated = project.renders.map((r) => {
        if (Number.isFinite(Date.parse(r.createdAt))) return r;
        try {
          const stat = fs.statSync(resolveMediaFile(projectId, 'renders', r.filename));
          return { ...r, createdAt: stat.mtime.toISOString() };
        } catch {
          return r;
        }
      });
      project.renders = sortRendersNewestFirst(hydrated);
    }
    return project;
  } catch {
    return null;
  }
}

export function listProjects(): ProjectSummary[] {
  const root = getProjectsRoot();
  if (!fs.existsSync(root)) return [];

  const entries = fs.readdirSync(root, { withFileTypes: true });
  const summaries: ProjectSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const project = getProject(entry.name);
    if (!project) continue;
    let shotCount = 0;
    let readyClipCount = 0;
    for (const scene of project.scenes) {
      for (const shot of scene.shots) {
        shotCount += 1;
        if (shot.activeClipTakeId && shot.clipTakes.some((t) => t.id === shot.activeClipTakeId)) {
          readyClipCount += 1;
        }
      }
    }
    summaries.push({
      id: project.id,
      name: project.name,
      updatedAt: project.updatedAt,
      durationSec: project.audio?.durationSec ?? 0,
      sceneCount: project.scenes.length,
      shotCount,
      readyClipCount,
      renderCount: project.renders.length,
      hasAudio: Boolean(project.audio),
    });
  }

  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deleteProject(projectId: string): boolean {
  const dir = getProjectDir(projectId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}
