import type { Scene } from './types.js';

export interface LrcLine {
  timeSec: number;
  text: string;
}

export interface BuildScenesOptions {
  maxSceneDurationSec?: number;
  minSceneDurationSec?: number;
}

const TIMESTAMP_REGEX = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

function roundSec(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Parses standard .lrc timestamped lyrics, supporting [mm:ss], [mm:ss.xx], [mm:ss.xxx],
 * and multiple timestamps per line.
 */
export function parseLrc(text: string): LrcLine[] {
  const results: LrcLine[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const matches = [...line.matchAll(TIMESTAMP_REGEX)];
    if (matches.length === 0) continue;

    // Strip all timestamp tags to isolate lyric text.
    const lyricText = line.replace(TIMESTAMP_REGEX, '').trim();
    // Skip pure metadata lines like [ar:Artist], [ti:Title] because they don't match TIMESTAMP_REGEX.
    for (const match of matches) {
      const minutes = Number.parseInt(match[1], 10);
      const seconds = Number.parseInt(match[2], 10);
      const fractionRaw = match[3] ?? '0';
      const fraction =
        fractionRaw.length === 1
          ? Number.parseInt(fractionRaw, 10) / 10
          : fractionRaw.length === 2
            ? Number.parseInt(fractionRaw, 10) / 100
            : Number.parseInt(fractionRaw.slice(0, 3), 10) / 1000;
      const timeSec = roundSec(minutes * 60 + seconds + fraction);
      results.push({ timeSec, text: lyricText });
    }
  }

  return results.sort((a, b) => a.timeSec - b.timeSec);
}

/**
 * Formats timed lyric lines into standard .lrc text ([mm:ss.xx] text).
 */
export function formatLrc(lines: LrcLine[]): string {
  return [...lines]
    .filter((l) => l.text.trim().length > 0)
    .sort((a, b) => a.timeSec - b.timeSec)
    .map((l) => {
      const safe = Math.max(0, l.timeSec);
      const mins = Math.floor(safe / 60);
      const secs = safe - mins * 60;
      const wholeSecs = Math.floor(secs);
      const hundredths = Math.round((secs - wholeSecs) * 100);
      const adjWhole = hundredths === 100 ? wholeSecs + 1 : wholeSecs;
      const adjMins = adjWhole >= 60 ? mins + 1 : mins;
      const finalSecs = adjWhole % 60;
      const finalHundredths = hundredths === 100 ? 0 : hundredths;
      return `[${String(adjMins).padStart(2, '0')}:${String(finalSecs).padStart(2, '0')}.${String(finalHundredths).padStart(2, '0')}] ${l.text.trim()}`;
    })
    .join('\n');
}

function makeSceneDraft(
  index: number,
  startSec: number,
  endSec: number,
  lyrics: string,
  titleHint: string,
  makeId: () => string,
): Scene {
  const cleanLyrics = lyrics.trim();
  const title = titleHint || (cleanLyrics ? summarizeTitle(cleanLyrics, index) : `Scene ${index + 1}`);
  return {
    id: makeId(),
    title,
    startSec: roundSec(startSec),
    endSec: roundSec(endSec),
    lyrics: cleanLyrics,
    description: cleanLyrics
      ? `Cinematic visual sequence illustrating: "${cleanLyrics.split('\n')[0]}"`
      : 'Atmospheric establishing instrumental shot matching the musical arrangement.',
    mood: index === 0 ? 'Atmospheric, anticipatory' : 'Cinematic, evocative',
    cameraMove: index % 2 === 0 ? 'slow-push-in' : 'tracking',
    transitionIn: index === 0 ? 'cut' : 'crossfade',
    transitionDurationSec: index === 0 ? 0 : 0.6,
    tierOverride: null,
    assetIds: [],
    continuityFromPrevious: false,
    shots: [],
  };
}

function summarizeTitle(lyrics: string, index: number): string {
  const firstLine = lyrics.split(/\r?\n/)[0]?.trim() ?? '';
  if (!firstLine) return `Scene ${index + 1}`;
  const words = firstLine.split(/\s+/).slice(0, 4).join(' ');
  return words.length > 28 ? `${words.slice(0, 27)}…` : words;
}

/**
 * Groups timestamped LRC lines into contiguous scenes covering [0, totalDurationSec].
 */
export function buildScenesFromLrc(
  lines: LrcLine[],
  totalDurationSec: number,
  makeId: () => string,
  options: BuildScenesOptions = {},
): Scene[] {
  const maxDur = options.maxSceneDurationSec ?? 12;
  const minDur = options.minSceneDurationSec ?? 4;
  const duration = Math.max(4, roundSec(totalDurationSec));

  const nonEmpty = lines
    .filter((l) => l.text.trim().length > 0 && l.timeSec < duration)
    .sort((a, b) => a.timeSec - b.timeSec);

  if (nonEmpty.length === 0) {
    return [makeSceneDraft(0, 0, duration, '', 'Opening Scene', makeId)];
  }

  interface Group {
    startSec: number;
    endSec: number;
    lines: string[];
    titleHint: string;
  }

  const groups: Group[] = [];

  if (nonEmpty[0].timeSec >= 2) {
    groups.push({
      startSec: 0,
      endSec: nonEmpty[0].timeSec,
      lines: [],
      titleHint: 'Intro',
    });
  }

  let currentStart = nonEmpty[0].timeSec >= 2 ? nonEmpty[0].timeSec : 0;
  let currentLines: string[] = [nonEmpty[0].text];

  for (let i = 1; i < nonEmpty.length; i++) {
    const line = nonEmpty[i];
    const proposedDur = line.timeSec - currentStart;

    if (proposedDur >= minDur && (proposedDur >= maxDur || i === nonEmpty.length - 1)) {
      if (proposedDur > maxDur || currentLines.length >= 2) {
        groups.push({
          startSec: currentStart,
          endSec: line.timeSec,
          lines: currentLines,
          titleHint: '',
        });
        currentStart = line.timeSec;
        currentLines = [line.text];
        continue;
      }
    }

    if (proposedDur >= maxDur) {
      groups.push({
        startSec: currentStart,
        endSec: line.timeSec,
        lines: currentLines,
        titleHint: '',
      });
      currentStart = line.timeSec;
      currentLines = [line.text];
    } else {
      currentLines.push(line.text);
    }
  }

  if (currentLines.length > 0) {
    const remaining = duration - currentStart;
    if (remaining > maxDur && currentStart + maxDur < duration - 2) {
      groups.push({
        startSec: currentStart,
        endSec: currentStart + Math.min(8, remaining - 3),
        lines: currentLines,
        titleHint: '',
      });
      groups.push({
        startSec: currentStart + Math.min(8, remaining - 3),
        endSec: duration,
        lines: [],
        titleHint: 'Outro',
      });
    } else {
      groups.push({
        startSec: currentStart,
        endSec: duration,
        lines: currentLines,
        titleHint: '',
      });
    }
  }

  // Ensure exact contiguous coverage [0, duration].
  if (groups.length > 0) {
    groups[0].startSec = 0;
    groups[groups.length - 1].endSec = duration;
    for (let i = 1; i < groups.length; i++) {
      groups[i].startSec = groups[i - 1].endSec;
    }
  }

  return groups
    .filter((g) => g.endSec - g.startSec > 0.2)
    .map((g, idx) => makeSceneDraft(idx, g.startSec, g.endSec, g.lines.join('\n'), g.titleHint, makeId));
}

/**
 * Splits plain lyrics by blank-line stanzas (or groups of 2 lines if no blank lines)
 * and distributes them proportionally across [0, totalDurationSec].
 */
export function buildScenesFromPlainLyrics(
  text: string,
  totalDurationSec: number,
  makeId: () => string,
): Scene[] {
  const duration = Math.max(4, roundSec(totalDurationSec));
  const trimmed = text.trim();
  if (!trimmed) {
    return [makeSceneDraft(0, 0, duration, '', 'Opening Scene', makeId)];
  }

  const rawStanzas = trimmed
    .split(/\r?\n\s*\r?\n/)
    .map((s) =>
      s
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    )
    .filter((lines) => lines.length > 0);

  let stanzas: string[][] = rawStanzas;
  // If user pasted a single block without blank lines, group into pairs of lines.
  if (rawStanzas.length === 1 && rawStanzas[0].length > 2) {
    stanzas = [];
    for (let i = 0; i < rawStanzas[0].length; i += 2) {
      stanzas.push(rawStanzas[0].slice(i, i + 2));
    }
  }

  const weights = stanzas.map((lines) => Math.max(1, lines.reduce((sum, l) => sum + Math.max(8, l.length), 0)));
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  let cursor = 0;
  return stanzas.map((lines, idx) => {
    const isLast = idx === stanzas.length - 1;
    const share = (weights[idx] / totalWeight) * duration;
    const startSec = roundSec(cursor);
    const endSec = isLast ? duration : roundSec(Math.min(duration - 0.5, cursor + Math.max(2, share)));
    cursor = endSec;
    return makeSceneDraft(idx, startSec, endSec, lines.join('\n'), '', makeId);
  });
}
