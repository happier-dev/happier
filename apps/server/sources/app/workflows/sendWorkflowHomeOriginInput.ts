import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { WorkflowRunHomeOriginCancelV1, WorkflowRunHomeOriginInputV1, WorkflowRunHomeOriginResponseV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { readAutomationCauseWorkDepthTx } from '@/app/automations/automationClaimService';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { admitHomeCloudBrokerSend } from '@/app/session/cloud/admitHomeCloudBrokerSend';
import type { createHomeCloudPublisherHost } from '@/app/session/cloud/createHomeCloudPublisherHost';
import { enqueueAdmittedHomeCloudInput } from '@/app/session/cloud/enqueueAdmittedHomeCloudInput';
import { readRetainedHomeCloudAction } from '@/app/session/cloud/readRetainedHomeCloudAction';
import type { OpenHomeCloudPublisher } from '@/app/session/cloud/registerAdmittedHomeCloudPublisher';
import { wakeIdleHomeCloudSession } from '@/app/session/cloud/reopenAdmittedHomeCloudSession';
import { prepareAdmittedHomeWorkflowInputStop, projectPendingInputAdmissionResult } from '@/app/session/pending/pendingMessageService';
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
    cancel?: WorkflowRunHomeOriginCancelV1;
    openPublisher: OpenHomeCloudPublisher;
    cancelTurn: ReturnType<typeof createHomeCloudPublisherHost>['cancelAdmittedTurn'];
    reportPublicationFailure(error: unknown): void;
}>): Promise<WorkflowRunHomeOriginResponseV1> {
    const { runId, input, cancel, machineId, installationId } = params;
    const invocation = cancel ?? input;
    const held = await inReadSnapshot(async tx => {
        const run = await tx.automationRun.findFirst({
            where: {
                ...workflowRunIdentityWhere(params),
                ...(cancel ? {
                    OR: [
                        workflowRunHeldByMachineWhere(machineId),
                        { state: { in: ['cancelled', 'failed'] }, workflowCustodyState: 'pending' },
                    ],
                } : workflowRunHeldByMachineWhere(machineId)),
            },
            select: { state: true, accountId: true, originSessionId: true, causeKind: true, causeTriggerKind: true,
                causeSourceSessionId: true, causeSourceTurnId: true, automation: { select: { scopeSessionId: true } },
                assignments: { where: { machineId, admittedMachineInstallationId: installationId }, select: { machineId: true } },
                ...(invocation ? { workflowInvocations: { where: { id: invocation.invocationRecordId,
                    lifecycle: { in: cancel ? ['admitting', 'running', 'cancel_requested'] : ['admitting', 'running'] },
                }, select: { lifecycle: true } } } : {}),
            },
        });
        if (!run) return null;
        return { run, depth: input ? await readAutomationCauseWorkDepthTx(tx, run) : undefined };
    }, { transactionClass: 'workflow-home-origin-input' });
    if (!held) return { kind: 'refused', code: 'run_access_denied' };
    const { run, depth } = held;
    if (!run.originSessionId || (cancel && cancel.sessionId !== run.originSessionId)) return { kind: 'machine' };

    const localId = invocation ? deriveWorkflowSessionInputLocalIdV2({
        purpose: 'invocation', runId, invocationRecordId: invocation.invocationRecordId,
    }) : undefined;
    const { verifiedPresentAccountCredential: _presentCredential, ...authentication } = params.authentication;
    const retained = await readRetainedHomeCloudAction({
        sessionId: run.originSessionId, operation: { kind: 'send', ...(input ? { readOwnerMetadata: true as const } : {}) },
        requester: { accountId: run.accountId, requestId: localId ?? runId,
            authentication: { ...authentication, authority: 'account_automation' } },
    });
    if (retained.kind === 'machine') return { kind: 'machine' };
    if (retained.kind !== 'queue') return { kind: 'refused', code: 'target_unavailable' };
    const invocationLifecycle = run.workflowInvocations?.[0]?.lifecycle;
    // A held Run can stop a sibling before the worker records cancel_requested.
    // Once the Run ends, only an invocation already marked for Stop can recover it.
    const terminalStop = cancel && (run.state === 'cancelled' || run.state === 'failed');
    if (run.assignments.length === 0 || (invocation && !invocationLifecycle)
        || (terminalStop && invocationLifecycle !== 'cancel_requested')) {
        return { kind: 'refused', code: 'run_access_denied' };
    }
    if (cancel && localId) {
        const sessionId = run.originSessionId;
        const prepared = await prepareAdmittedHomeWorkflowInputStop({
            sessionId, localId, runId, invocationRecordId: cancel.invocationRecordId, actorUserId: run.accountId,
        });
        if (prepared.kind === 'turn') {
            await params.cancelTurn({
                placement: retained.placement, requester: retained.requester,
                exactInput: { localId, acceptedTurnId: prepared.acceptedTurnId },
            });
        }
        // A vendor response only acknowledges the request. The worker observes the original exact input for settlement.
        return { kind: 'cancel', sessionId, result: prepared.kind === 'withdrawn' ? 'withdrawn' : 'unconfirmed' };
    }
    if (!input || !localId) return { kind: 'home', sessionId: run.originSessionId };
    if (depth?.kind !== 'available') return { kind: 'refused', code: 'source_unavailable' };
    const { placement } = retained;
    const workflowRequester = { ...retained.requester, workflowInvocation: {
        v: 2 as const, kind: 'workflow_invocation' as const, runId,
        invocationRecordId: input.invocationRecordId, workDepth: depth.workDepth + 1,
        ...(input.turnPurpose === undefined ? {} : { turnPurpose: input.turnPurpose }),
    } };
    const startOperationId = retained.sendMetadata?.runtime?.cloudBrokerStartOperationId;
    const admission = startOperationId
        ? await admitHomeCloudBrokerSend({ requester: workflowRequester, placement, startOperationId })
        : undefined;
    if (admission && !admission.ok) return { kind: 'refused', code: admission.errorCode };
    const requester = { ...workflowRequester, brokerSendAdmission: admission?.result };
    const enqueued = await enqueueAdmittedHomeCloudInput({
        placement, requester, localId, text: input.text, requestedPermissionCeiling: input.permissionMode,
        reportPublicationFailure: params.reportPublicationFailure,
    });
    const result = projectPendingInputAdmissionResult(localId, enqueued);
    if (!enqueued.ok && result.status === 'rejected') {
        const code = 'code' in enqueued ? enqueued.code : undefined;
        const admissionCode = 'admissionRejectionCode' in enqueued ? enqueued.admissionRejectionCode : undefined;
        return { kind: 'refused', code: code ?? admissionCode
            ?? (enqueued.error === 'session-not-found' || enqueued.error === 'team_seat_required' ? enqueued.error : result.code) };
    }
    if (enqueued.ok) {
        const { signal } = new AbortController();
        void wakeIdleHomeCloudSession({
            placement, requester, localId, signal,
            continuingAdmittedBrokerWork: true,
            context: { surface: 'api', serverId: placement.homeId, actionRequestId: localId, signal },
            openPublisher: params.openPublisher, reportCleanupFailure: params.reportPublicationFailure,
        }).catch(params.reportPublicationFailure);
    }
    return { kind: 'input', sessionId: run.originSessionId, result };
}
