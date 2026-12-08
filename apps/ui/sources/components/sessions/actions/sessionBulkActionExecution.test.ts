import { describe, expect, it, vi } from 'vitest';

import {
    SESSION_BULK_ACTION_IDS,
    executeSessionBulkAction,
    groupSessionBulkTargetsByServer,
    type SessionBulkActionRequest,
    type SessionBulkActionTarget,
} from './sessionBulkActionExecution';
import { buildSessionBulkActionResultSummary } from './sessionActionResultMessages';
import { storage } from '@/sync/domains/state/storage';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createDeferred } from '@/dev/testkit';
import { setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';

/** The keys an action did not resolve (failed, skipped or cancelled), in result order. */
function unresolvedKeys(result: Readonly<{ failed: readonly { target: { key: string } }[]; skipped: readonly { target: { key: string } }[]; cancelled: readonly { target: { key: string } }[] }>): string[] {
    return [...result.failed, ...result.skipped, ...result.cancelled].map((entry) => entry.target.key);
}

function target(input: Partial<SessionBulkActionTarget> & Pick<SessionBulkActionTarget, 'key' | 'sessionId'>): SessionBulkActionTarget {
    return {
        serverId: 'server-a',
        active: false,
        archived: false,
        hasAdminAccess: true,
        canStop: true,
        canArchive: true,
        pinned: false,
        tags: [],
        readState: undefined,
        ...input,
    };
}

describe('executeSessionBulkAction', () => {
    it('uses the caller archive error when a direct archive fails without a display message', async () => {
        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.archive },
            targets: [target({ key: 'server-a:timeout', sessionId: 'timeout' })],
            context: {
                archiveSession: async () => ({ success: false, code: 'session_archive_timeout' }),
                archiveErrorMessage: 'localized archive failure',
            },
        });
        expect(result.failed.map((entry) => entry.reason)).toEqual(['localized archive failure']);
    });

    it('captures the server for queued archive targets before active-server changes', async () => {
        const original = upsertServerProfile({ serverUrl: 'https://bulk-original.example' });
        const next = upsertServerProfile({ serverUrl: 'https://bulk-next.example' });
        setActiveServerId(original.id);
        const firstRequest = createDeferred<{ success: boolean }>();
        const observed: Array<string | null | undefined> = [];
        const archiveSession = vi.fn(async (target: SessionBulkActionTarget) => {
            observed.push(target.serverId);
            if (target.sessionId === 'first') return firstRequest.promise;
            return { success: true };
        });
        const result = executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.archive },
            targets: [
                target({ key: 'first', sessionId: 'first', serverId: undefined }),
                target({ key: 'second', sessionId: 'second', serverId: undefined }),
            ],
            context: { archiveSession, concurrencyLimit: 1 },
        });
        await vi.waitFor(() => expect(archiveSession).toHaveBeenCalledTimes(1));
        setActiveServerId(next.id);
        firstRequest.resolve({ success: true });
        await result;
        expect(observed).toEqual([original.id, original.id]);
    });

    it('treats empty target selections as a no-op for every bulk action', async () => {
        const actions: SessionBulkActionRequest[] = [
            { id: SESSION_BULK_ACTION_IDS.stop },
            { id: SESSION_BULK_ACTION_IDS.archive },
            { id: SESSION_BULK_ACTION_IDS.unarchive },
            { id: SESSION_BULK_ACTION_IDS.markRead },
            { id: SESSION_BULK_ACTION_IDS.markUnread },
            { id: SESSION_BULK_ACTION_IDS.setAttentionStanding },
            { id: SESSION_BULK_ACTION_IDS.clearAttentionStanding },
            { id: SESSION_BULK_ACTION_IDS.pin },
            { id: SESSION_BULK_ACTION_IDS.unpin },
            { id: SESSION_BULK_ACTION_IDS.tagsAdd, tags: ['important'] },
            { id: SESSION_BULK_ACTION_IDS.tagsRemove, tags: ['important'] },
            { id: SESSION_BULK_ACTION_IDS.tagsSet, tags: ['important'] },
            { id: SESSION_BULK_ACTION_IDS.moveToFolder, folderId: 'folder-a' },
        ];

        for (const action of actions) {
            const result = await executeSessionBulkAction({
                action,
                targets: [],
                context: {},
            });

            expect(result).toMatchObject({
                actionId: action.id,
                targetCount: 0,
                results: [],
                succeeded: [],
                failed: [],
                skipped: [],
                cancelled: [],
            });
            expect(result.progress).toMatchObject({
                total: 0,
                completed: 0,
                status: 'idle',
            });
        }
    });

    it('pins selected sessions through per-target organization operations', async () => {
        const setSessionPin = vi.fn(async () => undefined);

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.pin },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1' }),
                target({ key: 'server-a:s2', sessionId: 's2', pinned: true }),
            ],
            context: {
                setSessionPin,
            },
        });

        expect(setSessionPin).toHaveBeenCalledTimes(2);
        expect(setSessionPin).toHaveBeenNthCalledWith(1, {
            target: expect.objectContaining({ key: 'server-a:s1', sessionId: 's1' }),
            pinned: true,
        });
        expect(setSessionPin).toHaveBeenNthCalledWith(2, {
            target: expect.objectContaining({ key: 'server-a:s2', sessionId: 's2' }),
            pinned: true,
        });
        expect(result.succeeded.map((entry) => entry.target.key)).toEqual(['server-a:s1', 'server-a:s2']);
        expect(result.failed).toEqual([]);
        expect(unresolvedKeys(result)).toEqual([]);
    });

    it('removes tags from selected sessions through per-target organization operations and sends empty tag assignments', async () => {
        const setSessionTagAssignments = vi.fn(async () => undefined);

        const result = await executeSessionBulkAction({
            action: {
                id: SESSION_BULK_ACTION_IDS.tagsRemove,
                tags: ['important', 'later'],
            },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', tags: ['important', 'keep'] }),
                target({ key: 'server-a:s2', sessionId: 's2', tags: ['later'] }),
            ],
            context: {
                setSessionTagAssignments,
            },
        });

        expect(setSessionTagAssignments).toHaveBeenCalledTimes(2);
        expect(setSessionTagAssignments).toHaveBeenNthCalledWith(1, {
            target: expect.objectContaining({ key: 'server-a:s1', sessionId: 's1' }),
            tags: ['keep'],
        });
        expect(setSessionTagAssignments).toHaveBeenNthCalledWith(2, {
            target: expect.objectContaining({ key: 'server-a:s2', sessionId: 's2' }),
            tags: [],
        });
        expect(result.succeeded.map((entry) => entry.target.key)).toEqual(['server-a:s1', 'server-a:s2']);
    });

    it('captures per-target network failures without aborting the batch and respects the concurrency limit', async () => {
        let running = 0;
        let maxRunning = 0;
        const stopSession = vi.fn(async (entry: SessionBulkActionTarget) => {
            running += 1;
            maxRunning = Math.max(maxRunning, running);
            await new Promise((resolve) => setTimeout(resolve, 0));
            running -= 1;
            if (entry.sessionId === 's2') {
                throw new Error('stop exploded');
            }
            return { success: true };
        });

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.stop },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', active: true }),
                target({ key: 'server-a:s2', sessionId: 's2', active: true }),
                target({ key: 'server-a:s3', sessionId: 's3', active: true }),
            ],
            context: {
                concurrencyLimit: 2,
                stopSession,
            },
        });

        expect(maxRunning).toBeLessThanOrEqual(2);
        expect(stopSession).toHaveBeenCalledTimes(3);
        expect(result.succeeded.map((entry) => entry.target.sessionId)).toEqual(['s1', 's3']);
        expect(result.failed.map((entry) => [entry.target.sessionId, entry.reason])).toEqual([
            ['s2', 'stop exploded'],
        ]);
        expect(unresolvedKeys(result)).toEqual(['server-a:s2']);
    });

    it('archives active sessions through the stop-and-archive flow and archives inactive sessions directly', async () => {
        const stopSessionAndMaybeArchive = vi.fn(async () => undefined);
        const archiveSession = vi.fn(async () => ({ success: true }));
        const stopSession = vi.fn(async () => ({ success: true }));

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.archive },
            targets: [
                target({ key: 'server-a:active', sessionId: 'active', active: true, pinned: true }),
                target({ key: 'server-a:inactive', sessionId: 'inactive', active: false }),
            ],
            context: {
                archiveSession,
                stopSession,
                stopSessionAndMaybeArchive,
            },
        });

        expect(stopSessionAndMaybeArchive).toHaveBeenCalledTimes(1);
        expect(stopSessionAndMaybeArchive).toHaveBeenCalledWith(expect.objectContaining({
            target: expect.objectContaining({ sessionId: 'active' }),
            archiveAfterStop: 'always',
            hideInactiveSessions: false,
            isPinned: true,
        }));
        expect(archiveSession).toHaveBeenCalledTimes(1);
        expect(archiveSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'inactive' }));
        expect(result.failed).toEqual([]);
        expect(result.succeeded.map((entry) => entry.target.sessionId)).toEqual(['active', 'inactive']);
    });

    it('preserves actionable unavailable-control recovery in bulk results', async () => {
        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.stop },
            targets: [target({ key: 'server-a:upgrade', sessionId: 'upgrade', active: true })],
            context: {
                stopSession: vi.fn(async () => ({
                    success: false,
                    message: 'RPC method not available',
                    code: 'session_stop_control_unavailable',
                    recovery: 'retry_when_runtime_available' as const,
                })),
            },
        });

        expect(result.failed).toEqual([
            expect.objectContaining({
                reasonCode: 'session_stop_control_unavailable',
                reason: 'Happier could not reach the session controls. Make sure the session machine and daemon are online, then try again.',
            }),
        ]);
    });

    it('skips lifecycle actions for targets without matching permissions', async () => {
        const stopSession = vi.fn(async () => ({ success: true }));
        const archiveSession = vi.fn(async () => ({ success: true }));
        const unarchiveSession = vi.fn(async () => ({ success: true }));

        const stopResult = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.stop },
            targets: [
                target({ key: 'server-a:active-shared', sessionId: 'active-shared', active: true, canStop: false }),
            ],
            context: { stopSession },
        });
        const archiveResult = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.archive },
            targets: [
                target({
                    key: 'server-a:archive-shared',
                    sessionId: 'archive-shared',
                    active: false,
                    archived: false,
                    canArchive: false,
                }),
            ],
            context: { archiveSession },
        });
        const unarchiveResult = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.unarchive },
            targets: [
                target({
                    key: 'server-a:archived-shared',
                    sessionId: 'archived-shared',
                    active: false,
                    archived: true,
                    hasAdminAccess: false,
                }),
            ],
            context: { unarchiveSession },
        });

        expect(stopSession).not.toHaveBeenCalled();
        expect(archiveSession).not.toHaveBeenCalled();
        expect(unarchiveSession).not.toHaveBeenCalled();
        expect(stopResult.skipped.map((entry) => entry.reasonCode)).toEqual(['permission_denied']);
        expect(archiveResult.skipped.map((entry) => entry.reasonCode)).toEqual(['permission_denied']);
        expect(unarchiveResult.skipped.map((entry) => entry.reasonCode)).toEqual(['permission_denied']);
    });

    it('skips archive for sessions whose archive is already in flight', async () => {
        const seed = (id: string, active: boolean): void => {
            storage.getState().mergeSessionListRenderables([{
                id,
                active,
                archivedAt: null,
                owner: 'user_1',
                accessLevel: undefined,
                seq: 1,
                lastViewedSessionSeq: 1,
                latestTurnStatus: 'completed',
                createdAt: 1,
                updatedAt: 1,
                activeAt: 1,
                metadataVersion: 1,
                agentStateVersion: 1,
                metadata: null,
                thinking: false,
                thinkingAt: 0,
                presence: 1,
            } satisfies SessionListRenderableSession]);
            storage.getState().beginSessionArchive(id, 'server-a');
        };
        seed('pending-inactive', false);
        seed('pending-active', true);
        const archiveSession = vi.fn(async () => ({ success: true }));
        const stopSession = vi.fn(async () => ({ success: true }));
        const stopSessionAndMaybeArchive = vi.fn(async () => undefined);

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.archive },
            targets: [
                target({ key: 'server-a:pending-inactive', sessionId: 'pending-inactive' }),
                target({ key: 'server-a:pending-active', sessionId: 'pending-active', active: true }),
            ],
            context: { archiveSession, stopSession, stopSessionAndMaybeArchive },
        });

        expect(archiveSession).not.toHaveBeenCalled();
        expect(stopSessionAndMaybeArchive).not.toHaveBeenCalled();
        expect(result.skipped.map((entry) => entry.reasonCode)).toEqual(['archive_in_progress', 'archive_in_progress']);
        storage.setState({ sessionArchiveOperations: {} });
    });

    it('fails bulk move-to-folder closed when the sessions.folders feature is unavailable', async () => {
        const setSessionFolderAssignment = vi.fn(async () => undefined);

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.moveToFolder, folderId: 'folder-a' },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1' }),
                target({ key: 'server-a:s2', sessionId: 's2' }),
            ],
            context: {
                foldersFeatureDecision: null,
                setSessionFolderAssignment,
            },
        });

        expect(setSessionFolderAssignment).not.toHaveBeenCalled();
        expect(result.skipped.map((entry) => entry.reasonCode)).toEqual([
            'feature_disabled',
            'feature_disabled',
        ]);
        expect(unresolvedKeys(result)).toEqual(['server-a:s1', 'server-a:s2']);
    });

    it('moves selected sessions to one chosen folder through the headless assignment path', async () => {
        const setSessionFolderAssignment = vi.fn(async () => undefined);

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.moveToFolder, folderId: 'folder-a' },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1' }),
                target({ key: 'server-b:s2', sessionId: 's2', serverId: 'server-b' }),
            ],
            context: {
                foldersFeatureDecision: { state: 'enabled' },
                setSessionFolderAssignment,
            },
        });

        expect(setSessionFolderAssignment).toHaveBeenCalledTimes(2);
        expect(setSessionFolderAssignment).toHaveBeenNthCalledWith(1, {
            target: expect.objectContaining({ sessionId: 's1' }),
            folderId: 'folder-a',
        });
        expect(setSessionFolderAssignment).toHaveBeenNthCalledWith(2, {
            target: expect.objectContaining({ sessionId: 's2', serverId: 'server-b' }),
            folderId: 'folder-a',
        });
        expect(result.succeeded.map((entry) => entry.target.key)).toEqual(['server-a:s1', 'server-b:s2']);
    });

    it('cancels queued network work without invoking operations for cancelled targets', async () => {
        const stopSession = vi.fn(async () => ({ success: true }));

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.stop },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', active: true }),
                target({ key: 'server-a:s2', sessionId: 's2', active: true }),
            ],
            context: {
                cancelSignal: { isCancelled: () => true },
                stopSession,
            },
        });

        expect(stopSession).not.toHaveBeenCalled();
        expect(result.cancelled.map((entry) => entry.target.key)).toEqual(['server-a:s1', 'server-a:s2']);
        expect(unresolvedKeys(result)).toEqual(['server-a:s1', 'server-a:s2']);
    });

    it('emits progress snapshots for long-running network work', async () => {
        const snapshots: Array<{ succeeded: number; failed: number; running: number; queued: number }> = [];

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.markRead },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', readState: 'unread' }),
                target({ key: 'server-a:s2', sessionId: 's2', readState: 'unread' }),
            ],
            context: {
                concurrencyLimit: 1,
                setManualReadState: async () => ({ success: true }),
                onProgress: (snapshot) => {
                    snapshots.push({
                        succeeded: snapshot.succeeded,
                        failed: snapshot.failed,
                        running: snapshot.running,
                        queued: snapshot.queued,
                    });
                },
            },
        });

        expect(result.succeeded).toHaveLength(2);
        expect(snapshots.at(-1)).toEqual({ succeeded: 2, failed: 0, running: 0, queued: 0 });
        expect(snapshots.some((snapshot) => snapshot.running === 1)).toBe(true);
    });

    it('writes an explicit attention standing for every selected target', async () => {
        const setSessionAttentionStanding = vi.fn(async () => undefined);

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.clearAttentionStanding },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', standing: true }),
                target({ key: 'server-a:s2', sessionId: 's2', standing: false }),
            ],
            context: { setSessionAttentionStanding },
        });

        expect(setSessionAttentionStanding).toHaveBeenNthCalledWith(1, {
            target: expect.objectContaining({ sessionId: 's1' }),
            standing: false,
        });
        expect(setSessionAttentionStanding).toHaveBeenNthCalledWith(2, {
            target: expect.objectContaining({ sessionId: 's2' }),
            standing: false,
        });
        expect(result.succeeded.map((entry) => entry.target.key)).toEqual(['server-a:s1', 'server-a:s2']);
    });

    it('skips attention-standing actions for targets whose standing is unavailable', async () => {
        const setSessionAttentionStanding = vi.fn(async () => undefined);

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.setAttentionStanding },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', standing: false }),
                target({ key: 'server-a:s2', sessionId: 's2', archived: true, standing: undefined }),
            ],
            context: { setSessionAttentionStanding },
        });

        expect(setSessionAttentionStanding).toHaveBeenCalledTimes(1);
        expect(setSessionAttentionStanding).toHaveBeenCalledWith({
            target: expect.objectContaining({ sessionId: 's1' }),
            standing: true,
        });
        expect(result.succeeded.map((entry) => entry.target.key)).toEqual(['server-a:s1']);
        expect(result.skipped).toHaveLength(1);
        expect(result.skipped[0]).toMatchObject({
            target: expect.objectContaining({ key: 'server-a:s2' }),
            reasonCode: 'attention_standing_unavailable',
        });
        expect(unresolvedKeys(result)).toEqual(['server-a:s2']);
    });

    it('skips read-state actions for targets whose read state is unavailable', async () => {
        const setManualReadState = vi.fn(async () => ({ success: true }));

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.markRead },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', archived: true, readState: undefined }),
            ],
            context: {
                setManualReadState,
            },
        });

        expect(setManualReadState).not.toHaveBeenCalled();
        expect(result.skipped).toHaveLength(1);
        expect(result.skipped[0]).toMatchObject({
            target: expect.objectContaining({ key: 'server-a:s1' }),
            reasonCode: 'read_state_unavailable',
        });
        expect(unresolvedKeys(result)).toEqual(['server-a:s1']);
    });

    it('counts intentionally skipped network targets as skipped progress, not failures', async () => {
        const snapshots: Array<{ failed: number; skipped: number; running: number; queued: number }> = [];

        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.stop },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', active: false }),
            ],
            context: {
                stopSession: async () => ({ success: true }),
                onProgress: (snapshot) => {
                    snapshots.push({
                        failed: snapshot.failed,
                        skipped: snapshot.skipped,
                        running: snapshot.running,
                        queued: snapshot.queued,
                    });
                },
            },
        });

        expect(result.skipped.map((entry) => entry.reasonCode)).toEqual(['session_inactive']);
        expect(snapshots.at(-1)).toEqual({ failed: 0, skipped: 1, running: 0, queued: 0 });
    });
});

