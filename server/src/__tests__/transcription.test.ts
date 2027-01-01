import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  normalizeGeminiTranscription,
  parseWhisperJsonOutput,
} from '../services/transcriptionService.js';
import {
  deleteWhisperModel,
  getInstalledModelPath,
  getWhisperCatalog,
  startModelDownload,
} from '../services/whisperModelService.js';

let tempDataDir = '';
let mockServer: http.Server | null = null;
let mockPayload = Buffer.alloc(0);

beforeAll(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonorreel-whisper-test-'));
  process.env.SONORREEL_DATA_DIR = tempDataDir;

  mockPayload = Buffer.alloc(64 * 1024, 0x42);
  mockServer = http.createServer((req, res) => {
    if (req.url === '/ggml-tiny.bin') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(mockPayload.length),
      });
      // Send in two chunks to exercise streaming write path.
      const half = Math.floor(mockPayload.length / 2);
      res.write(mockPayload.subarray(0, half));
      setTimeout(() => {
        res.end(mockPayload.subarray(half));
      }, 20);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => {
    mockServer!.listen(0, '127.0.0.1', resolve);
  });
  const addr = mockServer.address() as { port: number };
  process.env.SONORREEL_WHISPER_BASE_URL = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  if (mockServer) {
    await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
  }
  delete process.env.SONORREEL_WHISPER_BASE_URL;
  if (tempDataDir && fs.existsSync(tempDataDir)) {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
});

describe('transcriptionService parsers', () => {
  it('parses whisper-cli JSON output, strips noise tokens, deduplicates, and clamps bounds', () => {
    const sample = {
      transcription: [
        { offsets: { from: 0, to: 1500 }, text: ' [BLANK_AUDIO] ' },
        { offsets: { from: 1500, to: 3200 }, text: '(music)' },
        { offsets: { from: 3500, to: 6800 }, text: ' ♪ Neon droplets fall on glass ♪ ' },
        { offsets: { from: 3600, to: 6900 }, text: 'Neon droplets fall on glass' },
        { offsets: { from: 12000, to: 29000 }, text: 'Every shadow knows my name' },
      ],
    };
    const lines = parseWhisperJsonOutput(sample, 24);
    expect(lines).toEqual([
      { startSec: 3.5, endSec: 6.8, text: 'Neon droplets fall on glass' },
      { startSec: 12, endSec: 24, text: 'Every shadow knows my name' },
    ]);
  });

  it('normalizes markdown-fenced Gemini JSON with contiguous timestamps and valid enums', () => {
    let i = 0;
    const raw = `\`\`\`json
{
  "lines": [
    { "startSec": 1.2, "endSec": 5.5, "text": "Walking through the midnight rain" },
    { "startSec": 10.0, "endSec": 15.0, "text": "City lights are calling out" }
  ],
  "scenes": [
    {
      "title": "Intro Walk",
      "startSec": 2,
      "endSec": 9,
      "lyrics": "Walking through the midnight rain",
      "description": "Wide shot down rain-soaked street",
      "mood": "Moody cyan",
      "cameraMove": "bogus-move",
      "transitionIn": "crossfade",
      "transitionDurationSec": 5
    },
    {
      "title": "Chorus Rise",
      "startSec": 9.5,
      "endSec": 40,
      "lyrics": "City lights are calling out",
      "description": "Orbiting shot on rooftop",
      "mood": "Electric violet",
      "cameraMove": "orbit",
      "transitionIn": "wipe-left",
      "transitionDurationSec": 0.7
    }
  ]
}
\`\`\``;
    const res = normalizeGeminiTranscription(raw, 20, () => `sc-${++i}`);
    expect(res.lines).toHaveLength(2);
    expect(res.scenes).toHaveLength(2);
    expect(res.scenes[0].startSec).toBe(0);
    expect(res.scenes[0].endSec).toBe(9);
    expect(res.scenes[1].startSec).toBe(9);
    expect(res.scenes[1].endSec).toBe(20);
    expect(res.scenes[0].cameraMove).toBe('slow-push-in'); // sanitized fallback
    expect(res.scenes[0].transitionIn).toBe('cut'); // first scene forced to cut
    expect(res.scenes[1].cameraMove).toBe('orbit');
    expect(res.scenes[1].transitionIn).toBe('wipe-left');
    expect(res.scenes[1].transitionDurationSec).toBe(0.7);
  });

  it('preserves fade-from-black/white on scene 1, maps middle fades to dips, and keeps transitionOut on last scene only', () => {
    let i = 0;
    const raw = JSON.stringify({
      lines: [],
      scenes: [
        {
          title: 'Fade Opening',
          startSec: 0,
          endSec: 4,
          lyrics: '',
          description: 'Opens from black',
          mood: 'Moody',
          cameraMove: 'static',
          transitionIn: 'fade-from-black',
          transitionDurationSec: 1.2,
          transitionOut: 'fade-to-white',
          transitionOutDurationSec: 0.9,
        },
        {
          title: 'Middle Scene',
          startSec: 4,
          endSec: 8,
          lyrics: '',
          description: 'Dip through white',
          mood: 'Bright',
          cameraMove: 'tracking',
          transitionIn: 'fade-from-white',
          transitionDurationSec: 0.8,
          transitionOut: 'fade-to-white',
          transitionOutDurationSec: 0.7,
        },
        {
          title: 'Fade Finale',
          startSec: 8,
          endSec: 12,
          lyrics: '',
          description: 'Wipes right then closes to black',
          mood: 'Calm',
          cameraMove: 'slow-pull-out',
          transitionIn: 'wipe-right',
          transitionDurationSec: 0.6,
          transitionOut: 'fade-to-black',
          transitionOutDurationSec: 9,
        },
      ],
    });
    const res = normalizeGeminiTranscription(raw, 12, () => `sc-${++i}`);
    expect(res.scenes[0].transitionIn).toBe('fade-from-black');
    expect(res.scenes[0].transitionDurationSec).toBe(1.2);
    expect(res.scenes[0].transitionOut).toBe('none');
    expect(res.scenes[0].transitionOutDurationSec).toBe(0);
    expect(res.scenes[1].transitionIn).toBe('fade-white');
    expect(res.scenes[1].transitionDurationSec).toBe(0.8);
    expect(res.scenes[1].transitionOut).toBe('none');
    expect(res.scenes[1].transitionOutDurationSec).toBe(0);
    expect(res.scenes[2].transitionIn).toBe('wipe-right');
    expect(res.scenes[2].transitionDurationSec).toBe(0.6);
    expect(res.scenes[2].transitionOut).toBe('fade-to-black');
    expect(res.scenes[2].transitionOutDurationSec).toBe(5);
  });
});

describe('whisperModelService streaming downloader', () => {
  it('downloads ggml-tiny.bin atomically, cleans up .part, marks installed, and deletes cleanly', async () => {
    expect(getInstalledModelPath('tiny')).toBeNull();

    const started = startModelDownload('tiny');
    expect(['downloading', 'installed']).toContain(started.status);

    // Wait for streaming download to complete.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const catalog = getWhisperCatalog();
      const tiny = catalog.models.find((m) => m.id === 'tiny');
      if (tiny?.status === 'installed') break;
      await new Promise((r) => setTimeout(r, 40));
    }

    const installedPath = getInstalledModelPath('tiny');
    expect(installedPath).not.toBeNull();
    expect(fs.statSync(installedPath!).size).toBe(mockPayload.length);
    expect(fs.existsSync(`${installedPath}.part`)).toBe(false);

    expect(deleteWhisperModel('tiny')).toBe(true);
    expect(getInstalledModelPath('tiny')).toBeNull();
  });
});
