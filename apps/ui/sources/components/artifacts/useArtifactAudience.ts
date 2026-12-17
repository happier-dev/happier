import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';

import { useArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import {
  readArtifactAudience,
  type ArtifactAudience,
} from '@/sync/domains/artifacts/artifactAudience';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import {
  subscribeHomeAccountChange,
  type HomeAccountChangeEvent,
} from '@/sync/runtime/orchestration/homeAccountChange';

/** Grant changes have no Artifact revision. Audience readers wake on the addressed Home change. */
export function useArtifactAudienceWake(homeId: string | null, artifactId: string | null): HomeAccountChangeEvent | null {
  const [wake, setWake] = React.useState<Readonly<{
    homeId: string;
    artifactId: string;
    event: HomeAccountChangeEvent;
  }> | null>(null);
  React.useEffect(() => {
    if (!homeId || !artifactId) return;
    return subscribeHomeAccountChange(
      (event) => {
        if (event.changeKinds && !event.changeKinds.includes('artifact')) return;
        if (event.entityIds && !event.entityIds.includes(artifactId)) return;
        setWake({ homeId, artifactId, event });
      },
      { serverIds: [homeId], includeCatchUpPending: 'recovery' },
    );
  }, [homeId, artifactId]);
  return wake?.homeId === homeId && wake.artifactId === artifactId ? wake.event : null;
}

/**
 * Who an Artifact is shared with, for its page header: its own grant roster through the one audience projection Docs
 * use. A grant changes no Artifact revision, so the Account wake naming this Artifact is what reads it again. Unknown
 * (`null`) until read or when the roster cannot be read; never an empty audience. Only the identity and the access facts
 * the projection decides on re-read it; a body or title edit does not.
 */
export function useArtifactAudience(
  current: ArtifactSharingResourceV1 | null,
  sourceServerId?: string,
): ArtifactAudience | null {
  const active = useActiveServerAccountScope();
  const homeId = sourceServerId ?? active?.serverId ?? null;
  const { binding } = useServerCredentialAccountScopeBinding(homeId);
  const scope = binding?.scope ?? null;
  const client = useArtifactActionsClient(scope);
  const artifactId = current?.artifactId ?? null;
  const audienceKey = scope && artifactId ? JSON.stringify([scope.serverId, scope.accountId, artifactId]) : null;
  const presented = useLayoutPresentationActive();
  const wake = useArtifactAudienceWake(presented ? homeId : null, artifactId);
  const [audience, setAudience] = React.useState<Readonly<{
    key: string;
    value: ArtifactAudience | null;
  }> | null>(null);
  const currentRef = React.useRef(current);
  currentRef.current = current;
  const readKey = current
    ? JSON.stringify([
        current.artifactId,
        current.access ?? null,
        current.publicAudience ?? null,
        current.ownerAccountId ?? null,
      ])
    : null;
  React.useEffect(() => {
    const resource = currentRef.current;
    if (!presented || !client || !resource || !artifactId || !audienceKey) return;
    const controller = new AbortController();
    void readArtifactAudience({
      current: resource,
      signal: controller.signal,
      readGrants: async () => {
        const outcome = await client.listAccessGrants(artifactId);
        if (!outcome.ok) throw new Error(outcome.failure.code);
        return outcome.value;
      },
    }).then(
      (value) => {
        // A failed refresh keeps the last audience it read.
        if (!controller.signal.aborted && value)
          setAudience(previous => retainIfEqual(previous ?? undefined, { key: audienceKey, value }));
      },
      () => {},
    );
    return () => controller.abort();
  }, [presented, client, artifactId, audienceKey, readKey, wake]);
  return audience?.key === audienceKey ? audience.value : null;
}
