import fs from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import type { AspectRatio, CameraMove, VeoTier } from '@sonorreel/shared';

const CANDIDATE_FONTS = [
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  '/System/Library/Fonts/Supplemental/Andale Mono.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
];

let cachedFontFiles: string[] | null = null;

function getFontFiles(): string[] {
  if (cachedFontFiles) return cachedFontFiles;
  cachedFontFiles = CANDIDATE_FONTS.filter((p) => fs.existsSync(p));
  return cachedFontFiles;
}

export function renderSvgToPng(svg: string, width?: number): Buffer {
  const resvg = new Resvg(svg, {
    fitTo: width ? { mode: 'width', value: width } : { mode: 'original' },
    font: {
      fontFiles: getFontFiles(),
      loadSystemFonts: true,
      defaultFontFamily: 'Arial',
    },
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const paragraphs = text.replace(/\r/g, '').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length <= maxChars) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = word.length > maxChars ? word.slice(0, maxChars - 1) + '…' : word;
        if (lines.length >= maxLines) break;
      }
    }
    if (current && lines.length < maxLines) {
      lines.push(current);
    }
    if (lines.length >= maxLines) break;
  }

  return lines.slice(0, maxLines);
}

export function pickMoodPalette(mood: string, seed: number): { c1: string; c2: string; accent: string } {
  const m = mood.toLowerCase();
  if (m.includes('amber') || m.includes('gold') || m.includes('warm') || m.includes('sunset')) {
    return { c1: '#1a1108', c2: '#3d1e0d', accent: '#f59e0b' };
  }
  if (m.includes('cyan') || m.includes('neon') || m.includes('rain') || m.includes('night')) {
    return { c1: '#071426', c2: '#132a4a', accent: '#22d3ee' };
  }
  if (m.includes('violet') || m.includes('magenta') || m.includes('electric') || m.includes('chorus')) {
    return { c1: '#160a2b', c2: '#321454', accent: '#a78bfa' };
  }
  if (m.includes('emerald') || m.includes('forest') || m.includes('calm') || m.includes('dawn')) {
    return { c1: '#061a16', c2: '#0f362d', accent: '#34d399' };
  }
  const presets = [
    { c1: '#0f172a', c2: '#1e1b4b', accent: '#818cf8' },
    { c1: '#111827', c2: '#312e81', accent: '#38bdf8' },
    { c1: '#18181b', c2: '#3b0764', accent: '#e879f9' },
    { c1: '#0c1622', c2: '#1f2937', accent: '#fbbf24' },
  ];
  return presets[Math.abs(seed) % presets.length];
}

export function dimensionsFor(aspectRatio: AspectRatio, resolution: '720p' | '1080p' | '4k'): {
  width: number;
  height: number;
} {
  // Keep mock/assembly fast and capped cleanly at 1080p for assembly
  const isPortrait = aspectRatio === '9:16';
  if (resolution === '1080p' || resolution === '4k') {
    return isPortrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  }
  return isPortrait ? { width: 720, height: 1280 } : { width: 1280, height: 720 };
}

export interface StoryboardCardOptions {
  width: number;
  height: number;
  sceneIndex: number;
  shotIndex: number;
  totalShots: number;
  title: string;
  lyrics: string;
  description: string;
  mood: string;
  cameraMove: CameraMove;
  durationSec: number;
  tier: VeoTier;
  resolution: string;
  seed: number;
  isKeyframe: boolean;
  transparentBg?: boolean;
}

