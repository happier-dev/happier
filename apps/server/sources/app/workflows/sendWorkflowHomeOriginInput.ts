import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { WorkflowRunHomeOriginInputV1, WorkflowRunHomeOriginResponseV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { readAutomationCauseWorkDepthTx } from '@/app/automations/automationClaimService';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { enqueueAdmittedHomeCloudInput } from '@/app/session/cloud/enqueueAdmittedHomeCloudInput';
import { readRetainedHomeCloudAction } from '@/app/session/cloud/readRetainedHomeCloudAction';
import type { OpenHomeCloudPublisher } from '@/app/session/cloud/registerAdmittedHomeCloudPublisher';
import { wakeIdleHomeCloudSession } from '@/app/session/cloud/reopenAdmittedHomeCloudSession';
import { projectPendingInputAdmissionResult } from '@/app/session/pending/pendingMessageService';
import { inReadSnapshot } from '@/storage/inTx';

import { workflowRunHeldByMachineWhere } from './workflowRunHeldByMachine';
import { workflowRunIdentityWhere } from './workflowRunService';

export async function sendWorkflowHomeOriginInput(params: Readonly<{
    runId: string;
    accountId: string;
    machineId: string;
    installationId: string;
    authentication: SessionAccessAuthentication;
    input?: WorkflowRunHomeOriginInputV1;
    openPublisher: OpenHomeCloudPublisher;
    reportPublicationFailure(error: unknown): void;
}>): Promise<WorkflowRunHomeOriginResponseV1> {
    const { runId, input, machineId, installationId } = params;
    const held = await inReadSnapshot(async tx => {
        const run = await tx.automationRun.findFirst({
            where: {
                ...workflowRunIdentityWhere(params),
                ...workflowRunHeldByMachineWhere(machineId),
            },
            select: { accountId: true, originSessionId: true, causeKind: true, causeTriggerKind: true,
                causeSourceSessionId: true, causeSourceTurnId: true, automation: { select: { scopeSessionId: true } },
                assignments: { where: { machineId, admittedMachineInstallationId: installationId }, select: { machineId: true } },
                ...(input ? { workflowInvocations: { where: { id: input.invocationRecordId,
                    lifecycle: { in: ['admitting', 'running'] } }, select: { id: true } } } : {}),
            },
        });
        if (!run) return null;
        return { run, depth: input ? await readAutomationCauseWorkDepthTx(tx, run) : undefined };
    }, { transactionClass: 'workflow-home-origin-input' });
    if (!held) return { kind: 'refused', code: 'run_access_denied' };
    const { run, depth } = held;
    if (!run.originSessionId) return { kind: 'machine' };

    const localId = input ? deriveWorkflowSessionInputLocalIdV2({
        purpose: 'invocation', runId, invocationRecordId: input.invocationRecordId,
    }) : undefined;
    const { verifiedPresentAccountCredential: _presentCredential, ...authentication } = params.authentication;
    const retained = await readRetainedHomeCloudAction({
        sessionId: run.originSessionId, operation: { kind: 'send' },
        requester: { accountId: run.accountId, requestId: localId ?? runId,
            authentication: { ...authentication, authority: 'account_automation' } },
    });
    if (retained.kind === 'machine') return { kind: 'machine' };
    if (retained.kind !== 'queue') return { kind: 'refused', code: 'target_unavailable' };
    if (run.assignments.length === 0 || (input && !run.workflowInvocations?.length)) {
        return { kind: 'refused', code: 'run_access_denied' };
    }
    if (!input || !localId) return { kind: 'home', sessionId: run.originSessionId };
    if (depth?.kind !== 'available') return { kind: 'refused', code: 'source_unavailable' };
    const { placement } = retained;
    const requester = { ...retained.requester, workflowInvocation: {
        v: 2 as const, kind: 'workflow_invocation' as const, runId,
        invocationRecordId: input.invocationRecordId, workDepth: depth.workDepth + 1,
    } };
    const enqueued = await enqueueAdmittedHomeCloudInput({
        placement, requester, localId, text: input.text, requestedPermissionCeiling: input.permissionMode,
        reportPublicationFailure: params.reportPublicationFailure,
    });
    const result = projectPendingInputAdmissionResult(localId, enqueued);
    if (!enqueued.ok && result.status === 'rejected') {
        return { kind: 'refused', code: enqueued.code ?? enqueued.admissionRejectionCode
            ?? (enqueued.error === 'session-not-found' || enqueued.error === 'team_seat_required' ? enqueued.error : result.code) };
    }
    if (enqueued.ok) {
        const { signal } = new AbortController();
        void wakeIdleHomeCloudSession({
            placement, requester, localId, signal,
            context: { surface: 'api', serverId: placement.homeId, actionRequestId: localId, signal },
            openPublisher: params.openPublisher, reportCleanupFailure: params.reportPublicationFailure,
        }).catch(params.reportPublicationFailure);
    }
    return { kind: 'input', sessionId: run.originSessionId, result };
}
