import { WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH, WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowRunStorageHttpOperationSchema } from '@/app/workflows/runs/workflowRunStorageHttpOperation';
import { sendWorkflowHomeOriginInput } from '@/app/workflows/sendWorkflowHomeOriginInput';
import { createDiscussionInTx, prepareDiscussionCreationMutationAccounts } from '@/app/discussions/mutations';
import { statusForDiscussionFailure } from '../discussions/registerDiscussionRoutes';
import { REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, WORKFLOW_RUN_CANCEL_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, WORKFLOW_RUN_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    isRestrictedWorkflowStartBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isTransactionStorageError, readDatabaseErrorCode } from '@/storage/transactionErrors';
import { z } from "zod/mini";
import { isWorkflowRunExecutorStorageOperationV1, WORKFLOW_RUN_STORAGE_HTTP_PATH as PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { readWorkflowStartRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { WorkflowStarterOriginV1Schema } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { WORKFLOW_RUN_RECIPIENT_KEY_NEXT_STEP_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';

import {
    admitWorkflowRun,
    endRefusedManagedWorkflowRunStart,
    admitWorkflowInvocations,
    reserveWorkflowRunObservation,
    readWorkflowPaidWorkMonth,
    readWorkflowScheduleSpendingUsage,
    readWorkflowRunRevision,
    submitWorkflowRunRevision,
    settleWorkflowPaidWork,
    commitWorkflowInvocationFact,
    publishWorkflowInvocationDraft,
    completeWorkflowInvocationReview,
    deleteWorkflowRun,
    getWorkflowRun,
    getWorkflowRunControl,
    setWorkflowRunReadState,
    getWorkflowRunInvocation,
    getCurrentWorkflowRunInvocation,
    initializeWorkflowRunExecution,
    recordWorkflowTriggerAdmission, readPrivateWorkflowTriggerAdmission,
    listWorkflowRunInvocations,
    listWorkflowRunsForRecovery,
    pauseWorkflowRun,
    resumeWorkflowRunBoundary,
    cancelWorkflowRun,
    cancelWorkflowRunAsMachineOwner,
    waitWorkflowRun,
    recoverWorkflowInvocations,
    resolveAutomationWorkflowAcceptedSnapshot,
    pullWorkflowRunOriginDelivery,
    ackWorkflowRunOriginDelivery,
    handoverWorkflowRunResult,
    recordWorkflowRunOriginInputWithdrawn,
    transitionWorkflowRun,
    WorkflowRunServiceError,
    recordWorkflowRequesterCustodyUnavailable,
    readWorkflowRunReadings,
} from "@/app/workflows/workflowRunService";
import { listStoredWorkflowRuns, readStoredWorkflowRunSummaries } from "@/app/workflows/runs/listStorage";
import { WorkflowStoredContentError } from "@/app/workflows/runs/storedContent";
import { readWorkflowRunFile } from "@/app/workflows/workflowRunFileService";
import { PrivateStorageUnavailableError } from "@/storage/blob/files";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";
import { log } from "@/utils/logging/log";
import { readWorkflowRunRecipientCensusInTx, commitWorkflowRunRecipientKeyEnvelopesInTx, WorkflowRunAccessError } from "@/app/workflows/workflowRunAccess";
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { prepareWorkflowRunLifecyclePoolSelections } from '@/app/automations/automationRunLifecycleAdmission';

import type { Fastify } from "../../types";
import { isApiTokenGrantRestrictedV1 } from "@happier-dev/protocol/auth/apiTokenGrantSchemaV1";
import { isRestrictedAuthTokenKind } from "../../utils/apiTokenRouteAdmission";
import {
    DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
    resolveWorkflowAutomationWorkerPublisher,
    type AutomationWorkerPublisherDependencies,
    type ExactAutomationWorkerPublisher,
} from "./automationWorkerPublisher";

import { WorkflowRunReportFileIdV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { registerWorkflowRunFilmUpload } from "./registerWorkflowRunFilmUpload";

function workflowRunAccessStatus(error: WorkflowRunAccessError): 403 | 404 | 409 | 422 {
    return error.code === "run_not_found" ? 404 : error.code === "run_access_denied" ? 403 : error.code === "currentness_conflict" ? 409 : 422;
}

export function registerWorkflowRunStorageRoutes(
    app: Fastify,
    dependencies: AutomationWorkerPublisherDependencies = DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
): void {
    registerWorkflowRunFilmUpload(app, dependencies);
    app.get(WORKFLOW_RUN_FILE_DOWNLOAD_HTTP_PATH, {
        preHandler: app.authenticate,
        schema: { params: z.strictObject({ runId: z.string().check(z.minLength(1)), fileId: z.union([z.uuid(), WorkflowRunReportFileIdV1Schema]) }) },
    }, async (request, reply) => {
        if (isRestrictedAuthTokenKind(request.authTokenKind)) return reply.code(401).send(null);
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        try {
            const bytes = await readWorkflowRunFile({
                actorAccountId: request.userId, ...request.params, authentication,
                ...(authentication.verifiedPresentAccountCredential === true ? { retainedHistory: true } : {}),
            });
            return reply.type('application/octet-stream').header('Cache-Control', 'private, no-store').send(Buffer.from(bytes));
        } catch (error) {
            if (error instanceof WorkflowRunAccessError) {
                return reply.code(workflowRunAccessStatus(error)).send({ error: error.code });
            }
            if (error instanceof PrivateStorageUnavailableError) {
                return reply.code(503).send({ error: error.code, reason: error.reason });
            }
            throw error;
        }
    });
    app.post('/v3/automations/runs/:runId/requester-custody-unavailable', {
        preHandler: app.authenticate,
        schema: { params: z.strictObject({ runId: z.string().check(z.minLength(1)) }),
            body: z.strictObject({ machineId: z.string().check(z.minLength(1)) }) },
    }, async (request, reply) => {
        const publisher = await resolveWorkflowAutomationWorkerPublisher({ dependencies,
            accountId: request.userId, request,
            path: `/v3/automations/runs/${encodeURIComponent(request.params.runId)}/requester-custody-unavailable`,
            machineId: request.body.machineId, runId: request.params.runId, purpose: 'custody_refusal' });
        if (!publisher) return reply.code(401).send(null);
        const lifecyclePoolSelections = app.machineDaemonPresence
            ? await prepareWorkflowRunLifecyclePoolSelections({ runId: request.params.runId,
                io: app.machineDaemonPresence })
            : undefined;
        await recordWorkflowRequesterCustodyUnavailable({ runId: request.params.runId,
            machineId: publisher.machineId, installationId: publisher.machineInstallationId, lifecyclePoolSelections });
        return { recorded: true };
    });
    app.post(PATH, { preHandler: app.authenticate, config: { allowAdmittedRemoteMcpAction: WORKFLOW_RUN_CANCEL_ACTION_ID_V1 }, schema: { body: WorkflowRunStorageHttpOperationSchema } }, async (request, reply) => {
        const body = request.body;
        const executorOperation = isWorkflowRunExecutorStorageOperationV1(body.operation);
        const publisherMachineId = 'publisherMachineId' in body ? body.publisherMachineId : undefined;
        const externalAction = request.externalActionExecutionAuthorized === true;
        const internalCancel = request.admittedInternalActionId === WORKFLOW_RUN_CANCEL_ACTION_ID_V1;
        if (internalCancel && body.operation !== 'cancel') {
            return reply.code(403).send({ error: 'run_access_denied' });
        }
        if (body.operation === 'admit' && body.subjectIndex && (!externalAction
            || request.externalActionEffectActionId !== WORKFLOW_RUN_START_ACTION_ID_V1)) {
            return reply.code(403).send({ error: 'run_access_denied' });
        }
        if (!executorOperation && !externalAction && !internalCancel && !request.restrictedMachineRunAdmission
            && isRestrictedAuthTokenKind(request.authTokenKind)) {
            return reply.code(401).send(null);
        }
        const signedRoot = request.externalActionExecutionAuthorizationBinding;
        const lookupGrant = request.apiTokenPrincipal?.grant ?? (signedRoot && !('authentication' in signedRoot) ? signedRoot.grant : undefined);
        const repositoryWorkflowLookupKey = (body.operation === 'admit' || body.operation === 'accepted-snapshot.resolve')
            && !request.restrictedMachineRunAdmission
            && (!signedRoot || (signedRoot.custodianAccountId === request.userId && !isRestrictedWorkflowStartBindingV1(signedRoot)))
            && (!lookupGrant || !isApiTokenGrantRestrictedV1(lookupGrant))
            ? body.repositoryWorkflowLookupKey : undefined;
        const pressedWorkflowStart = body.operation === 'admit' ? body.pressedWorkflowStart : undefined;
        const pressedWorkflowEnvelope = body.operation === 'admit' ? body.pressedWorkflowEnvelope : undefined;
        const pressedAdmission = body.operation === 'admit' && signedRoot !== undefined
            && isRestrictedWorkflowStartBindingV1(signedRoot);
        if (Boolean(pressedWorkflowStart) !== pressedAdmission
            || pressedWorkflowStart && (!externalAction || request.externalActionEffectActionId !== WORKFLOW_RUN_START_ACTION_ID_V1
                || pressedWorkflowStart.token !== request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
                || !sameStrictJsonValue(pressedWorkflowStart.binding, signedRoot)
                || publisherMachineId !== signedRoot?.machineId)
            || pressedWorkflowEnvelope && (!pressedAdmission || signedRoot?.accountEncryptionMode !== 'plain'
                || !pressedWorkflowEnvelope.workflowRunProviderSignIns
                || computeExternalActionRequestEnvelopeDigestV1(pressedWorkflowEnvelope) !== signedRoot.requestEnvelopeDigest)) {
            return reply.code(403).send({ error: 'run_access_denied' });
        }
        let signedPublisher: ExactAutomationWorkerPublisher | undefined;
        if (executorOperation && !pressedAdmission) {
            if (publisherMachineId === undefined) return reply.code(401).send(null);
            const publisher = request.restrictedMachineRunAdmission?.publisher ?? await resolveWorkflowAutomationWorkerPublisher({
                dependencies,
                accountId: request.userId,
                request,
                path: PATH,
                machineId: publisherMachineId,
                ...('runId' in body && body.runId ? { runId: body.runId } : {}),
                ...(body.operation === 'admit' ? { purpose: 'admission' as const }
                    : body.operation === 'accepted-snapshot.resolve' || body.operation === 'usage.month' || body.operation === 'usage.spending'
                        ? { purpose: 'first_start' as const } : {}),
            });
            if (!publisher) return reply.code(401).send(null);
            signedPublisher = publisher;
            if (body.operation === "admit" && body.machineId !== publisher.machineId) {
                return reply.code(422).send({ error: "target_unavailable" });
            }
        }
        try {
            // Future catalog keys have no public index on this Home.
            const starterOrigin = body.operation === 'admit' || body.operation === 'accepted-snapshot.resolve'
                ? WorkflowStarterOriginV1Schema.safeParse(body.starterOrigin).data
                : undefined;
            // Carry only server-verified credential facts; the strict body cannot supply Team authority.
            const authentication = request.authAuthority ? readTeamOperationAuthenticationFromRequest(request) : undefined;
            const readArtifactAuthentication = () => request.authAuthority ? readSessionAccessAuthenticationFromRequest(request) : undefined;
            if ('retainedHistory' in body && body.retainedHistory
                && (publisherMachineId !== undefined || readArtifactAuthentication()?.verifiedPresentAccountCredential !== true
                    || body.operation === 'get' && (body.prepareAdmission || body.projection))) {
                throw new WorkflowRunAccessError('run_access_denied');
            }
            const lifecyclePoolSelections = app.machineDaemonPresence && (
                body.operation === 'accepted-snapshot.resolve' || body.operation === 'pause' || body.operation === 'resume'
                || body.operation === 'cancel' || body.operation === 'origin-input.withdrawn'
                || body.operation === 'invocations.publish_draft' || body.operation === 'invocations.complete_review'
                || body.operation === 'transition' || body.operation === 'invocations.recover' || body.operation === 'invocations.record_admission')
                ? await prepareWorkflowRunLifecyclePoolSelections({ runId: body.runId,
                    io: app.machineDaemonPresence })
                : undefined;
            switch (body.operation) {
                case 'origin-input.home': {
                    if (!signedPublisher || signedPublisher.machineId !== body.publisherMachineId) return reply.code(401).send(null);
                    return await sendWorkflowHomeOriginInput({
                        accountId: request.userId, runId: body.runId, machineId: signedPublisher.machineId,
                        installationId: signedPublisher.machineInstallationId, input: body.input, cancel: body.cancel,
                        authentication: readSessionAccessAuthenticationFromRequest(request),
                        openPublisher: app.openHomeCloudPublisher, cancelTurn: app.cancelHomeCloudTurn,
                        reportPublicationFailure() { request.log.warn('Home Workflow input publication failed'); },
                    });
                }
                case 'discussion.canvas.create': {
                    if (body.runId !== body.source.result.runId) {
                        return reply.code(403).send({ error: 'discussion_workflow_producer_mismatch' });
                    }
                    const input = { actorAccountId: request.userId,
                        authentication: readSessionAccessAuthenticationFromRequest(request),
                        request: body.request, producer: body.producer,
                        workflowCanvasCreation: { source: body.source } };
                    const result = await inTx(tx => createDiscussionInTx(tx, input), {
                        prepare: () => prepareDiscussionCreationMutationAccounts(input),
                    });
                    return result.ok ? result.value : reply.code(statusForDiscussionFailure(result.error)).send({ error: result.error });
                }
                case "run-key.census": return await inReadSnapshot(tx => readWorkflowRunRecipientCensusInTx(tx, { ...body, actorAccountId: request.userId, authentication, artifactAuthentication: readArtifactAuthentication() }), { transactionClass: "workflow-run-key-census" });
                case "run-key.commit": return await inTx(tx => commitWorkflowRunRecipientKeyEnvelopesInTx(tx, { ...body, actorAccountId: request.userId, authentication: readArtifactAuthentication() }), { transactionClass: "workflow-run-key-commit" });
                case "admit": {
                    const root = signedRoot;
                    const comparisonStart = root?.actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1
                        && root.fullRequesterStart === true && request.externalActionEffectActionId === WORKFLOW_RUN_START_ACTION_ID_V1;
                    const runId = comparisonStart ? readWorkflowStartRunIdV1(root) : root?.workflowRequesterConfirmation?.runId;
                    if (comparisonStart && runId === undefined) throw new WorkflowRunServiceError('invalid_input');
                    const signedStart = root && runId !== undefined ? {
                        runId, accountId: root.accountId, machineId: root.machineId, installationId: root.installationId,
                        custodianAccountId: root.custodianAccountId, fullRequesterStart: root.fullRequesterStart === true,
                    } : undefined;
                    const continuation = root?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? root.managedContinuation : undefined;
                    const heldCreation = continuation && !continuation.controller ? continuation : undefined;
                    return await admitWorkflowRun({ accountId: request.userId, runId: body.runId, signedStart, pressedWorkflowStart, brokerRental: pressedWorkflowStart?.binding.workflowRequesterConfirmation?.brokerRental,
                        workflowRunProviderSignIns: pressedWorkflowEnvelope?.workflowRunProviderSignIns, requireOwnedAdmission: !root && !request.restrictedMachineRunAdmission, origin: body.origin, machineId: body.machineId, heldCreation, ...(body.managedCreation ? { managedCreation: body.managedCreation } : {}), subjectIndex: body.subjectIndex, observationComparison: body.observationComparison, sourceArtifactId: body.sourceArtifactId, repositoryWorkflowLookupKey, starterOrigin, visibleTeamId: body.visibleTeamId, executionAdmission: body.executionAdmission, authentication, artifactAuthentication: readArtifactAuthentication(), recipientKeyEnvelopes: body.recipientKeyEnvelopes, accountCurrentness: body.accountCurrentness, acceptedEnvelope: body.acceptedEnvelope, hasCleanup: body.hasCleanup, ...(body.displayEnvelope ? { displayEnvelope: body.displayEnvelope } : {}), ...(body.discussionRoundPattern ? { discussionRoundPattern: body.discussionRoundPattern } : {}), ...(body.resultDelivery ? { resultDelivery: body.resultDelivery } : {}), ...(body.discussionTargetSessionIds ? { discussionTargetSessionIds: body.discussionTargetSessionIds } : {}), ...(body.origin.discussion ? { discussionAuthentication: readSessionAccessAuthenticationFromRequest(request) } : {}) }, await readRequestHomeEnv(request));
                }
                case "invocations.record_admission":
                    return await recordWorkflowTriggerAdmission({ ...body, accountId: request.userId,
                        machineId: body.publisherMachineId, lifecyclePoolSelections });
                case "run-revisions.submit":
                    if (externalAction && request.externalActionEffectActionId !== WORKFLOW_RUN_UPDATE_ACTION_ID_V1) {
                        throw new WorkflowRunServiceError("run_access_denied");
                    }
                    return await submitWorkflowRunRevision({ runId: body.runId, requestId: body.requestId,
                        revisionRecord: body.revisionRecord, editorAccountId: request.userId, authentication: readArtifactAuthentication(),
                    }, app.forwardWorkflowRunRevisionToMachine);
                case "run-revisions.read":
                    return await readWorkflowRunRevision({ accountId: request.userId, runId: body.runId,
                        authentication: readSessionAccessAuthenticationFromRequest(request), ...body.selector });
                case "invocations.read_admission":
                    return await readPrivateWorkflowTriggerAdmission({ ...body, accountId: request.userId,
                        machineId: body.publisherMachineId });
                case "initialize": return await initializeWorkflowRunExecution({ accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId, parentAttempt: body.parentAttempt, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, checkpointEnvelope: body.checkpointEnvelope, rootInvocation: body.rootInvocation, restrictedRunGrant: body.restrictedRunGrant, ...(body.rootLifecycle ? { rootLifecycle: body.rootLifecycle } : {}) });
                case "accepted-snapshot.resolve": {
                    const heldRun = request.restrictedMachineRunAdmission?.pressedRun;
                    return await resolveAutomationWorkflowAcceptedSnapshot({ accountId: request.userId, runId: body.runId, automationId: body.automationId, machineId: body.publisherMachineId, originSessionId: body.originSessionId, resultDelivery: body.resultDelivery, sourceArtifactId: body.sourceArtifactId, repositoryWorkflowLookupKey, starterOrigin, visibleTeamId: body.visibleTeamId, authentication, artifactAuthentication: readArtifactAuthentication(), recipientKeyEnvelopes: body.recipientKeyEnvelopes, expectedAttempt: body.expectedAttempt, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, definitionEnvelope: body.definitionEnvelope, acceptedEnvelope: body.acceptedEnvelope, hasCleanup: body.hasCleanup, lifecyclePoolSelections, restrictedRunGrant: body.restrictedRunGrant,
                        ...(heldRun?.kind === 'kept_start' ? { keptStartInstallationId: heldRun.binding.installationId } : {}),
                        ...(body.displayEnvelope ? { displayEnvelope: body.displayEnvelope } : {}) });
                }
                case "get": {
                    const artifactAuthentication = readArtifactAuthentication();
                    const actor = { accountId: request.userId, runId: body.runId, authentication: artifactAuthentication };
                    if (body.projection) return await getWorkflowRunControl({ ...actor, projection: body.projection });
                    try { return await getWorkflowRun({ ...actor, retainedHistory: body.retainedHistory,
                        ...(body.includeUsage ? { includeUsage: true } : {}),
                        ...(request.restrictedMachineRunAdmission?.pressedRun ? { forPressedRunner: true } : {}) }); }
                    catch (error) {
                        if (!(error instanceof WorkflowRunServiceError) || error.code !== "run_not_found" || !body.prepareAdmission) throw error;
                        // The same census owner authorizes the source and Team audience.
                        // Admission still validates currentness and recipient bindings.
                        const keyCensus = await inReadSnapshot(tx => readWorkflowRunRecipientCensusInTx(tx, {
                            ...body.prepareAdmission, runId: body.runId, actorAccountId: request.userId, authentication, artifactAuthentication,
                        }), { transactionClass: "workflow-run-key-census" });
                        return { run: null, keyCensus };
                    }
                }
                case "wait": {
                    const controller = new AbortController();
                    const abort = () => controller.abort(new Error("workflow_wait_caller_aborted"));
                    request.raw.once("aborted", abort);
                    reply.raw.once("close", abort);
                    try {
                        return await waitWorkflowRun({
                            accountId: request.userId,
                            runId: body.runId,
                            authentication: readArtifactAuthentication(),
                            ...(body.conditions === undefined ? {} : { conditions: body.conditions }),
                            ...(body.timeoutSeconds === undefined ? {} : { timeoutSeconds: body.timeoutSeconds }),
                            ...(body.afterRevision === undefined ? {} : { afterRevision: body.afterRevision }),
                            signal: controller.signal,
                        });
                    } finally {
                        request.raw.off("aborted", abort);
                        reply.raw.off("close", abort);
                    }
                }
                case "pause": return await pauseWorkflowRun({ accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision, authentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "resume": return await resumeWorkflowRunBoundary({ accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision, authentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "cancel": {
                    const input = { accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision, authentication: readArtifactAuthentication(), lifecyclePoolSelections };
                    if (body.machineId) return await cancelWorkflowRunAsMachineOwner({ ...input, machineId: body.machineId });
                    const stopped = await cancelWorkflowRun({ ...input, stopAuthentication: authentication,
                        allowStopAgain: !externalAction && !internalCancel && input.authentication?.verifiedPresentAccountCredential === true });
                    if (request.headers.accept === WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1) return stopped;
                    return { run: stopped.run, intent: stopped.intent };
                }
                case "list": return await listStoredWorkflowRuns(request.userId, body, readArtifactAuthentication(), body.retainedHistory);
                case "summaries": return await readStoredWorkflowRunSummaries(request.userId, body.request, body.pageByteLimit, readArtifactAuthentication());
                case "readings": return await readWorkflowRunReadings({ ...body, accountId: request.userId, authentication: readArtifactAuthentication() });
                case "delivery.pull": return await pullWorkflowRunOriginDelivery({ accountId: request.userId, originSessionId: body.originSessionId, ...(body.cursor ? { cursor: body.cursor } : {}), ...(body.limit ? { limit: body.limit } : {}), pageByteLimit: body.pageByteLimit });
                case "delivery.ack": return await ackWorkflowRunOriginDelivery({ ...body, accountId: request.userId });
                case "delivery.handover": {
                    const sessionAuthentication = readSessionAccessAuthenticationFromRequest(request);
                    if (sessionAuthentication.sentByEmbedVisitor || (signedRoot?.sessionActionOrigin && !sessionAuthentication.contentDisclosureForOwnAccount)) {
                        return reply.code(403).send({ error: "run_access_denied" });
                    }
                    return await handoverWorkflowRunResult({ ...body, accountId: request.userId, authentication: sessionAuthentication });
                }
                case "read_state.set": return await setWorkflowRunReadState({ accountId: request.userId, runId: body.runId, revision: body.revision, failedAt: body.failedAt, authentication: readArtifactAuthentication() });
                case "origin-input.withdrawn": return await recordWorkflowRunOriginInputWithdrawn({ accountId: request.userId, originSessionId: body.originSessionId, runId: body.runId, invocationRecordId: body.invocationRecordId, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, lifecyclePoolSelections });
                case "recovery.list": return await listWorkflowRunsForRecovery({ accountId: request.userId, machineId: body.publisherMachineId, ...(body.runId ? { runId: body.runId } : {}), ...(body.cursor ? { cursor: body.cursor } : {}), ...(body.limit ? { limit: body.limit } : {}), pageByteLimit: body.pageByteLimit });
                case "invocations.list": return await listWorkflowRunInvocations({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), retainedHistory: body.retainedHistory, ...(body.knownProgressRevisions === undefined ? {} : { knownProgressRevisions: body.knownProgressRevisions }), ...(body.knownContentRevisions === undefined ? {} : { knownContentRevisions: body.knownContentRevisions }), ...(body.cursor ? { cursor: body.cursor } : {}), ...(body.limit ? { limit: body.limit } : {}), ...(body.invocationId !== undefined ? { invocationId: body.invocationId } : {}), ...(body.invocationIds !== undefined ? { invocationIds: body.invocationIds } : {}), ...(body.parentRecordId !== undefined ? { parentRecordId: body.parentRecordId } : {}), ...(body.parentRecordIds !== undefined ? { parentRecordIds: body.parentRecordIds } : {}), ...(body.memberOrdinal !== undefined ? { memberOrdinal: body.memberOrdinal } : {}), ...(body.lifecycles ? { lifecycles: body.lifecycles } : {}), ...(body.progressEnvelopes ? { progressEnvelopes: body.progressEnvelopes } : {}), pageByteLimit: body.pageByteLimit });
                case "invocations.admit": {
                    const admission = {
                        accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                        parentAttempt: body.parentAttempt, expectedRevision: body.expectedRevision,
                        accountCurrentness: body.accountCurrentness, cancelCleanup: body.cancelCleanup,
                        checkpointEnvelope: body.checkpointEnvelope,
                        invocations: body.invocations.map((item) => ({
                            id: item.id, sequence: BigInt(item.sequence), parentRecordId: item.parentRecordId,
                            memberOrdinal: BigInt(item.memberOrdinal),
                            ...(item.lifecycle ? { lifecycle: item.lifecycle } : {}), contentEnvelope: item.contentEnvelope,
                            ...(item.replaces ? { replaces: { id: item.replaces.id, attempt: BigInt(item.replaces.attempt),
                                contentRevision: BigInt(item.replaces.contentRevision) } } : {}),
                        })),
                    };
                    return await admitWorkflowInvocations(admission);
                }
                case "invocations.get": return await getWorkflowRunInvocation({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), retainedHistory: body.retainedHistory, invocationId: body.invocationId });
                case "invocations.current": return await getCurrentWorkflowRunInvocation({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), parentRecordId: body.parentRecordId, memberOrdinal: BigInt(body.memberOrdinal) });
                case "usage.month": return await readWorkflowPaidWorkMonth({
                    accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                    parentAttempt: body.parentAttempt,
                });
                case "usage.spending": return await readWorkflowScheduleSpendingUsage({
                    installationId: signedPublisher!.machineInstallationId, accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                    parentAttempt: body.parentAttempt, dateRange: body.dateRange,
                });
                case "usage.settle": return await settleWorkflowPaidWork({
                    accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                    parentAttempt: body.parentAttempt, observation: body.observation,
                });
                case "observation.reserve": return await reserveWorkflowRunObservation({
                    accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                    parentAttempt: body.parentAttempt, accountCurrentness: body.accountCurrentness, key: body.key, comparisonScope: body.comparisonScope,
                });
                case "invocations.fact": {
                    const { machineDaemonPresence: io } = app;
                    const prepareLifecyclePools = io
                        ? () => prepareWorkflowRunLifecyclePoolSelections({ runId: body.runId, io })
                        : undefined;
                    const fact = { accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId,
                        accountCurrentness: body.accountCurrentness, cancelCleanup: body.cancelCleanup, invocationId: body.invocationId,
                        invocationAttempt: BigInt(body.invocationAttempt), expectedContentRevision: BigInt(body.expectedContentRevision), expectedLifecycle: body.expectedLifecycle,
                        lifecycle: body.lifecycle, contentEnvelope: body.contentEnvelope, suiteAnswerRecordingEnvelope: body.suiteAnswerRecordingEnvelope, waitEndsAt: body.waitEndsAt, waitDateOnly: body.waitDateOnly,
                        ...(body.onStop === undefined ? {} : { onStop: body.onStop }),
                        ...(body.firstAdmissionParentRevision === undefined ? {} : { firstAdmissionParentRevision: body.firstAdmissionParentRevision }),
                        ...(body.destinationWrites ? { destinationWrites: body.destinationWrites } : {}),
                        ...(body.discussionRound ? { discussionRound: body.discussionRound } : {}) };
                    if (body.expectedRevision !== undefined && body.resolution !== undefined && body.resolution !== "review_update_refusal") {
                        return await commitWorkflowInvocationFact({ ...fact, expectedRevision: body.expectedRevision, resolution: body.resolution }, prepareLifecyclePools);
                    }
                    if (body.parentAttempt === undefined || (body.resolution !== undefined && body.resolution !== "observed_terminal_execution" && body.resolution !== "review_update_refusal")) {
                        throw new WorkflowRunServiceError("invalid_input");
                    }
                    return await commitWorkflowInvocationFact({ ...fact, parentAttempt: body.parentAttempt,
                        ...(body.resolution ? { resolution: body.resolution } : {}),
                        ...(body.frontier ? { frontier: body.frontier } : {}),
                        ...(body.rootProgress ? { rootProgress: {
                            invocationId: body.rootProgress.invocationId,
                            invocationAttempt: BigInt(body.rootProgress.invocationAttempt),
                            expectedContentRevision: BigInt(body.rootProgress.expectedContentRevision),
                            expectedLifecycle: body.rootProgress.expectedLifecycle,
                            contentEnvelope: body.rootProgress.contentEnvelope,
                            ...(body.rootProgress.destinationWrites ? { destinationWrites: body.rootProgress.destinationWrites } : {}),
                        } } : {}) }, prepareLifecyclePools);
                }
                case "invocations.publish_draft": return await publishWorkflowInvocationDraft({ ...body, accountId: request.userId, invocationAttempt: BigInt(body.invocationAttempt), expectedContentRevision: BigInt(body.expectedContentRevision), artifactAuthentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "invocations.complete_review": return await completeWorkflowInvocationReview({ ...body, accountId: request.userId, authentication, invocationAttempt: BigInt(body.invocationAttempt), expectedContentRevision: BigInt(body.expectedContentRevision), artifactAuthentication: readArtifactAuthentication(), lifecyclePoolSelections });
                case "transition": return await transitionWorkflowRun({ accountId: request.userId, runId: body.runId, machineId: body.publisherMachineId, parentAttempt: body.parentAttempt, expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, state: body.state, lifecyclePoolSelections, ...(body.errorCode !== undefined ? { errorCode: body.errorCode } : {}), checkpointEnvelope: body.checkpointEnvelope, revisionRecord: body.revisionRecord, ...(body.discussionRound ? { discussionRound: body.discussionRound } : {}), ...(body.scopedOriginReport && signedPublisher ? { scopedOriginReport: { content: body.scopedOriginReport, installationId: signedPublisher.machineInstallationId } } : {}), ...(body.resultEnvelope !== undefined ? { resultEnvelope: body.resultEnvelope } : {}), ...(body.custodyState ? { custodyState: body.custodyState } : {}), ...(body.settleCustodyWhenClear ? { settleCustodyWhenClear: true } : {}), ...(body.releaseObservationReservation ? { releaseObservationReservation: true } : {}), ...(body.invocationTransitions ? { invocationTransitions: body.invocationTransitions.map((item) => ({ ...item, expectedContentRevision: BigInt(item.expectedContentRevision) })) } : {}) });
                case "invocations.recover": return await recoverWorkflowInvocations({ accountId: request.userId, runId: body.runId, authentication: readArtifactAuthentication(), expectedRevision: body.expectedRevision, accountCurrentness: body.accountCurrentness, checkpointEnvelope: body.checkpointEnvelope, lifecyclePoolSelections, recoveries: body.recoveries.map((item) => ({ invocationId: item.invocationId, newInvocationId: item.newInvocationId, contentEnvelope: item.contentEnvelope })) });
                case "delete": return await deleteWorkflowRun({ accountId: request.userId, runId: body.runId, expectedRevision: body.expectedRevision });
            }
        } catch (error) {
            if (body.operation === 'admit' && body.managedCreation && signedPublisher
                && (error instanceof WorkflowRunServiceError || error instanceof WorkflowRunAccessError || error instanceof WorkflowStoredContentError)) {
                await endRefusedManagedWorkflowRunStart({
                    accountId: request.userId, runId: body.runId,
                    homeId: body.managedCreation.homeId, managedId: body.managedCreation.managedId,
                    publisherMachineId: signedPublisher.machineId,
                }).catch(cleanupError => {
                    request.log.warn({ error: cleanupError instanceof Error ? cleanupError.name : undefined },
                        'Could not end the computer for a refused Workflow start');
                });
            }
            if (error instanceof WorkflowRunAccessError) {
                return reply.code(workflowRunAccessStatus(error)).send({ error: error.code });
            }
            if (error instanceof WorkflowStoredContentError) return reply.code(422).send({ error: error.code });
            const prisma = getActivePrismaRuntime();
            if (error instanceof prisma.PrismaClientKnownRequestError
                || error instanceof prisma.PrismaClientUnknownRequestError
                || error instanceof prisma.PrismaClientInitializationError
                || error instanceof prisma.PrismaClientRustPanicError
                || isTransactionStorageError(error)) {
                // Keep operational failures distinct from unreadable private content.
                // Unexpected application errors still reach the global error owner.
                log({ module: "workflow-storage", level: "error", operation: body.operation,
                    errorCode: "code" in error ? error.code : error.name }, "Workflow storage is unavailable");
                return reply.code(503).send({ error: readDatabaseErrorCode(error) ?? "storage_unavailable" });
            }
            if (!(error instanceof WorkflowRunServiceError)) throw error;
            const status = error.code === "workflow_suite_answers_too_large" ? 413 : error.code === "run_not_found" ? 404 : error.code === "run_access_denied" ? 403 : (error.code === "currentness_conflict" || error.code === "approval_stale" || error.code === "workflow_requester_confirmation_required" || error.code === "feature_disabled") ? 409 : 422;
            return reply.code(status).send({ error: error.code,
                ...(error.code === 'recipient_key_unavailable' ? { nextStep: WORKFLOW_RUN_RECIPIENT_KEY_NEXT_STEP_V1 } : {}),
                ...(error.preExecutionFailure === undefined ? {} : { preExecutionFailure: error.preExecutionFailure }),
                ...(error.details === undefined ? {} : { details: error.details }) });
        }
    });
}