export function renderStoryboardCardPng(opts: StoryboardCardOptions): Buffer {
  const { width, height, sceneIndex, shotIndex, totalShots, title, lyrics, description, mood, cameraMove, durationSec, tier, resolution, seed, isKeyframe, transparentBg } = opts;
  const pal = pickMoodPalette(mood, seed);
  const scale = width / 1280;
  const pad = Math.round(52 * scale);
  const maxCharsTitle = Math.max(18, Math.floor((width - pad * 2) / (28 * scale)));
  const maxCharsDesc = Math.max(24, Math.floor((width - pad * 2) / (15 * scale)));
  const maxCharsLyric = Math.max(22, Math.floor((width - pad * 2) / (18 * scale)));

  const titleLines = wrapText(title || `Scene ${sceneIndex + 1}`, maxCharsTitle, 2);
  const descLines = wrapText(description || 'Instrumental cinematic sequence', maxCharsDesc, 3);
  const lyricLines = lyrics.trim() ? wrapText(lyrics.trim(), maxCharsLyric, 2) : [];

  const titleFontSize = Math.round(52 * scale);
  const badgeFontSize = Math.round(18 * scale);
  const descFontSize = Math.round(24 * scale);
  const lyricFontSize = Math.round(28 * scale);
  const monoFontSize = Math.round(17 * scale);
  const cornerLen = Math.round(32 * scale);
  const centerY = Math.round(height * 0.44);

  const bgLayer = transparentBg
    ? `<rect width="${width}" height="${height}" fill="rgba(6,8,14,0.28)" />`
    : `
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${pal.c1}" />
          <stop offset="100%" stop-color="${pal.c2}" />
        </linearGradient>
        <radialGradient id="glow" cx="72%" cy="28%" r="55%">
          <stop offset="0%" stop-color="${pal.accent}" stop-opacity="0.32" />
          <stop offset="100%" stop-color="${pal.accent}" stop-opacity="0" />
        </radialGradient>
      </defs>
      <rect width="${width}" height="${height}" fill="url(#bg)" />
      <rect width="${width}" height="${height}" fill="url(#glow)" />
      <circle cx="${Math.round(width * 0.8)}" cy="${Math.round(height * 0.25)}" r="${Math.round(height * 0.28)}" fill="none" stroke="${pal.accent}" stroke-opacity="0.16" stroke-width="${Math.max(1, 2 * scale)}" />
      <circle cx="${Math.round(width * 0.2)}" cy="${Math.round(height * 0.78)}" r="${Math.round(height * 0.18)}" fill="none" stroke="#ffffff" stroke-opacity="0.06" stroke-width="${Math.max(1, 2 * scale)}" />
    `;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  ${bgLayer}

  <!-- Subtle cinematic framing brackets -->
  <path d="M ${pad} ${pad + cornerLen} L ${pad} ${pad} L ${pad + cornerLen} ${pad}" fill="none" stroke="#ffffff" stroke-opacity="0.38" stroke-width="${Math.max(2, 2.5 * scale)}" />
  <path d="M ${width - pad - cornerLen} ${pad} L ${width - pad} ${pad} L ${width - pad} ${pad + cornerLen}" fill="none" stroke="#ffffff" stroke-opacity="0.38" stroke-width="${Math.max(2, 2.5 * scale)}" />
  <path d="M ${pad} ${height - pad - cornerLen} L ${pad} ${height - pad} L ${pad + cornerLen} ${height - pad}" fill="none" stroke="#ffffff" stroke-opacity="0.38" stroke-width="${Math.max(2, 2.5 * scale)}" />
  <path d="M ${width - pad - cornerLen} ${height - pad} L ${width - pad} ${height - pad} L ${width - pad} ${height - pad - cornerLen}" fill="none" stroke="#ffffff" stroke-opacity="0.38" stroke-width="${Math.max(2, 2.5 * scale)}" />

  <!-- Top pill metadata -->
  <rect x="${pad + 18 * scale}" y="${pad + 14 * scale}" width="${Math.round(280 * scale)}" height="${Math.round(38 * scale)}" rx="${Math.round(19 * scale)}" fill="rgba(10,12,20,0.68)" stroke="${pal.accent}" stroke-opacity="0.6" stroke-width="${Math.max(1, 1.5 * scale)}" />
  <circle cx="${pad + 40 * scale}" cy="${pad + 33 * scale}" r="${Math.round(5.5 * scale)}" fill="${pal.accent}" />
  <text x="${pad + 56 * scale}" y="${pad + 39 * scale}" font-family="Arial" font-weight="bold" font-size="${badgeFontSize}" fill="#f8fafc">SCENE ${sceneIndex + 1} · SHOT ${shotIndex + 1}/${totalShots}</text>

  <rect x="${width - pad - 246 * scale}" y="${pad + 14 * scale}" width="${Math.round(228 * scale)}" height="${Math.round(38 * scale)}" rx="${Math.round(19 * scale)}" fill="rgba(10,12,20,0.68)" stroke="rgba(255,255,255,0.18)" stroke-width="${Math.max(1, 1.5 * scale)}" />
  <text x="${width - pad - 132 * scale}" y="${pad + 39 * scale}" text-anchor="middle" font-family="Andale Mono" font-size="${monoFontSize}" fill="#e2e8f0">${escapeXml(isKeyframe ? 'KEYFRAME' : 'MOCK CLIP')} · ${durationSec.toFixed(1)}s</text>

  <!-- Title & description -->
  <rect x="${pad + 18 * scale}" y="${centerY - Math.round(92 * scale)}" width="${Math.round(width - (pad + 18 * scale) * 2)}" height="${Math.round(215 * scale)}" rx="${Math.round(18 * scale)}" fill="rgba(8,10,18,0.52)" stroke="rgba(255,255,255,0.10)" stroke-width="1" />
  <rect x="${pad + 18 * scale}" y="${centerY - Math.round(92 * scale)}" width="${Math.round(6 * scale)}" height="${Math.round(215 * scale)}" rx="3" fill="${pal.accent}" />

  ${titleLines
    .map(
      (line, idx) =>
        `<text x="${pad + 48 * scale}" y="${centerY - Math.round(34 * scale) + idx * Math.round(titleFontSize * 1.12)}" font-family="Arial" font-weight="bold" font-size="${titleFontSize}" fill="#ffffff">${escapeXml(line)}</text>`,
    )
    .join('\n  ')}

  ${descLines
    .map(
      (line, idx) =>
        `<text x="${pad + 48 * scale}" y="${centerY + Math.round((titleLines.length > 1 ? 42 : 16) * scale) + idx * Math.round(descFontSize * 1.32)}" font-family="Arial" font-size="${descFontSize}" fill="#cbd5e1">${escapeXml(line)}</text>`,
    )
    .join('\n  ')}

  <!-- Optional lyric cue strip -->
  ${
    lyricLines.length > 0
      ? `<rect x="${Math.round(width * 0.12)}" y="${height - pad - Math.round(118 * scale)}" width="${Math.round(width * 0.76)}" height="${Math.round((lyricLines.length === 2 ? 78 : 52) * scale)}" rx="${Math.round(14 * scale)}" fill="rgba(6,8,14,0.74)" stroke="${pal.accent}" stroke-opacity="0.35" stroke-width="1" />
      ${lyricLines
        .map(
          (line, idx) =>
            `<text x="${Math.round(width / 2)}" y="${height - pad - Math.round((lyricLines.length === 2 ? 84 : 84) * scale) + idx * Math.round(lyricFontSize * 1.25)}" text-anchor="middle" font-family="Arial" font-style="italic" font-size="${lyricFontSize}" fill="#fef3c7">“${escapeXml(line)}”</text>`,
        )
        .join('\n      ')}`
      : ''
  }

  <!-- Bottom technical specs footer -->
  <text x="${pad + 18 * scale}" y="${height - pad - Math.round(12 * scale)}" font-family="Andale Mono" font-size="${monoFontSize}" fill="#94a3b8">CAM: ${escapeXml(cameraMove.toUpperCase())}   ·   MOOD: ${escapeXml((mood || 'neutral').slice(0, 28).toUpperCase())}</text>
  <text x="${width - pad - 18 * scale}" y="${height - pad - Math.round(12 * scale)}" text-anchor="end" font-family="Andale Mono" font-size="${monoFontSize}" fill="#94a3b8">${escapeXml(tier.toUpperCase())} · ${escapeXml(resolution.toUpperCase())} · SEED ${seed}</text>
</svg>`;

  return renderSvgToPng(svg, width);
}

export function renderLyricOverlayPng(opts: { width: number; height: number; lyrics: string }): Buffer {
  const { width, height, lyrics } = opts;
  const scale = width / 1280;
  const maxChars = Math.max(24, Math.floor((width * 0.78) / (19 * scale)));
  const lines = wrapText(lyrics.trim(), maxChars, 2);
  if (lines.length === 0) {
    return renderSvgToPng(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"></svg>`,
      width,
    );
  }
  const fontSize = Math.round(32 * scale);
  const lineHeight = Math.round(fontSize * 1.3);
  const pillH = Math.round((lines.length * lineHeight) + 34 * scale);
  const longest = Math.max(...lines.map((l) => l.length));
  const pillW = Math.min(Math.round(width * 0.86), Math.max(Math.round(320 * scale), Math.round(longest * 19.5 * scale + 76 * scale)));
  const pillX = Math.round((width - pillW) / 2);
  const pillY = Math.round(height - pillH - 48 * scale);

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${Math.round(16 * scale)}" fill="rgba(8,10,16,0.78)" stroke="rgba(245,158,11,0.45)" stroke-width="${Math.max(1, 2 * scale)}" />
  ${lines
    .map(
      (line, idx) =>
        `<text x="${Math.round(width / 2)}" y="${pillY + Math.round(22 * scale + fontSize * 0.92 + idx * lineHeight)}" text-anchor="middle" font-family="Arial" font-weight="bold" font-size="${fontSize}" fill="#f8fafc">${escapeXml(line)}</text>`,
    )
    .join('\n  ')}
</svg>`;

  return renderSvgToPng(svg, width);
}
