import { expect, it } from 'vitest';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { inspectMachineTerminalMemberApproval } from './machineTerminalApproval';

const request = { terminalKey: 'member-1', cwd: '/repo', cols: 80, rows: 24, sessionId: 'session' };
const asked = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' }, accountId: 'owner',
        serverId: 'home', serverIdentityId: 'srv_home', sessionId: 'session', actionId: 'machines.terminal.open', requestId: 'request' },
    actionId: 'machines.terminal.open', actionArgs: { ...request, serverId: 'home', machineId: 'machine' },
    summary: 'Open a terminal', decision: { kind: 'approve', decidedAtMs: 2 } });
const opened = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(asked), status: 'executed',
    execution: { executedAtMs: 3, ok: true, result: { ok: true, terminalId: 'pty', reused: false } } });

function inspect(approval: ApprovalRequestV2, current: Partial<typeof request> = {}, machineId = 'machine') {
    return inspectMachineTerminalMemberApproval({
        artifact: { id: 'artifact', isDecrypted: true, header: buildApprovalRequestArtifactHeaderV1(approval),
            body: JSON.stringify(approval) } as unknown as DecryptedArtifact,
        pending: { artifactId: 'artifact', actionId: 'machines.terminal.open', scope: { serverId: 'srv_home', accountId: 'owner' } },
        machineId, request: { ...request, ...current },
    });
}

it.each([['before', asked], ['after', opened]] as const)('recognises a pane\'s own approved terminal %s it opened, at any size', (_when, approval) => {
    expect(inspect(approval, { cols: 120, rows: 40 })).toMatchObject({ status: approval.status });
    expect(inspect(approval, { terminalKey: 'another-member' })).toBeNull();
    expect(inspect(approval, { cwd: '/elsewhere' })).toBeNull();
    expect(inspect(approval, {}, 'another-machine')).toBeNull();
});
