import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ComputerSecretFillRequestV1Schema, SecretFillSettlementV1Schema } from '@happier-dev/protocol/computer/v1';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

/** The private entry an Agent's Session asks for when a page it works on wants a password, through the real schemas and header. */
export function createComputerSecretFillApprovalArtifact(input: Readonly<{
    id: string;
    sessionId: string;
    scope: Readonly<{ serverId: string; accountId: string }>;
    /** `rejected`: the person declined. `executed`: the password went into the field. */
    status?: 'open' | 'rejected' | 'executed';
}>): Extract<DecryptedArtifact, { isDecrypted: true }> & Readonly<{ body: string }> {
    const { id, sessionId, scope, status = 'open' } = input;
    const actionId = 'computer.secret.fill';
    const revision = status === 'open' ? 1 : 2;
    const request = ApprovalRequestV2Schema.parse({ v: 2, status, createdAtMs: 1, updatedAtMs: revision,
        createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent', actionId, summary: 'Enter the password',
        ...(status === 'open' ? {} : { decision: { kind: status === 'rejected' ? 'reject' : 'approve', decidedAtMs: 2 } }),
        ...(status === 'executed' ? { execution: { executedAtMs: 2, ok: true,
            result: SecretFillSettlementV1Schema.parse({ status: 'filled', code: 'filled' }) } } : {}),
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'agent', caller: { kind: 'host' },
            serverId: scope.serverId, serverIdentityId: scope.serverId, accountId: scope.accountId, sessionId, machineId: 'machine-1',
            target: { kind: 'session', sessionId }, actionId, requestId: id },
        actionArgs: ComputerSecretFillRequestV1Schema.parse({ serverId: scope.serverId, sessionId, machineId: 'machine-1', purpose: 'Sign in',
            sourceId: 'native-window', target: { kind: 'window', displayId: 'primary', pid: 123, windowId: 456 },
            captureId: 'capture', geometry: { captureWidth: 100, captureHeight: 100, nativeWidth: 100, nativeHeight: 100,
                originX: 0, originY: 0, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 100, height: 100 } },
            field: { fieldId: 'password', focusId: 'focus' } }) });
    const header = buildApprovalRequestArtifactHeaderV1(request);
    return { id, header, title: header.title ?? null, body: JSON.stringify(request), sourceServerId: scope.serverId,
        headerVersion: revision, bodyVersion: revision, seq: revision, createdAt: 1, updatedAt: revision, isDecrypted: true };
}
