import {
    HOME_AUTOMATION_HISTORY_GAP_RESET_PATH_V1,
    PluginEventAutomationHistoryGapResetActionInputV1Schema,
    PluginEventAutomationHistoryGapResetActionResultV1Schema,
} from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import { admitAutomationTriggerMutationInTx } from '@/app/automations/automationDeploymentEnvironment';
import { publishAutomationSourceStatusChangeTx } from '@/app/automations/automationChangePublisher';
import { dismissSep3415HistoryGapTx } from '@/app/plugins/webhooks/sep3415SubscriptionMetadata';
import { projectAutomationRunState } from '@/app/automations/automationTypes';
import { AccountRouteAuthenticationForbiddenResponseSchema } from "@/app/api/utils/enableAuthentication";
import { automationTriggerHasPrivateDefinitionV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import {
    START_HOME_VIEW_CHECK_RESPONSE_HTTP_PATH_V1, StartHomeViewCheckResponseInputV1Schema, StartHomeViewCheckResponseResultV1Schema,
} from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { startHomeViewCheckResponse } from '@/app/automations/automationEventAdmissionService';
import { registerSharedChartCheckConsentRoutes } from './registerSharedChartCheckConsentRoutes';
import { HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { removeUnusedManagedRepositoryWebhook, type DeletedManagedWebhookConsumer } from "@/app/plugins/webhooks/removeUnusedManagedRepositoryWebhook";
import { admitManagedRepositoryWebhookSaves, settleManagedWebhookSaves } from "@/app/plugins/webhooks/settleManagedRepositoryWebhookSaves";
import { readRequestMachineDriveCaller } from '@/app/machines/machineDriveReach';
import { AUTOMATION_SHARED_CHART_CHECKS_PATH_V1, AutomationSharedChartChecksRequestV1Schema,
    AutomationSharedChartChecksResponseV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_V3_MISSED_ISSUE_EVIDENCE_PATH, AutomationV3MissedIssueEvidenceResponseSchema, AutomationV3RunMoveRequestSchema, AutomationV3RunUndoSkipRequestSchema,
    AutomationRunNowBodyV1Schema, AutomationTriggerEventDeclarationsRequestSchema, AutomationTriggerEventDeclarationsResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { hasActiveDeploymentControllerAssignment } from '@/app/deployments/deploymentControllerService';
import { readAutomationTriggerEventDeclarations } from '@/app/automations/automationEventPayloadSchemaProjection';
import { z } from "zod/mini";
import { AUTOMATION_PREFERRED_SLOT_PATH_V1, AUTOMATION_SCHEDULE_PREVIEW_QUERY_V2, AutomationPreferredSlotRequestV1Schema,
    AutomationSchedulePreviewRequestSchema, AutomationSchedulePreviewResultSchema } from '@happier-dev/protocol/automations/automationSchedule';
import { previewAutomationSchedule, previewPreferredAutomationSlot } from '@/app/automations/automationSchedulePreview';
import type { FastifyReply, FastifyRequest } from "fastify";
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import {
    AUTOMATION_V3_SCHEDULE_SPENDING_USAGE_PATH, AutomationV3ScheduleSpendingUsageNotFoundSchema,
    AutomationV3ScheduleSpendingUsageParamsSchema, AutomationV3ScheduleSpendingUsageQuerySchema,
} from '@happier-dev/protocol/automations/automationApiV3';
import {
    readWorkSpendingLimitMeasuredTotalV1, resolveMonthlyWorkSpendingLimitPeriodV1,
    WorkflowScheduleSpendingAmountV1Schema, workSpendingLimitMeasureV1,
} from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { AutomationDefinitionDetailsRequestSchema, AutomationDefinitionDetailsResponseSchema, AutomationTriggerWithdrawalResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY, AUTOMATION_V3_CLAIM_SCHEDULE_ZONE_HEADER, AUTOMATION_V3_CLAIM_EVENT_SUBJECT_HEADER, AUTOMATION_V3_KEPT_WORK_SETTINGS_HEADER, AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY, AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER, AUTOMATION_V3_RUN_LIST_MAX_ITEMS, AutomationAssignmentUpdateRequestSchema, AutomationV3SettingsSchema, AutomationV3SettingsUpdateRequestSchema, AutomationV3WorkerClaimRequestSchema, AutomationV3WorkerAssignmentsResponseSchema, AutomationV3WorkerExactAssignmentsResponseSchema, AutomationV3WorkerExecutionDispatchSettlementRequestSchema, AutomationV3WorkerFailRequestSchema, AutomationV3WorkerHeartbeatRequestSchema, AutomationV3WorkerHeartbeatResponseSchema, AutomationV3WorkerStartRequestSchema, AutomationV3WorkerStartResponseSchema, AutomationV3WorkerSucceedRequestSchema, AutomationV3ClearRunHistoryResponseSchema, AutomationDeleteResponseSchema, AutomationDefinitionCreateRequestSchema, AutomationDefinitionReconcileRequestSchema, AutomationDefinitionPatchRequestSchema, AutomationDefinitionListRequestSchema, AutomationDefinitionListResponseSchema, AutomationTriggerCreateRequestSchema, AutomationTriggerDeleteRequestSchema, AutomationTriggerPatchRequestSchema, AutomationV3RunMutationResponseSchema, AutomationV3RunReplyHandoffRedeliverRequestSchema, AutomationV3RunListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationExecutionRunLifecycleReportRequestSchema, AutomationExecutionRunLifecycleSourcesResponseSchema } from '@happier-dev/protocol/automations/automationRunLifecycle';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationManualIdempotencyKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema, AutomationTriggerSuccessorRequestSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { type AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { type Fastify } from "../../types";
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { runHostedDataViewCheckNow } from '@/app/automations/runHostedDataViewCheckNow';
import { createRequestAbortSignal } from "../../utils/createRequestAbortSignal";
import { createScopedHttpEntityTagOnSend } from "@/app/api/utils/httpEntityTagOnSend";
import { failUninitializedWorkflowRunForPrivateRefusal, getWorkflowRun, readAutomationLastRunAtById, readStandaloneWorkflowSpendingUsageInTx } from '@/app/workflows/workflowRunService';
import { prepareWorkflowRunLifecyclePoolSelections } from '@/app/automations/automationRunLifecycleAdmission';
import { loadAutomationScheduleOccurrences } from '@/app/automations/automationScheduleOccurrenceProjection';
import { loadAutomationScheduleHolds } from '@/app/automations/automationRunQueueService';
import { db } from "@/storage/db";
import {
    AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED,
    AUTOMATION_SHARED_CHART_CHECK_NOTICE_HTTP_PATH,
    AutomationV3WorkerSharedChartCheckNoticeRequestSchema,
    automationSharedChartCheckNoticeHttpPath,
} from '@happier-dev/protocol/automations/automationApiV3';
import { isAutomationComposerPurposeV1, WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { readAdmittedChartCheckArtifactId } from '@/app/automations/automationRunPresetPlacement';
import { tellSharedChartCheckRecipients } from '@/app/automations/sharedChartCheckNotices';
import { workflowRunHeldByMachineWhere } from '@/app/workflows/workflowRunHeldByMachine';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { automationRunV3ListItemSelect } from '@/app/automations/automationPersistenceSelect';
import { isAutomationCauseRow } from '@/app/automations/automationRunCauseCodec';
import { log } from '@/utils/logging/log';
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { type AutomationArmingGrantV1, AutomationSavedHealthWatchersRequestV1Schema, AutomationSavedHealthWatchersResponseV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { listEnvironmentSavedHealthWatchersInTx } from '@/app/deployments/deploymentReadAuthorization';
import { sealHeldRunSignIns } from '@/app/automations/heldRunSignIns';
import { readAutomationKeptConversationRecipientInTx } from '@/app/automations/automationKeptStart';
import { loadAutomationArmingReadbacks, readAutomationTriggerRecipientContextInTx, readHostedDataViewDeliveryReviewInTx } from '@/app/automations/automationArmingGrant';
import { AccountScopedWritePolicyChangedError } from "@/app/encryption/accountScopedWritePolicy";
import { admitExecutionRunLifecycleAutomationRunsTx, readExecutionRunLifecycleCandidateAutomationIds } from "@/app/automations/automationRunLifecycleAdmission";
import { resolveAutomationPresetPoolSelections } from '@/app/automations/automationPresetPoolSelection';
import { decodeAutomationRunLifecycleConfiguration } from "@/app/automations/automationRunLifecycleConfigurationCodec";
import {
    automationAccountCurrentnessSelect,
    deriveAutomationAccountCurrentnessWitness,
} from "@/app/automations/automationAccountCurrentness";
import {
    clearAutomationRunHistory,
    createAutomation,
    createAutomationTrigger,
    deleteAutomation,
    deleteAutomationTrigger,
    getAutomation,
    getAutomationRun,
    hasPendingAutomationBackfill,
    listAutomationRuns,
    listAutomationDefinitionsPage,
    listScheduledComposerItems,
    hasDeletedAutomationForWorker,
    hasVisibleWorkflowSpendingTriggerInTx,
    reconcileAutomationDefinition,
    resolveAutomationTriggerSuccessor,
    runAutomationNow,
    setAutomationEnabled,
    updateAutomation,
    updateAutomationTrigger,
    AutomationDefinitionCreateConflictError,
    AutomationDisabledError,
    AutomationRunTargetUnavailableError,
    AutomationTemplateMutationConflictError,
    ScheduledMessageClaimedError,
    AutomationTriggerCreateConflictError,
    AutomationTriggerMutationConflictError,
} from "@/app/automations/automationCrudService";
import {
    claimAutomationRun,
    moveQueuedAutomationRun,
    undoSkippedAutomationRun,
    selectPressedWorkflowClaimTarget,
    heartbeatAutomationRun,
    listDirectRunClaimDeadlines,
    toAutomationV3WorkerClaimResponse,
} from "@/app/automations/automationClaimService";
import { hasAdmittedAdditionalAutomationAssignmentInTx, listDaemonAssignments } from "@/app/automations/automationAssignmentService";
import {
    getAutomationHostedEscrowSetting,
    getAutomationSettings,
    setAutomationHostedEscrowSetting,
    updateAutomationSettings,
} from "@/app/automations/automationSettingsService";
import {
    storedFailureDetail,
    toAutomationRunV3DetailApiDto,
    toAutomationRunV3ListApiDto,
    toAutomationDefinitionDetailApiDto,
    toAutomationDefinitionListItemApiDto,
} from "@/app/automations/automationApiProjection";
import { loadAutomationEventStatusProjections } from "@/app/automations/automationEventStatusProjection";
import { listAutomationTriggerDispositionsInSnapshot, readAutomationMissedIssueEvidence } from "@/app/automations/automationTriggerDispositionStore";
import { loadAutomationSessionLifecycleStatusProjections } from "@/app/automations/automationSessionLifecycleStatusProjection";
import { AutomationStoredContentReadError } from "@/app/automations/automationStoredContentRead";
import { readSharedChartCheckSummaries, readSharedWorkflowTriggerSummaries, readWorkflowTriggerSummaries } from '@/app/automations/automationSharedWorkflowSummaries';
import { AutomationEventWatcherCurrentnessError, AutomationValidationError } from "@/app/automations/automationValidation";
import { AutomationEventCurrentnessError } from "@/app/automations/automationEventCurrentness";
import { AutomationSessionLifecycleRegistrationValidationError } from "@/app/automations/automationSessionLifecycleRegistration";
import {
    cancelAutomationRun,
    failAutomationRun,
    settleAutomationExecutionDispatch,
    startAutomationRun,
    succeedAutomationRun,
} from "@/app/automations/automationRunService";
import {
    authorizeAutomationReplyHandoffRedelivery,
    retryBlockedAutomationReplyHandoff,
} from "@/app/automations/automationReplyHandoffService";
import type { AutomationListItem, AutomationPatchInput, AutomationRunItem } from "@/app/automations/automationTypes";
import { PRESENT_USER_REQUIRED_ERROR, isVerifiedPresentPersonRequest, requireNonMachinePresentUserSignIn, requirePresentUser } from "../../utils/requirePresentUser";
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { sessionAccessAuthenticationFromTeamOperation } from '@/app/session/access/sessionAccessAuthentication';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import {
    DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
    AUTOMATION_WORKER_CLAIM_HTTP_PATH,
    resolveExactAutomationWorkerPublisher,
    type AutomationWorkerPublisherDependencies,
} from "./automationWorkerPublisher";
import { resolveWorkflowAutomationWorkerPublisher, resolveAutomationRunWorkerPublisher } from './automationWorkerPublisher';
import { registerHostedDataViewInvalidationRoute } from '@/app/dataViews/hostedDataViewInvalidationRoute';
import { registerHostedDataViewRemovalRoute } from '@/app/dataViews/hostedDataViewRemovalRoute';

import {
    PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1,
    PrivateProvisionBrokerPublicKeyV1Schema,
    PrivateProvisionBrokerArmAcceptedV1Schema,
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema,
    PrivateProvisionBrokerArmWithdrawalV1Schema,
    PrivateProvisionBrokerArmV1Schema,
    type PrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import type { WorkflowOperationErrorCodeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
async function getCurrentAutomationAccountCurrentness(accountId: string) {
    const account = await db.account.findUnique({
        where: { id: accountId },
        select: automationAccountCurrentnessSelect,
    });
    return account ? deriveAutomationAccountCurrentnessWitness(account) : null;
}

async function toCurrentAutomationRunListDto(
    _accountId: string,
    run: AutomationRunItem,
) {
    if (run.triggerId === null || run.triggerRetired !== undefined) {
        return toAutomationRunV3ListApiDto({ ...run, triggerRetired: run.triggerRetired ?? false });
    }
    const trigger = await db.automationTrigger.findFirst({
        where: {
            id: run.triggerId,
            automationId: run.automationId,
            deletedAt: null,
        },
        select: { id: true },
    });
    return toAutomationRunV3ListApiDto({
        ...run,
        triggerRetired: trigger === null,
    });
}

function sendStoredContentFailure(reply: { code(code: number): { send(body: unknown): unknown } }) {
    return reply.code(409).send({ error: "automation_stored_content_unavailable" });
}

function isAutomationDefinitionValidationError(error: unknown): error is AutomationValidationError | AutomationEventCurrentnessError | z.core.$ZodError {
    return error instanceof AutomationValidationError || error instanceof AutomationEventCurrentnessError || error instanceof z.core.$ZodError;
}

function collectManagedWebhookRemovals(app: Fastify, accountId: string) {
    const consumers = new Map<string, DeletedManagedWebhookConsumer>();
    return {
        onDeletedWebhookConsumer(consumer: DeletedManagedWebhookConsumer) {
            if (!consumer.webhookEndpointId) return;
            const previous = consumers.get(consumer.webhookEndpointId);
            if (!previous || consumer.eventLocalId === GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1) {
                consumers.set(consumer.webhookEndpointId, consumer);
            }
        },
        async finish(automationAccountId = accountId) {
            let unavailable: string | undefined;
            for (const consumer of consumers.values()) {
                const result = await removeUnusedManagedRepositoryWebhook({
                    accountId: automationAccountId, consumer, forward: app.forwardManagedPluginWebhookToMachine,
                });
                if (result.kind === 'unavailable') unavailable ??= result.code;
            }
            return unavailable;
        },
    };
}

/** Load the opaque Artifact references for exactly this Account's admitted definition page. */
async function loadHostedDataViewArtifactIds(accountId: string, rows: readonly AutomationListItem[]) {
    const ids = [...new Set(rows.flatMap(row => row.cloudDataViewId === null ? [] : [row.cloudDataViewId]))];
    if (ids.length === 0) return undefined;
    const views = await db.dataView.findMany({
        where: { accountId, id: { in: ids } },
        select: { id: true, viewArtifactId: true },
    });
    return new Map(views.map(view => [view.id, view.viewArtifactId]));
}

async function toAutomationDefinitionDetailWithCurrentEventStatus(
    automation: AutomationListItem,
    accountCurrentness: AutomationAccountCurrentnessWitnessV1,
    includeHostedWorkflowSite = false,
) {
    const [eventProjections, lifecycleProjections, lastRunAt, scheduleOccurrences, scheduleHolds, hostedViewArtifactIds, armings] = await Promise.all([
        loadAutomationEventStatusProjections({ automations: [automation], includePayloadSchemas: true }),
        loadAutomationSessionLifecycleStatusProjections({ automations: [automation] }),
        loadAutomationLastRunAtProjections(automation.accountId, [automation.id]),
        loadAutomationScheduleOccurrences(automation.accountId, [automation.id]),
        loadAutomationScheduleHolds(automation.accountId, [automation]),
        loadHostedDataViewArtifactIds(automation.accountId, [automation]),
        loadAutomationArmingReadbacks(automation.accountId, [automation]),
    ]);
    const arming = armings?.get(automation.id);
    return { ...toAutomationDefinitionDetailApiDto(
        automation,
        accountCurrentness,
        lastRunAt.get(automation.id) ?? null,
        eventProjections,
        lifecycleProjections.get(automation.id),
        hostedViewArtifactIds,
        includeHostedWorkflowSite,
    ), scheduleOccurrences: scheduleOccurrences.get(automation.id) ?? [], scheduleHolds: scheduleHolds.get(automation.id),
        ...(arming ? { arming } : {}) };
}

/** The legacy definition field consumes the same Run summary as Library; it is not persisted. */
async function loadAutomationLastRunAtProjections(accountId: string, automationIds: readonly string[]) {
    return await readAutomationLastRunAtById(accountId, automationIds);
}

function automationDefinitionValidationMessage(error: AutomationValidationError | AutomationEventCurrentnessError | z.core.$ZodError): string {
    if (error instanceof AutomationEventCurrentnessError) return error.code;
    if (error instanceof AutomationSessionLifecycleRegistrationValidationError
        || error instanceof AutomationEventWatcherCurrentnessError) return error.code;
    if (error instanceof AutomationValidationError) return error.message;
    const issue = error.issues[0];
    const path = issue?.path.join(".") || "payload";
    return `${path}: ${issue?.message ?? "Invalid automation payload"}`;
}

const AutomationRunNowHeadersSchema = z.looseObject({
    "idempotency-key": z.optional(AutomationManualIdempotencyKeyV1Schema),
});

const hostedWorkflowSiteQuery = { [AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY]: z.optional(z.literal('1')) };

const AutomationDefinitionQueryRequestSchema = z.union([
    AutomationDefinitionListRequestSchema, AutomationDefinitionDetailsRequestSchema, AutomationSchedulePreviewRequestSchema,
    AutomationTriggerSuccessorRequestSchema, AutomationTriggerEventDeclarationsRequestSchema, AutomationSavedHealthWatchersRequestV1Schema,
]);

const PROVISION_BROKER_UNAVAILABLE = 'automation_broker_unavailable' satisfies WorkflowOperationErrorCodeV1;
const PROVISION_BROKER_NOT_SET_UP = 'automation_broker_not_set_up' satisfies WorkflowOperationErrorCodeV1;

async function submitProvisionArmRequest<T extends z.ZodMiniType<object>>(reply: FastifyReply, body: unknown, schema: T,
    path: typeof PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1 | typeof PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1 = PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1) {
    if (!readPrivateDeploymentBrokerOrigin()) {
        return { ok: false, error: PROVISION_BROKER_NOT_SET_UP, errorCode: PROVISION_BROKER_NOT_SET_UP } as const;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    reply.raw.once('close', abort);
    try {
        const answer = await submitPrivateBrokerRequest(path, body, schema, controller.signal);
        if (!('error' in answer)) return answer;
        // The person can do the same about each of them. Whoever runs this Home finds the Broker's own code here.
        log({ module: 'provision-broker', level: 'warn', code: answer.errorCode }, 'The Broker did not take a Workflow request');
        return { ok: false, error: PROVISION_BROKER_UNAVAILABLE, errorCode: PROVISION_BROKER_UNAVAILABLE } as const;
    } finally {
        reply.raw.off('close', abort);
    }
}

async function registerPrivateProvisionArm(reply: FastifyReply, accountId: string, arm: PrivateProvisionBrokerArmV1) {
    if (arm.accountId !== accountId) {
        const error = 'broker_signer_unavailable';
        return reply.code(403).send({ ok: false, error, errorCode: error });
    }
    const registered = await submitProvisionArmRequest(reply, { arm }, PrivateProvisionBrokerArmAcceptedV1Schema);
    return 'error' in registered ? reply.code(409).send(registered) : registered;
}

/** The App registers a rental permission through the Broker permission route before saving. Legacy arms register here. */
async function refuseUnregisteredArm(reply: FastifyReply, accountId: string, grant: AutomationArmingGrantV1 | undefined): Promise<FastifyReply | null> {
    if (grant?.issuerMode !== 'private_provision_broker' || !grant.brokerArm) return null;
    const registered = await registerPrivateProvisionArm(reply, accountId, grant.brokerArm);
    return 'state' in registered ? null : registered;
}

function sendHostedTermsRefusal(reply: FastifyReply, error: HostedTermsOptInRequiredError) {
    return reply.header(HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER, error.contexts.join(','))
        .code(409).send({ error: 'terms_acceptance_required' });
}

function sendAutomationDefinitionSaveRefusal(reply: FastifyReply, error: unknown) {
    if (error instanceof AccountRecipientKeyUnavailableError) {
        return reply.code(409).send({ error: error.code, reason: error.reason });
    }
    if (!isAutomationDefinitionValidationError(error)) throw error;
    return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
}

export function registerAutomationV3Routes(
    app: Fastify,
    workerPublisherDependencies: AutomationWorkerPublisherDependencies = DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
    runApp: Fastify = app,
): void {
    app.get(AUTOMATION_SHARED_CHART_CHECKS_PATH_V1, {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { querystring: AutomationSharedChartChecksRequestV1Schema, response: { 200: AutomationSharedChartChecksResponseV1Schema } },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return readSharedChartCheckSummaries({ accountId: request.userId, artifactId: request.query.artifactId,
            authentication: sessionAccessAuthenticationFromTeamOperation(readTeamOperationAuthenticationFromRequest(request)) });
    });
    registerHostedDataViewInvalidationRoute(app);
    registerHostedDataViewRemovalRoute(app);
    // The Home only passes it on. A person's App keeps the first one it saw, because this answer could name another reader.
    app.get(PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1, { preHandler: [app.authenticate, requireNonMachinePresentUserSignIn] },
        async (_request, reply) => submitProvisionArmRequest(reply, {}, PrivateProvisionBrokerPublicKeyV1Schema, PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1));
    // Before a changed Workflow's earlier version is turned off, its Broker has to take the new one.
    app.post(PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { body: PrivateProvisionBrokerArmV1Schema },
    }, async (request, reply) => registerPrivateProvisionArm(reply, request.userId, request.body));
    app.post(PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { body: PrivateProvisionBrokerArmWithdrawalV1Schema },
    }, async (request, reply) => {
        if (request.body.accountId !== request.userId) {
            const error = 'broker_signer_unavailable';
            return reply.code(403).send({ ok: false, error, errorCode: error });
        }
        return submitProvisionArmRequest(reply, { withdrawal: request.body }, PrivateProvisionBrokerArmWithdrawalReceiptV1Schema);
    });
    const readDefinitions = async (accountId: string, query: z.infer<typeof AutomationDefinitionQueryRequestSchema>, reply: FastifyReply,
        authentication: ReturnType<typeof readTeamOperationAuthenticationFromRequest>,
        { includeHostedWorkflowSite = false, includeUpcomingOccurrences = false } = {}) => {
        try {
            if ('savedHealthWatchers' in query) {
                const page = await inReadSnapshot(tx => listEnvironmentSavedHealthWatchersInTx(tx, {
                    ...query.savedHealthWatchers, accountId, authentication, cursor: query.cursor,
                }));
                return page ? AutomationSavedHealthWatchersResponseV1Schema.parse(page)
                    : reply.code(403).send({ error: 'source_access_denied', errorCode: 'source_access_denied' });
            }
            if ('proposedSchedule' in query) {
                return previewAutomationSchedule(query.proposedSchedule, new Date(), undefined, includeUpcomingOccurrences);
            }
            if ('successorTriggerId' in query) {
                return { triggerId: await resolveAutomationTriggerSuccessor(accountId, query.successorTriggerId) };
            }
            if ('triggerEventDeclarations' in query) return await readAutomationTriggerEventDeclarations(accountId, query);
            if (!('details' in query) && query.workflowSummaries === true) {
                const workflowDefinitionIds = query.workflowDefinitionIds
                    ?? (query.workflowDefinitionId !== undefined ? [query.workflowDefinitionId] : []);
                const workflowSummaries = await readWorkflowTriggerSummaries({ accountId, workflowDefinitionIds,
                    authentication: sessionAccessAuthenticationFromTeamOperation(authentication) });
                return {
                    automations: [],
                    workflowSummaries,
                    nextCursor: null,
                };
            }
            if (query.purpose !== undefined) {
                const accountCurrentness = await getCurrentAutomationAccountCurrentness(accountId);
                if (!accountCurrentness) return sendStoredContentFailure(reply);
                const page = await listScheduledComposerItems({
                    accountId, purpose: query.purpose, scopeSessionId: query.scopeSessionId,
                    cursor: query.cursor, limit: query.limit,
                });
                return {
                    nextCursor: page.nextCursor,
                    automations: page.items.map(({ definition, lastRun }) => {
                        const state = lastRun === null ? null : projectAutomationRunState(lastRun.state);
                        return {
                            ...toAutomationDefinitionListItemApiDto(definition, lastRun?.createdAt ?? null,
                                undefined, undefined, accountCurrentness),
                            lastRun: lastRun && state ? {
                                id: lastRun.id, state, reasonCode: lastRun.errorCode,
                                errorDetailEnvelope: storedFailureDetail(lastRun.errorMessage, accountCurrentness.mode),
                                producedSessionId: lastRun.producedSessionId,
                            } : null,
                        };
                    }),
                };
            }
            const page = await listAutomationDefinitionsPage({
                accountId,
                authentication,
                ...(query.actionId !== undefined ? { actionId: query.actionId, phase: query.phase } : {}),
                ...(query.subject !== undefined ? { subject: query.subject } : {}),
                ...(query.contextSubjects !== undefined ? { contextSubjects: query.contextSubjects } : {}),
                limit: query.limit,
                ...(query.cursor ? { cursor: query.cursor } : {}),
                ...(query.automationIds !== undefined ? { automationIds: query.automationIds } : {}),
                ...(query.workflowDefinitionId !== undefined ? { workflowDefinitionId: query.workflowDefinitionId } : {}),
                ...(query.workflowDefinitionIds !== undefined ? { workflowDefinitionIds: query.workflowDefinitionIds } : {}),
                ...(query.scopeSessionId !== undefined ? { scopeSessionId: query.scopeSessionId } : {}),
                ...(query.scope !== undefined ? { scope: query.scope } : {}),
                ...(query.managedTarget !== undefined ? { managedTarget: query.managedTarget } : {}),
                ...(query.includeUnindexedManagedTargets !== undefined ? { includeUnindexedManagedTargets: query.includeUnindexedManagedTargets } : {}),
                ...(query.managedTargetUnindexed !== undefined ? { managedTargetUnindexed: query.managedTargetUnindexed } : {}),
                ...(query.healthCheckSources !== undefined ? { healthCheckSources: query.healthCheckSources } : {}),
                ...(query.deploymentPreviewEnrollment === undefined ? {} : { deploymentPreviewEnrollment: query.deploymentPreviewEnrollment }),
                ...(query.retainedPreviewEnrollments === undefined ? {} : { retainedPreviewEnrollments: query.retainedPreviewEnrollments }),
                ...(query.hostedDataViewArtifactId !== undefined ? { hostedDataViewArtifactId: query.hostedDataViewArtifactId } : {}),
                ...(query.homeViewCheckSource ? { homeViewCheckSource: query.homeViewCheckSource } : {}),
                ...('details' in query ? { details: true as const,
                    ...(query.renewalCandidates ? { renewalCandidates: true as const } : {}) } : {}),
                ...(query.legacySessionLifecycleSelections ? { legacySessionLifecycleSelections: true as const } : {}),
            });
            if (page.legacySessionLifecycleSelections !== undefined) return page;
            if (page.attached !== undefined) return page;
            const rows = page.automations;
            const includeSharedWorkflowSummaries = !('details' in query)
                && !query.cursor
                && (query.workflowDefinitionIds !== undefined || query.workflowDefinitionId !== undefined);
            const [eventProjections, lifecycleProjections, lastRunAt, scheduleOccurrences, scheduleHolds, accountCurrentness, sharedWorkflowSummaries, hostedViewArtifactIds, armings] = await Promise.all([
                loadAutomationEventStatusProjections({ automations: rows, ...('details' in query ? { includePayloadSchemas: true as const } : {}) }),
                loadAutomationSessionLifecycleStatusProjections({ automations: rows }),
                loadAutomationLastRunAtProjections(accountId, rows.map(row => row.id)),
                'details' in query ? loadAutomationScheduleOccurrences(accountId, rows.map(row => row.id)) : undefined,
                'details' in query ? loadAutomationScheduleHolds(accountId, rows) : undefined,
                getCurrentAutomationAccountCurrentness(accountId),
                includeSharedWorkflowSummaries
                    ? readSharedWorkflowTriggerSummaries({ accountId, workflowDefinitionIds: query.workflowDefinitionIds ?? [query.workflowDefinitionId!],
                        authentication: sessionAccessAuthenticationFromTeamOperation(authentication) })
                    : undefined,
                loadHostedDataViewArtifactIds(accountId, rows),
                'details' in query ? loadAutomationArmingReadbacks(accountId, rows) : undefined,
            ]);
            if (!accountCurrentness) return sendStoredContentFailure(reply);
            if ('details' in query) {
                return {
                    automations: rows.map(row => ({ ...toAutomationDefinitionDetailApiDto(row, accountCurrentness, lastRunAt.get(row.id) ?? null,
                        eventProjections, lifecycleProjections.get(row.id), hostedViewArtifactIds, includeHostedWorkflowSite), scheduleOccurrences: scheduleOccurrences?.get(row.id) ?? [],
                        scheduleHolds: scheduleHolds?.get(row.id), ...(armings?.has(row.id) ? { arming: armings.get(row.id) } : {}) })),
                    nextCursor: page.nextCursor,
                };
            }
            return {
                ...(sharedWorkflowSummaries !== undefined ? { sharedWorkflowSummaries } : {}),
                automations: rows.map((row) => toAutomationDefinitionListItemApiDto(
                    row,
                    lastRunAt.get(row.id) ?? null,
                    eventProjections,
                    lifecycleProjections.get(row.id),
                    accountCurrentness,
                    hostedViewArtifactIds,
                )),
                nextCursor: page.nextCursor,
            };
        } catch (error) {
            if (error instanceof AutomationStoredContentReadError) return sendStoredContentFailure(reply);
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    };
    const createAutomationEntityTagOnSend = (
        namespace: string,
        extraVaryHeaders: readonly string[] = [],
    ) => createScopedHttpEntityTagOnSend({
        varyHeaders: ['Authorization', ...extraVaryHeaders],
        resolveScopeKey: (request) => {
            const authRequest = request as {
                url?: string;
                userId?: string;
                authTokenKind?: string;
                authAuthority?: string;
                authMachineId?: string | null;
                apiTokenPrincipal?: { principalId?: string; credentialId?: string };
                sessionRuntimePrincipal?: { sessionId?: string; machineId?: string };
            };
            if (!authRequest.userId) return null;
            return JSON.stringify([
                namespace,
                authRequest.url ?? null,
                authRequest.userId,
                authRequest.authTokenKind ?? null,
                authRequest.authAuthority ?? null,
                authRequest.authMachineId ?? null,
                authRequest.apiTokenPrincipal?.principalId ?? null,
                authRequest.apiTokenPrincipal?.credentialId ?? null,
                authRequest.sessionRuntimePrincipal?.sessionId ?? null,
                authRequest.sessionRuntimePrincipal?.machineId ?? null,
            ]);
        },
    });
    const automationListEntityTagOnSend = createAutomationEntityTagOnSend('automations-list:v3');
    const automationSettingsEntityTagOnSend = createAutomationEntityTagOnSend('automations-settings:v3');
    const automationHostedEscrowEntityTagOnSend = createAutomationEntityTagOnSend('automations-hosted-escrow:v3');
    const automationWorkerAssignmentsEntityTagOnSend = createAutomationEntityTagOnSend(
        'automations-worker-assignments:v3',
        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1],
    );
    const automationWorkerRunLifecycleEntityTagOnSend = createAutomationEntityTagOnSend(
        'automations-worker-run-lifecycle:v3',
        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1],
    );
    const automationTriggerRecipientContextEntityTagOnSend = createAutomationEntityTagOnSend(
        'automations-trigger-recipient-context:v3',
    );
    const automationDetailEntityTagOnSend = createAutomationEntityTagOnSend('automations-detail:v3');
    const automationRunsListEntityTagOnSend = createAutomationEntityTagOnSend('automations-runs-list:v3');
    const automationRunsByAutomationEntityTagOnSend = createAutomationEntityTagOnSend(
        'automations-runs-by-automation:v3',
    );
    const automationRunDetailEntityTagOnSend = createAutomationEntityTagOnSend('automations-run-detail:v3');

    app.get("/v3/automations", {
        onSend: automationListEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
        schema: { querystring: AutomationDefinitionListRequestSchema },
    }, async (request, reply) => readDefinitions(request.userId, request.query, reply,
        readTeamOperationAuthenticationFromRequest(request)));
    // One structural Artifact page can exceed URL/header limits. The body read
    // retains the same list policy, projection and keyset owner as GET.
    app.post("/v3/automations/query", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { body: AutomationDefinitionQueryRequestSchema, querystring: z.object({
            ...hostedWorkflowSiteQuery, [AUTOMATION_SCHEDULE_PREVIEW_QUERY_V2]: z.optional(z.literal('1')),
        }) },
    }, async (request, reply) => readDefinitions(request.userId, request.body, reply, readTeamOperationAuthenticationFromRequest(request), {
        includeHostedWorkflowSite: request.query[AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY] === '1',
        includeUpcomingOccurrences: request.query[AUTOMATION_SCHEDULE_PREVIEW_QUERY_V2] === '1',
    }));

    app.post(AUTOMATION_PREFERRED_SLOT_PATH_V1, {
        preHandler: app.authenticate,
        schema: { body: AutomationPreferredSlotRequestV1Schema, response: { 200: AutomationSchedulePreviewResultSchema } },
    }, async request => previewPreferredAutomationSlot(request.body));

    app.get("/v3/automations/settings", {
        onSend: automationSettingsEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
    }, async (request, reply) => {
        const settings = await getAutomationSettings({ accountId: request.userId });
        if (!settings) return reply.code(404).send({ error: "automation_settings_not_found" });
        return settings;
    });

    app.put("/v3/automations/settings", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { body: AutomationV3SettingsUpdateRequestSchema },
    }, async (request, reply) => {
        const settings = await updateAutomationSettings({
            accountId: request.userId,
            settings: request.body,
        });
        if (!settings) return reply.code(404).send({ error: "automation_settings_not_found" });
        return settings;
    });

    app.get("/v3/automations/settings/hosted-escrow", {
        onSend: automationHostedEscrowEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
    }, async request => getAutomationHostedEscrowSetting(request.userId));

    app.put("/v3/automations/settings/hosted-escrow", {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { body: z.strictObject({ enabled: z.literal(true) }) },
    }, async (request, reply) => {
        if (!await setAutomationHostedEscrowSetting(request.userId, request.body.enabled)) {
            return reply.code(404).send({ error: "automation_settings_not_found" });
        }
        return reply.send({ enabled: true });
    });

    app.delete("/v3/automations/settings/hosted-escrow", {
        preHandler: [app.authenticate, requirePresentUser],
    }, async (request, reply) => {
        await setAutomationHostedEscrowSetting(request.userId, false);
        return reply.code(204).send();
    });

    app.post("/v3/automations/:id/runs/clear-history", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { params: z.object({ id: z.string() }) },
    }, async (request, reply) => {
        const result = await clearAutomationRunHistory({
            accountId: request.userId,
            automationId: request.params.id,
        });
        if (result.status === "not_found") {
            return reply.code(404).send({ error: "automation_not_found" });
        }
        return { clearedRuns: result.clearedRuns } satisfies z.infer<typeof AutomationV3ClearRunHistoryResponseSchema>;
    });

    const preHandlerForAutomationArming = (request: FastifyRequest<{ Body?: {
        restrictedArmingGrant?: unknown;
        termsAcceptance?: unknown;
        observationOnly?: { brokerDelivery?: unknown };
    } | null }>, reply: FastifyReply) =>
        request.body?.restrictedArmingGrant !== undefined || request.body?.termsAcceptance !== undefined
            || request.body?.observationOnly?.brokerDelivery !== undefined
            ? requireNonMachinePresentUserSignIn(request, reply)
            : requirePresentUser(request, reply);

    app.post("/v3/automations", {
        preHandler: [app.authenticate, preHandlerForAutomationArming],
        schema: {
            querystring: z.object(hostedWorkflowSiteQuery),
            body: AutomationDefinitionCreateRequestSchema,
        },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const body = request.body;
            if (accountCurrentness.mode !== "plain" && body.triggers.some(({ trigger }) =>
                trigger.kind === "pluginEvent"
                && automationTriggerHasPrivateDefinitionV1(trigger)
                && !("triggerDefinitionEnvelope" in trigger)
            )) {
                return sendStoredContentFailure(reply);
            }
            const publicBaseUrl = await admitManagedRepositoryWebhookSaves(request, body.triggers);
            const refusedArm = await refuseUnregisteredArm(reply, request.userId, body.restrictedArmingGrant);
            if (refusedArm) return refusedArm;
            const automation = await createAutomation({
                accountId: request.userId,
                io: app.machineDaemonPresence,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                termsAcceptance: body.termsAcceptance,
                input: {
                    automationId: body.automationId,
                    name: body.name,
                    ...(body.description !== undefined ? { description: body.description } : {}),
                    enabled: body.enabled,
                    ...(body.restrictedArmingGrant ? { restrictedArmingGrant: body.restrictedArmingGrant } : {}),
                    priority: body.priority,
                    maxConcurrentRuns: body.maxConcurrentRuns,
                    ...(body.observationOnly !== undefined
                        ? { observationOnly: body.observationOnly }
                        : { executionRecipe: body.executionRecipe }),
                    ...(body.purpose !== undefined ? { workflowDefinitionId: body.purpose }
                        : body.workflowDefinitionId !== undefined ? { workflowDefinitionId: body.workflowDefinitionId } : {}),
                    ...(body.scopeSessionId !== undefined ? { scopeSessionId: body.scopeSessionId } : {}),
                    ...(body.cloudGrowth !== undefined ? { cloudGrowth: body.cloudGrowth } : {}),
                    ...(body.cloudDataView !== undefined ? { cloudDataView: body.cloudDataView } : {}),
                    triggers: body.triggers,
                    ...(body.assignments !== undefined ? { assignments: body.assignments } : {}),
                },
            });
            const settled = await settleManagedWebhookSaves({
                request, publicBaseUrl, accountId: request.userId, accountMode: accountCurrentness.mode, automation, mutations: body.triggers,
                forward: app.forwardManagedPluginWebhookToMachine,
            });
            const detail = await toAutomationDefinitionDetailWithCurrentEventStatus(settled.automation, accountCurrentness,
                request.query[AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY] === '1');
            return reply.send({ ...detail, ...settled.webhookSaves });
        } catch (error) {
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            if (error instanceof HostedTermsOptInRequiredError) {
                return sendHostedTermsRefusal(reply, error);
            }
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            if (error instanceof AutomationDefinitionCreateConflictError) {
                return reply.code(409).send({ error: "automation_create_conflict" });
            }
            return sendAutomationDefinitionSaveRefusal(reply, error);
        }
    });

    app.patch("/v3/automations/:id", {
        preHandler: [app.authenticate, preHandlerForAutomationArming],
        schema: {
            params: z.object({ id: z.string() }),
            body: AutomationDefinitionPatchRequestSchema,
        },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const body = request.body;
            const commonInput = {
                ...(body.name !== undefined ? { name: body.name } : {}),
                ...(body.description !== undefined ? { description: body.description } : {}),
                ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
                ...(body.restrictedArmingGrant ? { restrictedArmingGrant: body.restrictedArmingGrant } : {}),
                priority: body.priority,
                maxConcurrentRuns: body.maxConcurrentRuns,
                ...(body.workflowDefinitionId !== undefined ? { workflowDefinitionId: body.workflowDefinitionId } : {}),
                ...(body.scopeSessionId !== undefined ? { scopeSessionId: body.scopeSessionId } : {}),
                ...(body.assignments !== undefined ? { assignments: body.assignments } : {}),
            };
            const input: AutomationPatchInput = body.executionRecipe !== undefined
                ? { ...commonInput, executionRecipe: body.executionRecipe }
                : body.observationOnly !== undefined
                    ? { ...commonInput, observationOnly: body.observationOnly }
                    : { ...commonInput, ...(body.templateCiphertext !== undefined ? { templateCiphertext: body.templateCiphertext } : {}) };
            const refusedArm = await refuseUnregisteredArm(reply, request.userId, body.restrictedArmingGrant);
            if (refusedArm) return refusedArm;
            const automation = await updateAutomation({
                accountId: request.userId,
                io: app.machineDaemonPresence,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                automationId: request.params.id,
                input,
                expectedTemplateVersion: body.expectedTemplateVersion,
                ...(body.sessionLifecycleMigrations !== undefined ? { sessionLifecycleMigrations: body.sessionLifecycleMigrations } : {}),
                ...(body.retainedPreviewEnrollment === undefined ? {} : { retainedPreviewEnrollment: body.retainedPreviewEnrollment }),
                ...(body.templateCiphertext !== undefined ? { retainedLegacyTemplateRecovery: true } : {}),
            });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            return reply.send(await toAutomationDefinitionDetailWithCurrentEventStatus(
                automation,
                accountCurrentness,
            ));
        } catch (error) {
            if (error instanceof ScheduledMessageClaimedError) return reply.code(409).send({ error: error.code });
            if (error instanceof HostedTermsOptInRequiredError) {
                return sendHostedTermsRefusal(reply, error);
            }
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            if (error instanceof AutomationTemplateMutationConflictError) {
                return reply.code(409).send({ error: "automation_template_version_conflict" });
            }
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    app.put("/v3/automations/:id", {
        preHandler: [app.authenticate, preHandlerForAutomationArming],
        schema: {
            params: z.object({ id: z.string() }),
            querystring: z.object(hostedWorkflowSiteQuery),
            body: AutomationDefinitionReconcileRequestSchema,
        },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const body = request.body;
            if (accountCurrentness.mode !== "plain" && body.triggers.some((item) => {
                const trigger = item.kind === "new" ? item.trigger : item.trigger;
                return trigger?.kind === "pluginEvent"
                    && automationTriggerHasPrivateDefinitionV1(trigger)
                    && !("triggerDefinitionEnvelope" in trigger);
            })) {
                return sendStoredContentFailure(reply);
            }
            const publicBaseUrl = await admitManagedRepositoryWebhookSaves(request, body.triggers);
            const hookRemoval = collectManagedWebhookRemovals(app, request.userId);
            const refusedArm = await refuseUnregisteredArm(reply, request.userId, body.restrictedArmingGrant);
            if (refusedArm) return refusedArm;
            const automation = await reconcileAutomationDefinition({
                accountId: request.userId,
                io: app.machineDaemonPresence,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                automationId: request.params.id,
                input: body,
                onDeletedWebhookConsumer: hookRemoval.onDeletedWebhookConsumer,
            });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            const settled = await settleManagedWebhookSaves({
                request, publicBaseUrl, accountId: request.userId, accountMode: accountCurrentness.mode, automation, mutations: body.triggers,
                forward: app.forwardManagedPluginWebhookToMachine,
            });
            const managedGithubRepositoryHookRemovalError = await hookRemoval.finish();
            const detail = await toAutomationDefinitionDetailWithCurrentEventStatus(settled.automation, accountCurrentness,
                request.query[AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY] === '1');
            return reply.send({ ...detail,
                ...settled.webhookSaves,
                ...(managedGithubRepositoryHookRemovalError ? { managedGithubRepositoryHookRemovalError } : {}),
            });
        } catch (error) {
            if (error instanceof ScheduledMessageClaimedError) return reply.code(409).send({ error: error.code });
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            if (error instanceof HostedTermsOptInRequiredError) {
                return sendHostedTermsRefusal(reply, error);
            }
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            if (error instanceof AutomationTemplateMutationConflictError) {
                return reply.code(409).send({ error: "automation_template_version_conflict" });
            }
            if (error instanceof AutomationTriggerMutationConflictError) {
                return reply.code(409).send({ error: "automation_trigger_revision_conflict" });
            }
            return sendAutomationDefinitionSaveRefusal(reply, error);
        }
    });

    registerSharedChartCheckConsentRoutes(app);

    app.post(START_HOME_VIEW_CHECK_RESPONSE_HTTP_PATH_V1, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: { params: AutomationTriggerReferenceV1Schema, body: StartHomeViewCheckResponseInputV1Schema,
            response: { 200: StartHomeViewCheckResponseResultV1Schema, 403: AccountRouteAuthenticationForbiddenResponseSchema,
                404: z.strictObject({ error: z.literal('check_response_not_found') }) } },
    }, async (request, reply) => {
        if (request.authOtherComputer) return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        const result = await startHomeViewCheckResponse({ accountId: request.userId, trigger: request.params, input: request.body,
            authentication: sessionAccessAuthenticationFromTeamOperation(readTeamOperationAuthenticationFromRequest(request)) });
        return result === null ? reply.code(404).send({ error: 'check_response_not_found' }) : reply.code(200).send(result);
    });

    app.post(HOME_AUTOMATION_HISTORY_GAP_RESET_PATH_V1, {
        preHandler: app.authenticate,
        schema: {
            body: PluginEventAutomationHistoryGapResetActionInputV1Schema,
            response: { 200: PluginEventAutomationHistoryGapResetActionResultV1Schema, 403: AccountRouteAuthenticationForbiddenResponseSchema,
                404: z.strictObject({ error: z.literal('automation_not_found') }) },
        },
    }, async (request, reply) => {
        if (!isVerifiedPresentPersonRequest(request)) return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
        const { userId: accountId, body } = request;
        try {
            const result = await inTx(async tx => {
                const admitted = await admitAutomationTriggerMutationInTx(tx, {
                    automationId: body.automationId, accountId, triggerId: body.triggerId,
                    authentication: readTeamOperationAuthenticationFromRequest(request),
                });
                if (!admitted) return null;
                const changed = await dismissSep3415HistoryGapTx(tx, { ...body, accountId, now: new Date() });
                if (changed) await publishAutomationSourceStatusChangeTx(tx, accountId);
                return { kind: changed ? 'baselined' : 'stale' } as const;
            });
            return result === null ? reply.code(404).send({ error: "automation_not_found" }) : reply.code(200).send(result);
        } catch (error) {
            return sendAutomationDefinitionSaveRefusal(reply, error);
        }
    });

    app.post("/v3/automations/:id/triggers", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ id: z.string() }),
            body: AutomationTriggerCreateRequestSchema,
        },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const body = request.body;
            if (body.trigger.kind === "pluginEvent"
                && automationTriggerHasPrivateDefinitionV1(body.trigger)
                && !("triggerDefinitionEnvelope" in body.trigger)
                && accountCurrentness.mode !== "plain") {
                return sendStoredContentFailure(reply);
            }
            const publicBaseUrl = await admitManagedRepositoryWebhookSaves(request, [body]);
            const automation = await createAutomationTrigger({
                accountId: request.userId,
                io: app.machineDaemonPresence,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                automationId: request.params.id,
                triggerId: body.triggerId,
                trigger: body.trigger,
            });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            const settled = await settleManagedWebhookSaves({
                request, publicBaseUrl, accountId: request.userId, accountMode: accountCurrentness.mode, automation, mutations: [body],
                forward: app.forwardManagedPluginWebhookToMachine,
            });
            const detail = await toAutomationDefinitionDetailWithCurrentEventStatus(settled.automation, accountCurrentness);
            return reply.send({ ...detail, ...settled.webhookSaves });
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) {
                return sendHostedTermsRefusal(reply, error);
            }
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            if (error instanceof AutomationTriggerCreateConflictError) {
                return reply.code(409).send({ error: "automation_trigger_create_conflict" });
            }
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    app.patch("/v3/automations/:id/triggers", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ id: z.string() }),
            body: AutomationTriggerPatchRequestSchema,
        },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const body = request.body;
            if (body.trigger?.kind === "pluginEvent"
                && automationTriggerHasPrivateDefinitionV1(body.trigger)
                && !("triggerDefinitionEnvelope" in body.trigger)
                && accountCurrentness.mode !== "plain") {
                return sendStoredContentFailure(reply);
            }
            const publicBaseUrl = await admitManagedRepositoryWebhookSaves(request, [body]);
            const hookRemoval = collectManagedWebhookRemovals(app, request.userId);
            const automation = await updateAutomationTrigger({
                onDeletedWebhookConsumer: hookRemoval.onDeletedWebhookConsumer,
                accountId: request.userId,
                io: app.machineDaemonPresence,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                automationId: request.params.id,
                allowEnvironmentWithdrawal: true,
                triggerId: body.triggerId,
                expectedRevision: body.expectedRevision,
                ...(body.pausedUntil !== undefined ? { pausedUntil: body.pausedUntil } : {}),
                ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
                ...(body.trigger !== undefined ? { trigger: body.trigger } : {}),
                ...(body.triggerDefinitionEnvelope !== undefined
                    ? { triggerDefinitionEnvelope: body.triggerDefinitionEnvelope }
                    : {}),
            });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            if ("withdrawn" in automation) {
                const removalError = await hookRemoval.finish(automation.automationAccountId);
                if (removalError) request.log.warn({ code: removalError }, "Managed repository hook removal failed");
                return reply.send({ withdrawn: true } satisfies z.infer<typeof AutomationTriggerWithdrawalResponseSchema>);
            }
            const settled = await settleManagedWebhookSaves({
                request, publicBaseUrl, accountId: request.userId, accountMode: accountCurrentness.mode, automation, mutations: [body],
                forward: app.forwardManagedPluginWebhookToMachine,
            });
            const removalError = await hookRemoval.finish();
            if (removalError) request.log.warn({ code: removalError }, "Managed repository hook removal failed");
            const detail = await toAutomationDefinitionDetailWithCurrentEventStatus(settled.automation, accountCurrentness);
            return reply.send({ ...detail, ...settled.webhookSaves });
        } catch (error) {
            if (error instanceof ScheduledMessageClaimedError) return reply.code(409).send({ error: error.code });
            if (error instanceof HostedTermsOptInRequiredError) {
                return sendHostedTermsRefusal(reply, error);
            }
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            if (error instanceof AutomationTriggerMutationConflictError) {
                return reply.code(409).send({ error: "automation_trigger_revision_conflict" });
            }
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    app.delete("/v3/automations/:id/triggers", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ id: z.string() }),
            body: AutomationTriggerDeleteRequestSchema,
        },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const body = request.body;
            const hookRemoval = collectManagedWebhookRemovals(app, request.userId);
            const automation = await deleteAutomationTrigger({
                accountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                automationId: request.params.id,
                allowEnvironmentWithdrawal: true,
                triggerId: body.triggerId,
                expectedRevision: body.expectedRevision,
                onDeletedWebhookConsumer: hookRemoval.onDeletedWebhookConsumer,
            });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            if ("withdrawn" in automation) {
                const removalError = await hookRemoval.finish(automation.automationAccountId);
                if (removalError) request.log.warn({ code: removalError }, "Managed repository hook removal failed");
                return reply.send({ withdrawn: true } satisfies z.infer<typeof AutomationTriggerWithdrawalResponseSchema>);
            }
            const managedGithubRepositoryHookRemovalError = await hookRemoval.finish();
            const detail = await toAutomationDefinitionDetailWithCurrentEventStatus(automation, accountCurrentness);
            return reply.send({ ...detail, ...(managedGithubRepositoryHookRemovalError ? { managedGithubRepositoryHookRemovalError } : {}) });
        } catch (error) {
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            if (error instanceof AutomationTriggerMutationConflictError) {
                return reply.code(409).send({ error: "automation_trigger_revision_conflict" });
            }
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    app.delete("/v3/automations/:id", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { params: z.object({ id: z.string() }) },
    }, async (request, reply) => {
        try {
            const hookRemoval = collectManagedWebhookRemovals(app, request.userId);
            const deleted = await deleteAutomation({ accountId: request.userId, automationId: request.params.id,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                onDeletedWebhookConsumer: hookRemoval.onDeletedWebhookConsumer, });
            if (!deleted) return reply.code(404).send({ error: "automation_not_found" });
            const managedGithubRepositoryHookRemovalError = await hookRemoval.finish();
            return reply.send({ ok: true, removedRevision: deleted.removedRevision,
                ...(managedGithubRepositoryHookRemovalError ? { managedGithubRepositoryHookRemovalError } : {}) } satisfies z.infer<typeof AutomationDeleteResponseSchema>);
        } catch (error) {
            if (error instanceof ScheduledMessageClaimedError) return reply.code(409).send({ error: error.code });
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    app.post("/v3/automations/:id/pause", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { params: z.object({ id: z.string() }) },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const automation = await setAutomationEnabled({ accountId: request.userId, automationId: request.params.id,
                io: app.machineDaemonPresence,
                authentication: readTeamOperationAuthenticationFromRequest(request), enabled: false });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            return reply.send(await toAutomationDefinitionDetailWithCurrentEventStatus(automation, accountCurrentness));
        } catch (error) {
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    app.post("/v3/automations/:id/resume", {
        preHandler: [app.authenticate, preHandlerForAutomationArming],
        schema: { params: z.object({ id: z.string() }) },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const automation = await setAutomationEnabled({ accountId: request.userId, automationId: request.params.id,
                io: app.machineDaemonPresence,
                authentication: readTeamOperationAuthenticationFromRequest(request), enabled: true });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            return reply.send(await toAutomationDefinitionDetailWithCurrentEventStatus(automation, accountCurrentness));
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) {
                return sendHostedTermsRefusal(reply, error);
            }
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    app.post("/v3/automations/:id/assignments", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ id: z.string() }),
            body: AutomationAssignmentUpdateRequestSchema,
        },
    }, async (request, reply) => {
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) return sendStoredContentFailure(reply);
        try {
            const body = request.body;
            const automation = await updateAutomation({
                accountId: request.userId,
                io: app.machineDaemonPresence,
                automationId: request.params.id,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                input: { assignments: body.assignments },
            });
            if (!automation) return reply.code(404).send({ error: "automation_not_found" });
            return reply.send(await toAutomationDefinitionDetailWithCurrentEventStatus(
                automation,
                accountCurrentness,
            ));
        } catch (error) {
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    runApp.post("/v3/automations/:id/run-now", {
        preHandler: [app.authenticate, async (request, reply) => {
            if (request.externalActionExecutionAuthorized === true
                && request.externalActionRootActionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID
                && request.externalActionEffectActionId === WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID) return;
            return requirePresentUser(request, reply);
        }],
        schema: {
            params: z.object({ id: z.string() }),
            headers: AutomationRunNowHeadersSchema,
            body: z.nullish(AutomationRunNowBodyV1Schema),
        },
    }, async (request, reply) => {
        try {
            const body = request.body;
            if (body?.scheduledOccurrence && request.externalActionExecutionAuthorized === true) {
                return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
            }
            if (body?.hostedCheckPress && body.checkTriggerId !== undefined) {
                if (!isVerifiedPresentPersonRequest(request)) return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
                const result = await runHostedDataViewCheckNow({
                    accountId: request.userId, authentication: readTeamOperationAuthenticationFromRequest(request),
                    automationId: request.params.id, checkTriggerId: body.checkTriggerId,
                    job: body.hostedCheckPress, signal: createRequestAbortSignal(reply),
                });
                if (!result.ok) return reply.code(result.status).send({ error: result.errorCode });
                return reply.send({ run: toAutomationRunV3ListApiDto(result.run) } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
            }
            const rental = body?.brokerRental;
            if (rental) {
                if (!isVerifiedPresentPersonRequest(request)) return reply.code(409).send({ error: 'automation_rearm_required' });
                // The pressed Workflow admission already consumed the signed rental. Read its exact receipt.
                const run = await db.automationRun.findFirst({
                    where: { id: rental.operationId, managedCreationId: rental.managedId, automationId: request.params.id,
                        accountId: request.userId, originKind: 'automation', causeKind: 'manual', causeInvokedByOwner: true,
                        assignments: { some: { restrictedRunGrant: jsonPathEquals(['binding', 'restrictedWorkflowStart'], true) } } },
                    select: automationRunV3ListItemSelect,
                });
                if (!run || !isAutomationCauseRow(run)) return reply.code(409).send({ error: 'currentness_conflict' });
                return reply.send({ run: toAutomationRunV3ListApiDto(run),
                    workflowRun: { recipeKind: 'workflow-v2', workflowRunId: run.id } } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
            }
            const headers = request.headers;
            const checkTriggerId = request.body?.checkTriggerId;
            const root = request.externalActionExecutionAuthorizationBinding;
            const key = root && 'credentialId' in root
                ? computeCanonicalDomainSeparatedDigest('happier-api-token-automation-manual-v1', [
                    root.credentialId, root.idempotencyKey === undefined ? 'request' : 'key',
                    root.idempotencyKey ?? root.requestId,
                ]) : headers['idempotency-key'];
            const run = await runAutomationNow({
                accountId: request.userId,
                authentication: readTeamOperationAuthenticationFromRequest(request),
                automationId: request.params.id,
                ...(checkTriggerId !== undefined ? { checkTriggerId } : {}),
                scheduledOccurrence: body?.scheduledOccurrence,
                ...(isVerifiedPresentPersonRequest(request) ? { invokedByOwner: true } : {}),
                scheduledSocialPostId: request.body?.scheduledSocialPostId,
                scheduledSocialDraftRevision: request.body?.scheduledSocialDraftRevision,
                workflowDefinition: body?.workflowDefinition,
                privateProvisionPress: request.body?.privateProvisionPress,
                socialBrokerPress: request.body?.socialBrokerPress,
                ...(app.machineDaemonPresence ? { io: app.machineDaemonPresence } : {}),
                ...(key
                    ? { idempotencyKey: key }
                    : {}),
            });
            if (!run) return reply.code(404).send({ error: "automation_not_found" });
            return reply.send({
                run: toAutomationRunV3ListApiDto(run),
                ...(run.workflowCustodyState === "pending" || run.workflowCustodyState === "settled"
                    ? {
                        workflowRun: {
                            recipeKind: "workflow-v2" as const,
                            workflowRunId: run.id,
                        },
                    }
                    : {}),
            } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) {
                return sendHostedTermsRefusal(reply, error);
            }
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            if (error instanceof AutomationDisabledError) {
                return reply.code(409).send({ error: "automation_disabled" });
            }
            if (error instanceof AutomationRunTargetUnavailableError) {
                return reply.code(409).send({ error: error.code });
            }
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    async function listWorkerRunLifecycleSources(accountId: string, machineId: string) {
        const rows = await db.automationTrigger.findMany({ where: { kind: "runLifecycle", enabled: true,
            deletedAt: null, remainingOccurrences: 1, sourceRunMachineId: machineId,
            automation: { accountId, enabled: true, deletedAt: null } },
            select: { runLifecycleConfigurationJson: true } });
        return rows.map(decodeAutomationRunLifecycleConfiguration).flatMap(definition =>
            definition.source.kind === "execution_run" ? [definition.source] : []);
    }

    runApp.get("/v3/automations/worker/assignments", {
        onSend: automationWorkerAssignmentsEntityTagOnSend,
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({
                machineId: z.string().check(z.trim(), z.minLength(1)),
                automationId: z.optional(z.string().check(z.trim(), z.minLength(1))),
                includeLegacyBackfillPending: z.optional(z.enum(["true", "false"])),
                includeRunLifecycleSources: z.optional(z.literal("true")),
                includeAssignmentResidency: z.optional(z.literal("true")),
                includeAdditionalAssignmentResidency: z.optional(z.literal("true")),
            }),
        },
    }, async (request, reply) => {
        const publisher = await resolveExactAutomationWorkerPublisher({
            dependencies: workerPublisherDependencies,
            accountId: request.userId,
            request,
            path: "/v3/automations/worker/assignments",
            machineId: request.query.machineId,
        });
        if (!publisher) return reply.code(401).send(null);
        const { machineId, automationId } = request.query;
        const readAssignments = () => listDaemonAssignments({
            accountId: request.userId,
            machineId,
            automationId,
            includeAssignmentResidency: request.query.includeAssignmentResidency === "true",
        }).then(assignments => assignments.map(assignment => ({
            machineId: assignment.machineId,
            automationId: assignment.automation.id,
            nextClaimAt: assignment.nextClaimAt?.getTime() ?? null,
            executionRecipeVersion: assignment.executionRecipeVersion,
            hasBackupFreshnessTrigger: assignment.hasBackupFreshnessTrigger,
            ...(assignment.keepsMachineInUse === undefined ? {} : { keepsMachineInUse: assignment.keepsMachineInUse }),
        })));
        if (automationId !== undefined) {
            const [assignments, deleted] = await Promise.all([
                readAssignments(),
                hasDeletedAutomationForWorker(request.userId, automationId),
            ]);
            return {
                assignments,
                ...(deleted ? { deleted: true as const } : {}),
            } satisfies z.infer<typeof AutomationV3WorkerExactAssignmentsResponseSchema>;
        }
        const runLifecycleSourcesRead = request.query.includeRunLifecycleSources === "true"
            ? listWorkerRunLifecycleSources(request.userId, machineId)
            : undefined;
        const residency = request.query.includeAdditionalAssignmentResidency === "true"
            ? inReadSnapshot(async tx => await hasActiveDeploymentControllerAssignment(tx, machineId)
                || await hasAdmittedAdditionalAutomationAssignmentInTx(tx, {
                    machineId, machineInstallationId: publisher.machineInstallationId, installedAccountId: request.userId,
                }))
            : undefined;
        const [assignments, runLifecycleSources, directRunClaimDeadlines, settings, legacyBackfillPending, hasAdditionalAssignmentResidency] = await Promise.all([
            readAssignments(),
            runLifecycleSourcesRead,
            listDirectRunClaimDeadlines({
                accountId: request.userId,
                machineId: request.query.machineId,
                installationId: publisher.machineInstallationId,
            }),
            getAutomationSettings({ accountId: request.userId }),
            // Clients that omit the option still depend on the legacy flag.
            request.query.includeLegacyBackfillPending === "false"
                ? undefined
                : hasPendingAutomationBackfill(request.userId),
            residency,
        ]);
        if (!settings) return reply.code(404).send(null);
        return {
            assignments,
            directRunClaimDeadlines,
            ...(hasAdditionalAssignmentResidency === undefined ? {} : { hasAdditionalAssignmentResidency }),
            ...(runLifecycleSources === undefined ? {} : { runLifecycleSources }),
            settings: {
                maxActiveRunsPerMachine: settings.maxActiveRunsPerMachine,
            },
            ...(legacyBackfillPending === undefined ? {} : { legacyBackfillPending }),
        } satisfies z.infer<typeof AutomationV3WorkerAssignmentsResponseSchema>;
    });

    app.get("/v3/automations/worker/run-lifecycle", {
        onSend: automationWorkerRunLifecycleEntityTagOnSend,
        preHandler: app.authenticate,
        schema: { querystring: z.object({ machineId: z.string().check(z.trim(), z.minLength(1)) }) },
    }, async (request, reply) => {
        if (!await resolveExactAutomationWorkerPublisher({ dependencies: workerPublisherDependencies,
            accountId: request.userId, request, path: "/v3/automations/worker/run-lifecycle",
            machineId: request.query.machineId })) return reply.code(401).send(null);
        const sources = await listWorkerRunLifecycleSources(request.userId, request.query.machineId);
        return { sources } satisfies z.infer<typeof AutomationExecutionRunLifecycleSourcesResponseSchema>;
    });

    runApp.post("/v3/automations/worker/run-lifecycle", {
        preHandler: app.authenticate,
        schema: { body: AutomationExecutionRunLifecycleReportRequestSchema },
    }, async (request, reply) => {
        const body = request.body;
        if (!await resolveExactAutomationWorkerPublisher({ dependencies: workerPublisherDependencies,
            accountId: request.userId, request, path: "/v3/automations/worker/run-lifecycle",
            machineId: body.machineId })) return reply.code(401).send(null);
        try {
            const candidateIds = await readExecutionRunLifecycleCandidateAutomationIds({ accountId: request.userId,
                machineId: body.machineId, runId: body.occurrence.source.runId });
            const presetPoolSelections = await resolveAutomationPresetPoolSelections({ accountId: request.userId,
                requests: candidateIds.map(automationId => ({ automationId,
                    requestKey: `${body.occurrence.source.runId}:${body.occurrence.sourceRevision}` })),
                io: app.machineDaemonPresence });
            const results = await inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, accountId: request.userId,
                machineId: body.machineId, occurrence: body.occurrence, presetPoolSelections }), {
                    // Trigger revision/budget CAS and occurrence uniqueness own admission.
                    isolationLevel: "ReadCommitted",
                    transactionClass: "automation-execution-run-lifecycle-admit",
                });
            if (results.some(({ result }) => result.kind === "ineligible" && result.reason === "featureDisabled")) {
                return reply.code(409).send({ error: "feature_disabled" });
            }
            return { ok: true, consumed: results.every(result => result.result.kind !== "ineligible") };
        } catch (error) {
            if (!isAutomationDefinitionValidationError(error)) throw error;
            return reply.code(400).send({ error: automationDefinitionValidationMessage(error) });
        }
    });

    runApp.post(AUTOMATION_WORKER_CLAIM_HTTP_PATH, {
        preHandler: app.authenticate,
        schema: { body: AutomationV3WorkerClaimRequestSchema },
    }, async (request, reply) => {
        const body = request.body;
        const publisherInput = {
            dependencies: workerPublisherDependencies,
            accountId: request.userId,
            request,
            path: AUTOMATION_WORKER_CLAIM_HTTP_PATH,
            machineId: body.machineId,
        };
        const publisher = request.restrictedMachineRunAdmission?.publisher ?? await (body.scope === 'workflow'
            ? resolveWorkflowAutomationWorkerPublisher({ ...publisherInput, purpose: 'claim', captureVerifiedMachine: true })
            : resolveExactAutomationWorkerPublisher({ ...publisherInput, captureVerifiedMachine: true }));
        if (!publisher || publisher.kind !== "publisherProof") return reply.code(401).send(null);
        const hostedRestrictedClaim = request.restrictedMachineRunAdmission?.hostedClaim;
        const pressedClaim = request.restrictedMachineRunAdmission?.pressedClaim;
        const claimRequest = {
            machineInstallationId: publisher.machineInstallationId,
            nonce: publisher.requestNonce,
            expiresAt: publisher.proofExpiresAt,
        };
        const fullCustodian = (request.authTokenKind === 'account' || request.authTokenKind === 'terminal') && body.scope === 'execution'
            && publisher.verifiedMachine?.accountId === request.userId;
        const pressedTarget = pressedClaim || fullCustodian ? await selectPressedWorkflowClaimTarget({
            custodianAccountId: request.userId,
            machineId: body.machineId, claimRequest, includeOwnExecution: fullCustodian, rental: pressedClaim?.rental,
        }) : undefined;
        if (pressedTarget?.claimRefusal && !fullCustodian) return reply.code(409).send({ error: pressedTarget.claimRefusal });
        const pressed = pressedClaim || (fullCustodian && pressedTarget?.runId)
            ? { custodianAccountId: request.userId, runId: pressedTarget?.runId } : undefined;
        const includeWorkflowSnapshot = !hostedRestrictedClaim
            && request.headers[AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER] === '1';
        const claimOptions = {
            machineId: body.machineId,
            leaseDurationMs: body.leaseDurationMs ?? 30_000,
            ...(body.restrictedRunGrant ? { restrictedRunGrant: body.restrictedRunGrant } : {}),
            ...(hostedRestrictedClaim ? { hostedRestrictedClaim } : {}),
            ...(publisher.verifiedMachine ? { verifiedMachine: publisher.verifiedMachine } : {}),
            ...(includeWorkflowSnapshot ? { includeInitialWorkflowSnapshot: true } : {}),
            includeKeptWorkSettings: request.headers[AUTOMATION_V3_KEPT_WORK_SETTINGS_HEADER] === '1',
            claimRequest,
        };
        let accountId = pressedTarget?.accountId ?? request.userId;
        const ownerClaim = fullCustodian && pressedTarget?.dueOrder && await claimAutomationRun({
            ...claimOptions, scope: 'execution', accountId: request.userId, beforePressedRun: pressedTarget.dueOrder,
        });
        const claimedForOwner = ownerClaim && (ownerClaim.run || ownerClaim.receiptReplay);
        if (claimedForOwner) accountId = request.userId;
        const result = claimedForOwner ? ownerClaim : await claimAutomationRun({
            ...claimOptions, accountId, scope: pressed ? 'workflow' : body.scope,
            ...(pressed ? { pressedRestrictedClaim: pressed } : {}),
            deferEmptyClaim: Boolean(pressedTarget?.claimRefusal),
        });
        const refusal = result.claimRefusal ?? (!result.run && !result.receiptReplay ? pressedTarget?.claimRefusal : undefined);
        if (refusal) return reply.code(409).send({ error: refusal });
        const claim = toAutomationV3WorkerClaimResponse(result, accountId, {
            includeAdmittedScheduleTimezone: request.headers[AUTOMATION_V3_CLAIM_SCHEDULE_ZONE_HEADER] === '1',
            includeEventSubject: request.headers[AUTOMATION_V3_CLAIM_EVENT_SUBJECT_HEADER] === '1',
        });
        if (claim.restrictedRunGrant) {
            const sealedRunSignIns = await sealHeldRunSignIns(claim.restrictedRunGrant);
            return { ...claim, ...(sealedRunSignIns ? { sealedRunSignIns } : {}) };
        }
        if (!includeWorkflowSnapshot
            || !claim.run?.workflowAcceptedSnapshotEnvelope || claim.run.attempt > 1) return claim;
        if (result.workflowSnapshot
            && result.workflowSnapshot.run.revision === claim.run.revision
            && result.workflowSnapshot.run.state === 'claimed') {
            return { ...claim, workflowSnapshot: result.workflowSnapshot };
        }
        try {
            const snapshot = await getWorkflowRun({ accountId, runId: claim.run.id });
            if (snapshot.run.revision === claim.run.revision && snapshot.run.state === 'claimed'
                && snapshot.acceptedEnvelope === claim.run.workflowAcceptedSnapshotEnvelope
                && snapshot.checkpointEnvelope === null && snapshot.resultEnvelope === null && snapshot.rootProgress === null) {
                return { ...claim, workflowSnapshot: { run: snapshot.run, keyCensus: snapshot.keyCensus,
                    checkpointEnvelope: snapshot.checkpointEnvelope, resultEnvelope: snapshot.resultEnvelope } };
            }
        } catch {
            // The claim is committed. A failed optional projection leaves the existing
            // worker read and its typed storage refusal available at the same Run.
            request.log.warn({ runId: claim.run.id }, 'Workflow claim snapshot unavailable');
        }
        return claim;
    });

    runApp.post(AUTOMATION_SHARED_CHART_CHECK_NOTICE_HTTP_PATH, {
        preHandler: app.authenticate,
        schema: {
            params: z.strictObject({ runId: z.string().check(z.minLength(1)) }),
            body: AutomationV3WorkerSharedChartCheckNoticeRequestSchema,
        },
    }, async (request, reply) => {
        const { runId } = request.params;
        const { attempt, machineId, kind, occurredAtMs, crossing } = request.body;
        const publisher = await resolveWorkflowAutomationWorkerPublisher({
            dependencies: workerPublisherDependencies,
            accountId: request.userId, request, runId, machineId,
            path: automationSharedChartCheckNoticeHttpPath(runId),
            purpose: 'shared_chart_notice',
        });
        if (!publisher) return reply.code(401).send(null);

        const run = await db.automationRun.findFirst({
            where: {
                ...workflowRunHeldByMachineWhere(publisher.machineId),
                id: runId, accountId: request.userId, attempt, causeKind: 'trigger',
                workflowCustodyState: 'pending', NOT: { state: 'claimed' },
            },
            select: { id: true, automationId: true, triggerId: true, causeScheduledFor: true,
                causeOccurredAt: true, admittedPresetPlacement: true, account: { select: { encryptionMode: true } } },
        });
        const expectedChartArtifactId = readAdmittedChartCheckArtifactId(run?.admittedPresetPlacement);
        const readableCrossing = run?.account?.encryptionMode === 'plain' ? crossing : undefined;
        const occurredAt = readableCrossing?.period.to ?? occurredAtMs ?? (run?.causeScheduledFor ?? run?.causeOccurredAt)?.getTime();
        if (!run?.automationId || !run.triggerId || !expectedChartArtifactId || occurredAt === undefined) {
            return reply.code(404).send({ error: "automation_run_not_found_or_not_claimed" });
        }
        try {
            await tellSharedChartCheckRecipients({
                automationId: run.automationId, triggerId: run.triggerId, occurrenceId: run.id,
                occurredAtMs: occurredAt, expectedChartArtifactId, kind,
                metricCurve: readableCrossing?.chart,
            });
            return { ok: true };
        } catch {
            request.log.warn({ runId, code: AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED }, 'Shared Chart Check notice failed');
            return reply.code(503).send({ error: AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED });
        }
    });

    runApp.post("/v3/automations/runs/:runId/heartbeat", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3WorkerHeartbeatRequestSchema,
        },
    }, async (request, reply) => {
        const body = request.body;
        if (!request.restrictedMachineRunAdmission && !await resolveAutomationRunWorkerPublisher({
            dependencies: workerPublisherDependencies,
            accountId: request.userId,
            request,
            path: `/v3/automations/runs/${encodeURIComponent(request.params.runId)}/heartbeat`,
            machineId: body.machineId,
            runId: request.params.runId,
        })) return reply.code(401).send(null);
        const result = await heartbeatAutomationRun({
            accountId: request.userId,
            runId: request.params.runId,
            machineId: body.machineId,
            attempt: body.attempt,
            leaseDurationMs: body.leaseDurationMs ?? 30_000,
        });
        if (!result.ok) {
            return reply.code(404).send({ error: "automation_run_not_found_or_not_claimed" });
        }
        return reply.send({
            ok: true,
            leaseExpiresAt: result.leaseExpiresAt?.getTime() ?? null,
        } satisfies z.infer<typeof AutomationV3WorkerHeartbeatResponseSchema>);
    });

    runApp.post("/v3/automations/runs/:runId/start", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3WorkerStartRequestSchema,
        },
    }, async (request, reply) => {
        const body = request.body;
        if (!await resolveAutomationRunWorkerPublisher({
            dependencies: workerPublisherDependencies,
            accountId: request.userId,
            request,
            path: `/v3/automations/runs/${encodeURIComponent(request.params.runId)}/start`,
            machineId: body.machineId,
            runId: request.params.runId,
        })) return reply.code(401).send(null);
        const started = await startAutomationRun({
            accountId: request.userId,
            runId: request.params.runId,
            machineId: body.machineId,
            attempt: body.attempt,
            accountCurrentness: body.accountCurrentness,
        });
        if (!started) return reply.code(404).send({ error: "automation_run_not_found_or_not_claimed" });
        return reply.send({
            run: await toCurrentAutomationRunListDto(request.userId, started.run),
            accountCurrentness: started.accountCurrentness,
        } satisfies z.infer<typeof AutomationV3WorkerStartResponseSchema>);
    });

    runApp.post("/v3/automations/runs/:runId/execution-dispatch/settle", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3WorkerExecutionDispatchSettlementRequestSchema,
        },
    }, async (request, reply) => {
        const body = request.body;
        if (!await resolveAutomationRunWorkerPublisher({
            dependencies: workerPublisherDependencies,
            accountId: request.userId,
            request,
            path: `/v3/automations/runs/${encodeURIComponent(request.params.runId)}/execution-dispatch/settle`,
            machineId: body.machineId,
            runId: request.params.runId,
        })) return reply.code(401).send(null);
        const run = await settleAutomationExecutionDispatch({
            accountId: request.userId,
            runId: request.params.runId,
            machineId: body.machineId,
            attempt: body.attempt,
            accountCurrentness: body.accountCurrentness,
            outcome: body.outcome,
        });
        if (!run) return reply.code(404).send({ error: "automation_run_not_found_or_not_dispatching" });
        return reply.send({
            run: await toCurrentAutomationRunListDto(request.userId, run),
        } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
    });

    runApp.post("/v3/automations/runs/:runId/succeed", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3WorkerSucceedRequestSchema,
        },
    }, async (request, reply) => {
        const body = request.body;
        if (!await resolveAutomationRunWorkerPublisher({
            dependencies: workerPublisherDependencies,
            accountId: request.userId,
            request,
            path: `/v3/automations/runs/${encodeURIComponent(request.params.runId)}/succeed`,
            machineId: body.machineId,
            runId: request.params.runId,
        })) return reply.code(401).send(null);
        try {
            const run = await succeedAutomationRun({
                accountId: request.userId,
                runId: request.params.runId,
                machineId: body.machineId,
                attempt: body.attempt,
                accountCurrentness: body.accountCurrentness,
                producedSessionId: body.producedSessionId ?? null,
                resultEnvelope: body.resultEnvelope ?? null,
            });
            if (!run) return reply.code(404).send({ error: "automation_run_not_found_or_not_claimed" });
            return reply.send({
                run: await toCurrentAutomationRunListDto(request.userId, run),
            } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
        } catch (error) {
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            throw error;
        }
    });

    runApp.post("/v3/automations/runs/:runId/fail", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3WorkerFailRequestSchema,
        },
    }, async (request, reply) => {
        const body = request.body;
        const admission = request.restrictedMachineRunAdmission;
        const restricted = admission?.publisher;
        if (restricted && body.errorCode && body.spendingLimitPausedUntil === undefined) {
            const settled = await failUninitializedWorkflowRunForPrivateRefusal({ restrictedMachine: true, errorCode: body.errorCode, terminalState: body.terminalState,
                ...(admission?.pressedRun?.kind === 'kept_start' ? { keptStart: true } : {}),
                accountId: request.userId, runId: request.params.runId, machineId: restricted.machineId,
                installationId: restricted.machineInstallationId, attempt: body.attempt, accountCurrentness: body.accountCurrentness });
            return settled ? reply.code(204).send() : reply.code(404).send({ error: "automation_run_not_found_or_not_claimed" });
        }
        const publisher = restricted ?? await resolveAutomationRunWorkerPublisher({
            dependencies: workerPublisherDependencies,
            accountId: request.userId,
            request,
            path: `/v3/automations/runs/${encodeURIComponent(request.params.runId)}/fail`,
            machineId: body.machineId,
            runId: request.params.runId,
        });
        if (!publisher) return reply.code(401).send(null);
        if ((body.errorCode === 'waiting_for_keys' || body.errorCode === 'content_unavailable'
                || body.errorCode === 'history_not_readable' || body.errorCode === 'workspace_conflict')
            && body.errorDetailEnvelope === null && body.producedSessionId == null && body.terminalState === undefined
            && body.spendingLimitPausedUntil === undefined
            && await failUninitializedWorkflowRunForPrivateRefusal({
                errorCode: body.errorCode, accountId: request.userId, runId: request.params.runId, machineId: body.machineId,
                installationId: publisher.machineInstallationId, attempt: body.attempt, accountCurrentness: body.accountCurrentness,
                ...(app.machineDaemonPresence ? { lifecyclePoolSelections: await prepareWorkflowRunLifecyclePoolSelections({
                    runId: request.params.runId, io: app.machineDaemonPresence,
                }) } : {}),
            })) return reply.code(204).send();
        try {
            const run = await failAutomationRun({
                accountId: request.userId,
                runId: request.params.runId,
                machineId: body.machineId,
                attempt: body.attempt,
                accountCurrentness: body.accountCurrentness,
                producedSessionId: body.producedSessionId ?? null,
                errorCode: body.errorCode ?? null,
                errorDetailEnvelope: body.errorDetailEnvelope ?? null,
                ...(body.terminalState !== undefined ? { terminalState: body.terminalState } : {}),
                ...(body.spendingLimitPausedUntil === undefined ? {} : { spendingLimitDisposition: {
                    pausedUntil: body.spendingLimitPausedUntil, installationId: publisher.machineInstallationId,
                } }),
            });
            if (!run) return reply.code(404).send({ error: "automation_run_not_found_or_not_claimed" });
            if (restricted) return reply.code(204).send();
            return reply.send({
                run: await toCurrentAutomationRunListDto(request.userId, run),
            } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
        } catch (error) {
            if (error instanceof AccountScopedWritePolicyChangedError) {
                return reply.code(409).send({ error: error.code, currentness: error.currentness });
            }
            throw error;
        }
    });

    runApp.post("/v3/automations/runs/:runId/cancel", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { params: z.object({ runId: z.string() }) },
    }, async (request, reply) => {
        const run = await cancelAutomationRun({
            accountId: request.userId,
            runId: request.params.runId,
            ...(app.machineDaemonPresence ? { io: app.machineDaemonPresence } : {}),
        });
        if (!run) return reply.code(404).send({ error: "automation_run_not_found" });
        return reply.send({
            run: await toCurrentAutomationRunListDto(request.userId, run),
        } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
    });

    runApp.post("/v3/automations/runs/:runId/move", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3RunMoveRequestSchema,
        },
    }, async (request, reply) => {
        const result = await moveQueuedAutomationRun({
            accountId: request.userId, runId: request.params.runId, ...request.body,
            driveCaller: readRequestMachineDriveCaller(request),
        });
        if ("error" in result) {
            switch (result.error) {
                case "automation_run_not_found":
                    return reply.code(404).send({ error: result.error });
                case "machine_reach_denied":
                    return reply.code(403).send({ error: result.error, details: result.details });
                case "target_unavailable":
                    return reply.code(422).send({ error: result.error, ...("details" in result && result.details ? {
                        details: result.details,
                        ...(result.details.reason === WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 ? {
                            message: "This computer does not have a checkout for this Project. Choose another computer or add the checkout and try again.",
                        } : {}),
                    } : {}) });
                default:
                    return reply.code(409).send({ error: result.error });
            }
        }
        return reply.send({
            run: await toCurrentAutomationRunListDto(request.userId, result.run),
        } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
    });

    runApp.post("/v3/automations/runs/:runId/undo-skip", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3RunUndoSkipRequestSchema,
        },
    }, async (request, reply) => {
        const result = await undoSkippedAutomationRun({
            accountId: request.userId, runId: request.params.runId, ...request.body,
        });
        if ("error" in result) {
            return reply.code(result.error === "automation_run_not_found" ? 404 : 409).send({ error: result.error });
        }
        return reply.send({
            run: await toCurrentAutomationRunListDto(request.userId, result.run),
        } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
    });

    runApp.post("/v3/automations/runs/:runId/retry-reply-handoff", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: { params: z.object({ runId: z.string() }) },
    }, async (request, reply) => {
        const run = await retryBlockedAutomationReplyHandoff({
            accountId: request.userId,
            runId: request.params.runId,
        });
        if (!run) return reply.code(404).send({ error: "automation_reply_handoff_not_retryable" });
        return reply.send({
            run: await toCurrentAutomationRunListDto(request.userId, run),
        } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
    });

    runApp.post("/v3/automations/runs/:runId/deliver-result-again", {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ runId: z.string() }),
            body: AutomationV3RunReplyHandoffRedeliverRequestSchema,
        },
    }, async (request, reply) => {
        const body = request.body;
        const run = await authorizeAutomationReplyHandoffRedelivery({
            accountId: request.userId,
            runId: request.params.runId,
            expectedRevision: body.expectedRevision,
        });
        if (!run) return reply.code(404).send({ error: "automation_reply_handoff_not_redeliverable" });
        return reply.send({
            run: await toCurrentAutomationRunListDto(request.userId, run),
        } satisfies z.infer<typeof AutomationV3RunMutationResponseSchema>);
    });

    app.get("/v3/automations/:id/trigger-recipient-context", {
        onSend: automationTriggerRecipientContextEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ id: z.string() }),
            querystring: z.union([
                z.strictObject({
                    triggerId: AutomationTriggerIdSchema,
                    triggerRevision: z.pipe(z.coerce.number(), AutomationTriggerRevisionSchema),
                }),
                z.strictObject({}),
            ]),
        },
    }, async (request, reply) => {
        const target = { accountId: request.userId, automationId: request.params.id };
        const query = request.query;
        const context = await inReadSnapshot(async tx => {
            if ('triggerId' in query) {
                return await readAutomationTriggerRecipientContextInTx(tx, {
                    ...target, triggerId: query.triggerId, triggerRevision: query.triggerRevision,
                });
            }
            return await readAutomationKeptConversationRecipientInTx(tx, target);
        });
        return context ?? reply.code(404).send({ error: "automation_trigger_recipient_unavailable" });
    });

    app.get(AUTOMATION_V3_SCHEDULE_SPENDING_USAGE_PATH, {
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: AutomationV3ScheduleSpendingUsageParamsSchema,
            querystring: AutomationV3ScheduleSpendingUsageQuerySchema,
            response: {
                200: WorkflowScheduleSpendingAmountV1Schema,
                404: AutomationV3ScheduleSpendingUsageNotFoundSchema,
            },
        },
    }, async (request, reply) => {
        const scope = { accountId: request.userId, automationId: request.params.id, triggerId: request.params.triggerId };
        const { basis, timeZoneOffsetMinutes } = request.query;
        const dateRange = resolveMonthlyWorkSpendingLimitPeriodV1(timeZoneOffsetMinutes, Date.now());
        const usage = await inReadSnapshot(async tx => {
            if (!await hasVisibleWorkflowSpendingTriggerInTx(tx, scope)) return null;
            return readStandaloneWorkflowSpendingUsageInTx(tx, { ...scope, dateRange });
        }, { transactionClass: "workflow-scheduled-spending-usage" });
        if (!usage) return reply.code(404).send({ error: "automation_schedule_not_found" });
        return reply.header("Cache-Control", "no-store").send(readWorkSpendingLimitMeasuredTotalV1(usage, workSpendingLimitMeasureV1(basis)));
    });

    app.get("/v3/automations/:id", {
        onSend: automationDetailEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
        schema: { params: z.object({ id: z.string() }), querystring: z.object({ ...hostedWorkflowSiteQuery, dataViewReview: z.optional(z.literal('1')) }) },
    }, async (request, reply) => {
        const row = await getAutomation({
            accountId: request.userId,
            automationId: request.params.id,
        });
        if (!row || isAutomationComposerPurposeV1(row.workflowDefinitionId)) {
            return reply.code(404).send({ error: "automation_not_found" });
        }
        const accountCurrentness = await getCurrentAutomationAccountCurrentness(request.userId);
        if (!accountCurrentness) {
            return sendStoredContentFailure(reply);
        }
        try {
            const detail = await toAutomationDefinitionDetailWithCurrentEventStatus(row, accountCurrentness,
                request.query[AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY] === '1');
            const { cloudDataViewId, cloudDataViewRevision } = row;
            const { observationOnly } = detail;
            if (!request.query.dataViewReview || !observationOnly || cloudDataViewId === null || cloudDataViewRevision === null) {
                return reply.send(detail);
            }
            const hostedDataViewDeliveryReview = await inReadSnapshot(tx => readHostedDataViewDeliveryReviewInTx(tx, {
                accountId: row.accountId, automationId: row.id, accountMode: accountCurrentness.mode, observation: observationOnly,
                target: { dataViewId: cloudDataViewId, revision: cloudDataViewRevision },
            }));
            return reply.send({ ...detail, hostedDataViewDeliveryReview });
        } catch (error) {
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            throw error;
        }
    });

    runApp.get("/v3/automations/runs", {
        onSend: automationRunsListEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            querystring: z.strictObject({
                attention: z.optional(z.literal("required")),
                limit: z.optional(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(AUTOMATION_V3_RUN_LIST_MAX_ITEMS))),
                cursor: z.optional(z.string()),
            }),
        },
    }, async (request) => {
        const result = await listAutomationRuns({
            accountId: request.userId, attention: request.query.attention,
            limit: request.query.limit ?? 20, cursor: request.query.cursor,
        });
        return {
            runs: result.runs.map(toAutomationRunV3ListApiDto),
            nextCursor: result.nextCursor,
        } satisfies z.infer<typeof AutomationV3RunListResponseSchema>;
    });

    runApp.get("/v3/automations/:id/runs", {
        onSend: automationRunsByAutomationEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ id: z.string() }),
            querystring: z.optional(z.object({
                limit: z.optional(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(AUTOMATION_V3_RUN_LIST_MAX_ITEMS))),
                cursor: z.optional(z.string()),
                attention: z.optional(z.literal("required")),
            })),
        },
    }, async (request, reply) => {
        const cursor = request.query?.cursor || undefined;
        const result = await listAutomationRuns({
            accountId: request.userId,
            automationId: request.params.id,
            limit: request.query?.limit ?? 20,
            cursor,
            attention: request.query?.attention,
        });
        if (!result) return reply.code(404).send({ error: "automation_not_found" });
        // The disposition window belongs to the first page, independently of Run pagination.
        const dispositions = cursor === undefined ? await listAutomationTriggerDispositionsInSnapshot(db, {
            accountId: request.userId, automationId: request.params.id,
        }) : [];
        return {
            runs: result.runs.map(toAutomationRunV3ListApiDto),
            nextCursor: result.nextCursor,
            ...(dispositions.length > 0 ? { dispositions: [...dispositions] } : {}),
        } satisfies z.infer<typeof AutomationV3RunListResponseSchema>;
    });

    runApp.get(AUTOMATION_V3_MISSED_ISSUE_EVIDENCE_PATH, {
        preHandler: [app.authenticate, requireNonMachinePresentUserSignIn],
        schema: {
            params: z.object({ id: z.string(), dispositionId: z.string() }),
            response: { 200: AutomationV3MissedIssueEvidenceResponseSchema },
        },
    }, async (request, reply) => {
        const envelope = await readAutomationMissedIssueEvidence(db, {
            accountId: request.userId, automationId: request.params.id, dispositionId: request.params.dispositionId,
        });
        return reply.header("cache-control", "no-store").send({ envelope });
    });

    runApp.get("/v3/automations/:id/runs/:runId", {
        onSend: automationRunDetailEntityTagOnSend,
        preHandler: [app.authenticate, requirePresentUser],
        schema: {
            params: z.object({ id: z.string(), runId: z.string() }),
            querystring: z.object({ [AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY]: z.optional(z.literal('1')) }),
        },
    }, async (request, reply) => {
        const run = await getAutomationRun({
            accountId: request.userId,
            automationId: request.params.id,
            runId: request.params.runId,
            includeManagedRentalWakeHold: request.query[AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY] === '1',
        });
        if (!run) {
            return reply.code(404).send({ error: "automation_run_not_found" });
        }
        if (run.accountMode === null) {
            return sendStoredContentFailure(reply);
        }
        try {
            return reply.send(toAutomationRunV3DetailApiDto(run, run.accountMode));
        } catch (error) {
            if (error instanceof AutomationStoredContentReadError) {
                return sendStoredContentFailure(reply);
            }
            throw error;
        }
    });
}
