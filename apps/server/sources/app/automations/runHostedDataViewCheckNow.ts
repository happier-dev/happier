import { z } from 'zod/mini';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from '@happier-dev/protocol/automations/automationSubjectV1';
import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BrokerDataViewDeliverySchedulePressResultV1Schema,
    type BrokerDataViewDeliverySchedulePressJobV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { BROKER_DATA_VIEW_READING_QUERY_PARAM_V1, projectBrokerDataViewReadingV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';

import { hostedAlertReadingEvent } from '@/app/dataViews/hostedDataViewAlertRunEvents';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { publishOwnedAutomationWorkflowRunSummaryChangeTx } from '@/app/workflows/workflowRunService';
import { afterTx, inTx } from '@/storage/inTx';

import { emitAutomationRunTransition, markAutomationRunSummaryChangedTx } from './automationChangePublisher';
import { admitAutomationDeploymentMutationInTx } from './automationDeploymentEnvironment';
import { automationRunItemSelect } from './automationPersistenceSelect';
import { readManualCheckTriggerRefusal } from './automationRunAdmissionService';
import { encodeAutomationRunCause, projectAutomationOriginRun } from './automationRunCauseCodec';

const BrokerAnswerSchema = z.strictObject({ ok: z.literal(true), result: BrokerDataViewDeliverySchedulePressResultV1Schema });

const refused = (status: 404 | 409, errorCode: string) => ({ ok: false as const, status, errorCode });

export async function runHostedDataViewCheckNow(params: Readonly<{
    accountId: string;
    authentication: Parameters<typeof admitAutomationDeploymentMutationInTx>[1]['authentication'];
    automationId: string;
    checkTriggerId: string;
    job: BrokerDataViewDeliverySchedulePressJobV1;
    signal: AbortSignal;
}>) {
    const { accountId, automationId, checkTriggerId, job } = params;
    const { press, input } = job;
    const { requester, operationId, schedulePermission } = press.request;
    const matchesPermission = (pin: { brokerId: string; permission: typeof schedulePermission }) =>
        press.request.brokerId === pin.brokerId
        && schedulePermission.permissionId === pin.permission.permissionId
        && schedulePermission.permissionDigest === pin.permission.permissionDigest;
    if (requester.accountId !== accountId) return { ok: false as const, status: 403 as const, errorCode: 'present_user_required' };

    const invokedAt = new Date();
    const admitted = await inTx(async tx => {
        await admitAutomationDeploymentMutationInTx(tx, params);
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
        if (fence.status !== 'ready') return refused(409, 'currentness_conflict');
        const automation = await tx.automation.findFirst({
            where: { id: automationId, accountId, deletedAt: null },
            select: { enabled: true, cloudJobKind: true, cloudDataViewId: true, cloudDataViewRevision: true, scopeSessionId: true,
                templateCiphertext: true, triggers: { where: { id: checkTriggerId, deletedAt: null },
                    select: { automationId: true, kind: true, enabled: true, schedulePolicyEnvelope: true } } },
        });
        if (!automation) return refused(404, 'automation_not_found');
        const pin = parseAutomationObservationOnlyDefinitionV1(automation.templateCiphertext)?.brokerDelivery;
        if (pin && !pin.input) return refused(409, 'data_view_rearm_required');
        if (!automation.enabled) return refused(409, 'check_now_paused');
        const triggerRefusal = readManualCheckTriggerRefusal(automation.triggers[0], automationId, invokedAt);
        if (triggerRefusal) return refused(409, triggerRefusal === 'triggerDisabled' ? 'check_now_paused' : triggerRefusal);
        const { cloudDataViewId, cloudDataViewRevision, scopeSessionId } = automation;
        if (automation.cloudJobKind !== 'data_view_run' || cloudDataViewId === null || cloudDataViewRevision === null) {
            return refused(409, 'check_now_unsupported');
        }
        if (!pin?.input) return refused(409, 'check_now_unsupported');
        if (press.request.homeId !== await readCurrentServerIdentityId(process.env, tx)
            || !matchesPermission(pin)
            || input.sealedOperand.keyId !== pin.input.sealedOperand.keyId
            || input.sealedOperand.ciphertext !== pin.input.sealedOperand.ciphertext
            || press.request.inputDigest !== computeActionInputApprovalDigestV1(press.request.actionId, pin.input)) {
            return refused(409, 'currentness_conflict');
        }
        const currentView = await tx.dataView.findFirst({
            where: { id: cloudDataViewId, accountId, revision: cloudDataViewRevision, sourceKind: 'broker_delivery',
                invalidatedAt: null },
            select: { id: true },
        });
        if (!currentView) return refused(409, 'data_view_revision_invalidated');
        return { ok: true as const, cloudDataViewId, cloudDataViewRevision, scopeSessionId,
            encryptionMode: fence.account.currentness.encryptionMode };
    }, { transactionClass: 'hosted-data-view-check-now-admit' });
    if (!admitted.ok) return admitted;

    const answer = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, BrokerAnswerSchema, params.signal, process.env,
        new URLSearchParams({ [BROKER_DATA_VIEW_READING_QUERY_PARAM_V1]: admitted.encryptionMode }));
    if (!answer.ok) return refused(409, answer.errorCode);
    const { reading, sealedReading } = answer.result;
    if (sealedReading && (sealedReading.permissionId !== schedulePermission.permissionId || sealedReading.operationId !== operationId)) {
        return refused(409, 'broker_operation_outcome_uncertain');
    }
    const occurrenceKey = AutomationOccurrenceKeyV1Schema.parse(
        computeCanonicalDomainSeparatedDigest('happier:hosted-data-view-check-now:v1', [automationId, operationId]),
    );
    const finishedAt = new Date();
    return inTx(async tx => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId, automationIds: [automationId] }, { intent: 'exclusive' });
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'exclusive');
        if (fence.status !== 'ready') return refused(409, 'currentness_conflict');

        const prior = await tx.automationRun.findFirst({
            where: { automationId, accountId, occurrenceKey },
            select: { ...automationRunItemSelect, subjectKind: true, subjectKey: true },
        });
        if (prior) {
            const run = projectAutomationOriginRun(prior);
            return run && prior.subjectKind === AUTOMATION_CHECK_NOW_SUBJECT_KIND && prior.subjectKey === checkTriggerId
                ? { ok: true as const, run } : refused(409, 'currentness_conflict');
        }
        // A permission withdrawn while the Broker answers cannot produce a new Home reading.
        const current = await tx.automation.findFirst({
            where: { id: automationId, accountId, deletedAt: null },
            select: { templateCiphertext: true },
        });
        const pin = parseAutomationObservationOnlyDefinitionV1(current?.templateCiphertext)?.brokerDelivery;
        if (!pin?.input || !matchesPermission(pin)) return refused(409, 'data_view_rearm_required');

        const inserted = await tx.automationRun.create({
            data: {
                accountId, linkedAccountId: accountId, automationId,
                ...encodeAutomationRunCause({ kind: 'manual', invokedAt: invokedAt.getTime() }),
                occurrenceKey,
                ...(requester.sessionId === null ? { causeInvokedByOwner: true } : {}),
                subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: checkTriggerId,
                cloudJobKind: 'data_view_run',
                cloudDataViewId: admitted.cloudDataViewId, cloudDataViewRevision: admitted.cloudDataViewRevision,
                automationScopeCaptured: true, automationScopeSessionId: admitted.scopeSessionId,
                state: 'succeeded', scheduledAt: invokedAt, dueAt: invokedAt, startedAt: invokedAt, finishedAt,
            },
            select: automationRunItemSelect,
        });
        const run = projectAutomationOriginRun(inserted);
        if (!run) throw new Error('Hosted Check Run has invalid Automation origin');
        const encryptionMode = fence.account.currentness.encryptionMode;
        await tx.automationRunEvent.create({ data: {
            runId: run.id, ts: finishedAt, type: hostedAlertReadingEvent,
            payload: { reading: projectBrokerDataViewReadingV1({ ...reading, told: false }, encryptionMode), ...(sealedReading && { sealedReading }) },
        } });
        await publishOwnedAutomationWorkflowRunSummaryChangeTx(tx, { accountId, automationId, runId: run.id, sourceArtifactId: null });
        const cursor = await markAutomationRunSummaryChangedTx(tx, { accountId, automationId, runId: run.id });
        afterTx(tx, () => {
            emitAutomationRunTransition({ accountId, run, previousState: null, cursor: cursor.resolveCursor() });
        });
        return { ok: true as const, run };
    }, { isolationLevel: 'ReadCommitted', transactionClass: 'hosted-data-view-check-now-settle' });
}
