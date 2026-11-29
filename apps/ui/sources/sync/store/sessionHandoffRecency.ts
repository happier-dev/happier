import * as React from 'react';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { captureServerProfileScopeResolver, getServerProfileLegacyServerIds } from '@/sync/domains/server/serverProfiles';
import { normalizeTrimmedString } from '@/sync/domains/session/listing/normalizeTrimmedString';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    resolveDisplayIdentityForSessionFromState,
    resolveDisplayMachineIdForSessionFromState,
    resolveMachineTargetForSessionFromState,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { getStorage } from '@/sync/domains/state/storageStore';
import { subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import type { StorageState } from './types';

export type ScopedSessionHandoffRecency = Readonly<{
    ready: boolean;
    recentMachineIds: readonly string[];
    recentPathsForSelectedMachine: readonly string[];
}>;

const EMPTY_STRINGS: readonly string[] = Object.freeze([]);
const NOT_READY_RECENCY: ScopedSessionHandoffRecency = Object.freeze({
    ready: false,
    recentMachineIds: EMPTY_STRINGS,
    recentPathsForSelectedMachine: EMPTY_STRINGS,
});

function sortKeysByNewestTimestamp(timestampsByKey: Map<string, number>): readonly string[] {
    if (timestampsByKey.size === 0) return EMPTY_STRINGS;
    return [...timestampsByKey.entries()]
        .sort((left, right) => right[1] - left[1])
        .map(([key]) => key);
}

/**
 * Exact Session recency read shape for the Handoff picker: ordered recent Machine IDs for the
 * addressed Home, and ordered non-managed recent paths for the selected Machine. Unrelated Homes
 * never wake this selector, and irrelevant Session metadata changes retain identical outputs.
 */
export function useScopedSessionHandoffRecency(
    serverId: string | null | undefined,
    selectedMachineId: string | null | undefined,
): ScopedSessionHandoffRecency {
    const activeServerId = normalizeTrimmedString(useActiveServerSnapshot().serverId);
    const targetServerId = normalizeTrimmedString(serverId) ?? activeServerId;
    const normalizedMachineId = normalizeTrimmedString(selectedMachineId);
    const profileGeneration = useServerProfilesGeneration();
    const resolveScopeId = React.useMemo(() => captureServerProfileScopeResolver(), [profileGeneration]);
    const homeKeys = React.useMemo(
        () => targetServerId
            ? [...new Set([targetServerId, resolveScopeId(targetServerId), ...getServerProfileLegacyServerIds(targetServerId)])]
            : EMPTY_STRINGS,
        [resolveScopeId, targetServerId],
    );

    const store = getStorage();
    const subscribe = React.useCallback((listener: () => void) => {
        if (homeKeys.length === 0) return () => {};
        const paths: (readonly PropertyKey[])[] = [
            ['state', 'isDataReady'],
            ...homeKeys.map(homeKey => ['state', 'sessionListRowsByServerId', homeKey] as const),
        ];
        return subscribeStoragePaths(paths, event => {
            if (event.kind === 'state') listener();
        });
    }, [homeKeys]);

    const previousResultRef = React.useRef<ScopedSessionHandoffRecency>(NOT_READY_RECENCY);
    const getSnapshot = React.useMemo(() => {
        let lastReady: boolean | undefined;
        let lastRows: ReturnType<typeof readSessionListRowsForServerId> | undefined;
        return (): ScopedSessionHandoffRecency => {
            const state: StorageState = store.getState();
            if (!state.isDataReady || !targetServerId) {
                lastReady = false;
                lastRows = undefined;
                previousResultRef.current = NOT_READY_RECENCY;
                return NOT_READY_RECENCY;
            }
            const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, targetServerId, resolveScopeId);
            if (lastReady === true && lastRows === rows) {
                return previousResultRef.current;
            }
            lastReady = true;
            lastRows = rows;

            const machineTimestamps = new Map<string, number>();
            const pathTimestamps = new Map<string, number>();

            if (rows) {
                for (const row of Object.values(rows)) {
                    const timestamp = row.updatedAt || row.createdAt;
                    const machineId = resolveDisplayMachineIdForSessionFromState({
                        state,
                        sessionId: row.id,
                        serverId: targetServerId,
                        metadata: row.metadata ?? null,
                    });
                    if (machineId) {
                        const existing = machineTimestamps.get(machineId);
                        if (existing === undefined || timestamp > existing) {
                            machineTimestamps.set(machineId, timestamp);
                        }
                    }

                    if (normalizedMachineId) {
                        const metadata = readSessionOwnerMetadataView({
                            metadataLayoutVersion: row.metadataLayoutVersion,
                            metadata: row.metadata ?? null,
                        });
                        if (!metadata || readSessionDirectoryKind(metadata) === 'managed') continue;
                        const reachableTarget = resolveMachineTargetForSessionFromState(state, {
                            serverId: targetServerId,
                            sessionId: row.id,
                        });
                        const displayIdentity = reachableTarget
                            ? null
                            : resolveDisplayIdentityForSessionFromState({
                                state,
                                sessionId: null,
                                serverId: targetServerId,
                                metadata,
                                preferProvidedMetadata: false,
                            });
                        const folderMachineId = reachableTarget?.machineId ?? displayIdentity?.machineId ?? '';
                        const folderPath = reachableTarget?.basePath ?? displayIdentity?.basePath ?? '';
                        if (folderMachineId === normalizedMachineId && folderPath) {
                            const existingPath = pathTimestamps.get(folderPath);
                            if (existingPath === undefined || timestamp > existingPath) {
                                pathTimestamps.set(folderPath, timestamp);
                            }
                        }
                    }
                }
            }

            const prev = previousResultRef.current;
            const nextMachineIds = retainShallow(prev.recentMachineIds, sortKeysByNewestTimestamp(machineTimestamps));
            const nextPaths = retainShallow(prev.recentPathsForSelectedMachine, sortKeysByNewestTimestamp(pathTimestamps));

            if (prev.ready === true
                && prev.recentMachineIds === nextMachineIds
                && prev.recentPathsForSelectedMachine === nextPaths) {
                return prev;
            }

            const next: ScopedSessionHandoffRecency = {
                ready: true,
                recentMachineIds: nextMachineIds,
                recentPathsForSelectedMachine: nextPaths,
            };
            previousResultRef.current = next;
            return next;
        };
    }, [normalizedMachineId, resolveScopeId, store, targetServerId]);

    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
