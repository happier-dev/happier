import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

const mocks = vi.hoisted(() => ({
    fetchSessionSnapshotUpdateFromServer: vi.fn(),
}));

vi.mock('../../snapshotSync', () => ({
    fetchSessionSnapshotUpdateFromServer: mocks.fetchSessionSnapshotUpdateFromServer,
}));

import { syncSessionSnapshotFromServer } from './syncSessionSnapshotFromServer';

describe('syncSessionSnapshotFromServer', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('passes and atomically persists the authoritative metadata layout revision', async () => {
        const metadata = createTestMetadata({ path: '' });
        const metadataTuple = {
            metadataLayoutVersion: 1,
            metadata,
            metadataVersion: 1,
            ownerMetadata: { v: 1, metadata: {} },
            ownerMetadataEnvelope: {
                t: 'plain',
                v: { v: 1 },
            },
            agentState: null,
            agentStateVersion: 1,
        };
        const ownerTupleBasis = { current: 'basis-of-this-tuple' };
        mocks.fetchSessionSnapshotUpdateFromServer.mockResolvedValueOnce({
            metadataLayoutVersion: 1,
            metadataTuple,
            ownerTupleBasis,
        });
        const setMetadataSnapshot = vi.fn();
        const setAgentStateSnapshot = vi.fn();
        const setMetadataEnvelopeTupleSnapshot = vi.fn();

        await expect(syncSessionSnapshotFromServer({
            token: 'token',
            sessionId: 'session',
            accountEncryptionCurrentness: {
                mode: 'e2ee',
                version: 1,
                signingKeyFingerprint: null,
                contentKeyFingerprint: 'content-fingerprint',
                updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' },
            },
            mode: 'e2ee',
            ctx: {
                encryptionKey: new Uint8Array(32),
                encryptionVariant: 'legacy',
            },
            currentMetadataLayoutVersion: 0,
            currentMetadataVersion: 9,
            currentAgentStateVersion: 8,
            currentMetadata: createTestMetadata({ path: '/private' }),
            currentAgentState: { controlledByUser: true },
            sessionConnectionSupervisor: null,
            isClosed: () => false,
            setMetadataSnapshot,
            setAgentStateSnapshot,
            setMetadataEnvelopeTupleSnapshot,
            applyPendingQueueState: vi.fn(),
            applyLatestTurnStatus: vi.fn(),
            reason: 'connect',
        })).resolves.toBe(true);

        expect(mocks.fetchSessionSnapshotUpdateFromServer).toHaveBeenCalledWith(
            expect.objectContaining({
                currentMetadataLayoutVersion: 0,
                currentMetadataVersion: 9,
                currentAgentStateVersion: 8,
            }),
        );
        expect(setMetadataEnvelopeTupleSnapshot).toHaveBeenCalledWith(metadataTuple, ownerTupleBasis);
        expect(setMetadataSnapshot).not.toHaveBeenCalled();
        expect(setAgentStateSnapshot).not.toHaveBeenCalled();
    });

    it('names the Execution Runs with waiting messages without waiting for them', async () => {
        mocks.fetchSessionSnapshotUpdateFromServer.mockResolvedValueOnce({
            pendingExecutionRunIds: ['run-offline'],
        });
        // Reopening a Run needs the started Session, and that start waits for this snapshot.
        const reconcilePendingExecutionRunTarget = vi.fn(() => new Promise<void>(() => {}));

        await expect(syncSessionSnapshotFromServer({
            token: 'token',
            sessionId: 'session',
            accountEncryptionCurrentness: null,
            mode: 'plain',
            ctx: null,
            currentMetadataLayoutVersion: 0,
            currentMetadataVersion: 0,
            currentAgentStateVersion: 0,
            currentMetadata: null,
            currentAgentState: null,
            sessionConnectionSupervisor: null,
            isClosed: () => false,
            setMetadataSnapshot: vi.fn(),
            setAgentStateSnapshot: vi.fn(),
            setMetadataEnvelopeTupleSnapshot: vi.fn(),
            applyPendingQueueState: vi.fn(),
            applyLatestTurnStatus: vi.fn(),
            reconcilePendingExecutionRunTarget,
            reason: 'reconnect',
        })).resolves.toBe(true);
        expect(reconcilePendingExecutionRunTarget).toHaveBeenCalledWith('run-offline');
    });
});
