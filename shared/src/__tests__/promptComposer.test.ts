import { describe, expect, it } from 'vitest';
import { composeShotPrompt } from '../promptComposer.js';
import type { Project, Scene, Shot } from '../types.js';

describe('composeShotPrompt', () => {
  it('merges style bible, assets (capped at 3), lyrics, camera, mood, and continuity', () => {
    const shot: Shot = {
      id: 'sh-1',
      index: 1,
      targetDurationSec: 6,
      requestDurationSec: 6,
      continuityMode: 'last-frame',
      keyframeTakes: [],
      clipTakes: [],
    };
    const scene: Scene = {
      id: 'sc-1',
      title: 'Rooftop Chorus',
      startSec: 6,
      endSec: 12,
      lyrics: 'City lights are calling\nWe own the midnight',
      description: 'Maya sings on a rain-soaked rooftop overlooking Tokyo',
      mood: 'electric violet and rain mist',
      cameraMove: 'orbit',
      transitionIn: 'crossfade',
      transitionDurationSec: 0.6,
      assetIds: ['a1', 'a2', 'a3', 'a4'],
      continuityFromPrevious: true,
      shots: [{ ...shot, index: 0, id: 'sh-0' }, shot],
    };
    const project: Project = {
      id: 'p1',
      name: 'Neon Rain',
      createdAt: '',
      updatedAt: '',
      audio: null,
      styleBible: {
        visualStyle: 'Anime-meets-live-action cyberpunk',
        colorPalette: 'Electric cyan, magenta, deep indigo',
        cinematography: 'Anamorphic 35mm lens flares',
        negativePrompt: 'lowres, watermark, blurry text',
        aspectRatio: '16:9',
        defaultResolution: '720p',
        defaultTier: 'fast',
        generateAudio: false,
      },
      assets: [
        { id: 'a1', name: 'Maya', type: 'character', description: 'Silver bob, neon jacket', filename: 'a1.png', mimeType: 'image/png', createdAt: '' },
        { id: 'a2', name: 'Rooftop', type: 'location', description: 'Rain-slick concrete', filename: 'a2.png', mimeType: 'image/png', createdAt: '' },
        { id: 'a3', name: 'Neon Style', type: 'style', description: 'Halation glow', filename: 'a3.png', mimeType: 'image/png', createdAt: '' },
        { id: 'a4', name: 'Extra', type: 'character', description: 'Should be capped out', filename: 'a4.png', mimeType: 'image/png', createdAt: '' },
      ],
      scenes: [scene],
      renders: [],
    };

    const result = composeShotPrompt(project, scene, shot);
    expect(result.referencedAssetIds).toEqual(['a1', 'a2', 'a3']);
    expect(result.prompt).toContain('Maya sings on a rain-soaked rooftop');
    expect(result.prompt).toContain('electric violet and rain mist');
    expect(result.prompt).toContain('orbital camera arc');
    expect(result.prompt).toContain('City lights are calling');
    expect(result.prompt).toContain('Anamorphic 35mm lens flares');
    expect(result.prompt).toContain('Seamless visual continuity');
    expect(result.prompt).not.toContain('Should be capped out');
    expect(result.negativePrompt).toBe('lowres, watermark, blurry text');
  });

  it('uses updated description without stale text and avoids double periods', () => {
    const shot: Shot = {
      id: 'sh-1',
      index: 0,
      targetDurationSec: 6,
      requestDurationSec: 6,
      continuityMode: 'independent',
      keyframeTakes: [],
      clipTakes: [],
    };
    const originalScene: Scene = {
      id: 'sc-1',
      title: 'Workshop',
      startSec: 0,
      endSec: 6,
      lyrics: '',
      description: 'Old draft description text.',
      mood: 'Warm sepia.',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: [],
      continuityFromPrevious: false,
      shots: [shot],
    };
    const updatedScene: Scene = {
      ...originalScene,
      description: 'New vivid workshop description.',
    };
    const project: Project = {
      id: 'p1',
      name: 'Pottery Song',
      createdAt: '',
      updatedAt: '',
      audio: null,
      styleBible: {
        visualStyle: 'Cinematic film grain.',
        colorPalette: ' Sepia-toned, antique feel.',
        cinematography: '35mm anamorphic lens.',
        negativePrompt: '',
        aspectRatio: '16:9',
        defaultResolution: '720p',
        defaultTier: 'fast',
        generateAudio: false,
      },
      assets: [],
      scenes: [updatedScene],
      renders: [],
    };

    const result = composeShotPrompt(project, updatedScene, shot);
    expect(result.prompt).toContain('New vivid workshop description.');
    expect(result.prompt).not.toContain('Old draft description text');
    expect(result.prompt).toContain('Color palette: Sepia-toned, antique feel.');
    expect(result.prompt).not.toContain('..');
  });

  it('merges shared assets and includes text-only refs while capping image-backed refs at 3', () => {
    const shot: Shot = {
      id: 'sh-1',
      index: 0,
      targetDurationSec: 6,
      requestDurationSec: 6,
      continuityMode: 'independent',
      keyframeTakes: [],
      clipTakes: [],
    };
    const scene: Scene = {
      id: 'sc-1',
      title: 'Pottery Hall',
      startSec: 0,
      endSec: 6,
      lyrics: '',
      description: 'Head Potter enters with Robot Helper',
      mood: 'Warm sepia',
      cameraMove: 'static',
      transitionIn: 'cut',
      transitionDurationSec: 0,
      assetIds: ['txt-1', 'img-1', 'img-2', 'img-3', 'img-4'],
      continuityFromPrevious: false,
      shots: [shot],
    };
    const project: Project = {
      id: 'p1',
      name: 'Pottery',
      createdAt: '',
      updatedAt: '',
      audio: null,
      styleBible: {
        visualStyle: 'Film grain',
        colorPalette: 'Sepia',
        cinematography: '35mm',
        negativePrompt: '',
        aspectRatio: '16:9',
        defaultResolution: '720p',
        defaultTier: 'fast',
        generateAudio: false,
      },
      assets: [
        { id: 'txt-1', name: 'Head Potter', type: 'character', description: 'Teacup hat', scope: 'project', createdAt: '' },
        { id: 'img-1', name: 'Stage 1', type: 'location', description: 'Brick kiln', filename: 's1.png', mimeType: 'image/png', scope: 'project', createdAt: '' },
      ],
      scenes: [scene],
      renders: [],
    };
    const sharedAssets = [
      { id: 'img-2', name: 'Robot Helper', type: 'character' as const, description: 'Brass arms', filename: 'r1.png', mimeType: 'image/png', scope: 'shared' as const, createdAt: '' },
      { id: 'img-3', name: 'Workshop', type: 'location' as const, description: 'Sunlit windows', filename: 'w1.png', mimeType: 'image/png', scope: 'shared' as const, createdAt: '' },
      { id: 'img-4', name: 'Extra Image', type: 'style' as const, description: 'Capped out', filename: 'e1.png', mimeType: 'image/png', scope: 'shared' as const, createdAt: '' },
    ];

    const result = composeShotPrompt(project, scene, shot, sharedAssets);
    expect(result.referencedAssetIds).toEqual(['img-1', 'img-2', 'img-3']);
    expect(result.prompt).toContain('Head Potter (character: Teacup hat)');
    expect(result.prompt).toContain('Robot Helper (character: Brass arms)');
    expect(result.prompt).toContain('Workshop (location: Sunlit windows)');
    expect(result.prompt).not.toContain('Extra Image');
  });
});
