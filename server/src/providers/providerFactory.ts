import type { ProviderId, ProviderSettings } from '@sonorreel/shared';
import { MockProvider } from './mockProvider.js';
import type { VideoProvider } from './types.js';
import { VeoProvider } from './veoProvider.js';

export function getProvider(providerId: ProviderId, settings: ProviderSettings): VideoProvider {
  if (providerId === 'veo-gemini' || providerId === 'veo-vertex') {
    return new VeoProvider(providerId, settings);
  }
  return new MockProvider();
}

export * from './types.js';
