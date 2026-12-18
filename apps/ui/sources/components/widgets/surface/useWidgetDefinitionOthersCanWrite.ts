import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readArtifactAudienceFactsV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import type {
  WidgetDefinitionRefV1,
  WidgetDefinitionV1,
} from '@happier-dev/protocol/widgets';

import { useArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import { useArtifactAudienceWake } from '@/components/artifacts/useArtifactAudience';
import {
  useActiveServerAccountScope,
  useArtifact,
} from '@/sync/domains/state/storage';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';

/** Copies of one saved definition share the pending roster read for its revision and wake. */
const inFlight = new Map<string, Readonly<{
  wake: HomeAccountChangeEvent | null;
  read: Promise<boolean>;
}>>();

/**
 * Whether someone besides its owner can change a saved HTML definition, from the canonical Artifact sharing reader.
 * Read each revision before mounting. A grant-only wake refreshes the same revision without going back to loading.
 * A read that cannot prove who can write counts as writable by others.
 */
export function useWidgetDefinitionOthersCanWrite(
  reference: WidgetDefinitionRefV1,
  definition: WidgetDefinitionV1 | null,
  openedRow?: DecryptedArtifact,
  accountLifetime?: ServerAccountScopeLifetime,
  enabled = true,
): boolean | undefined {
  const presented = useLayoutPresentationActive();
  const active = presented && enabled;
  const activeScope = useActiveServerAccountScope(undefined, active && !accountLifetime);
  const scope = accountLifetime?.scope ?? activeScope;
  const client = useArtifactActionsClient(active ? scope : null);
  const artifactId = reference.kind === 'artifact' ? reference.artifactId : '';
  const stored = useArtifact(active && !openedRow ? artifactId : '');
  // The row the definition was opened from, under the surface's Home; direct callers on the current Home read the store.
  const artifact = openedRow ?? stored;
  const key =
    client &&
    scope &&
    artifact &&
    definition?.body.kind === 'html' &&
    artifact.bodyVersion !== undefined
      ? [
          scope.serverId,
          scope.accountId,
          artifactId,
          artifact.headerVersion,
          artifact.bodyVersion,
        ].join('\u0000')
      : null;
  const wake = useArtifactAudienceWake(scope?.serverId ?? null, key ? artifactId : null);
  const row = React.useRef(artifact);
  row.current = artifact;
  const [settled, setSettled] = React.useState<Readonly<{
    key: string;
    othersCanWrite: boolean;
  }> | null>(null);
  React.useEffect(() => {
    const current = row.current;
    if (!active) {
      setSettled(null);
      return;
    }
    if (!key || !client || !current) return;
    let live = true;
    let pending = inFlight.get(key);
    // Copies receive the same event. A later wake must read past an earlier pending snapshot.
    if (!pending || (wake && pending.wake !== wake)) {
      const read = readArtifactAudienceFactsV1({
        current: {
          artifactId,
          header: current.rawHeader ?? {},
          ownerAccountId: current.ownerAccountId,
          access: current.access,
          publicAudience: current.publicAudience,
        },
        readGrants: async () => {
          const outcome = await client.listAccessGrants(artifactId);
          if (!outcome.ok) throw new Error(outcome.failure.code);
          return outcome.value;
        },
      })
        .then(
          (facts) => facts.othersCanWrite,
          () => true,
        )
        .finally(() => {
          if (inFlight.get(key)?.read === read) inFlight.delete(key);
        });
      pending = { wake, read };
      inFlight.set(key, pending);
    }
    void pending.read.then((othersCanWrite) => {
      if (live) setSettled({ key, othersCanWrite });
    });
    return () => {
      live = false;
    };
  }, [active, artifactId, client, key, wake]);
  return settled?.key === key ? settled.othersCanWrite : undefined;
}
