import * as React from 'react';
import { matchesReturnedResultSelectionV1, readArtifactReturnedV1, readReturnedBodyVersionV1, type ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { createProjectAnchorOfKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope, useArtifactsLoaded, useStorage } from '@/sync/domains/state/storage';
import { EMPTY_WORKSPACE_REFS, readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import type { StorageState } from '@/sync/store/types';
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
    const inventoryLoaded = useArtifactsLoaded('browserListed');
    const admitted = enabled && inventoryServerId !== null;
    const inventory = useArtifactInventoryRead(admitted && !reuseCurrent, admitted ? 'browserListed' : NO_ARTIFACT_KINDS, INVENTORY_OPTIONS);

    const previousRows = React.useRef(NO_ROWS);
    const selectRows = React.useMemo(() => {
        if (inventoryServerId === null) {
            return (): readonly ReturnedResultRow[] => {
                previousRows.current = NO_ROWS;
                return NO_ROWS;
            };
        }
        const selection = { sessionIds: sessionId === undefined ? undefined : new Set([sessionId]), includeAccount: snapshots };
        let lastArtifacts: StorageState['artifactBrowserArtifacts'] | undefined;
        let lastWorkspaceRefs: ReturnType<typeof readProjectWorkspaceRefs> | undefined;
        let lastResolveProject: ((home: string, key: string) => string) | undefined;
        let lastProject: string | undefined;
        let lastRows: readonly ReturnedResultRow[] | undefined;

        return (state: StorageState): readonly ReturnedResultRow[] => {
            const artifacts = state.artifactBrowserArtifacts;
            const workspaceRefs = projectKey !== undefined ? readProjectWorkspaceRefs(state) : EMPTY_WORKSPACE_REFS;
            if (lastRows !== undefined && artifacts === lastArtifacts && workspaceRefs === lastWorkspaceRefs) {
                return lastRows;
            }
            if (projectKey !== undefined && (lastResolveProject === undefined || workspaceRefs !== lastWorkspaceRefs)) {
                // A result keeps the key its checkout had when it came back; that checkout may have joined a Project since.
                const anchorOf = createProjectAnchorOfKeyV1(workspaceRefs, { normalizeServerId: resolveServerProfileScopeIdForIdentifier });
                const identityOf = createProjectGroupIdentityKeyResolver();
                lastResolveProject = (home: string, key: string) => identityOf({ serverId: home, projectKey: anchorOf(home, key) });
                lastProject = lastResolveProject(serverId, projectKey);
            }
            lastArtifacts = artifacts;
            lastWorkspaceRefs = workspaceRefs;
            const matching: ReturnedResultRow[] = [];
            for (const artifact of Object.values(artifacts)) {
                if (artifact.draft) continue;
                const header = artifact.rawHeader;
                if (!header) continue;
                const returned = readReturned(header);
                if (!returned || !matchesReturnedResultSelectionV1(returned, selection)) continue;
                const artifactServerId = artifact.sourceServerId ?? inventoryServerId;
                if (projectKey !== undefined) {
                    if (typeof header.projectKey !== 'string'
                        || lastResolveProject!(artifactServerId, header.projectKey) !== lastProject) continue;
                } else {
                    if (runId !== undefined && (returned.by.kind !== 'workflow_run' || returned.by.id !== runId)) continue;
                    if (!areServerProfileIdentifiersEquivalent(artifactServerId, serverId)) continue;
                }
                matching.push({ key: artifact.id, serverId: artifactServerId, artifact, returned,
                    returnedVersion: readReturnedBodyVersionV1(returned), latestVersion: artifact.bodyVersion });
            }
            matching.sort((left, right) => (right.returned.at - left.returned.at) || (right.artifact.updatedAt - left.artifact.updatedAt));
            lastRows = retainKeyedRows(previousRows.current, matching, row => row.key);
            previousRows.current = lastRows;
            return lastRows;
        };
    }, [accountScope?.accountId, inventoryServerId, projectKey, runId, serverId, sessionId, snapshots]);
    const rows = useStorage(selectRows);
    return { rows, loaded: inventoryServerId !== null && inventoryLoaded, failed: inventoryServerId !== null && inventory.failed, retry: inventory.retry };
}
