import * as React from 'react';
import { matchesReturnedResultSelectionV1, readReturnedBodyVersionV1, type ArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { RETURNED_ITEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import { createProjectAnchorOfKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope, useArtifactsLoaded, useStorage } from '@/sync/domains/state/storage';
import { selectArtifactInventoryRows } from '@/sync/store/domains/artifactInventoryIndex';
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
const ITEM_KINDS: readonly string[] = Object.freeze([RETURNED_ITEM_ARTIFACT_KIND_V1]);
const NO_ROWS: readonly ReturnedResultRow[] = Object.freeze([]);
const INVENTORY_OPTIONS = { includeProvenance: true } as const;

/** A view of the current Account's admitted browser inventory. Disabled views still read held store rows. */
export function useReturnedResults(scope: ReturnedResultsScope, { enabled, reuseCurrent, snapshots, items }: Readonly<{
    enabled: boolean;
    reuseCurrent?: true;
    /** Also the snapshots people posted. Nobody gave those back, so only a list of everything asks for them. */
    snapshots?: true;
    /** Also the items of other sources that came back: an address with a name, never a Document. Only a list that can open one asks for them. */
    items?: true;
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
    const browserLoaded = useArtifactsLoaded('browserListed');
    const itemsLoaded = useArtifactsLoaded(items ? ITEM_KINDS : NO_ARTIFACT_KINDS);
    const inventoryLoaded = browserLoaded && (!items || itemsLoaded);
    const admitted = enabled && inventoryServerId !== null;
    const inventory = useArtifactInventoryRead(admitted && !reuseCurrent, admitted ? 'browserListed' : NO_ARTIFACT_KINDS, INVENTORY_OPTIONS);
    const itemInventory = useArtifactInventoryRead(admitted && items === true && !reuseCurrent, admitted && items ? ITEM_KINDS : NO_ARTIFACT_KINDS, INVENTORY_OPTIONS);
    const retryBrowser = inventory.retry;
    const retryItems = itemInventory.retry;
    const retry = React.useCallback(() => { retryBrowser(); retryItems(); }, [retryBrowser, retryItems]);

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
        let lastHeld: StorageState['artifacts'] | undefined;
        let lastWorkspaceRefs: ReturnType<typeof readProjectWorkspaceRefs> | undefined;
        let lastResolveProject: ((home: string, key: string) => string) | undefined;
        let lastProject: string | undefined;
        let lastRows: readonly ReturnedResultRow[] | undefined;

        return (state: StorageState): readonly ReturnedResultRow[] => {
            const artifacts = state.artifactBrowserArtifacts;
            const held = items ? state.artifacts : undefined;
            const workspaceRefs = projectKey !== undefined ? readProjectWorkspaceRefs(state) : EMPTY_WORKSPACE_REFS;
            if (lastRows !== undefined && artifacts === lastArtifacts && held === lastHeld && workspaceRefs === lastWorkspaceRefs) {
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
            lastHeld = held;
            lastWorkspaceRefs = workspaceRefs;
            const matching: ReturnedResultRow[] = [];
            const listed = Object.values(artifacts);
            for (const artifact of items ? [...listed, ...Object.values(selectArtifactInventoryRows(state, ITEM_KINDS))] : listed) {
                if (artifact.draft) continue;
                if (!artifact.rawHeader) continue;
                const details = artifact.provenance;
                const returned = details?.returned;
                if (!returned || !matchesReturnedResultSelectionV1(returned, selection)) continue;
                const artifactServerId = artifact.sourceServerId ?? inventoryServerId;
                if (projectKey !== undefined) {
                    if (typeof details?.projectKey !== 'string'
                        || lastResolveProject!(artifactServerId, details.projectKey) !== lastProject) continue;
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
    }, [accountScope?.accountId, inventoryServerId, items, projectKey, runId, serverId, sessionId, snapshots]);
    const rows = useStorage(selectRows);
    return { rows, loaded: inventoryServerId !== null && inventoryLoaded, failed: inventoryServerId !== null && (inventory.failed || itemInventory.failed), retry };
}
