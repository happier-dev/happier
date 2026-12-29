import { runSupervisedRequest } from '@/api/connection/requestSupervision/runSupervisedRequest';
import type { ManagedConnectionSupervisor } from '@happier-dev/connection-supervisor';

import type { AgentState, Metadata } from '../../../types';
import type { StoredCredentials } from '@/persistence';
import type {
    SessionMetadataEnvelopeTupleSnapshot,
    SessionMetadataSharedEditorSnapshot,
} from '@/session/metadata/updateSessionMetadataWithRetry';
import type { KnownPendingQueueState } from '../../pendingQueueState';
import { fetchSessionSnapshotUpdateFromServer, type AppliedSessionOwnerTuple } from '../../snapshotSync';
import type { SessionSnapshotRefreshReason } from '../../sessionSnapshotRefreshReason';
import type { LatestTurnStatusSnapshot } from '../../sessionTurnStatusSnapshot';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import type { AccountEncryptionCurrentnessResponse, V2SessionByIdResponse } from '@happier-dev/protocol';
import { readSessionMetadataLayoutVersion } from '@/session/metadata/sessionMetadataLayout';

export async function syncSessionSnapshotFromServer(
    params: Readonly<{
        token: string;
        sessionId: string;
        sessionDetailProof?: Readonly<Record<string, string>>;
        credentials?: StoredCredentials | null;
        metadataAuthority?: 'owner' | 'shared_editor';
        accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse | null;
        appliedOwnerTuple?: AppliedSessionOwnerTuple;
        currentMetadataLayoutVersion: number;
        currentMetadataVersion: number;
        currentAgentStateVersion: number;
        currentMetadata: Metadata | null;
        currentAgentState: AgentState | null;
        sessionConnectionSupervisor: ManagedConnectionSupervisor | null;
        isClosed: () => boolean;
        setMetadataSnapshot: (metadata: Metadata | null, version: number, layoutVersion: number) => void;
        setAgentStateSnapshot: (agentState: AgentState | null, version: number) => void;
        setArchivedAtSnapshot?: (archivedAt: number | null) => void | Promise<void>;
        setOrganizationSnapshot?: (organization: Pick<V2SessionByIdResponse['session'], 'manager' | 'origin'>) => void;
        setAcceptedTeamCredentialBindingSnapshot?: (
            binding: V2SessionByIdResponse['session']['acceptedTeamCredentialBinding'], metadataVersion: number,
        ) => void;
        setProjectKeySnapshot?: (projectKey: V2SessionByIdResponse['session']['projectKey']) => void;
        setMetadataEnvelopeTupleSnapshot: (
            snapshot: SessionMetadataEnvelopeTupleSnapshot,
            basis?: AppliedSessionOwnerTuple['basis'],
        ) => void;
        setSharedMetadataTupleSnapshot?: (
            snapshot: SessionMetadataSharedEditorSnapshot,
        ) => void;
        applyPendingQueueState: (state: KnownPendingQueueState) => void;
        reconcilePendingExecutionRunTarget?: (runId: string) => void;
        applyLatestTurnStatus: (status: LatestTurnStatusSnapshot, observedAt?: number) => void;
        reason: SessionSnapshotRefreshReason;
    }> & SessionStoredContentCryptoContext,
): Promise<boolean> {
    const request = () => fetchSessionSnapshotUpdateFromServer({
        token: params.token,
        sessionId: params.sessionId,
        sessionDetailProof: params.sessionDetailProof,
        credentials: params.credentials,
        ...(params.metadataAuthority
            ? { metadataAuthority: params.metadataAuthority }
            : {}),
        accountEncryptionCurrentness: params.accountEncryptionCurrentness,
        ...(params.mode === 'plain'
            ? { mode: 'plain' as const, ctx: null }
            : { mode: 'e2ee' as const, ctx: params.ctx }),
        appliedOwnerTuple: params.appliedOwnerTuple,
        currentMetadataLayoutVersion: params.currentMetadataLayoutVersion,
        currentMetadataVersion: params.currentMetadataVersion,
        currentAgentStateVersion: params.currentAgentStateVersion,
        currentMetadata: params.currentMetadata,
        currentAgentState: params.currentAgentState,
        reason: params.reason,
    });
    const update = params.sessionConnectionSupervisor
        ? await runSupervisedRequest({
            supervisor: params.sessionConnectionSupervisor,
            requireAuth: true,
            requireOnline: false,
            request,
        })
        : await request();

    if (!update || params.isClosed()) return false;
    if (update.organization) params.setOrganizationSnapshot?.(update.organization);
    if ('projectKey' in update) params.setProjectKeySnapshot?.(update.projectKey);

    if (update.acceptedTeamCredentialBinding) {
        const { binding, metadataVersion } = update.acceptedTeamCredentialBinding;
        params.setAcceptedTeamCredentialBindingSnapshot?.(binding, metadataVersion);
    }
    if (update.metadataTuple) {
        params.setMetadataEnvelopeTupleSnapshot(update.metadataTuple, update.ownerTupleBasis);
    } else if (update.sharedMetadataTuple) {
        params.setSharedMetadataTupleSnapshot?.(update.sharedMetadataTuple);
    } else if (update.metadata) {
        const metadataLayoutVersion = update.metadataLayoutVersion === undefined
            ? params.currentMetadataLayoutVersion
            : readSessionMetadataLayoutVersion(update.metadataLayoutVersion);
        if (metadataLayoutVersion >= 0) {
            params.setMetadataSnapshot(
                update.metadata.metadata,
                update.metadata.metadataVersion,
                metadataLayoutVersion,
            );
        }
    }

    if (!update.metadataTuple && !update.sharedMetadataTuple && update.agentState) {
        params.setAgentStateSnapshot(update.agentState.agentState, update.agentState.agentStateVersion);
    }

    if (update.archivedAt !== undefined) await params.setArchivedAtSnapshot?.(update.archivedAt);

    if (update.pendingQueueState) {
        params.applyPendingQueueState(update.pendingQueueState);
    }

    for (const runId of update.pendingExecutionRunIds ?? []) params.reconcilePendingExecutionRunTarget?.(runId);

    const latestTurnStatus = update.latestTurnStatus;
    if (latestTurnStatus !== undefined) {
        params.applyLatestTurnStatus(latestTurnStatus, update.latestTurnStatusObservedAt);
    }

    return true;
}
