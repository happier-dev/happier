import { gt as semverGt } from 'semver';
import type { MarketplaceIndexEntryV1, MarketplaceIndexSourceSnapshotV1 } from './marketplaceIndexV1.js';

/** Published catalog identities have the same meaning in browsing and exact review. */
export function readMarketplaceSourceListingsV1(snapshot: MarketplaceIndexSourceSnapshotV1,
  pinned?: Readonly<{ pluginId: string; version: string }>): Readonly<{
  entries: readonly MarketplaceIndexEntryV1[];
}> {
  const entries = new Map<string, MarketplaceIndexEntryV1>();
  const distributions = new Map<string, MarketplaceIndexEntryV1>();
  for (const entry of snapshot.entries) {
    const prior = entries.get(entry.pluginId);
    const channel = `${entry.distribution.registryOrigin}\u0000${entry.distribution.packageName.toLowerCase()}`;
    const priorChannel = prior ? `${prior.distribution.registryOrigin}\u0000${prior.distribution.packageName.toLowerCase()}` : null;
    if (priorChannel && priorChannel !== channel) continue;
    const key = `${channel}\u0000${entry.distribution.version}`;
    if (distributions.has(key)) continue;
    distributions.set(key, entry);
    if (!prior || semverGt(entry.distribution.version, prior.distribution.version)) entries.set(entry.pluginId, entry);
  }
  // Validate the entire source before selecting a frozen version. Browsing
  // still projects latest, but an exact read must not silently substitute it.
  return { entries: pinned ? [...distributions.values()].filter(entry => entry.pluginId === pinned.pluginId
    && entry.distribution.version === pinned.version) : [...entries.values()] };
}
