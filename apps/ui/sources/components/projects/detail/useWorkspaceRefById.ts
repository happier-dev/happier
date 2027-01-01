import { useAccountInventoryDemand, useActiveServerAccountScope, useProjectAccountRows, useWorkspaceRefs } from '@/sync/domains/state/storage';
import * as React from 'react';

import type { WorkspaceRefResolutionV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { EMPTY_WORKSPACE_REFS, isProjectAccountRowsCensusComplete, type ProjectAccountRowsStatus } from '@/sync/store/domains/projectAccountRows';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    resolveProjectSelectionPreferenceKeys, type ProjectSelectionPreferenceKeys,
} from '@/sync/domains/settings/projectSelectionPersistence';
import { useAddressedProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';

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

type ProjectCheckoutSelection = Readonly<{
    workspaceRefs: readonly WorkspaceRefV1[];
    addressedLifetime: ServerAccountScopeLifetime | null;
    preferenceKeys: ProjectSelectionPreferenceKeys | null;
}>;

export const ProjectCheckoutSelectionContext = React.createContext<ProjectCheckoutSelection | null>(null);

export function useProjectCheckoutWorkspaceRefs() {
    const selection = React.useContext(ProjectCheckoutSelectionContext);
    const activeRefs = useWorkspaceRefs(selection === null);
    return selection?.workspaceRefs ?? activeRefs;
}

export type AddressedWorkspaceRefResolution = Exclude<WorkspaceRefResolutionV1, { kind: 'resolved' }>
    | (Extract<WorkspaceRefResolutionV1, { kind: 'resolved' }> & Readonly<{ checkoutSelection: ProjectCheckoutSelection }>)
    | WorkspaceRefUnconfirmed | WorkspaceRefHomeUnbound;

/** Deep links retain qualified candidates for the incumbent choose/repair surface. */
export function useWorkspaceRefResolutionById(workspaceRefId: string | null, explicitServerId?: string | null): WorkspaceRefResolutionV1 | WorkspaceRefUnconfirmed {
    return useLocalWorkspaceRefResolution(workspaceRefId, explicitServerId).resolution;
}

const PROJECT_ROWS_INVENTORY = Object.freeze(['projectRows'] as const);

function useLocalWorkspaceRefResolution(workspaceRefId: string | null, explicitServerId?: string | null) {
    const enabled = workspaceRefId !== null;
    useAccountInventoryDemand(PROJECT_ROWS_INVENTORY, enabled);
    const workspaceRefsV1 = useWorkspaceRefs(enabled);
    const census = useProjectAccountRows(rows => rows, enabled);
    const censusComplete = isProjectAccountRowsCensusComplete(census);
    const censusStatus = census?.status ?? 'idle';
    return React.useMemo(() => {
        const id = String(workspaceRefId ?? '').trim();
        const refs = Array.isArray(workspaceRefsV1) ? workspaceRefsV1 : EMPTY_WORKSPACE_REFS;
        const resolution = resolveWorkspaceRefById(refs, id, explicitServerId ?? undefined);
        return { refs, resolution: resolution.kind === 'missing' && !censusComplete
            ? { kind: 'unconfirmed' as const, status: censusStatus }
            : resolution };
    }, [censusComplete, censusStatus, explicitServerId, workspaceRefId, workspaceRefsV1]);
}

/** The Project destination qualifies its checkout against the Home named in the route. */
export function useAddressedWorkspaceRefResolutionById(workspaceRefId: string | null, serverId?: string | null): AddressedWorkspaceRefResolution {
    const activeScope = useActiveServerAccountScope(undefined, workspaceRefId !== null);
    const foreignHome = workspaceRefId !== null && serverId && !areServerProfileIdentifiersEquivalent(serverId, activeScope?.serverId ?? '') ? serverId : null;
    const local = useLocalWorkspaceRefResolution(foreignHome ? null : workspaceRefId, serverId);
    const { binding, resolution: credential } = useServerCredentialAccountScopeBinding(foreignHome);
    const { result: addressed, retry } = useAddressedProjectCheckoutCensus(binding);
    return React.useMemo(() => {
        if (!foreignHome || workspaceRefId === null) {
            return local.resolution.kind === 'resolved' ? { ...local.resolution,
                checkoutSelection: { workspaceRefs: local.refs, addressedLifetime: null,
                    preferenceKeys: resolveProjectSelectionPreferenceKeys(local.refs, local.resolution.ref) } } : local.resolution;
        }
        if (!binding && credential.kind !== 'resolving' && credential.kind !== 'bound') {
            return { kind: 'homeUnbound', serverId: foreignHome, resolution: credential };
        }
        if (!addressed) return { kind: 'unconfirmed', status: 'loading' };
        const snapshot = addressed.snapshot;
        const refs = snapshot?.workspaceRefs ?? EMPTY_WORKSPACE_REFS;
        const result = resolveWorkspaceRefById(refs, workspaceRefId, foreignHome);
        if (result.kind === 'missing' && !isProjectAccountRowsCensusComplete(snapshot)) {
            return { kind: 'unconfirmed', status: snapshot?.status ?? 'error', retry };
        }
        if (result.kind !== 'resolved') return result;
        return { ...result, checkoutSelection: { workspaceRefs: refs, addressedLifetime: binding,
            // A foreign census can only establish this Home's qualified checkout preferences.
            preferenceKeys: resolveProjectSelectionPreferenceKeys(refs, result.ref, false) } };
    }, [addressed, binding, credential, foreignHome, local, retry, workspaceRefId]);
}

export function useWorkspaceRefById(workspaceRefId: string, explicitServerId?: string | null): WorkspaceRefV1 | null {
    const result = useWorkspaceRefResolutionById(workspaceRefId, explicitServerId);
    return result.kind === 'resolved' ? result.ref : null;
}
