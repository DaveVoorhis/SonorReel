import { describe, expect, it } from 'vitest';
import { buildScenesFromLrc, buildScenesFromPlainLyrics, formatLrc, parseLrc } from '../lrcParser.js';

describe('lrcParser', () => {
  it('parses standard LRC timestamps including multi-tag lines', () => {
    const lrc = `
[ar:Demo Artist]
[ti:Neon Rain]
[00:04.50] Neon droplets on the glass
[00:10.00][00:22.25] We run beneath the silver skyline
[00:15] Shadows fading into amber
`;
    const parsed = parseLrc(lrc);
    expect(parsed).toEqual([
      { timeSec: 4.5, text: 'Neon droplets on the glass' },
      { timeSec: 10, text: 'We run beneath the silver skyline' },
      { timeSec: 15, text: 'Shadows fading into amber' },
      { timeSec: 22.25, text: 'We run beneath the silver skyline' },
    ]);
  });

  it('builds contiguous scenes covering [0, totalDurationSec] from LRC', () => {
    let id = 0;
    const lines = parseLrc(`
[00:03.00] First line
[00:06.00] Second line
[00:12.00] Third line
[00:18.00] Fourth line
`);
    const scenes = buildScenesFromLrc(lines, 24, () => `sc-${++id}`);
    expect(scenes[0].startSec).toBe(0);
    expect(scenes[scenes.length - 1].endSec).toBe(24);
    for (let i = 1; i < scenes.length; i++) {
      expect(scenes[i].startSec).toBe(scenes[i - 1].endSec);
    }
    expect(scenes.length).toBeGreaterThanOrEqual(3);
  });

  it('distributes plain lyric stanzas across total duration', () => {
    let id = 0;
    const plain = `First verse line one
First verse line two

Chorus hits the sky
Lights glow bright tonight`;
    const scenes = buildScenesFromPlainLyrics(plain, 20, () => `sc-${++id}`);
    expect(scenes).toHaveLength(2);
    expect(scenes[0].startSec).toBe(0);
    expect(scenes[1].endSec).toBe(20);
    expect(scenes[0].endSec).toBe(scenes[1].startSec);
  });

  it('round-trips lines cleanly with formatLrc and parseLrc', () => {
    const input = [
      { timeSec: 0, text: 'First lyric line' },
      { timeSec: 12.34, text: 'Second lyric line' },
      { timeSec: 65.5, text: 'Over one minute mark' },
    ];
    const formatted = formatLrc(input);
    expect(formatted).toContain('[00:00.00] First lyric line');
    expect(formatted).toContain('[00:12.34] Second lyric line');
    expect(formatted).toContain('[01:05.50] Over one minute mark');
    expect(parseLrc(formatted)).toEqual(input);
  });
});