describe('groupSessionBulkTargetsByServer', () => {
    it('groups targets by server while preserving first-seen server order', () => {
        const groups = groupSessionBulkTargetsByServer([
            target({ key: 'server-b:s1', sessionId: 's1', serverId: 'server-b' }),
            target({ key: 'server-a:s2', sessionId: 's2', serverId: 'server-a' }),
            target({ key: 'server-b:s3', sessionId: 's3', serverId: 'server-b' }),
            target({ key: 'local:s4', sessionId: 's4', serverId: null }),
        ]);

        expect(groups.map((group) => ({
            serverId: group.serverId,
            sessionIds: group.targets.map((entry) => entry.sessionId),
        }))).toEqual([
            { serverId: 'server-b', sessionIds: ['s1', 's3'] },
            { serverId: 'server-a', sessionIds: ['s2'] },
            { serverId: null, sessionIds: ['s4'] },
        ]);
    });
});

describe('buildSessionBulkActionResultSummary', () => {
    it('classifies partial success without depending on exact copy', async () => {
        const result = await executeSessionBulkAction({
            action: { id: SESSION_BULK_ACTION_IDS.unarchive },
            targets: [
                target({ key: 'server-a:s1', sessionId: 's1', archived: true }),
                target({ key: 'server-a:s2', sessionId: 's2', archived: true }),
            ],
            context: {
                unarchiveSession: async (entry) => (
                    entry.sessionId === 's2'
                        ? { success: false, message: 'nope' }
                        : { success: true }
                ),
            },
        });

        expect(buildSessionBulkActionResultSummary(result)).toMatchObject({
            kind: 'partial',
            succeededCount: 1,
            failedCount: 1,
            skippedCount: 0,
            cancelledCount: 0,
        });
    });
});
