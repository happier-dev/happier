import { AsyncLocalStorage } from 'node:async_hooks';
import type { FeaturesResponse } from '@happier-dev/protocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { normalizeBaseUrl } from '@/diagnostics/httpClient';

import type { CliServerFeaturesSnapshot } from './serverFeaturesClient';

/** Runtime gates, Session, Team and Live Activity capabilities, and the portable Home identity are public. */
export function projectSessionHostHomeFeatures(snapshot: CliServerFeaturesSnapshot | undefined): FeaturesResponse | null {
  if (snapshot?.status !== 'ready') return null;
  const { session, serverIdentity, changes, connectedServices, accountStoredContentCompatibility, liveActivities, teams } = snapshot.features.capabilities;
  return FeaturesResponseSchema.parse({ features: snapshot.features.features,
    capabilities: { session, serverIdentity, changes, connectedServices, accountStoredContentCompatibility, liveActivities, teams } });
}

type FeaturesReader = () => CliServerFeaturesSnapshot | undefined;
const sessionHomeFeatures = new AsyncLocalStorage<{ origin: string; read: FeaturesReader }>();

export function readSessionHostHomeFeatures(serverUrl: string): CliServerFeaturesSnapshot | undefined {
  const owner = sessionHomeFeatures.getStore();
  return owner?.origin === normalizeBaseUrl(serverUrl) ? owner.read() : undefined;
}

/** One host attachment, scoped again to the runner's verified transport destination. */
export function createSessionHostHomeFeatures() {
  let publication: { serverId: string; snapshot?: CliServerFeaturesSnapshot } | undefined;
  return {
    hold(serverId: string, signal: AbortSignal) {
      const current: NonNullable<typeof publication> = { serverId };
      publication = current;
      signal.addEventListener('abort', () => {
        if (publication === current) publication = undefined;
      }, { once: true });
      return (features: FeaturesResponse | null) => {
        if (publication === current && !signal.aborted) {
          current.snapshot = features ? { status: 'ready', features, provenance: 'public' } : undefined;
        }
      };
    },
    run<T>(serverId: string, serverUrl: string, run: () => T): T {
      return sessionHomeFeatures.run({
        origin: normalizeBaseUrl(serverUrl),
        read: () => publication?.serverId === serverId ? publication.snapshot : undefined,
      }, run);
    },
  };
}
