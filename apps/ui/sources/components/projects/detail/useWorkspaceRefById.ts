import { useActiveServerAccountScope, useProjectAccountRows, useWorkspaceRefs } from '@/sync/domains/state/storage';
import * as React from 'react';

import type { WorkspaceRefResolutionV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { isProjectAccountRowsCensusComplete, type ProjectAccountRowsStatus } from '@/sync/store/domains/projectAccountRows';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useAddressedProjectCheckoutCensus } from './useAddressedProjectCheckoutCensus';

/**
 * A checkout the opened census does not list yet, because the rows are still loading, failed, are
 * locked or partial: not known to be gone. Its page says so and offers Retry, never "missing".
 */
export type WorkspaceRefUnconfirmed = Readonly<{ kind: 'unconfirmed'; status: ProjectAccountRowsStatus; retry?: () => void }>;

/** The route names a Home this device can't read now (never saved, signed out, sign-in unreadable): nothing is known about the checkout. */
export type WorkspaceRefHomeUnbound = Readonly<{
    kind: 'homeUnbound';
    serverId: string;
    resolution: Exclude<ServerCredentialAccountScopeResolution, Readonly<{ kind: 'bound' | 'resolving' }>>;
}>;

/** Deep links retain qualified candidates for the incumbent choose/repair surface. */
export function useWorkspaceRefResolutionById(workspaceRefId: string, explicitServerId?: string | null): WorkspaceRefResolutionV1 | WorkspaceRefUnconfirmed {
    const workspaceRefsV1 = useWorkspaceRefs();
    const census = useProjectAccountRows();
    const censusComplete = isProjectAccountRowsCensusComplete(census);
    const censusStatus = census?.status ?? 'idle';
    return React.useMemo(() => {
        const id = String(workspaceRefId ?? '').trim();
        const refs = Array.isArray(workspaceRefsV1) ? workspaceRefsV1 : [];
        const resolution = resolveWorkspaceRefById(refs, id, explicitServerId ?? undefined);
        if (resolution.kind === 'missing' && !censusComplete) return { kind: 'unconfirmed', status: censusStatus } as const;
        return resolution;
    }, [censusComplete, censusStatus, explicitServerId, workspaceRefId, workspaceRefsV1]);
}

/** The Project destination qualifies its checkout against the Home named in the route. */
export function useAddressedWorkspaceRefResolutionById(workspaceRefId: string, serverId?: string | null): WorkspaceRefResolutionV1 | WorkspaceRefUnconfirmed | WorkspaceRefHomeUnbound {
    const local = useWorkspaceRefResolutionById(workspaceRefId, serverId);
    const activeScope = useActiveServerAccountScope();
    const foreignHome = serverId && !areServerProfileIdentifiersEquivalent(serverId, activeScope?.serverId ?? '') ? serverId : null;
    const { binding, resolution: credential } = useServerCredentialAccountScopeBinding(foreignHome);
    const { result: addressed, retry } = useAddressedProjectCheckoutCensus(binding);
    return React.useMemo(() => {
        if (!foreignHome) return local;
        // The current Home's rows may keep a checkout of another Home; that they lack one proves nothing about it.
        if (!binding && credential.kind !== 'resolving' && local.kind !== 'missing') return local;
        if (!binding && credential.kind !== 'resolving' && credential.kind !== 'bound') {
            return { kind: 'homeUnbound', serverId: foreignHome, resolution: credential };
        }
        if (!addressed) return { kind: 'unconfirmed', status: 'loading' };
        const snapshot = addressed.snapshot;
        const result = resolveWorkspaceRefById(snapshot?.workspaceRefs ?? [], workspaceRefId, foreignHome);
        if (result.kind === 'missing' && !isProjectAccountRowsCensusComplete(snapshot)) {
            return { kind: 'unconfirmed', status: snapshot?.status ?? 'error', retry };
        }
        return result;
    }, [addressed, binding, credential, foreignHome, local, retry, workspaceRefId]);
}

export function useWorkspaceRefById(workspaceRefId: string, explicitServerId?: string | null): WorkspaceRefV1 | null {
    const result = useWorkspaceRefResolutionById(workspaceRefId, explicitServerId);
    return result.kind === 'resolved' ? result.ref : null;
}
