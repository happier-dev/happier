import * as React from 'react';
import type { WidgetDefinitionRefV1, WidgetDefinitionV1, WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { useActiveServerAccountScopeLifetime, useArtifact } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readWidgetDefinitionArtifactV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { useArtifactBody } from '@/components/artifacts/useArtifactBody';

/** The row a page of another Home already opened for a saved widget. That Home's Account is the surface's `accountLifetime`. */
export type AddressedWidgetDefinition = Readonly<{ artifact: DecryptedArtifact }>;

/** Existing per-Artifact invalidation feeds the canonical exact Artifact reader, never a second byte store. */
/** `artifact`: the row an available saved definition was opened from, read under the surface's Home. */
export type MountedWidgetDefinitionV1 = Readonly<{ definition: WidgetDefinitionV1 | null; state: 'loading' | 'available' | 'unavailable'; reasonCode?: string;
    artifact?: DecryptedArtifact }>;
export function useWidgetDefinition(scope: WidgetSurfaceRefV1, reference: WidgetDefinitionRefV1, enabled = true, admittedViewer?: ServerAccountScope,
    addressed?: AddressedWidgetDefinition, accountLifetime?: ServerAccountScopeLifetime): MountedWidgetDefinitionV1 {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = accountLifetime ?? activeLifetime;
    const viewer = lifetime?.scope ?? null;
    const artifactId = reference.kind === 'artifact' ? reference.artifactId : '';
    const stored = useArtifact(artifactId);
    const current = enabled && !!lifetime?.isCurrent() && !!viewer && areServerProfileIdentifiersEquivalent(viewer.serverId, scope.serverId)
        && (viewer.accountId === scope.accountId || reference.kind === 'inline' && areServerAccountScopesEqual(viewer, admittedViewer));
    // A surface of another Home reads the row through that Home's Account; this device's store holds the current Home's rows.
    const otherHome = !addressed && !!accountLifetime && !areServerAccountScopesEqual(accountLifetime.scope, activeLifetime?.scope);
    const reads = !addressed && current && !!artifactId;
    // One body hydration/publication owner serves Documents and exact saved definitions.
    // Its publication acknowledgement prevents our own row from restarting its read.
    // An addressed page already opened its row and keeps it current, so nothing is read or retained here.
    const body = useArtifactBody(addressed ? '' : artifactId, reads && !otherHome ? stored ?? null : null,
        { readMissing: reads, ...(otherHome && accountLifetime ? { lifetime: accountLifetime, readPolicy: 'addressed' as const } : {}) });
    const artifact = addressed ? addressed.artifact : otherHome ? body.result?.artifact ?? null : stored;
    const opened = React.useMemo<MountedWidgetDefinitionV1>(() => {
        if (body.state === 'missing') return { definition: null, state: 'unavailable', reasonCode: 'widget_definition_not_found' };
        if (!artifact) return { definition: null, state: body.state === 'failed' ? 'unavailable' : 'loading',
            ...(body.state === 'failed' ? { reasonCode: 'widget_definition_unavailable' } : {}) };
        if (!artifact.ownerAccountId || artifact.access === undefined) return { definition: null, state: body.state === 'failed' ? 'unavailable' : 'loading',
            ...(body.state === 'failed' ? { reasonCode: 'widget_definition_unavailable' } : {}) };
        if (artifact.id !== artifactId || artifact.ownerAccountId !== scope.accountId)
            return { definition: null, state: 'unavailable', reasonCode: 'widget_definition_account_mismatch' };
        if (!artifact.isDecrypted || !artifact.rawHeader || artifact.body === null
            || artifact.body !== undefined && typeof artifact.body !== 'string')
            return { definition: null, state: 'unavailable', reasonCode: 'widget_definition_unavailable' };
        if (artifact.body === undefined) return { definition: null, state: body.state === 'failed' ? 'unavailable' : 'loading',
            ...(body.state === 'failed' ? { reasonCode: 'widget_definition_unavailable' } : {}) };
        try {
            return { definition: readWidgetDefinitionArtifactV1({ artifactId, header: artifact.rawHeader, body: artifact.body }), state: 'available', artifact };
        } catch {
            return { definition: null, state: 'unavailable', reasonCode: 'widget_definition_unavailable' };
        }
    }, [artifact, artifactId, scope.accountId, body.state]);
    if (!current) {
        // A saved widget opens only for its owner. Sharing its Artifact does not admit a guest
        // to open it on a live surface.
        const privateToOwner = enabled && reference.kind === 'artifact' && !!lifetime?.isCurrent() && !!viewer
            && areServerProfileIdentifiersEquivalent(viewer.serverId, scope.serverId) && viewer.accountId !== scope.accountId;
        return { definition: null, state: 'unavailable', reasonCode: privateToOwner ? 'widget_definition_owner_only' : 'widget_scope_unavailable' };
    }
    if (reference.kind === 'inline') return { definition: reference.definition, state: 'available' };
    return opened;
}
