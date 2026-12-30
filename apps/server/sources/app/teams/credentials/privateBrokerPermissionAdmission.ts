import {
    computeBrokerPermissionDigestV1,
    createBrokerPersonPressSigningInputV1,
    type BrokerPersonJobV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { verifyBrokerOwnerSignatureV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';

import { brokerFailure } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inTx } from '@/storage/inTx';

import { readActiveTeamCredentialBrokerPermission } from './privateBrokerRecipient';
import { admitTeamCredentialOperationBindingInTx } from './sessionBinding';
import { projectTeamCredentialBrokerAccountSource } from './sourceResolution';
import { admitTeamCredentialUsageInTx } from './teamCredentialUsageAdmission';

export async function admitTeamCredentialPrivateBrokerPress(
    job: BrokerPersonJobV1,
    authentication: SessionAccessAuthentication,
) {
    const { teamId, resourceId, permission: ref, press: { request, signature }, sealedInput } = job;
    const { accountId, sessionId } = request.requester;
    return inTx(async tx => {
        const admitted = await admitTeamCredentialOperationBindingInTx(tx, {
            consumer: { kind: 'private_broker_operation', resourceId, sessionId },
            accountId, slot: { kind: 'provider_model' }, deliveryMode: 'brokered', authentication,
        });
        if (!admitted.ok) {
            const reason = admitted.reason === 'session_missing' || admitted.reason === 'session_owner_mismatch'
                ? 'session_access_session_not_found' : teamCredentialRefusalCodeV1(admitted.reason);
            return { status: admitted.reason === 'authentication_unavailable' ? 503 as const : 403 as const, body: brokerFailure(reason) };
        }
        const source = projectTeamCredentialBrokerAccountSource(admitted.source);
        if (!source) return { status: 403 as const, body: brokerFailure('broker_signer_unavailable') };
        // Source admission already checked the credential incarnation. The stored
        // revision coordinates Share writes and can move during a reconnect.
        const key = { resourceId, recipientAccountId: accountId, sourceMemberKey: source.sourceMemberKey };
        const row = await tx.teamCredentialRecipientMaterial.findUnique({
            where: { resourceId_recipientAccountId_sourceMemberKey: key },
            select: { recipientMode: true, storedMaterial: true },
        });
        const stored = readActiveTeamCredentialBrokerPermission(row ? { ...key, ...row } : null);
        if (!stored) {
            return { status: 403 as const, body: brokerFailure('broker_signer_unavailable') };
        }
        const { permission } = stored;
        const { subject, entries } = permission;
        if (subject.kind !== 'person' || subject.accountId !== accountId || subject.resourceId !== resourceId
            || subject.teamId !== teamId || teamId !== admitted.binding.teamId || permission.ownerAccountId !== admitted.custodianAccountId
            || permission.homeId !== request.homeId || permission.brokerId !== request.brokerId
            || ref.permissionId !== permission.permissionId || ref.permissionDigest !== computeBrokerPermissionDigestV1(permission)
            || entries.length !== request.entries.length
            || entries.some(({ entryDigest }, index) => entryDigest !== request.entries[index]?.entryDigest)
            || !await verifyBrokerOwnerSignatureV1(subject.signingPublicKey, signature, createBrokerPersonPressSigningInputV1(request, ref, sealedInput))) {
            return { status: 403 as const, body: brokerFailure('broker_signer_unavailable') };
        }
        const usage = await admitTeamCredentialUsageInTx(tx, {
            storageAccountId: accountId, sessionId, turnId: null, observedAt: new Date(),
            requestId: request.operationId, modelId: null, usageRoute: 'brokered_action',
            authority: {
                kind: 'teamCredentialAdmission', requestingAccountId: accountId, resourceId,
                sourceCredentialId: source.credentialIncarnation, deliveryMode: 'brokered',
                externalApiKeyId: null, workerMachineId: null, brokerMachineId: null, executionRunId: null,
            },
        });
        if (!usage.ok) return {
            status: 403 as const,
            body: {
                ...brokerFailure(usage.reasonCode),
                ...('usageLimit' in usage ? { details: { usageLimit: usage.usageLimit } } : {}),
            },
        };
    });
}
