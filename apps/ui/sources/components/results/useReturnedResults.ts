import * as React from 'react';
import { readArtifactReturnedV1, readReturnedBodyVersionV1, readReturnedSessionIdV1, type ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { createProjectAnchorOfKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope, useArtifacts, useArtifactsLoaded, useWorkspaceRefs } from '@/sync/domains/state/storage';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { createProjectGroupIdentityKeyResolver } from '@/sync/domains/workspaces/projectGroupDisplay';

export type ReturnedResultsScope =
    | Readonly<{ kind: 'project'; serverId: string; projectKey: string }>
    | Readonly<{ kind: 'session'; serverId: string; sessionId: string }>
    /** What the steps of one Workflow Run gave back. */
    | Readonly<{ kind: 'run'; serverId: string; runId: string }>;

export type ReturnedResultRow = Readonly<{
    key: string;
    serverId: string;
    artifact: DecryptedArtifact;
    returned: ArtifactReturnedV1;
    /** What the agent gave back. Opening a result opens this version, whatever was saved since. */
    returnedVersion: number;
    /** The newest saved version; higher than the returned one once somebody has edited the entry. */
    latestVersion: number | undefined;
}>;

const NO_ARTIFACT_KINDS: readonly string[] = Object.freeze([]);
const NO_ROWS: readonly ReturnedResultRow[] = Object.freeze([]);
const INVENTORY_OPTIONS = { includeProvenance: true } as const;

// The Artifact store retains unchanged raw headers across row and body updates. Parse each opened header once.
const returnedByHeader = new WeakMap<Readonly<Record<string, unknown>>, ArtifactReturnedV1 | null>();

/** Who gave this entry back, for whom and from which work; null for one nobody returned. */
export function readReturned(header: Readonly<Record<string, unknown>>) {
    const existing = returnedByHeader.get(header);
    if (existing !== undefined) return existing;
    const returned = readArtifactReturnedV1(header);
    returnedByHeader.set(header, returned);
    return returned;
}

/** A view of the current Account's admitted browser inventory. Disabled views still read held store rows. */
export function useReturnedResults(scope: ReturnedResultsScope, { enabled, reuseCurrent, snapshots }: Readonly<{
    enabled: boolean;
    reuseCurrent?: true;
    /** Also the snapshots people posted. Nobody gave those back, so only a list of everything asks for them. */
    snapshots?: true;
}>): Readonly<{
    rows: readonly ReturnedResultRow[];
    loaded: boolean;
    failed: boolean;
    retry: () => void;
}> {
    const accountScope = useAccountSettingsScope();
    const { serverId, kind } = scope;
    const projectKey = kind === 'project' ? scope.projectKey : undefined;
    const sessionId = kind === 'session' ? scope.sessionId : undefined;
    const runId = kind === 'run' ? scope.runId : undefined;
    // The browser inventory lives in the active Account. Its list cannot serve another Home.
    const inventoryServerId = accountScope && areServerProfileIdentifiersEquivalent(accountScope.serverId, serverId)
        ? accountScope.serverId : null;
    const artifacts = useArtifacts(inventoryServerId === null ? 'none' : 'browserListed');
    const workspaceRefs = useWorkspaceRefs(projectKey !== undefined);
    const inventoryLoaded = useArtifactsLoaded('browserListed');
    const admitted = enabled && inventoryServerId !== null;
    const inventory = useArtifactInventoryRead(admitted && !reuseCurrent, admitted ? 'browserListed' : NO_ARTIFACT_KINDS, INVENTORY_OPTIONS);

    const previousRows = React.useRef(NO_ROWS);
    const rows = React.useMemo(() => {
        if (inventoryServerId === null) {
            previousRows.current = NO_ROWS;
            return NO_ROWS;
        }
        // A result keeps the key its checkout had when it came back; that checkout may have joined a Project since.
        const anchorOf = createProjectAnchorOfKeyV1(workspaceRefs, { normalizeServerId: resolveServerProfileScopeIdForIdentifier });
        const identityOf = createProjectGroupIdentityKeyResolver();
        const resolveProject = (home: string, key: string) => identityOf({ serverId: home, projectKey: anchorOf(home, key) });
        const project = projectKey === undefined ? undefined : resolveProject(serverId, projectKey);
        const matching: ReturnedResultRow[] = [];
        for (const artifact of artifacts) {
            const header = artifact.rawHeader;
            if (!header) continue;
            const returned = readReturned(header);
            if (!returned || (returned.by.kind === 'account' && !snapshots)) continue;
            const artifactServerId = artifact.sourceServerId ?? inventoryServerId;
            if (project !== undefined) {
                if (typeof header.projectKey !== 'string'
                    || resolveProject(artifactServerId, header.projectKey) !== project) continue;
            } else {
                if (runId !== undefined) {
                    if (returned.by.kind !== 'workflow_run' || returned.by.id !== runId) continue;
                } else if (sessionId !== returned.forSessionId && sessionId !== readReturnedSessionIdV1(returned)) continue;
                if (!areServerProfileIdentifiersEquivalent(artifactServerId, serverId)) continue;
            }
            matching.push({ key: artifact.id, serverId: artifactServerId, artifact, returned,
                returnedVersion: readReturnedBodyVersionV1(returned), latestVersion: artifact.bodyVersion });
        }
        matching.sort((left, right) => right.returned.at - left.returned.at);
        previousRows.current = retainKeyedRows(previousRows.current, matching, row => row.key);
        return previousRows.current;
    }, [artifacts, accountScope?.accountId, inventoryServerId, projectKey, runId, serverId, sessionId, snapshots, workspaceRefs]);
    return { rows, loaded: inventoryServerId !== null && inventoryLoaded, failed: inventoryServerId !== null && inventory.failed, retry: inventory.retry };
}
