import type { ActionId } from '@happier-dev/protocol/actions';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { readSessionManagedSubtreeSessionIdsInTx } from '@/app/session/follow/sessionManagerSubtree';
import { readSessionManagerInTx } from '@/app/session/follow/sessionManagerService';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import {
    readSessionAccessProjectionRowInTx,
    resolveSessionAccessForOperation,
    type SessionAccessOperationDecision,
} from '@/app/session/access/sessionAccess';
import {
    readStoredCommittedSessionInputMachineTarget,
    type HomeSessionRuntimePlacement,
} from '@/app/session/messages/sessionInputAdmission';
import { parsePersistedSessionOwnerMetadataEnvelopeV1 } from '@/app/session/metadata/sessionOwnerMetadataPersistence';
import { inReadSnapshot } from '@/storage/inTx';

import type { HomeCloudRequester } from './homeCloudRequester';

type HomeCloudOperation = Readonly<{ kind: 'send'; readOwnerMetadata?: true }> | Readonly<{
    kind: 'open' | 'stop';
    actionId: ActionId;
}>;

type RetainedHomeCloudAction =
    | Readonly<{ kind: 'machine' }>
    | Readonly<{ kind: 'denied'; decision: Exclude<SessionAccessOperationDecision, { status: 'allowed' }> }>
    | Readonly<{ kind: 'scope-denied' }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{
        kind: 'queue'; placement: HomeSessionRuntimePlacement; requester: HomeCloudRequester;
        sendMetadata?: SessionOwnerMetadataV1;
    }>
    | Readonly<{
        kind: 'execute'; placement: HomeSessionRuntimePlacement; requester: HomeCloudRequester;
        manager: Readonly<{ sessionId: string }> | null;
    }>;

/** Route from persisted placement after the external ingress checks Restricted Machine drive reach. */
export async function readRetainedHomeCloudAction(params: Readonly<{
    sessionId: string;
    requester: HomeCloudRequester;
    operation: HomeCloudOperation;
}>): Promise<RetainedHomeCloudAction> {
    const { sessionId, requester, operation } = params;
    return await inReadSnapshot<RetainedHomeCloudAction>(async tx => {
        const accessRow = operation.kind === 'send' ? undefined
            : await readSessionAccessProjectionRowInTx(tx, sessionId, requester.accountId, true);
        const placementSelect = { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true } as const;
        const sendRow = operation.kind === 'send' && operation.readOwnerMetadata
            ? await tx.session.findUnique({
                where: { id: sessionId },
                select: { ...placementSelect, encryptionMode: true, metadataLayoutVersion: true, ownerMetadata: true },
            }) : undefined;
        const row = accessRow !== undefined ? accessRow : sendRow !== undefined ? sendRow : await tx.session.findUnique({
            where: { id: sessionId }, select: placementSelect,
        });
        const placement = row && row.archivedAt !== undefined
            ? readStoredCommittedSessionInputMachineTarget({ ...row, archivedAt: row.archivedAt, runtimeMachineTarget: row.runtimeMachineTarget })
            : undefined;
        if (placement === undefined || (placement !== null && 'machineId' in placement)) {
            return { kind: 'machine' };
        }
        if (operation.kind !== 'send') {
            const decision = await resolveSessionAccessForOperation(tx, {
                sessionId, accountId: requester.accountId, authentication: requester.authentication, row: accessRow,
                capability: operation.kind === 'open' ? 'submitAgentInput' : 'stopSession',
                apiTokenAction: { actionId: operation.actionId, targetMachineId: null },
            });
            if (decision.status !== 'allowed') return { kind: 'denied', decision };
        }
        if (!placement || placement.homeId !== await readCurrentServerIdentityId(process.env, tx)) {
            return { kind: 'unavailable' };
        }
        // The ordinary Pending owner admits Send, including input held while the publisher is stopped.
        if (operation.kind === 'send') {
            if (!sendRow) return { kind: 'queue', placement, requester };
            const envelope = sendRow.encryptionMode === 'plain'
                ? parsePersistedSessionOwnerMetadataEnvelopeV1({ ...sendRow, accountMode: 'plain' })
                : null;
            return { kind: 'queue', placement, requester, sendMetadata: envelope?.t === 'plain' ? envelope.v : undefined };
        }
        const source = requester.sessionActionOrigin?.caller.sessionId;
        if (operation.kind === 'stop' && source && source !== sessionId) {
            const scope = await readSessionManagedSubtreeSessionIdsInTx(tx, {
                accountId: requester.accountId, rootSessionId: source, sessionIds: [sessionId],
                authentication: requester.authentication,
            });
            if (!scope.includes(sessionId)) return { kind: 'scope-denied' };
        }
        const manager = operation.kind === 'open' && source
            ? await readSessionManagerInTx(tx, sessionId) : null;
        return {
            kind: 'execute', placement, requester,
            manager: manager?.destinationSessionId ? { sessionId: manager.destinationSessionId } : null,
        };
    }, { transactionClass: 'home-cloud-session-lifecycle-admission' });
}
