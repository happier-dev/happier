import * as React from 'react';
import type { PackAssetExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';

import { encodeBase64 } from '@/encryption/base64';
import { packAssetKey } from '@happier-dev/plugin-ui/presentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const EMPTY_ASSET_URIS: ReadonlyMap<string, string> = new Map();

type AssetDemand = Readonly<{ key: string; ref: PackAssetExpressionRefV1 }>;
type MountedAssetDemand = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  abort: AbortController;
  members: Map<string, AssetDemand>;
}>;

type ResolvedAssets = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  uris: ReadonlyMap<string, string>;
}>;

/**
 * Opens exact pack-asset references (pack, asset and version) through the exact-asset reader under the
 * reader's Account lifetime, keyed by `packAssetKey`. A member that cannot be opened (denied, purged,
 * signed out) is absent, so its consumer keeps the authored `:label:`. Nothing is read while `refs` is
 * empty or the lifetime is missing, retired or `enabled` is false.
 */
export function useExactPackAssetUris(
  refs: readonly PackAssetExpressionRefV1[],
  accountLifetime: ServerAccountScopeLifetime | null | undefined,
  enabled = true,
): ReadonlyMap<string, string> {
  const lifetime = enabled && refs.length > 0 ? accountLifetime : null;
  const [resolved, setResolved] = React.useState<ResolvedAssets | null>(null);
  const demandRef = React.useRef<MountedAssetDemand | null>(null);
  React.useEffect(() => {
    setResolved(null);
    if (!lifetime?.isCurrent()) return;
    const demand: MountedAssetDemand = { lifetime, abort: new AbortController(), members: new Map() };
    demandRef.current = demand;
    const release = () => {
      demandRef.current = null;
      demand.abort.abort();
      demand.members.clear();
    };
    const retire = lifetime.onRetire(() => {
      release();
      setResolved(null);
    });
    return () => {
      retire.dispose();
      release();
    };
  }, [lifetime]);

  React.useEffect(() => {
    const demand = demandRef.current;
    if (!demand) return;
    const keys = new Map(refs.map((ref) => [packAssetKey(ref), ref]));
    const withdrawn: string[] = [];
    for (const key of demand.members.keys()) {
      if (keys.has(key)) continue;
      demand.members.delete(key);
      withdrawn.push(key);
    }
    if (withdrawn.length > 0) {
      setResolved((current) => {
        if (current?.lifetime !== demand.lifetime || !withdrawn.some((key) => current.uris.has(key))) return current;
        const uris = new Map(current.uris);
        for (const key of withdrawn) uris.delete(key);
        return uris.size > 0 ? { lifetime: demand.lifetime, uris } : null;
      });
    }

    // Admit the newly presented members as one batch. The reader shares pending
    // requests for members of the same pack version.
    const added: AssetDemand[] = [];
    for (const [key, ref] of keys) {
      if (demand.members.has(key)) continue;
      const read = { key, ref };
      demand.members.set(key, read);
      added.push(read);
    }
    if (added.length === 0) return;
    void import('@/components/discussions/readDiscussionAssetMember')
      .then(async ({ readDiscussionAssetMembers }) => {
        const opened = await readDiscussionAssetMembers(demand.lifetime.scope, added.map(({ ref }) => ref), demand.abort.signal);
        const available = opened.flatMap((member, index) => {
          const read = added[index];
          if (!member || demand.members.get(read.key) !== read) return [];
          return [{ read, uri: `data:${member.mediaType};base64,${encodeBase64(member.bytes)}` }];
        });
        if (available.length === 0) return;
        setResolved((current) => {
          const present = available.filter(({ read }) => demand.members.get(read.key) === read);
          if (present.length === 0) return current;
          const uris = new Map(current?.lifetime === demand.lifetime ? current.uris : undefined);
          for (const { read, uri } of present) uris.set(read.key, uri);
          return { lifetime: demand.lifetime, uris };
        });
      })
      .catch(() => {
        /* Denied or purged pack members stay on their authored label. */
      });
  }, [lifetime, refs]);
  return resolved && resolved.lifetime === lifetime ? resolved.uris : EMPTY_ASSET_URIS;
}
