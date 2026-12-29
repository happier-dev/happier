import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useActiveServerAccountScope, useMachineDisplayNamesById } from '@/sync/domains/state/storage';
import { useServerScopedMachineName } from '@/sync/store/hooks';
import {
    describeWorkspaceSyncEndpoint,
    nameWorkspaceSyncRelationshipEndpoints,
    projectWorkspaceSyncRelationships,
    projectWorkspaceSyncRelationshipSummaries,
    resolveWorkspaceSyncEndpointRefs,
    resolveWorkspaceSyncSetSummaries,
    type WorkspaceSyncRelationshipSummary,
} from './workspaceSyncRelationshipModel';
import {
    getWorkspaceSyncStatusSnapshot,
    subscribeWorkspaceSyncStatuses,
    type WorkspaceSyncStatusScope,
} from './workspaceSyncStatusStore';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useProjectAccountRows, useProjectAccountWorkspaceRef, type ProjectAccountRowsSnapshot } from '@/sync/domains/workspaces/projectAccountRows';
import { useAddressedProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import { resolveWorkspaceSyncRelationshipStateLabel, type WorkspaceSyncRelationshipStateLabelKey } from './workspaceSyncPresentation';

function scopeFor(summary: WorkspaceSyncRelationshipSummary): WorkspaceSyncStatusScope {
    const controllerEndpoint = [summary.alpha, summary.beta].find(
        (endpoint) => endpoint.workspaceRef?.machineId === summary.relationship.controllerMachineId,
    );
    return {
        relationshipId: summary.relationshipId,
        controllerMachineId: summary.relationship.controllerMachineId,
        serverId: controllerEndpoint?.workspaceRef?.serverId
            ?? summary.alpha.workspaceRef?.serverId
            ?? summary.beta.workspaceRef?.serverId,
    };
}

type RelationshipCensus = Pick<ProjectAccountRowsSnapshot, 'scope' | 'status' | 'coverage' | 'relationships'>;

function selectRelationshipCensus(rows: ProjectAccountRowsSnapshot | null): RelationshipCensus | null {
    if (!rows) return null;
    const { scope, status, coverage, relationships } = rows;
    return { scope, status, coverage, relationships };
}

function useRelationshipTopology(serverId?: string, enabled = true) {
    const activeScope = useActiveServerAccountScope(undefined, enabled && serverId !== undefined);
    const foreignHome = enabled && serverId !== undefined && !areServerProfileIdentifiersEquivalent(serverId, activeScope?.serverId ?? '')
        ? serverId : null;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(foreignHome);
    const { result, retry } = useAddressedProjectCheckoutCensus(binding);
    const active = useProjectAccountRows(useShallow(selectRelationshipCensus), enabled && foreignHome === null);
    const census = foreignHome ? result?.snapshot ?? null : active;
    const home = serverId ?? census?.scope.serverId;
    const relationships = census?.relationships;
    const relationshipModel = React.useMemo(() => projectWorkspaceSyncRelationships(relationships), [relationships]);
    const addressedRefs = result?.snapshot?.workspaceRefs;
    const foreignEndpoints = React.useMemo(
        () => foreignHome
            ? resolveWorkspaceSyncEndpointRefs(relationshipModel, addressedRefs ?? [], home)
            : null,
        [addressedRefs, foreignHome, home, relationshipModel],
    );
    const activeEndpoints = useProjectAccountRows(useShallow(rows =>
        resolveWorkspaceSyncEndpointRefs(relationshipModel, rows?.workspaceRefs ?? [], home),
    ), enabled && !foreignHome && relationshipModel.all.length > 0);
    const endpointRefs = foreignEndpoints ?? activeEndpoints;
    const machineIds = React.useMemo(() => home
        ? [...endpointRefs.values()].flatMap(ref => ref ? [ref.machineId] : [])
        : [], [home, endpointRefs]);
    const machineNamesById = useMachineDisplayNamesById(machineIds, { serverId: home });
    const summaries = React.useMemo(
        () => projectWorkspaceSyncRelationshipSummaries({ relationships: relationshipModel, endpointRefs, statuses: [], machineNamesById, serverId: home }),
        [home, machineNamesById, relationshipModel, endpointRefs],
    );
    const pending = foreignHome !== null && !result && (resolution.kind === 'bound' || resolution.kind === 'resolving');
    return { summaries, census, foreignHome, pending, retry: binding ? retry : undefined };
}

/** Relationship definitions with their endpoints named, before any daemon status. */
export function useWorkspaceSyncRelationshipTopology(serverId?: string): readonly WorkspaceSyncRelationshipSummary[] {
    return useRelationshipTopology(serverId).summaries;
}

/**
 * One persisted link as the app names it, without subscribing to its status: for readers that only
 * name the folders and machines (an approval for a link), never watch it.
 */
export function useWorkspaceSyncRelationshipSummary(
    relationshipId: string | null,
    serverId?: string,
): WorkspaceSyncRelationshipSummary | null {
    const relationship = useProjectAccountRows(rows => rows && (serverId === undefined || areServerProfileIdentifiersEquivalent(rows.scope.serverId, serverId))
        ? rows.relationships.find(row => row.relationshipId === relationshipId) ?? null : null, relationshipId !== null);
    const alpha = useProjectAccountWorkspaceRef(relationship?.alphaWorkspaceRefId ?? null, serverId);
    const beta = useProjectAccountWorkspaceRef(relationship?.betaWorkspaceRefId ?? null, serverId);
    const alphaName = useServerScopedMachineName(alpha?.serverId, alpha?.machineId);
    const betaName = useServerScopedMachineName(beta?.serverId, beta?.machineId);
    const definition = projectWorkspaceSyncRelationships(relationship ? [relationship] : null).all[0];
    if (!definition) return null;
    return {
        ...(serverId ? { serverId } : {}),
        relationshipId: definition.relationshipId,
        relationship: definition,
        ...nameWorkspaceSyncRelationshipEndpoints(
            describeWorkspaceSyncEndpoint(definition.alphaWorkspaceRefId, alpha, alphaName),
            describeWorkspaceSyncEndpoint(definition.betaWorkspaceRefId, beta, betaName),
        ),
        status: null,
    };
}

export function useWorkspaceSyncRelationshipSummaries(
    workspaceRefId?: string | null,
    serverId?: string,
): readonly WorkspaceSyncRelationshipSummary[] {
    return useWorkspaceSyncRelationshipSummariesWithCensus(workspaceRefId, serverId).summaries;
}

export function useWorkspaceSyncRelationshipSummariesWithCensus(workspaceRefId?: string | null, serverId?: string) {
    const { summaries: baseSummaries, ...source } = useRelationshipTopology(serverId, workspaceRefId !== null);
    const scopedBaseSummaries = React.useMemo(
        () => workspaceRefId === undefined
            ? baseSummaries
            : workspaceRefId === null ? [] : resolveWorkspaceSyncSetSummaries(baseSummaries, workspaceRefId),
        [baseSummaries, workspaceRefId],
    );
    const [revision, incrementRevision] = React.useReducer((value: number) => value + 1, 0);
    useHostActivelyViewedEffect((activelyViewed) => {
        if (!activelyViewed) return;
        const scopes = scopedBaseSummaries.flatMap((summary) => {
            if (!summary.relationship.enabled) return [];
            if (!summary.alpha.workspaceRef || !summary.beta.workspaceRef) return [];
            return [scopeFor(summary)];
        });
        if (scopes.length === 0) return;
        return subscribeWorkspaceSyncStatuses(scopes, incrementRevision);
    }, [scopedBaseSummaries]);

    const summaries = React.useMemo(() => {
        return scopedBaseSummaries.map((summary) => ({
            ...summary,
            status: summary.relationship.enabled && summary.alpha.workspaceRef && summary.beta.workspaceRef
                ? getWorkspaceSyncStatusSnapshot(scopeFor(summary)).status : null,
        }));
    }, [revision, scopedBaseSummaries]);
    return { summaries, ...source };
}

export function resolveWorkspaceSyncStatusScope(summary: WorkspaceSyncRelationshipSummary): WorkspaceSyncStatusScope {
    return scopeFor(summary);
}

/**
 * The one human state of a link, for every surface that names it (its row and its Details): the
 * summary's live status plus whether the controller's status read failed, read from the status
 * store this module subscribes for those surfaces.
 */
export function resolveWorkspaceSyncSummaryStateLabel(summary: WorkspaceSyncRelationshipSummary): WorkspaceSyncRelationshipStateLabelKey {
    return resolveWorkspaceSyncRelationshipStateLabel({
        enabled: summary.relationship.enabled,
        statusState: summary.status?.state,
        errorCode: summary.status?.errorCode,
        statusPhase: getWorkspaceSyncStatusSnapshot(scopeFor(summary)).phase,
    });
}
