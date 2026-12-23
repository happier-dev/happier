import { describe, expect, it } from 'vitest';

import { ConnectedServiceIdSchema } from '../../../connect/connectedServiceBindings.js';
import {
  RELEASED_CONNECTED_SERVICE_IDS,
  supportsConnectedServiceOperation,
} from '../../../connect/connectedServiceReaderSupport.js';
import { FeaturesResponseSchema } from '../../../features.js';
import { ConnectedServicesCapabilitiesSchema } from './connectedServicesCapabilities.js';

describe('ConnectedServicesCapabilitiesSchema', () => {
  it('preserves recognized service IDs when the relay advertises an unknown future service ID', () => {
    const parsed = ConnectedServicesCapabilitiesSchema.parse({
      supportedServiceIds: [...ConnectedServiceIdSchema.options, 'future-service'],
    });

    expect(parsed.supportedServiceIds).toEqual([...ConnectedServiceIdSchema.options]);
    expect(parsed.supportedServiceIds).toContain('antigravity');

    const features = FeaturesResponseSchema.parse({
      features: { connectedServices: { enabled: true } },
      capabilities: {
        connectedServices: {
          supportedServiceIds: [...ConnectedServiceIdSchema.options, 'future-service'],
        },
      },
    });
    expect(features.capabilities.connectedServices.supportedServiceIds).toEqual([
      ...ConnectedServiceIdSchema.options,
    ]);
    expect(supportsConnectedServiceOperation(features, 'antigravity')).toBe(true);
  });

  it('deduplicates recognized service IDs while dropping unrecognized string IDs', () => {
    const parsed = ConnectedServicesCapabilitiesSchema.parse({
      supportedServiceIds: ['antigravity', 'future-service', 'openai-codex', 'antigravity'],
    });

    expect(parsed.supportedServiceIds).toEqual(['antigravity', 'openai-codex']);
  });

  it('returns an empty list when all advertised string service IDs are unrecognized', () => {
    const parsed = ConnectedServicesCapabilitiesSchema.parse({
      supportedServiceIds: ['future-service-a', 'future-service-b'],
    });

    expect(parsed.supportedServiceIds).toEqual([]);
  });

  it('retains the legacy fallback when supportedServiceIds is missing or malformed', () => {
    expect(ConnectedServicesCapabilitiesSchema.parse({}).supportedServiceIds).toEqual([
      ...RELEASED_CONNECTED_SERVICE_IDS,
    ]);
    expect(
      ConnectedServicesCapabilitiesSchema.parse({
        supportedServiceIds: '["antigravity"]',
      }).supportedServiceIds,
    ).toEqual([...RELEASED_CONNECTED_SERVICE_IDS]);
    expect(
      ConnectedServicesCapabilitiesSchema.parse({
        supportedServiceIds: null,
      }).supportedServiceIds,
    ).toEqual([...RELEASED_CONNECTED_SERVICE_IDS]);
    expect(
      ConnectedServicesCapabilitiesSchema.parse({
        supportedServiceIds: ['antigravity', 42],
      }).supportedServiceIds,
    ).toEqual([...RELEASED_CONNECTED_SERVICE_IDS]);
  });
});
