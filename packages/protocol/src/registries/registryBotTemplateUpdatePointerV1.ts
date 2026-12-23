import type { MarketplaceIndexEntryV1 } from '../marketplace/marketplaceIndexV1.js';
import type { RegistryItemPointerV1 } from './registryContentRefV1.js';
import type { RegistrySourceDescriptorV1 } from './registrySourcesV1.js';
import { hasImmutableRegistryPublicationVersionsV1 } from './communityIndexReadV1.js';

/** Select the existing registry offer without acquiring the template release. */
export function selectRegistryBotTemplateUpdatePointerV1(
  pointer: RegistryItemPointerV1,
  listing: MarketplaceIndexEntryV1,
): RegistryItemPointerV1 {
  return listing.updatePolicy === 'pinned' ? pointer : { ...pointer, version: listing.distribution.version };
}


/** Mutable catalogs retain their existing single payload read and nested release owner. */
export function selectRegistryStoreBotTemplateReadDemandV1(source: RegistrySourceDescriptorV1 | undefined):
  Readonly<{ kind: 'summary' }> | Readonly<{ kind: 'payload' }> {
  return { kind: hasImmutableRegistryPublicationVersionsV1(source) ? 'summary' : 'payload' };
}

/** Only the Community summary demand uses this disposition; mutable catalogs use their payload owner. */
export function selectRegistryStoreBotTemplateUpdateV1(pointer: RegistryItemPointerV1,
  observation: import('./registryUpstreamV1.js').RegistryUpdateCheckResultV1['results'][number]):
  | Readonly<{ kind: 'current' }>
  | Readonly<{ kind: 'read'; source: RegistryItemPointerV1 }>
  | Readonly<{ kind: 'unavailable'; status?: import('./registryUpstreamV1.js').RegistrySourceFailureV1 }> {
  const { upstream } = observation;
  if (upstream.state === 'unchecked') return { kind: 'unavailable', status: upstream.reason };
  if (upstream.state === 'removed_from_source') return { kind: 'unavailable', status: { state: 'not_found' } };
  if (upstream.state === 'current') return { kind: 'current' };
  if (upstream.latest?.kind !== 'version') return { kind: 'unavailable', status: { state: 'invalid_source' } };
  return { kind: 'read', source: { ...pointer, version: upstream.latest.version } };
}
