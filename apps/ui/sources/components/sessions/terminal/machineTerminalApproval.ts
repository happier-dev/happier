import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { isHistoricalPublishApprovalRequestV2, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isRecord } from '@happier-dev/plugin-sdk';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { digestMachineTerminalMemberV1 } from '@happier-dev/protocol/approvals/approvalReceiptFactsV1';
import type { DaemonTerminalEnsureRequest } from '@happier-dev/protocol/daemon/terminal';
import type { SessionTerminalPendingActionApprovalV1 } from '@happier-dev/protocol/terminal/workspace';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/** One binding check shared by remounted receipt custody and explicit member cancellation. */
export function inspectMachineTerminalMemberApproval(input: Readonly<{
    artifact: DecryptedArtifact; pending: SessionTerminalPendingActionApprovalV1;
    machineId: string; request: DaemonTerminalEnsureRequest;
}>): ApprovalRequestV2 | null {
    const { artifact, pending } = input;
    if (artifact.id !== pending.artifactId || typeof artifact.body !== 'string') return null;
    const matched = approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body);
    if (matched?.family !== 'built_in' || matched.request.v !== 2 || isHistoricalPublishApprovalRequestV2(matched.request)) return null;
    const request = matched.request;
    const origin = request.executionOriginV1;
    // A requester Action can be produced on the daemon, whose local profile id
    // does not exist on this device. Its immutable portable Home binding is the
    // same authority used by the generic approval continuation.
    const originHomeId = origin.serverIdentityId ?? origin.serverId;
    if (request.actionId !== pending.actionId || origin.actionId !== pending.actionId
        || origin.accountId !== pending.scope.accountId
        || !areServerProfileIdentifiersEquivalent(originHomeId, pending.scope.serverId)) return null;
    // Resize is presentation-owned and can differ when the same member remounts.
    // All launch/root/Session operands still have to match the immutable Artifact.
    const member = digestMachineTerminalMemberV1({ ...input.request, machineId: input.machineId });
    // A settled receipt no longer holds the input, only which terminal it was for.
    if (request.settledReceiptV1) return request.settledReceiptV1.terminalMemberDigest === member ? request : null;
    const parsed = getActionSpec(pending.actionId).inputSchema.safeParse(request.actionArgs);
    if (!parsed.success || !isRecord(parsed.data)) return null;
    const args = parsed.data;
    if (args.machineId !== input.machineId || typeof args.serverId !== 'string'
        || (args.serverId !== origin.serverId
            && !areServerProfileIdentifiersEquivalent(args.serverId, pending.scope.serverId))) return null;
    return digestMachineTerminalMemberV1(args) === member ? request : null;
}
