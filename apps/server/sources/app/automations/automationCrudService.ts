import {
    AUTOMATION_SETTINGS_CHANGE_ENTITY_ID,
    isAutomationDefinitionChangeV1,
    isMachineAutomationAssignmentResidencyChangeEntityIdV1,
} from '@happier-dev/protocol/changes';
import { automationRunCancellationSelect, cancelAutomationRunRowTx } from './automationRunCancellation';
import { projectAutomationOriginRun } from './automationRunCauseCodec';
import { automationTriggerSuccessorPrefix } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { readPrivateDeploymentBrokerOrigin } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { MANAGED_RENTAL_OWNER_WAKE_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { readManagedWakeTargetBindingInTx } from '@/app/machines/managed/managedWakeBinding';
import { activateWorkflowRunFileConversionsInTx, matchWorkflowRunFileConversionsInTx, readWorkflowRunReportFileIdsInTx, type PreparedWorkflowRunFileConversions } from '@/app/workflows/workflowRunFileEncryptionConversion';
import { isWorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { PrivateProvisionBrokerPressV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { readRetainedAccountSelectionIssue } from "@happier-dev/protocol/plugins/actions/v2";
import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { AutomationSessionLifecycleTriggerSchema, isAccountSessionLifecycleTriggerV1, projectAutomationSessionLifecycleStructuralTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1, isCloudDeploymentReceiptTriggerV1, isDeploymentReceiptChangedEventV1, isEnvironmentDeploymentSucceededTriggerV1, isSuccessfulDeploymentReceiptEventV1, readDeploymentPreviewReceiptTemplateV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { decodeStoredText, encodeStoredText } from '@/storage/storedContent';
import { workflowRunReportFileIdV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { hasPreSnapshotWorkflowTriggerAdmissionInTx } from '@/app/workflows/workflowTriggerAdmission';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { AutomationActionTrigger } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { supportsStandaloneWorkflowSpendingLimitV1, type WorkflowAttachedTriggerPageV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { readRepositoryWorkflowTriggerKindRefusalV1, readTriggerTargetV1, usesExistingRepositoryWorkflowCheckoutV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { AUTOMATION_COMPOSER_PURPOSES_V1, COMPOSER_MESSAGE_PURPOSE_V1, automationComposerPurposeForTargetV1, isAutomationComposerPurposeV1, type AutomationComposerPurposeV1, isRepositoryWorkflowBindingV1, PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1, WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { listAutomationAttachedTriggers } from './automationAttachedTriggerQuery';
import { legacyAutomationSessionSelectionWhere, legacyAutomationSessionSelectionSelect,
    readLegacyAutomationSessionSelection, migrateLegacyAutomationSessionSelectionsTx } from './automationSessionLifecycleMigration';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, type AutomationRunNowBodyV1, AutomationCloudGrowthLearningTargetSchema, AutomationLegacySessionLifecycleSelectionsV1Schema, type AutomationDefinitionListRequest,
    DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND, type AutomationCloudGrowthTarget, type AutomationDefinitionPatchRequest, type AutomationDefinitionDetailsResponse } from '@happier-dev/protocol/automations/automationApiV3';
import { automationActionIndexSelect } from './automationActionIndex';
import { randomUUID } from "node:crypto";
import { markSharedWorkflowTriggerSummaryChangedInTx, publishAutomationMutationInTx,
    type AutomationMutationPublication } from './automationSharedWorkflowSummaries';
import type { Prisma } from "@prisma/client";

import { publishQueuedAutomationRuleMachineWakesInTx, readWorkflowRunMachineTargetsInTx } from '@/app/workflows/workflowRunMachineRouting';
import { decodeScheduleTriggerPolicyEnvelopeV1, encodeScheduleTriggerPolicyEnvelopeV1, resolveScheduleTriggerPauseV1 } from '@/app/workflows/workflowPreflightAndDedupe';
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { cleanupDeletedWorkflowRunFiles, deleteWorkflowRunsWithFilesInTx } from "@/app/workflows/workflowRunFileDeletion";
import type { DeletedManagedWebhookConsumer } from "@/app/plugins/webhooks/removeUnusedManagedRepositoryWebhook";
import { fingerprintManagedSep3415WebhookWatcher, readManagedSep3415WebhookSaveFingerprintsTx, stageManagedSep3415WebhookEndpointTx } from '@/app/plugins/webhooks/endpointStore';
import { buildSep3415EventSourceInstanceIdV1, readSep3415ManagedWebhookSourceV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { db } from "@/storage/db";
import { BrokerDataViewSealedReadingV1Schema, projectBrokerDataViewReadingV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { WorkflowCheckReadingV1Schema, WorkflowPublicCheckReadingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import { hostedAlertObservationEvent, hostedAlertReadingEvent } from "@/app/dataViews/hostedDataViewAlertRunEvents";
import { readHostedDataViewIdsForArtifact } from "@/app/dataViews/hostedDataViewRemovalService";
import { isPrismaErrorCode } from "@/storage/prisma";
import { storageSql, storedDateTimestamp } from "@/storage/storageSql";
import { lockAutomationForMutationInTx } from "./lockAutomationForMutation";
import { markAccountChanged, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { publishDeletedWorkflowRunsFollowWakesInTx, readWorkflowRunsFollowAudienceInTx } from "@/app/session/follow/changes";
import { acquireAccountEncryptionTransitionFenceInTx, type AccountEncryptionTransitionFenceResult, type ReadyAccountEncryptionTransitionFence } from "@/app/encryption/accountEncryptionTransition";
import { AccountScopedWritePolicyChangedError, readAccountScopedTargetWritesRejectionInTx, readAccountScopedWritePolicyRejectionInTx, type AccountScopedWrite } from "@/app/encryption/accountScopedWritePolicy";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import {
    deriveAccountEncryptionCurrentnessFromRow,
} from "@/app/encryption/accountContentKeyAdmission";
import type { AccountEncryptionMigrateAutomationsDirective, AccountEncryptionMigrateAutomationsDirectiveInput } from '@happier-dev/protocol/account/encryptionMigrate';
import {
    assertWorkflowStoredEnvelopeOuterForMode,
    createWorkflowStoredEnvelopeBatchAssertion,
    WorkflowStoredContentError,
} from "@/app/workflows/runs/storedContent";
import { invocationSelect, projectInvocation, rewriteWorkflowDestinationsInTx, type InvocationRow } from "@/app/workflows/workflowRunService";
import {
    createWorkflowRunKeyProjectionReader,
    readWorkflowRunKeyProjectionsInTx,
    replaceWorkflowRunKeyEnvelopesInTx,
    WorkflowRunAccessError,
    workflowRunAccessFactsSelect,
} from "@/app/workflows/workflowRunAccess";
import { AccountEncryptionMigrateAutomationsDirectiveSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { AUTOMATION_TEMPLATE_ENCRYPTED_V1_KIND, normalizeAutomationTemplateEnvelopeStoredRead } from '@happier-dev/protocol/automations/automationTemplateEnvelope';
import { automationAssignmentsMatch, automationCreateHeaderMatches, AutomationCloudGscTargetSchema, AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS, AUTOMATION_V3_RUN_LIST_MAX_ITEMS, type AutomationDefinitionReconcileRequest, type AutomationTriggerCreateRequest, type AutomationTriggerPatchRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_EVENT_WATCHER_NOT_OWNED, AUTOMATION_ONCE_TIME_IN_PAST, WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1, type WorkflowRunDestinationWriteV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { openWorkflowResultRecipientStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, WORKFLOW_RUN_CIPHERTEXT_PREFIX } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { isAccountScopedBlobCiphertextForKind } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { readAutomationEventFilterPolicyV1, AutomationEventTriggerDefinitionStoredPayloadV1Schema, validateAutomationEventFilterAgainstPayloadSchemaV1, validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1 } from '@happier-dev/protocol/automations/event';
import { projectAutomationPullRequestTriggerDefinitionV1 } from '@happier-dev/protocol/automations/pullRequestTrigger';
import { readArtifactForCallerInTx } from '@/app/artifacts/artifactAccessService';
import { sessionAccessAuthenticationFromTeamOperation } from '@/app/session/access/sessionAccessAuthentication';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { projectAutomationCheckChartRef, sameAutomationCheckChartRef } from './automationCheckChartRef';
import { automationScheduleTriggerMatchesReplay, automationTriggerMatchesReplayState, type AutomationTriggerDefinition, type AutomationTriggerDefinitionInput, type AutomationPluginEventDefinitionTriggerInput, type AutomationPluginEventEncryptedDefinitionTrigger } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { automationScheduleFields, hasSameAutomationScheduleFields, type AutomationScheduleFields } from '@happier-dev/protocol/automations/automationSchedule';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { isPluginAutomationEventSubjectV1, readPluginAutomationSubjectV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';
import { readAutomationEventSubjectKindsV1 } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { projectAutomationSubjectStructuralV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AutomationOccurrenceEvidenceEqualityTagV1Schema, AutomationOccurrenceEvidenceV1ReadSchema, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationStoredRunOccurrenceEvidenceV1Schema, readHomeViewCheckRunEvidenceV1, readPublicHomeMonitorOccurrenceEvidenceV1, automationRunExecutionTargetTypeV1, parseAutomationStoredDefinitionExecutionRecipeV1, serializeAutomationStoredDefinitionExecutionRecipeV1, parseAutomationRunExecutionRecipeV1, validateAutomationStoredDefinitionExecutionRecipeOuterV1, type AutomationStoredDefinitionExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AutomationTemplatePayloadV1Schema } from '@happier-dev/protocol/automations/automationTemplatePayloadV1';
import { AutomationObservationOnlyDefinitionV1Schema, AutomationStoredWorkflowDefinitionV2ReadSchema, parseAutomationObservationOnlyDefinitionV1, parseAutomationStoredWorkflowDefinitionRecipeV2, serializeAutomationStoredWorkflowDefinitionRecipeV2, type AutomationManagedTargetV1, type AutomationObservationOnlyDefinitionV1, type AutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { AUTOMATION_ACTION_TRIGGER_FIELDS_CLEARED, automationConsentReferenceSelect, decodeAutomationActionTriggerConfiguration, isAutomationConsentDefinition } from './automationActionTriggerConfiguration';
import { normalizeAutomationActionTriggerWriteInTx, readAutomationActionDefinitionEnvelope,
    resealAutomationActionTriggerWriteInTx } from './automationActionTriggerWrite';
import { createAutomationPluginEventTriggerDefinitionV1, sealAutomationTriggerDefinitionStoredEnvelopeV1, openAutomationTriggerDefinitionStoredEnvelopeV1, isAutomationTriggerDefinitionCiphertextV1, type AutomationTriggerDefinitionBindingV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { parseAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { parseAutomationRunResultStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { type AutomationRunCause } from '@happier-dev/protocol/automations/run-cause';

import {
    emitAutomationAssignmentUpdated,
    emitAutomationDelete,
    emitAutomationRunUpdated,
} from "./automationChangePublisher";
import { assertAutomationAssignmentLiveness, replaceAutomationAssignmentsTx } from "./automationAssignmentService";
import { admitAutomationDeploymentEnvironmentInTx, assertEnvironmentTriggerPlacementChangeInTx, isSavedEnvironmentHealthStatusEvent, admitAutomationDeploymentMutationInTx, admitAutomationTriggerMutationInTx, lockAutomationDeploymentEnvironmentInTx, resolveEnvironmentAutomationPlacement } from './automationDeploymentEnvironment';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { isMachineAdmissionDenialAfterAccess, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { admitDueAutomationScheduleTriggersTx, scheduledComposerOccurrenceKey, ensureAutomationScheduleCursorsTx, readBrokerSignedIntervalStart, readScheduleComputerHolds, resolveSchedulePauseThrough, resolveScheduledRunDueAt, startSignedIntervalInTx, updateAutomationSchedulePauseTx } from "./automationRunQueueService";
import { emitAutomationScheduleWake } from "./automationScheduleWake";
import { isCanonicalScheduleKind } from "./automationSchedulingService";
import { isPullRequestWatchDeadlineId, projectAutomationPullRequestWatches, writeAutomationPullRequestWatchDeadlineTx } from "./automationPullRequestWatch";
import { applyAutomationEnabledTransitionTx, ensureAutomationEventCatalogStateTx, startAutomationEventObservationWindow } from "./automationEnabledTransition";
export { ensureAutomationEventCatalogStateTx } from "./automationEnabledTransition";
import { decodeAutomationRunLifecycleConfiguration } from "./automationRunLifecycleConfigurationCodec";
import { catchUpAutomationRunLifecycleSourcesTx, validateAutomationRunLifecycleSourceTx } from "./automationRunLifecycleAdmission";
import { admitAutomationRunTx, causeCarriesOccurrenceEvidence, prepareUnstartedPredecessorInputTx } from "./automationRunAdmissionService";
import { choosesComputerAtAdmission, isMachinePoolRefusalCode, PRESET_MANAGED_BY_OTHER_MEMBER, readPresetsManagedByOtherMembersInTx, resolveAutomationPresetPoolSelections } from "./automationPresetPoolSelection";
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { acceptHostedTermsOptInInTx, requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';
import type { AutomationPresetPoolSelection } from "./automationPresetPoolSelection";
import { ManagedRefusalCodeV1Schema } from "@happier-dev/protocol/machines/managed/managedRefusalCodeV1";
import type { MachineDaemonPresenceSocketServer } from "@/app/machines/machineDaemonPresence";
import type { WorkflowLifecyclePoolSelections } from "./automationRunLifecycleAdmission";
import { homeMonitorEnvironmentId, homeMonitorEnvironmentWhere, isHomeMonitorTrigger, outsideManagedRepairHomeMonitorWhere, readStoredHomeMonitor } from '@/app/workers/homeMonitorStorage';
import { HostedGrowthPlacementPlanError, requireHostedGrowthPlacementPlanInTx } from '@/app/plans/accountPlanEntitlement';
import { readCloudGrowthLearningTemplate } from '@/app/growth/verifiedCloudGrowthJobs';
import { readCloudWorkflowTemplateRecipientInTx } from '@/app/workflows/settleCloudWorkflowTemplateOutput';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { isVerifiedCloudGrowthJobKind, readCloudSeoCrawlTarget } from '@/app/growth/verifiedCloudGrowthJobs';
import { assertPlainHostedDataViewDeliveryInTx, prepareArmedWorkflowGrantInTx, queuedArmedWorkflowRunsWhere, retireSavedBrokerCheckInput, withdrawQueuedArmedWorkflowStartsInTx } from './automationArmingGrant';
import { matchesAutomationKeptStartPlacement, readAutomationKeptStartGrant } from './automationKeptStart';
import { prismaRuntime } from '@/storage/prisma';
import { readGrowthPlacementForAdmissionInTx, signalSocialHistoryChanged } from '@/app/growth/growthStore';
import { admitHostedGrowthSocialScheduleInTx } from '@/app/plans/accountPlanEntitlement';
import { admitScheduledArtifactBlobInTx } from '@/app/artifacts/scheduledArtifactBlobCustody';
import { readConfiguredGrowthMediaDeliveryLimits } from '@/app/growth/growthMediaDelivery';
import { resolveGrantableTeamForActorInTx } from '@/app/teams/queries';
import { StoredCloudMediaHandoffsSchema, type StoredCloudMediaHandoff } from './automationCloudMediaHandoffs';
import { invalidateCloudAutomationRunsInTx } from './automationCloudClaimService';
import { publishHomeMonitorWake } from '@/app/workers/homeMonitorWake';
import { isHomeMonitorTransitionEventV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { isHomeViewCheckReachedEventV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { homeViewCheckStartsSubjectKind, homeViewCheckSubjectKey, homeViewCheckSubjectKind, isHomeViewCheckTrigger, readStoredHomeViewCheckTrigger, StoredHomeViewCheckTriggerSchema } from './homeViewCheckTrigger';
import { validateConvertedExistingSessionAutomationTargetTx, validateExistingSessionAutomationTargetTx } from "./automationExistingSessionValidation";
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness, fetchAutomationAccountCurrentnessWitnessTx, projectAutomationAccountCurrentnessWitnessFromFence } from "./automationAccountCurrentness";
import type { AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import {
    automationDefinitionListItemSelect,
    automationListItemSelect,
    automationRunCauseSelect,
    automationRunDetailSelect,
    automationRunItemSelect,
    automationRunV3ListItemSelect,
    automationRunUpdateSelect,
    automationTriggerSelect,
} from "./automationPersistenceSelect";
import {
    readCurrentAutomationEventDurablePushWebhookContributionV1,
    resolveAutomationEventDurablePushWebhookContributionTx,
    resolveCurrentAutomationEventContributionTx,
} from "./automationEventCurrentness";
import { rejoinAutomationOccurrenceInsertRace } from "./automationOccurrencePersistence";
import { readAutomationRunCauseChainTx } from "./automationTriggerCauseChain";
import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import { updateRowsFromValuesInTx, type RowValueUpdate } from "@/storage/updateRowsFromValues";
import { parseStoredSessionTurnFacts } from "@/app/session/turns/parseSessionTurnState";
import { readBrokerGithubPushWebhookEndpointInTx } from "@/app/plugins/webhooks/endpointStore";
import { readHostedRepositoryWebhookEndpointTx } from "@/app/plugins/webhooks/hostedRepositoryWebhook";
import { readManagedGithubRepositoryEventV1 } from '@happier-dev/protocol/automations/event-setup-result';
import { checkCurrentPluginWebhookEndpointCorrespondenceTxV1 } from "@/app/plugins/webhooks/endpointCorrespondence";
import { getOrCreateServerIdentityId, readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveCurrentClaimablePluginMachineMaterializationTx } from "@/app/plugins/availability/claimableMaterializations";
import {
    assertAutomationTemplateEnvelopeForAccountMode,
    assertHostedDataViewSchedule,
    assertReviewedHostedDataViewStart,
    AutomationEventFilterValidationError,
    AutomationEventWatcherCurrentnessError,
    AutomationValidationError,
    parseAutomationScheduleInput,
    readLegacyExistingSessionTemplateAdmission,
    readHostedDataViewAdmissionRefusal,
} from "./automationValidation";
import {
    assertAutomationExecutionInputEnvelopeOuterForMode,
    automationTriggerHasPrivateDefinition,
    AutomationStoredContentReadError,
    readAutomationTriggerDefinitionBinding,
    validateAutomationStoredContentEnvelopeOuterForMode,
    validateRetainedAutomationRunExecutionInputV2OuterForMode,
    validateAutomationTriggerDefinitionEnvelopeOuterForMode,
    validateAutomationRunFailureDetailEnvelopeOuterForMode,
} from "./automationStoredContentRead";
import { isUnstartedRetainedAutomationRun, readRetainedAutomationRunHoldInTx, readRetainedAutomationRunInput } from './automationRetainedRunReadiness';
import { readAdmittedTriggerDefinition, updateAdmittedTriggerDefinition } from './automationRunPresetPlacement';
import {
    decodeAutomationRunCause,
    encodeAutomationRunCause,
    isAutomationCauseRow,
    retainedV2OriginKindForRun,
    type CauseRow,
} from "./automationRunCauseCodec";
import {
    validateSessionLifecycleExecutionTargetInequality,
    validateSessionLifecycleTriggerRegistrationTx,
    type AutomationSessionBirthContext,
} from "./automationSessionLifecycleRegistration";
import {
    automationSessionLifecycleConfigurationsEqual,
    automationSessionLifecyclePoliciesEqual,
    decodeAutomationSessionLifecycleConfiguration,
    encodeAutomationSessionLifecycleConfiguration,
} from "./automationSessionLifecycleConfigurationCodec";
import {
    AUTOMATION_RUN_REPLY_HANDOFF_TERMINAL_STATES,
    AUTOMATION_RUN_TERMINAL_STATES,
    isAutomationCurrentPatchInput,
    isAutomationCurrentUpsertInput,
    isAutomationLegacyTargetType,
    projectAutomationRunState,
} from "./automationTypes";
import type {
    AutomationAssignmentInput,
    AutomationTargetType,
    AutomationLegacyTemplateEnvelopeAdmission,
    AutomationLegacyTargetType,
    AutomationListItem,
    AutomationPatchInput,
    AutomationCurrentUpsertInput,
    AutomationRunDetailItem,
    AutomationRunItem,
    AutomationRunV3ListItem,
    AutomationScheduleInput,
    AutomationTriggerItem,
    AutomationUpsertInput,
} from "./automationTypes";

function requestedLifecycleSourceScope(
    triggers: readonly (AutomationTriggerDefinitionInput | AutomationTriggerDefinition | undefined)[],
    scopeSessionId?: string | null,
) {
    return {
        runIds: triggers.flatMap(trigger => trigger?.kind === "runLifecycle" && trigger.source.kind === "workflow_run" ? [trigger.source.runId] : []),
        sessionIds: [
            ...(scopeSessionId ? [scopeSessionId] : []),
            ...triggers.flatMap(trigger => trigger?.kind === "sessionLifecycle" && trigger.policy.kind === 'currentTurn'
                ? 'sourceSessionId' in trigger && trigger.sourceSessionId ? [trigger.sourceSessionId]
                    : 'subject' in trigger && trigger.subject?.kind === 'session' ? [trigger.subject.sessionId] : []
                : []),
        ],
        watcherMachineIds: triggers.flatMap(trigger => trigger?.kind === "pluginEvent" && 'observationTransport' in trigger
            && 'watcherMaterializationRef' in trigger.observationTransport ? [trigger.observationTransport.watcherMaterializationRef.machineId] : []),
    };
}

async function assertAutomationAccountCiphertextWriteInTx(
    tx: Tx, accountId: string, fence: ReadyAccountEncryptionTransitionFence, write: AccountScopedWrite,
): Promise<void> {
    const refusal = await readAccountScopedWritePolicyRejectionInTx(tx, accountId, fence, write);
    if (refusal) throw new AccountScopedWritePolicyChangedError(refusal.currentness);
}

function wakeParkedAutomationScheduleTx(tx: Tx, existing: AutomationListItem, now: Date): void {
    // A due cursor can stay parked until its template or sign-in is ready for a Run.
    if (existing.triggers.some(trigger => trigger.kind === "schedule" && trigger.enabled
        && trigger.nextRunAt !== null && trigger.nextRunAt <= now)) {
        afterTx(tx, emitAutomationScheduleWake);
    }
}

async function assertAutomationTemplateMatchesCurrentAccountModeTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        targetType: AutomationLegacyTargetType;
        templateCiphertext: string;
        legacyTemplateEnvelopeAdmission?: AutomationLegacyTemplateEnvelopeAdmission;
        accountFence: ReadyAccountEncryptionTransitionFence;
        retainsExistingTemplate?: boolean;
    }>,
): Promise<"e2ee" | "plain"> {
    const fence = params.accountFence;
    const accountMode = fence.account.currentness.encryptionMode;
    const envelope = assertAutomationTemplateEnvelopeForAccountMode(
        params.templateCiphertext,
        accountMode,
        params.targetType,
        params.legacyTemplateEnvelopeAdmission,
    );
    if (!params.retainsExistingTemplate && "payloadCiphertext" in envelope) {
        await assertAutomationAccountCiphertextWriteInTx(tx, params.accountId, fence, {
            kind: "automation_template_payload", ciphertext: envelope.payloadCiphertext,
        });
    }
    return accountMode;
}

type CurrentAutomationDefinitionWrite = Readonly<{
    changed: boolean;
    targetType: AutomationListItem["targetType"];
    deploymentEnvironmentId: string | null;
    deploymentPreviewRole: string | null;
    templateCiphertext: string;
    accountMode: "plain" | "e2ee";
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
    strictExistingSessionId?: string;
    managedTarget: Readonly<{
        managedTargetIndexed: boolean;
        managedTargetHomeId?: string | null;
        managedTargetManagedId?: string | null;
    }>;
}>;

/**
 * The single current Definition writer. It keeps the Protocol-owned strict
 * Workflow/Action recipe or observation-only marker intact, clears the retired physical target arm, and
 * fences the Account and validates the opaque private envelopes against its
 * current mode. The server never opens current-definition content here.
 */
async function normalizeCurrentAutomationDefinitionWriteTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    existing?: AutomationListItem;
    authentication?: DeploymentAuthentication;
    executionRecipe?: AutomationStoredWorkflowDefinitionRecipeV2 | AutomationStoredDefinitionExecutionRecipeV1;
    observationOnly?: AutomationObservationOnlyDefinitionV1;
    cloudDataView?: Readonly<{ dataViewId: string; revision: number }>;
    expectedTemplateVersion: number;
    accountFence?: Extract<AccountEncryptionTransitionFenceResult, { status: "ready" }>;
}>): Promise<CurrentAutomationDefinitionWrite> {
    const fence = params.accountFence
        ?? await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, "content");
    if (fence.status === "account_not_found") {
        throw new Error("Account not found");
    }
    if (fence.status === "account_inconsistent") {
        throw new Error("Account encryption state is inconsistent");
    }

    const accountCurrentness = projectAutomationAccountCurrentnessWitnessFromFence(fence);
    if (!accountCurrentness) {
        throw new Error("Account encryption state is inconsistent");
    }

    if (params.observationOnly !== undefined) {
        const previous = params.existing && parseAutomationObservationOnlyDefinitionV1(params.existing.templateCiphertext);
        if (params.existing?.deploymentEnvironmentId && !previous) {
            throw new AutomationValidationError('An Environment Automation cannot discard its controller provenance');
        }
        const marker = AutomationObservationOnlyDefinitionV1Schema.safeParse(params.observationOnly);
        if (!marker.success || params.executionRecipe !== undefined
            || marker.data.templateVersion !== params.expectedTemplateVersion) {
            throw new AutomationValidationError("Observation-only definition must match the next template version");
        }
        const pin = marker.data.brokerDelivery;
        const priorPin = previous?.brokerDelivery;
        if (pin && (!pin.input || (priorPin && !priorPin.input
            && priorPin.permission.permissionId === pin.permission.permissionId))) {
            throw new AutomationValidationError('data_view_rearm_required');
        }
        await assertPlainHostedDataViewDeliveryInTx(params.tx, {
            accountId: params.accountId, accountMode: accountCurrentness.mode,
            target: params.cloudDataView, observation: marker.data,
        });
        const environment = await admitAutomationDeploymentEnvironmentInTx(params.tx, {
            accountId: params.accountId, authentication: params.authentication,
            deploymentEnvironment: marker.data.deploymentEnvironment, existing: params.existing,
        });
        const admitted = { ...marker.data, ...(environment ? { deploymentEnvironment: environment.reference } : {}) };
        const changed = !previous || !pluginJsonValuesEqual(previous, { ...admitted, templateVersion: previous.templateVersion });
        return { changed, targetType: null, deploymentEnvironmentId: environment?.reference.environmentId ?? null,
            deploymentPreviewRole: environment?.reference.previewRole ?? null,
            templateCiphertext: changed ? createCanonicalJsonSigningInput(admitted) : params.existing!.templateCiphertext,
            managedTarget: { managedTargetIndexed: true, managedTargetHomeId: null, managedTargetManagedId: null },
            accountMode: accountCurrentness.mode,
            accountCurrentness };
    }

    if (params.executionRecipe?.v === 1) {
        const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1(params.executionRecipe);
        if (serialized.kind !== "available" || (serialized.recipe.target.kind !== "contributedAction" && !automationComposerPurposeForTargetV1(serialized.recipe.target.kind))
            || serialized.recipe.templateVersion !== params.expectedTemplateVersion
            || validateAutomationStoredDefinitionExecutionRecipeOuterV1({ recipe: serialized.recipe, accountCurrentness }).kind !== "available") {
            throw new AutomationValidationError("Automation execution recipe is invalid for this Account");
        }
        const previous = params.existing && parseAutomationStoredDefinitionExecutionRecipeV1(params.existing.templateCiphertext);
        const changed = !previous || previous.kind !== "available"
            || !pluginJsonValuesEqual(previous.recipe, { ...serialized.recipe, templateVersion: previous.recipe.templateVersion });
        if (changed && serialized.recipe.template.t === "encrypted") {
            await assertAutomationAccountCiphertextWriteInTx(params.tx, params.accountId, fence, {
                kind: "automation_template_payload", ciphertext: serialized.recipe.template.c,
            });
        }
        return { changed, targetType: automationRunExecutionTargetTypeV1(serialized.recipe.target), deploymentEnvironmentId: null, deploymentPreviewRole: null,
            templateCiphertext: changed ? serialized.serialized : params.existing!.templateCiphertext,
            managedTarget: { managedTargetIndexed: true, managedTargetHomeId: null, managedTargetManagedId: null },
            accountMode: accountCurrentness.mode,
            accountCurrentness };
    }
    const environment = await admitAutomationDeploymentEnvironmentInTx(params.tx, {
        accountId: params.accountId, authentication: params.authentication,
        deploymentEnvironment: params.executionRecipe?.deploymentEnvironment, existing: params.existing,
    });
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2(params.executionRecipe && {
        ...params.executionRecipe, ...(environment ? { deploymentEnvironment: environment.reference } : {}),
    });
    if (serialized.kind !== "available") {
        throw new AutomationValidationError("Automation workflow recipe is invalid");
    }
    if (serialized.recipe.templateVersion !== params.expectedTemplateVersion) {
        throw new AutomationValidationError(
            "Automation execution recipe version must match the next template version",
        );
    }
    const workflowOuter = validateAutomationStoredContentEnvelopeOuterForMode({
        raw: createCanonicalJsonSigningInput(serialized.recipe.workflow),
        mode: accountCurrentness.mode,
    });
    if (workflowOuter.kind !== "available") {
        throw new AutomationValidationError("Automation workflow recipe does not match the Account");
    }
    const previous = params.existing && parseAutomationStoredWorkflowDefinitionRecipeV2(params.existing.templateCiphertext);
    const changed = !previous || previous.kind !== "available"
        || !pluginJsonValuesEqual(previous.recipe, { ...serialized.recipe, templateVersion: previous.recipe.templateVersion });
    if (changed && serialized.recipe.workflow.t === "encrypted") {
        await assertAutomationAccountCiphertextWriteInTx(params.tx, params.accountId, fence, {
            kind: "automation_template_payload", ciphertext: serialized.recipe.workflow.c,
        });
    }
    return {
        changed,
        targetType: null,
        templateCiphertext: changed ? serialized.serialized : params.existing!.templateCiphertext,
        deploymentEnvironmentId: environment?.reference.environmentId ?? null,
        deploymentPreviewRole: environment?.reference.previewRole ?? null,
        accountMode: accountCurrentness.mode,
        accountCurrentness,
        // A rewrite by an older client cannot erase a previously known pair.
        // It does withdraw the index's authority until the client derives it again.
        managedTarget: serialized.recipe.managedTarget === undefined
            ? { managedTargetIndexed: false }
            : { managedTargetIndexed: true,
                managedTargetHomeId: serialized.recipe.managedTarget?.homeId ?? null,
                managedTargetManagedId: serialized.recipe.managedTarget?.managedId ?? null },
    };
}

/** Trigger-set currentness shares the Definition revision, even without a recipe edit. */
function advanceAutomationDefinitionRevision(existing: Pick<AutomationListItem, "templateVersion" | "templateCiphertext">) {
    const templateVersion = existing.templateVersion + 1;
    const observationOnly = parseAutomationObservationOnlyDefinitionV1(existing.templateCiphertext);
    if (observationOnly) return { templateVersion, templateCiphertext: createCanonicalJsonSigningInput({ ...observationOnly, templateVersion }) };
    const workflow = parseAutomationStoredWorkflowDefinitionRecipeV2(existing.templateCiphertext);
    const execution = parseAutomationStoredDefinitionExecutionRecipeV1(existing.templateCiphertext);
    const serialized = workflow.kind === "available"
        ? serializeAutomationStoredWorkflowDefinitionRecipeV2({ ...workflow.recipe, templateVersion })
        : execution.kind === "available"
            ? serializeAutomationStoredDefinitionExecutionRecipeV1({ ...execution.recipe, templateVersion })
            : null;
    if (serialized?.kind === "contentInvalid") {
        throw new AutomationValidationError("Automation execution recipe revision is invalid");
    }
    return {
        templateVersion,
        // Retained legacy/invalid content stays opaque: removal never requires source recovery.
        templateCiphertext: serialized?.serialized ?? existing.templateCiphertext,
    };
}

async function advanceAutomationTriggerSetRevisionTx(tx: Tx, automation: AutomationListItem, now: Date, changedTriggerId: string) {
    const retained = await tx.automation.findUniqueOrThrow({ where: { id: automation.id }, select: { armedWorkflowGrant: true } });
    const kept = readAutomationKeptStartGrant(retained.armedWorkflowGrant);
    const before = automation.triggers.find(trigger => trigger.id === changedTriggerId);
    const after = kept ? await tx.automationTrigger.findMany({
        where: { automationId: automation.id, kind: 'schedule', enabled: true, deletedAt: null },
        select: { id: true },
    }) : [];
    const withdrawn = before?.kind === 'schedule' && before.enabled && !after.some(trigger => trigger.id === changedTriggerId);
    const retainKept = kept && (!withdrawn || after.length > 0);
    if (!retainKept || withdrawn) await withdrawQueuedArmedWorkflowStartsInTx(tx, {
        accountId: automation.accountId, automationId: automation.id, now,
        ...(retainKept ? { triggerIds: [changedTriggerId] } : {}),
    });
    const updated = await tx.automation.updateMany({
        where: { id: automation.id, accountId: automation.accountId, deletedAt: null, templateVersion: automation.templateVersion },
        data: { ...advanceAutomationDefinitionRevision(automation), ...(retainKept ? {} : { armedWorkflowGrant: prismaRuntime.DbNull }), updatedAt: now },
    });
    if (updated.count !== 1) throw new AutomationTemplateMutationConflictError();
}

function assertNewOnceScheduleIsFuture(schedule: AutomationScheduleFields, now: Date): void {
    if (schedule.scheduleKind === "once" && schedule.scheduledAt && schedule.scheduledAt <= now) {
        throw new AutomationValidationError(AUTOMATION_ONCE_TIME_IN_PAST);
    }
}

function resolveScheduleDbFields(schedule: AutomationScheduleInput): AutomationScheduleFields {
    const validated = parseAutomationScheduleInput(schedule);
    return automationScheduleFields(validated);
}

/**
 * Public trigger definitions carry explicit nulls for the inactive schedule
 * arm. Strip that representation detail before the canonical schedule parser
 * so create rejoin and edit equality use the same persistence semantics as a
 * direct schedule write.
 */
function resolveTriggerDefinitionScheduleDbFields(
    schedule: Extract<AutomationTriggerDefinition, { kind: "schedule" }>["schedule"],
): AutomationScheduleFields {
    return resolveScheduleDbFields(schedule.kind === "once" ? schedule : schedule.kind === "interval"
        ? {
            kind: "interval",
            everyMs: schedule.everyMs,
            timezone: schedule.timezone,
        }
        : {
            kind: "cron",
            scheduleExpr: schedule.scheduleExpr,
            timezone: schedule.timezone,
        });
}

type AutomationPluginEventWriteInput = AutomationPluginEventDefinitionTriggerInput;
type HostedPushTransport = Extract<AutomationPluginEventWriteInput['observationTransport'], { kind: 'durablePush' }>;
type AutomationPlainPluginEventWriteInput = Exclude<
    AutomationPluginEventWriteInput,
    AutomationPluginEventEncryptedDefinitionTrigger & { enabled: boolean }
>;

type NormalizedAutomationPluginEventWriteBase = Readonly<{
    eventRef: AutomationPlainPluginEventWriteInput["eventRef"];
    sourceContractVersion: number;
    definition: ReturnType<typeof createAutomationPluginEventTriggerDefinitionV1>;
}>;

/**
 * AUTO-19: exactly one selected observation transport per enabled Event
 * trigger. The checkpointed-pull and session-socket arms own the four watcher
 * columns; the durable-push arm owns the canonical endpoint scalar and leaves
 * every watcher column null.
 */
type NormalizedAutomationPluginEventWrite =
    | (NormalizedAutomationPluginEventWriteBase & Readonly<{
        observationTransport: "checkpointedPull";
        watcherMachineId: string;
        watcherMachineInstallationId: string;
        watcherPluginId: string;
        watcherMaterializationId: string;
    }>)
    | (NormalizedAutomationPluginEventWriteBase & Readonly<{
        observationTransport: "socket";
        watcherMachineId: string;
        watcherMachineInstallationId: string;
        watcherPluginId: string;
        watcherMaterializationId: string;
    }>)
    | (NormalizedAutomationPluginEventWriteBase & Readonly<{
        observationTransport: "durablePush";
        webhookEndpointId: string;
        webhookRoutingSourceInstanceId: string;
    }>);

/**
 * The exact facts that decide which deliveries a durable-push trigger may
 * observe. AUTO-19 resets the delivery-time observation boundary when any of
 * them changes or when push is re-enabled, and deliberately preserves it for
 * prompt/target/execution-recipe edits and cosmetic label changes.
 */
function durablePushObservationEligibilityFingerprint(
    event: Extract<NormalizedAutomationPluginEventWrite, { observationTransport: "durablePush" }>,
): string {
    return createCanonicalJsonSigningInput({
        eventRef: event.eventRef,
        sourceInstanceId: event.definition.sourceInstanceId,
        sourceContractVersion: event.sourceContractVersion,
        sourceConfig: event.definition.sourceConfig,
        filter: event.definition.filter,
        maximumObservationAgeMs: event.definition.maximumObservationAgeMs,
        webhookEndpointId: event.webhookEndpointId,
        webhookRoutingSourceInstanceId: event.webhookRoutingSourceInstanceId,
    });
}

async function admitAutomationEventWatcherTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    input: Pick<AutomationPluginEventWriteInput, "eventRef" | "observationTransport">;
    allowSharedEnvironmentWatcher: boolean;
}>) {
    const transport = params.input.observationTransport;
    const watcher = transport.kind === "durablePush"
        ? transport.endpointMaterializationRef
        : transport.watcherMaterializationRef;
    if (!watcher || watcher.pluginId !== params.input.eventRef.pluginId) {
        throw new AutomationValidationError(
            "Automation Event watcher must use the Event's declaring plugin",
        );
    }
    const materialization = await params.tx.pluginMachineMaterialization.findUnique({
        where: {
            machineId_materializationId: {
                machineId: watcher.machineId,
                materializationId: watcher.materializationId,
            },
        },
        select: {
            accountId: true,
            pluginId: true,
            version: true,
            serverIdentityId: true,
        },
    });
    const ownedMachine = await params.tx.machine.findFirst({
        where: { accountId: params.accountId, id: watcher.machineId },
        select: { installationId: true },
    });
    let watcherAccountId = params.accountId;
    let installationId = ownedMachine?.installationId;
    if (!ownedMachine) {
        if (!params.allowSharedEnvironmentWatcher) {
            throw new AutomationEventWatcherCurrentnessError(AUTOMATION_EVENT_WATCHER_NOT_OWNED);
        }
        const admission = await resolveMachineAdmissionInTx(params.tx, {
            actorAccountId: params.accountId, machineId: watcher.machineId, requiredRole: 'use',
        });
        if (admission.kind !== 'admitted') {
            throw new AutomationEventWatcherCurrentnessError(
                isMachineAdmissionDenialAfterAccess(admission) ? admission.code : AUTOMATION_EVENT_WATCHER_NOT_OWNED,
            );
        }
        watcherAccountId = admission.custodianAccountId;
        installationId = admission.installationId;
    }
    if (!materialization || materialization.accountId !== watcherAccountId
        || materialization.pluginId !== watcher.pluginId || !installationId) {
        throw new AutomationEventWatcherCurrentnessError();
    }
    const current = await resolveCurrentClaimablePluginMachineMaterializationTx({
        tx: params.tx,
        accountId: watcherAccountId,
        serverIdentityId: materialization.serverIdentityId,
        machineId: watcher.machineId,
        machineInstallationId: installationId,
        materializationId: watcher.materializationId,
        pluginId: watcher.pluginId,
        version: materialization.version,
    });
    if (current.kind !== "current") {
        throw new AutomationEventWatcherCurrentnessError();
    }
    return { transport, watcher, materialization, machine: { installationId } };
}

async function normalizeAutomationPluginEventWriteTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    triggerId: string;
    triggerRevision: number;
    serverIdentityId: string | null;
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1;
    input: AutomationPlainPluginEventWriteInput;
    allowSharedEnvironmentWatcher: boolean;
    hostedPushTransport?: HostedPushTransport;
}>): Promise<NormalizedAutomationPluginEventWrite> {
    const accountCurrentness = params.accountCurrentness
        ?? await fetchAutomationAccountCurrentnessWitnessTx(
            params.tx,
            params.accountId,
        );
    if (!accountCurrentness || accountCurrentness.mode !== "plain") {
        throw new AutomationStoredContentReadError("modeMismatch");
    }
    if (params.hostedPushTransport) {
        return {
            eventRef: params.input.eventRef,
            sourceContractVersion: params.input.sourceContractVersion,
            definition: createAutomationPluginEventTriggerDefinitionV1(params.input),
            observationTransport: 'durablePush',
            webhookEndpointId: params.hostedPushTransport.webhookEndpointId,
            webhookRoutingSourceInstanceId: params.hostedPushTransport.webhookRoutingSourceInstanceId,
        };
    }
    const { transport, watcher, materialization, machine } = await admitAutomationEventWatcherTx(params);
    const contribution = await resolveCurrentAutomationEventContributionTx({
        tx: params.tx,
        accountId: materialization.accountId,
        pluginId: params.input.eventRef.pluginId,
        version: materialization.version,
        machineId: watcher.machineId,
        machineInstallationId: machine.installationId,
        eventLocalId: params.input.eventRef.localId,
        sourceContractVersion: params.input.sourceContractVersion,
    });
    if (!contribution.automation.source.supportedObservationTransports.includes(transport.kind)) {
        throw new AutomationValidationError(
            `Automation Event declaration does not support ${transport.kind} observation`,
        );
    }
    if (params.input.subject !== undefined
        && !readAutomationEventSubjectKindsV1(contribution.automation).includes(params.input.subject.kind)) {
        throw new AutomationValidationError('Automation Event declaration does not support the selected subject kind');
    }
    if (params.input.subject?.kind === 'plugin') {
        const subject = params.input.subject;
        const admitted = readPluginAutomationSubjectV1({ ...subject,
            subjectKinds: (contribution.subjectKinds ?? []).map(definition => ({ pluginId: params.input.eventRef.pluginId, definition })),
        });
        if (!admitted.ok || !isPluginAutomationEventSubjectV1(admitted.subject, {
            pluginId: params.input.eventRef.pluginId, subjectProjections: contribution.automation.subjects,
        })) {
            throw new AutomationValidationError(admitted.ok ? 'subject_kind_unavailable' : admitted.code);
        }
    }
    let validatesSourceConfig: ReturnType<typeof compilePluginJsonSchema>;
    try {
        validatesSourceConfig = compilePluginJsonSchema(
            contribution.automation.source.sourceConfigSchema,
        );
    } catch {
        throw new AutomationValidationError(
            "Automation Event source configuration schema is invalid",
        );
    }
    if (!isValidPluginJsonSchemaValue(validatesSourceConfig, params.input.sourceConfig)) {
        const issue = readRetainedAccountSelectionIssue(contribution.automation.source.sourceConfigSchema,
            contribution.automation.source.connectedAccountPurposeBindings, params.input.sourceConfig);
        if (issue) throw new AutomationValidationError(issue.message);
        throw new AutomationValidationError(
            "Automation Event source configuration does not match its declaration",
        );
    }
    const filterValidation = validateAutomationEventFilterAgainstPayloadSchemaV1({
        filter: params.input.filter,
        payloadSchema: contribution.payloadSchema,
    });
    if (filterValidation.kind !== "valid") {
        throw new AutomationEventFilterValidationError(filterValidation.issue);
    }
    const base = {
        eventRef: params.input.eventRef,
        sourceContractVersion: params.input.sourceContractVersion,
        definition: createAutomationPluginEventTriggerDefinitionV1(params.input),
    } as const;
    if (transport.kind === "checkpointedPull" || transport.kind === "socket") {
        const managedSource = readSep3415ManagedWebhookSourceV1(params.input.eventRef, params.input.sourceConfig);
        if (managedSource) {
            if (!readCurrentAutomationEventDurablePushWebhookContributionV1(contribution)) {
                throw new AutomationValidationError("Automation Event declaration does not support durable push");
            }
            const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(managedSource);
            if (sourceInstanceId !== params.input.sourceInstanceId) {
                throw new AutomationValidationError("mcp_webhook_source_identity_mismatch");
            }
            if (readPrivateDeploymentBrokerOrigin()) {
                throw new AutomationValidationError("broker_operation_unavailable");
            }
            const { endpointId } = await stageManagedSep3415WebhookEndpointTx(params.tx, {
                accountId: params.accountId, triggerId: params.triggerId, triggerRevision: params.triggerRevision,
                sourceInstanceId, saveFingerprint: fingerprintManagedSep3415WebhookWatcher(transport),
                target: { machineId: watcher.machineId, installationId: machine.installationId,
                    materializationId: watcher.materializationId, pluginVersion: materialization.version },
            });
            return { ...base, observationTransport: "durablePush", webhookEndpointId: endpointId,
                webhookRoutingSourceInstanceId: sourceInstanceId };
        }
        return {
            ...base,
            observationTransport: transport.kind,
            watcherMachineId: watcher.machineId,
            watcherMachineInstallationId: machine.installationId,
            watcherPluginId: watcher.pluginId,
            watcherMaterializationId: watcher.materializationId,
        };
    }
    const webhookContribution = await resolveAutomationEventDurablePushWebhookContributionTx({
        tx: params.tx, accountId: params.accountId, event: contribution, webhookEndpointId: transport.webhookEndpointId,
    });
    if (!webhookContribution || !transport.endpointMaterializationRef || params.serverIdentityId === null) {
        throw new AutomationValidationError(
            "Automation Event declaration does not support durable push",
        );
    }
    // AUTO-19: the endpoint is persisted only after the single canonical
    // webhook correspondence owner returns `ready` inside this transaction.
    // The webhook contribution comes from the current declarations, never
    // from authoring input.
    const correspondence = await checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
        tx: params.tx,
        serverIdentityId: params.serverIdentityId,
        accountId: params.accountId,
        input: {
            webhookEndpointId: transport.webhookEndpointId,
            webhookContribution,
            targetMaterialization: transport.endpointMaterializationRef,
            sourceInstanceId: transport.webhookRoutingSourceInstanceId,
            setup: transport.setup,
        },
    });
    if (correspondence.kind !== "ready") {
        throw new AutomationValidationError(
            "Automation Event durable-push endpoint is not in correspondence",
        );
    }
    return {
        ...base,
        observationTransport: "durablePush",
        webhookEndpointId: correspondence.webhookEndpointId,
        webhookRoutingSourceInstanceId: transport.webhookRoutingSourceInstanceId,
    };
}

async function normalizeEncryptedAutomationPluginEventWriteTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    serverIdentityId: string | null;
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1;
    input: AutomationPluginEventEncryptedDefinitionTrigger & { enabled: boolean };
    allowSharedEnvironmentWatcher: boolean;
    hostedPushTransport?: HostedPushTransport;
    now: Date;
}>): Promise<Readonly<{
    sourceSelectorId: string;
    sourceContractVersion: number;
    subjectKind: string | null;
    subjectKey: string | null;
    observationTransport: "checkpointedPull" | "durablePush" | "socket";
    webhookEndpointId: string | null;
    observationStartsAt: Date | null;
    watcherMachineId: string | null;
    watcherMachineInstallationId: string | null;
    watcherPluginId: string | null;
    watcherMaterializationId: string | null;
    definitionEnvelope: string;
}>> {
    const currentness = params.accountCurrentness
        ?? await fetchAutomationAccountCurrentnessWitnessTx(
            params.tx,
            params.accountId,
        );
    if (!currentness) throw new AutomationValidationError("Automation Account is not current");
    if (currentness.mode !== "e2ee") {
        throw new AutomationStoredContentReadError("modeMismatch");
    }
    const binding = {
        v: 1 as const,
        automationId: params.automationId,
        triggerId: AutomationTriggerIdSchema.parse(params.triggerId),
        triggerRevision: params.triggerRevision,
        triggerKind: "pluginEvent" as const,
        eventRef: params.input.eventRef,
        sourceSelectorId: params.input.sourceSelectorId,
    };
    const definitionEnvelope = JSON.stringify(params.input.triggerDefinitionEnvelope);
    if (validateAutomationTriggerDefinitionEnvelopeOuterForMode({
        raw: definitionEnvelope,
        mode: currentness.mode,
        binding,
    }).kind !== "available") {
        throw new AutomationStoredContentReadError("contentInvalid");
    }

    if (params.hostedPushTransport) {
        return {
            sourceSelectorId: params.input.sourceSelectorId,
            sourceContractVersion: params.input.sourceContractVersion,
            subjectKind: params.input.subjectKind ?? null,
            subjectKey: params.input.subjectKey ?? null,
            ...automationPluginEventTransportColumns({
                observationTransport: 'durablePush',
                webhookEndpointId: params.hostedPushTransport.webhookEndpointId,
            }, params.now),
            definitionEnvelope,
        };
    }
    const { transport, watcher, materialization, machine } = await admitAutomationEventWatcherTx(params);
    const contribution = await resolveCurrentAutomationEventContributionTx({
        tx: params.tx,
        accountId: materialization.accountId,
        pluginId: params.input.eventRef.pluginId,
        version: materialization.version,
        machineId: watcher.machineId,
        machineInstallationId: machine.installationId,
        eventLocalId: params.input.eventRef.localId,
        sourceContractVersion: params.input.sourceContractVersion,
    });
    if (!contribution.automation.source.supportedObservationTransports.includes(transport.kind)) {
        throw new AutomationValidationError("Automation Event declaration does not support the selected transport");
    }
    if (params.input.subjectKind !== undefined
        && !readAutomationEventSubjectKindsV1(contribution.automation).some(kind => kind === params.input.subjectKind)) {
        throw new AutomationValidationError('Automation Event declaration does not support the selected subject kind');
    }
    if (transport.kind === "checkpointedPull" || transport.kind === "socket") {
        const managedSource = params.input.managedSep3415Webhook;
        if (managedSource) {
            if (params.input.eventRef.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1
                || !readCurrentAutomationEventDurablePushWebhookContributionV1(contribution)) {
                throw new AutomationValidationError("Automation Event declaration does not support durable push");
            }
            const privateVerifier = Boolean(readPrivateDeploymentBrokerOrigin());
            if (privateVerifier && !managedSource.enrollPrivateVerifier) {
                throw new AutomationValidationError('broker_signer_unavailable');
            }
            const { endpointId } = await stageManagedSep3415WebhookEndpointTx(params.tx, {
                accountId: params.accountId, triggerId: params.triggerId, triggerRevision: params.triggerRevision,
                privateVerifier, sourceInstanceId: managedSource.sourceInstanceId,
                saveFingerprint: fingerprintManagedSep3415WebhookWatcher(transport, managedSource.sourceInstanceId),
                target: { machineId: watcher.machineId, installationId: machine.installationId,
                    materializationId: watcher.materializationId, pluginVersion: materialization.version },
            });
            return {
                sourceSelectorId: params.input.sourceSelectorId,
                sourceContractVersion: params.input.sourceContractVersion,
                subjectKind: params.input.subjectKind ?? null,
                subjectKey: params.input.subjectKey ?? null,
                observationTransport: "durablePush",
                webhookEndpointId: endpointId,
                observationStartsAt: params.now,
                watcherMachineId: null,
                watcherMachineInstallationId: null,
                watcherPluginId: null,
                watcherMaterializationId: null,
                definitionEnvelope,
            };
        }
        return {
            sourceSelectorId: params.input.sourceSelectorId,
            sourceContractVersion: params.input.sourceContractVersion,
            subjectKind: params.input.subjectKind ?? null,
            subjectKey: params.input.subjectKey ?? null,
            observationTransport: transport.kind,
            webhookEndpointId: null,
            observationStartsAt: null,
            watcherMachineId: watcher.machineId,
            watcherMachineInstallationId: machine.installationId,
            watcherPluginId: watcher.pluginId,
            watcherMaterializationId: watcher.materializationId,
            definitionEnvelope,
        };
    }
    const webhookContribution = await resolveAutomationEventDurablePushWebhookContributionTx({
        tx: params.tx, accountId: params.accountId, event: contribution, webhookEndpointId: transport.webhookEndpointId,
    });
    if (!webhookContribution || !transport.endpointMaterializationRef || params.serverIdentityId === null) {
        throw new AutomationValidationError("Automation Event declaration does not support durable push");
    }
    const correspondence = await checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
        tx: params.tx,
        serverIdentityId: params.serverIdentityId,
        accountId: params.accountId,
        input: {
            webhookEndpointId: transport.webhookEndpointId,
            webhookContribution,
            targetMaterialization: transport.endpointMaterializationRef,
            sourceInstanceId: transport.webhookRoutingSourceInstanceId,
            setup: transport.setup,
        },
    });
    if (correspondence.kind !== "ready") {
        throw new AutomationValidationError("Automation Event durable-push endpoint is not in correspondence");
    }
    return {
        sourceSelectorId: params.input.sourceSelectorId,
        sourceContractVersion: params.input.sourceContractVersion,
        subjectKind: params.input.subjectKind ?? null,
        subjectKey: params.input.subjectKey ?? null,
        observationTransport: "durablePush",
        webhookEndpointId: correspondence.webhookEndpointId,
        observationStartsAt: params.now,
        watcherMachineId: null,
        watcherMachineInstallationId: null,
        watcherPluginId: null,
        watcherMaterializationId: null,
        definitionEnvelope,
    };
}

/**
 * Sole owner of the transport-discriminated Automation trigger columns. The
 * four watcher columns and the endpoint columns are mutually exclusive, so
 * every writer sets the whole group here rather than patching one arm.
 */
async function resolveAutomationDurablePushServerIdentityId(
    input: Pick<Extract<AutomationTriggerDefinitionInput, { kind: "pluginEvent" }>, "observationTransport"> | null | undefined,
): Promise<string | null> {
    return input?.observationTransport.kind === "durablePush"
        ? await getOrCreateServerIdentityId()
        : null;
}

function automationPluginEventTransportColumns(
    event: Pick<Extract<NormalizedAutomationPluginEventWrite, { observationTransport: 'durablePush' }>, 'observationTransport' | 'webhookEndpointId'>
        | Extract<NormalizedAutomationPluginEventWrite, { observationTransport: 'checkpointedPull' | 'socket' }>,
    now: Date,
    retainedObservationStartsAt: Date | null = null,
): Readonly<{
    observationTransport: "checkpointedPull" | "durablePush" | "socket";
    webhookEndpointId: string | null;
    observationStartsAt: Date | null;
    watcherMachineId: string | null;
    watcherMachineInstallationId: string | null;
    watcherPluginId: string | null;
    watcherMaterializationId: string | null;
}> {
    if (event.observationTransport === "checkpointedPull" || event.observationTransport === "socket") {
        return {
            observationTransport: event.observationTransport,
            webhookEndpointId: null,
            observationStartsAt: null,
            watcherMachineId: event.watcherMachineId,
            watcherMachineInstallationId: event.watcherMachineInstallationId,
            watcherPluginId: event.watcherPluginId,
            watcherMaterializationId: event.watcherMaterializationId,
        };
    }
    return {
        observationTransport: "durablePush",
        webhookEndpointId: event.webhookEndpointId,
        observationStartsAt: retainedObservationStartsAt ?? now,
        watcherMachineId: null,
        watcherMachineInstallationId: null,
        watcherPluginId: null,
        watcherMaterializationId: null,
    };
}

function sealPlainAutomationPluginEventDefinition(params: Readonly<{
    automationId: string;
    triggerId: string;
    triggerRevision: number;
    sourceSelectorId: string;
    event: NormalizedAutomationPluginEventWrite;
}>): string {
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(
        params.sourceSelectorId,
    );
    return JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: "plain",
        binding: {
            v: 1,
            automationId: params.automationId,
            triggerId: AutomationTriggerIdSchema.parse(params.triggerId),
            triggerRevision: params.triggerRevision,
            triggerKind: "pluginEvent",
            eventRef: params.event.eventRef,
            sourceSelectorId,
        },
        definition: params.event.definition,
    }));
}

function readPlainAutomationPrivateTriggerDefinition(
    automation: Pick<AutomationListItem, "id" | "templateVersion">,
    trigger: AutomationTriggerItem,
) {
    const binding = readAutomationTriggerDefinitionBinding({
        automationId: automation.id,
        triggerId: trigger.id,
        triggerRevision: trigger.revision,
        triggerKind: trigger.kind,
        triggerEventPluginId: trigger.eventPluginId,
        triggerEventLocalId: trigger.eventLocalId,
        triggerSourceSelectorId: trigger.sourceSelectorId,
    });
    if (!binding || trigger.definitionEnvelope == null) {
        throw new AutomationValidationError(
            "Automation Event private definition is unavailable",
        );
    }
    let envelope: unknown;
    try {
        envelope = JSON.parse(trigger.definitionEnvelope);
    } catch {
        throw new AutomationValidationError(
            "Automation Event private definition is unavailable",
        );
    }
    const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: "plain",
        binding,
        envelope,
    });
    if (opened.kind !== "available") {
        throw new AutomationValidationError(
            "Automation Event private definition is unavailable",
        );
    }
    return opened.definition;
}

export function readPlainAutomationPluginEventDefinition(
    automation: Pick<AutomationListItem, "id" | "templateVersion">,
    trigger: AutomationTriggerItem,
): ReturnType<typeof AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse> {
    const parsed = AutomationEventTriggerDefinitionStoredPayloadV1Schema.safeParse(
        readPlainAutomationPrivateTriggerDefinition(automation, trigger),
    );
    if (!parsed.success) {
        throw new AutomationValidationError(
            "Automation Event private definition is unavailable",
        );
    }
    return parsed.data;
}

function automationPluginEventCreateTransportMatches(
    existing: AutomationTriggerItem,
    requested: AutomationPluginEventDefinitionTriggerInput,
    settledWebhookFingerprints: ReadonlyMap<string, string>,
): boolean {
    const transport = requested.observationTransport;
    if (transport.kind === "checkpointedPull" || transport.kind === "socket") {
        if (existing.observationTransport === "durablePush" && existing.webhookEndpointId) {
            if ('triggerDefinitionEnvelope' in requested && !requested.managedSep3415Webhook) return false;
            return settledWebhookFingerprints.get(existing.webhookEndpointId) === fingerprintManagedSep3415WebhookWatcher(
                transport, 'triggerDefinitionEnvelope' in requested ? requested.managedSep3415Webhook?.sourceInstanceId : undefined,
            );
        }
        return existing.observationTransport === transport.kind
            && existing.webhookEndpointId === null
            && existing.watcherMachineId === transport.watcherMaterializationRef.machineId
            && existing.watcherPluginId === transport.watcherMaterializationRef.pluginId
            && existing.watcherMaterializationId
                === transport.watcherMaterializationRef.materializationId;
    }
    return existing.observationTransport === "durablePush"
        && existing.webhookEndpointId === transport.webhookEndpointId
        && existing.watcherMachineId === null
        && existing.watcherMachineInstallationId === null
        && existing.watcherPluginId === null
        && existing.watcherMaterializationId === null;
}

/** A managed upgrade replaces the Watcher columns. Only mutation replays need its saved intent. */
function readSettledAutomationWebhookFingerprintsTx(
    tx: Tx, accountId: string,
    comparisons: ReadonlyArray<Readonly<{
        existing: AutomationTriggerItem | undefined;
        requested: AutomationTriggerDefinition | AutomationTriggerDefinitionInput | undefined;
    }>>,
) {
    const endpointIds = comparisons.flatMap(({ existing, requested }) =>
        requested?.kind === "pluginEvent" && requested.observationTransport.kind !== "durablePush"
        && existing?.eventPluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1 && existing.observationTransport === "durablePush"
        && existing.deletedAt === null && existing.webhookEndpointId ? [existing.webhookEndpointId] : []);
    return readManagedSep3415WebhookSaveFingerprintsTx(tx, accountId, endpointIds);
}

type AutomationTriggerCreateSemanticInput = Readonly<{
    triggerId: string;
    trigger: AutomationTriggerDefinitionInput;
}>;

/**
 * Compares only the canonical persisted meaning of a client-identified
 * trigger create. Transient setup/currentness proof is deliberately excluded:
 * it authorized the first commit but is not a second definition owner.
 */
function automationTriggerInputMatches(params: Readonly<{
    automation: Pick<AutomationListItem, "id" | "templateVersion" | "scopeSessionId">;
    existing: AutomationTriggerItem;
    requested: AutomationTriggerCreateSemanticInput;
    settledWebhookFingerprints: ReadonlyMap<string, string>;
}>, mode: 'create' | 'edit' = 'edit'): boolean {
    const { existing, requested } = params;
    if (existing.deletedAt !== null || !automationTriggerMatchesReplayState(existing, requested, mode)) return false;

    if (requested.trigger.kind === "schedule") {
        const envelope = existing.schedulePolicyEnvelope ?? null;
        const { overlapPolicy } = decodeScheduleTriggerPolicyEnvelopeV1(envelope);
        // Keep the stored SQL envelope's exactness check at the persistence boundary.
        if (envelope !== encodeScheduleTriggerPolicyEnvelopeV1({ overlapPolicy }, envelope)) return false;
        return (requested.trigger.chartRef === undefined && mode === "edit"
            || sameAutomationCheckChartRef(projectAutomationCheckChartRef(existing), requested.trigger.chartRef))
            && automationScheduleTriggerMatchesReplay(
            existing, resolveTriggerDefinitionScheduleDbFields(requested.trigger.schedule),
            overlapPolicy, requested.trigger.overlapPolicy,
        );
    }
    if (requested.trigger.kind === "sessionLifecycle") {
        const { enabled: _enabled, ...definition } = requested.trigger;
        const structural = 'triggerDefinitionEnvelope' in definition
            ? (({ triggerDefinitionEnvelope: _envelope, ...header }) => header)(definition)
            : projectAutomationSessionLifecycleStructuralTrigger(definition);
        return automationSessionLifecycleConfigurationsEqual(existing, structural)
            && (!('triggerDefinitionEnvelope' in definition)
                || pluginJsonValuesEqual(JSON.parse(existing.definitionEnvelope ?? 'null'), definition.triggerDefinitionEnvelope));
    }
    if (requested.trigger.kind === "runLifecycle") {
        return createCanonicalJsonSigningInput(decodeAutomationRunLifecycleConfiguration(existing))
            === createCanonicalJsonSigningInput({ kind: "runLifecycle", source: requested.trigger.source, condition: requested.trigger.condition });
    }
    if (requested.trigger.kind === "action") {
        try {
            const { enabled: _enabled, ...definition } = requested.trigger;
            if ('consentFor' in definition) return pluginJsonValuesEqual(decodeAutomationActionTriggerConfiguration(existing), definition);
            return 'triggerDefinitionEnvelope' in definition
                ? pluginJsonValuesEqual(JSON.parse(existing.definitionEnvelope ?? 'null'), definition.triggerDefinitionEnvelope)
                    && pluginJsonValuesEqual(decodeAutomationActionTriggerConfiguration(existing),
                        (({ triggerDefinitionEnvelope: _envelope, ...structural }) => structural)(definition))
                : pluginJsonValuesEqual(readPlainAutomationPrivateTriggerDefinition(params.automation, existing), definition);
        } catch { return false; }
    }
    if (requested.trigger.kind === "prComment" || requested.trigger.kind === "ciFailed") {
        if (existing.sourceSessionId !== params.automation.scopeSessionId || !existing.definitionEnvelope) return false;
        if ((existing.watchDeadline?.scheduledAt.getTime() ?? null) !== (requested.trigger.deadline?.scheduledAt ?? null)) return false;
        try {
            return "triggerDefinitionEnvelope" in requested.trigger
                ? pluginJsonValuesEqual(JSON.parse(existing.definitionEnvelope), requested.trigger.triggerDefinitionEnvelope)
                : pluginJsonValuesEqual(readPlainAutomationPrivateTriggerDefinition(params.automation, existing),
                    projectAutomationPullRequestTriggerDefinitionV1(requested.trigger));
        } catch { return false; }
    }
    if (requested.trigger.kind !== "pluginEvent") return false;
    if ("homeViewCheck" in requested.trigger) {
        const stored = readStoredHomeViewCheckTrigger(existing.definitionEnvelope);
        return isHomeViewCheckTrigger(existing) && stored !== null
            && existing.sourceSelectorId === requested.trigger.sourceSelectorId
            && pluginJsonValuesEqual(stored.homeViewCheck, requested.trigger.homeViewCheck);
    }
    if (
        existing.eventPluginId !== requested.trigger.eventRef.pluginId
        || existing.eventLocalId !== requested.trigger.eventRef.localId
        || existing.sourceContractVersion !== requested.trigger.sourceContractVersion
        || !automationPluginEventCreateTransportMatches(existing, requested.trigger, params.settledWebhookFingerprints)
        || existing.definitionEnvelope == null
    ) return false;

    if ("triggerDefinitionEnvelope" in requested.trigger) {
        if (existing.sourceSelectorId !== requested.trigger.sourceSelectorId) return false;
        try {
            return pluginJsonValuesEqual(
                JSON.parse(existing.definitionEnvelope),
                requested.trigger.triggerDefinitionEnvelope,
            );
        } catch {
            return false;
        }
    }

    try {
        return pluginJsonValuesEqual(
            readPlainAutomationPluginEventDefinition(params.automation, existing),
            createAutomationPluginEventTriggerDefinitionV1(requested.trigger),
        );
    } catch {
        return false;
    }
}

function automationTriggerMatchesCreateInput(params: Parameters<typeof automationTriggerInputMatches>[0]): boolean {
    return automationTriggerInputMatches(params, 'create');
}

type AutomationTriggerMutationPatch = Pick<
    Extract<AutomationDefinitionReconcileRequest["triggers"][number], { kind: "existing" }>,
    "enabled" | "trigger" | "triggerDefinitionEnvelope"
>;

function automationTriggerPatchMatches(
    automation: Parameters<typeof automationTriggerInputMatches>[0]["automation"],
    existing: AutomationTriggerItem,
    patch: AutomationTriggerMutationPatch,
    settledWebhookFingerprints: ReadonlyMap<string, string>,
): boolean {
    const enabled = patch.enabled ?? existing.enabled;
    if (patch.trigger) return automationTriggerInputMatches({ automation, existing, settledWebhookFingerprints,
        requested: { triggerId: existing.id, trigger: { ...patch.trigger, enabled } } });
    return enabled === existing.enabled && patch.triggerDefinitionEnvelope === undefined;
}

function automationTriggerPatchOnlyDisables(
    patch: AutomationTriggerMutationPatch,
): boolean {
    return patch.enabled === false && patch.trigger === undefined && patch.triggerDefinitionEnvelope === undefined;
}

function automationDispatchChanges(
    input: Pick<AutomationPatchInput, "priority" | "maxConcurrentRuns">,
    existing?: Pick<AutomationListItem, "priority" | "maxConcurrentRuns">,
) {
    const priority = input.priority === undefined ? undefined : input.priority === 'high' ? 1 : null;
    return {
        ...(priority !== undefined && priority !== (existing?.priority ?? null) ? { priority } : {}),
        ...(input.maxConcurrentRuns !== undefined && input.maxConcurrentRuns !== (existing?.maxConcurrentRuns ?? null)
            ? { maxConcurrentRuns: input.maxConcurrentRuns } : {}),
    };
}

async function publishRaisedAutomationRuleCapInTx(tx: Tx, params: Readonly<{
    accountId: string; before: AutomationListItem; after: AutomationListItem; cursor: AccountChangePublication;
}>): Promise<void> {
    const previous = params.before.maxConcurrentRuns;
    const next = params.after.maxConcurrentRuns;
    if (previous != null && (next == null || next > previous)) {
        await publishQueuedAutomationRuleMachineWakesInTx(tx, { accountId: params.accountId, automationId: params.after.id,
            cursor: params.cursor, capRaised: true });
    }
}

/** The stored form of a Cloud Growth target. */
function projectCloudGrowthTarget(target: AutomationCloudGrowthTarget) {
    const social = target.jobKind === 'social_publish' ? target : null;
    return {
        cloudSiteId: target.siteId, cloudJobKind: target.jobKind,
        cloudScheduledPostId: social ? social.scheduledPostId : null,
        cloudTeamId: social ? social.teamId : null,
        cloudGrowthTarget: target.jobKind !== 'social_publish' ? target
            : target.additionalScheduledPostIds ? { additionalScheduledPostIds: target.additionalScheduledPostIds } : null,
    };
}

function automationMatchesCloudGrowthTarget(existing: AutomationListItem, target: AutomationCloudGrowthTarget | undefined): boolean {
    if (!target) return existing.cloudGrowthTarget === null && existing.cloudSiteId === null;
    const { cloudGrowthTarget, ...columns } = projectCloudGrowthTarget(target);
    if (existing.cloudSiteId !== columns.cloudSiteId || existing.cloudJobKind !== columns.cloudJobKind
        || existing.cloudScheduledPostId !== columns.cloudScheduledPostId || existing.cloudTeamId !== columns.cloudTeamId
        || createCanonicalJsonSigningInput(existing.cloudGrowthTarget) !== createCanonicalJsonSigningInput(cloudGrowthTarget)) return false;
    if (target.jobKind !== 'social_publish') return true;

    const stored = StoredCloudMediaHandoffsSchema.safeParse(existing.cloudMediaHandoffs ?? []);
    return stored.success && pluginJsonValuesEqual(stored.data.map(({ handoff }) => handoff), target.mediaHandoffs ?? []);
}

async function automationMatchesCurrentCreateInput(
    tx: Tx,
    existing: AutomationListItem,
    requested: AutomationCurrentUpsertInput,
    retiredComposer = false,
): Promise<boolean> {
    const serialized = requested.observationOnly !== undefined
        ? { kind: "available" as const, serialized: createCanonicalJsonSigningInput(requested.observationOnly) }
        : requested.executionRecipe.v === 1
            ? serializeAutomationStoredDefinitionExecutionRecipeV1(requested.executionRecipe)
            : serializeAutomationStoredWorkflowDefinitionRecipeV2(requested.executionRecipe);
    if (serialized.kind !== "available") return false;
    if (retiredComposer) {
        const [stored] = existing.triggers;
        const [asked] = requested.triggers;
        return existing.workflowDefinitionId === requested.workflowDefinitionId
            && existing.scopeSessionId === (requested.scopeSessionId ?? null)
            && existing.templateCiphertext === serialized.serialized
            && existing.triggers.length === 1 && requested.triggers.length === 1
            && stored?.id === asked?.triggerId && stored?.kind === 'schedule' && stored.scheduleKind === 'once'
            && asked?.trigger.kind === 'schedule' && asked.trigger.schedule.kind === 'once'
            && stored.scheduledAt?.getTime() === asked.trigger.schedule.scheduledAt;
    }
    if (
        !automationCreateHeaderMatches(existing, { ...requested, ...composerDefinitionDisplay(requested.workflowDefinitionId) })
        || existing.templateCiphertext !== serialized.serialized
        || existing.cloudDataViewId !== (requested.cloudDataView?.dataViewId ?? null)
        || existing.cloudDataViewRevision !== (requested.cloudDataView?.revision ?? null)
        || !automationMatchesCloudGrowthTarget(existing, requested.cloudGrowth)
    ) return false;

    const triggersById = new Map(existing.triggers.map((trigger) => [trigger.id, trigger] as const));
    const settledWebhookFingerprints = await readSettledAutomationWebhookFingerprintsTx(tx, existing.accountId, requested.triggers.map(trigger => ({
        existing: triggersById.get(trigger.triggerId), requested: trigger.trigger,
    })));
    return requested.triggers.every((trigger) => {
        const stored = triggersById.get(trigger.triggerId);
        return stored !== undefined && automationTriggerMatchesCreateInput({
            automation: existing,
            existing: stored,
            requested: trigger,
            settledWebhookFingerprints,
        });
    });
}

async function tryRejoinAutomationCreateTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    authentication?: DeploymentAuthentication;
    input: AutomationCurrentUpsertInput;
    skipLocks?: boolean;
    termsAcceptance?: HostedTermsAcceptance;
    accountFence?: Extract<AccountEncryptionTransitionFenceResult, { status: "ready" }>;
}>): Promise<AutomationListItem | null> {
    if (!params.skipLocks) {
        await lockAutomationDeploymentEnvironmentInTx(params.tx, { automationId: params.input.automationId,
            deploymentEnvironment: params.input.observationOnly?.deploymentEnvironment
                ?? (params.input.executionRecipe?.v === 2 ? params.input.executionRecipe.deploymentEnvironment : undefined) });
        await acquireWorkflowPublicationLocksInTx(params.tx, { accountId: params.accountId,
            automationIds: [params.input.automationId],
            sourceTriggerWhere: { automationId: params.input.automationId },
            ...requestedLifecycleSourceScope(params.input.triggers.map(item => item.trigger), params.input.scopeSessionId),
            machineIds: (params.input.assignments ?? []).map(assignment => assignment.machineId),
        });
    }
    const fence = params.accountFence ?? await acquireAccountEncryptionTransitionFenceInTx(
        params.tx,
        params.accountId, "content",
    );
    if (fence.status !== "ready") {
        throw new AutomationStoredContentReadError("contentInvalid");
    }
    const row = await params.tx.automation.findFirst({
        where: visibleAutomationWhere({
            accountId: params.accountId,
            automationId: params.input.automationId,
            includeDeleted: isAutomationComposerPurposeV1(params.input.workflowDefinitionId),
        }),
        select: { ...automationListItemSelect, deletedAt: true },
    });
    if (!row) return null;
    const { deletedAt, ...definition } = row;
    const existing = projectAutomationPullRequestWatches(definition as AutomationListItem);
    if (!await automationMatchesCurrentCreateInput(params.tx, existing, params.input, deletedAt !== null)) {
        throw new AutomationDefinitionCreateConflictError();
    }
    if (deletedAt !== null) {
        const assignments = params.input.assignments ?? [];
        const [assignment] = assignments;
        if (assignments.length !== 1 || !assignment || assignment.enabled === false) {
            throw new AutomationDefinitionCreateConflictError();
        }
        const completedRun = await params.tx.automationRun.findFirst({
            where: {
                accountId: params.accountId, automationId: existing.id, state: "succeeded",
                claimedByMachineId: assignment.machineId,
            },
            select: { id: true },
        });
        if (!completedRun) throw new AutomationDefinitionCreateConflictError();
        return existing;
    }
    await assertPlainHostedDataViewDeliveryInTx(params.tx, {
        accountId: params.accountId, accountMode: fence.account.currentness.encryptionMode,
        target: params.input.cloudDataView, observation: params.input.observationOnly,
    });
    const requestedGrant = params.input.restrictedArmingGrant;
    if (requestedGrant) {
        const { armedWorkflowGrant } = await params.tx.automation.findUniqueOrThrow({
            where: { id: existing.id }, select: { armedWorkflowGrant: true },
        });
        if (armedWorkflowGrant === null) throw new AutomationDefinitionCreateConflictError();
        const expected = await prepareArmedWorkflowGrantInTx(params.tx, {
            accountId: params.accountId, automationId: existing.id, enabled: existing.enabled,
            scopeSessionId: existing.scopeSessionId, templateCiphertext: existing.templateCiphertext,
            templateVersion: existing.templateVersion, grant: requestedGrant,
            cloudDataView: params.input.cloudDataView, termsAcceptance: params.termsAcceptance, retainedGrant: armedWorkflowGrant,
            assignments: existing.assignments,
        });
        if (createCanonicalJsonSigningInput(armedWorkflowGrant) !== createCanonicalJsonSigningInput(expected)) {
            throw new AutomationDefinitionCreateConflictError();
        }
    }
    await admitAutomationDeploymentEnvironmentInTx(params.tx, { accountId: params.accountId, existing,
        deploymentEnvironment: params.input.observationOnly?.deploymentEnvironment
            ?? (params.input.executionRecipe?.v === 2 ? params.input.executionRecipe.deploymentEnvironment : undefined), authentication: params.authentication });
    return existing;
}

async function tryRejoinAutomationTriggerCreateTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    request: AutomationTriggerCreateSemanticInput;
}>): Promise<Readonly<{
    rejoined: AutomationListItem | null;
    automation: AutomationListItem | null;
    accountFence: Extract<AccountEncryptionTransitionFenceResult, { status: "ready" }> | null;
    environmentController: Awaited<ReturnType<typeof admitAutomationDeploymentMutationInTx>>;
}>> {
    const environmentController = await admitAutomationDeploymentMutationInTx(params.tx, params);
    await acquireWorkflowPublicationLocksInTx(params.tx, { accountId: params.accountId,
        automationIds: [params.automationId],
        runWhere: queuedArmedWorkflowRunsWhere(params.accountId, params.automationId),
        ...requestedLifecycleSourceScope([params.request.trigger]),
        sourceTriggerWhere: { automationId: params.automationId } }, { intent: "exclusive" });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(
        params.tx,
        params.accountId, "exclusive",
    );
    if (fence.status !== "ready") return { rejoined: null, automation: null, accountFence: null, environmentController };
    const automation = await loadAutomationTx(params.tx, {
        accountId: params.accountId,
        automationId: params.automationId,
        lockForMutation: true,
    });
    if (!automation) return { rejoined: null, automation: null, accountFence: fence, environmentController };
    const existing = await params.tx.automationTrigger.findUnique({
        where: { id: params.request.triggerId },
        select: automationTriggerSelect,
    }) as AutomationTriggerItem | null;
    if (!existing) return { rejoined: null, automation, accountFence: fence, environmentController };
    if (existing.automationId !== automation.id) throw new AutomationTriggerCreateConflictError();
    const projected = automation.triggers.find(trigger => trigger.id === existing.id) ?? existing;
    const settledWebhookFingerprints = await readSettledAutomationWebhookFingerprintsTx(params.tx, params.accountId,
        [{ existing: projected, requested: params.request.trigger }]);
    if (!automationTriggerMatchesCreateInput({ automation, existing: projected, requested: params.request, settledWebhookFingerprints })) {
        throw new AutomationTriggerCreateConflictError();
    }
    return { rejoined: automation, automation, accountFence: fence, environmentController };
}

/**
 * An event source status row is keyed by the exact trigger identity a reporter
 * observed, and the V3 projection only ever reads the Automation's current
 * identity. Changing the event, the selector, or the trigger kind therefore
 * makes every row under the previous key permanently unreachable, so the change
 * that superseded them removes them here. There is no age rule: exact
 * currentness is the proof, and these rows are a projection of reporter
 * observations rather than durable history.
 */
function notifyDetachedWebhookConsumerAfterTx(
    tx: Tx,
    consumer: DeletedManagedWebhookConsumer,
    nextEndpointId: Prisma.AutomationTriggerUncheckedUpdateInput["webhookEndpointId"],
    onDeletedWebhookConsumer?: (consumer: DeletedManagedWebhookConsumer) => void,
): void {
    if (consumer.webhookEndpointId && nextEndpointId !== undefined
        && nextEndpointId !== consumer.webhookEndpointId && onDeletedWebhookConsumer) {
        afterTx(tx, () => onDeletedWebhookConsumer(consumer));
    }
}

async function deleteSupersededAutomationEventSourceStatusTx(params: Readonly<{
    tx: Tx;
    triggerId: string;
}>): Promise<void> {
    const current = await params.tx.automationTrigger.findUnique({
        where: { id: params.triggerId },
        select: {
            kind: true,
            deletedAt: true,
            eventPluginId: true,
            eventLocalId: true,
            sourceSelectorId: true,
        },
    });
    const currentKey = current !== null
        && current.deletedAt === null
        && current.kind === "pluginEvent"
        && current.eventPluginId !== null
        && current.eventLocalId !== null
        && current.sourceSelectorId !== null
        ? {
            eventPluginId: current.eventPluginId,
            eventLocalId: current.eventLocalId,
            sourceSelectorId: current.sourceSelectorId,
        }
        : null;
    await params.tx.automationEventSourceStatus.deleteMany({
        where: {
            triggerId: params.triggerId,
            ...(currentKey === null ? {} : { NOT: currentKey }),
        },
    });
}

/** A retained template may mutate only its own single schedule or manual-only state. */
function isRetainedAutomationSingleScheduleDefinition(item: AutomationListItem): boolean {
    const trigger = item.triggers.length === 1 ? item.triggers[0] : undefined;
    const hasSingleSchedule = item.triggers.length === 0
        || (trigger?.kind === "schedule" && trigger.enabled
            && (trigger.scheduleKind === "cron" || trigger.scheduleKind === "interval"));
    if (!hasSingleSchedule || item.targetType === null || item.targetType === "execution_run"
        || parseAutomationStoredDefinitionExecutionRecipeV1(item.templateCiphertext).kind === "available") return false;
    try {
        return normalizeAutomationTemplateEnvelopeStoredRead(JSON.parse(item.templateCiphertext)) !== null;
    } catch {
        return false;
    }
}

function visibleAutomationWhere(params: Readonly<{ accountId: string; automationId: string; includeDeleted?: boolean }>) {
    return {
        id: params.automationId,
        accountId: params.accountId,
        ...publicAutomationVisibility,
        ...(params.includeDeleted ? {} : { deletedAt: null }),
    } satisfies Prisma.AutomationWhereInput;
}

/** Admit a retained spending read for a visible Workflow trigger that can have a limit of its own. */
export async function hasVisibleWorkflowSpendingTriggerInTx(
    tx: Tx, params: Readonly<{ accountId: string; automationId: string; triggerId: string }>,
): Promise<boolean> {
    const trigger = await tx.automationTrigger.findFirst({
        where: {
            id: params.triggerId, automationId: params.automationId, deletedAt: null,
            automation: { ...visibleAutomationWhere(params), cloudJobKind: null },
        },
        select: { kind: true, eventPluginId: true, eventLocalId: true, automation: { select: { scopeSessionId: true } } },
    });
    return trigger !== null && supportsStandaloneWorkflowSpendingLimitV1({
        kind: trigger.kind,
        eventRef: { pluginId: trigger.eventPluginId, localId: trigger.eventLocalId },
    }, trigger.automation.scopeSessionId !== null);
}

function hostedDataViewAutomationTargetWhere(targetIds: string[]) {
    return { cloudJobKind: 'data_view_run', cloudDataViewId: { in: targetIds } } satisfies Prisma.AutomationWhereInput;
}

export async function loadAutomationTx(
    tx: Tx,
    params: {
        accountId: string;
        automationId: string;
        includeDeleted?: boolean;
        lockForMutation?: boolean;
        hostedDataViewIds?: string[];
    },
): Promise<AutomationListItem | null> {
    if (params.lockForMutation) await lockAutomationForMutationInTx(tx, params);
    const row = await tx.automation.findFirst({
        where: {
            ...visibleAutomationWhere(params),
            ...(params.hostedDataViewIds ? hostedDataViewAutomationTargetWhere(params.hostedDataViewIds) : {}),
        },
        select: automationListItemSelect,
    });

    if (!row) return null;
    return projectAutomationPullRequestWatches(row as AutomationListItem);
}

export class AutomationAccountEncryptionMigrationConflictError extends Error {
    constructor(readonly check: string) {
        super(
            "Automation account-encryption migration lost its template-version precondition",
        );
        this.name = "AutomationAccountEncryptionMigrationConflictError";
    }
}

export class AutomationTemplateMutationConflictError
    extends AutomationValidationError {
    constructor() {
        super("Automation template changed during update; retry");
        this.name = "AutomationTemplateMutationConflictError";
    }
}

export class ScheduledMessageClaimedError extends AutomationValidationError {
    readonly code = 'scheduled_message_claimed';

    constructor() {
        super('The computer already claimed the scheduled item');
        this.name = 'ScheduledMessageClaimedError';
    }
}

export class AutomationTriggerMutationConflictError
    extends AutomationValidationError {
    constructor() {
        super("Automation trigger revision no longer matches");
        this.name = "AutomationTriggerMutationConflictError";
    }
}

export class AutomationDefinitionCreateConflictError
    extends AutomationValidationError {
    constructor() {
        super("Automation identity is already bound to a different definition");
        this.name = "AutomationDefinitionCreateConflictError";
    }
}

export class AutomationTriggerCreateConflictError
    extends AutomationValidationError {
    constructor() {
        super("Automation trigger identity is already bound to a different trigger");
        this.name = "AutomationTriggerCreateConflictError";
    }
}

export class AutomationDisabledError extends Error {
    constructor() {
        super("Automation is paused");
        this.name = "AutomationDisabledError";
    }
}

export class AutomationRunTargetUnavailableError extends Error {
    readonly code: string;

    constructor(code = "target_unavailable") {
        super(code);
        this.name = "AutomationRunTargetUnavailableError";
        this.code = code;
    }
}

export type AutomationAccountEncryptionMigrationResult =
    | Readonly<{ status: "applied" }>
    | Readonly<{ status: "not_empty" }>
    | Readonly<{ status: "migration_incomplete" }>
    | Readonly<{ status: "invalid_content"; /** The refusing check, for the log. */ check: string }>
    | Readonly<{ status: "workflow_admission_approval_pending" }>;

export class AutomationAccountEncryptionMigrationApprovalPendingError extends Error {
    constructor() {
        super("workflow_admission_approval_pending");
    }
}

export type AutomationAccountEncryptionMigrationPostStateResult =
    | Readonly<{ status: "matched" }>
    | Readonly<{ status: "mismatch" }>;

const automationMigrationDefinitionSelect = {
    ...automationActionIndexSelect,
    cloudJobKind: true,
    targetType: true,
    templateCiphertext: true,
    triggers: {
        where: { deletedAt: null },
        select: {
            ...automationActionIndexSelect.triggers.select,
            ...automationConsentReferenceSelect,
            eventPluginId: true,
            eventLocalId: true,
            sourceSelectorId: true,
            scheduleKind: true,
            remainingOccurrences: true,
            observationTransport: true,
            watcherMachineId: true,
            watcherMachineInstallationId: true,
        },
        orderBy: { id: "asc" },
    },
    assignments: {
        select: {
            machineId: true,
            enabled: true,
            updatedAt: true,
        },
    },
} satisfies Prisma.AutomationSelect;

type AutomationAccountEncryptionMigrationRow = Prisma.AutomationGetPayload<{
    select: typeof automationMigrationDefinitionSelect;
}>;

/**
 * Internal projection of the guarded V5 Protocol participant shape. It stays
 * in the Automation owner until that unadvertised wire is built into the
 * workspace package; public parsing remains Protocol-owned.
 */
type AutomationAccountEncryptionMigrationDefinitionContent = Readonly<{
    templateCiphertext: string;
    triggerDefinitionEnvelopes: readonly Readonly<{
        triggerId: string;
        triggerRevision: number;
        envelope: string;
    }>[];
}>;

/** Workflow-key content stays with Artifact mode conversion, outside Account-key resealing. */
function automationTriggerHasAccountDefinition(trigger: Readonly<{
    kind: string; consentForAutomationId?: string | null; definitionEnvelope: string | null;
    eventPluginId?: string | null; eventLocalId?: string | null;
}>): boolean {
    return automationTriggerHasPrivateDefinition(trigger)
        && !(trigger.kind === 'action' && trigger.definitionEnvelope !== null
            && readAutomationActionDefinitionEnvelope(trigger.definitionEnvelope).t === 'workflow');
}

function automationMigrationDefinitionSource(
    row: AutomationAccountEncryptionMigrationRow,
): AutomationAccountEncryptionMigrationDefinitionContent {
    return {
        templateCiphertext: row.templateCiphertext,
        triggerDefinitionEnvelopes: row.triggers
            .filter(automationTriggerHasAccountDefinition)
            .map((trigger) => {
                if (trigger.definitionEnvelope === null) {
                    throw new AutomationValidationError(
                        "Automation Event trigger has no definition envelope",
                    );
                }
                return {
                    triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    triggerRevision: trigger.revision,
                    envelope: trigger.definitionEnvelope,
                };
            }),
    };
}

/**
 * Only a current failure-detail envelope participates in private-content
 * migration. Its column can also contain legacy V2 text.
 */
function currentAutomationRunFailureDetailEnvelope(
    row: Pick<AutomationAccountEncryptionMigrationRunRow, "errorMessage">,
): string | null {
    return row.errorMessage !== null
        && parseAutomationRunFailureDetailStoredEnvelopeV1(row.errorMessage) !== null
        ? row.errorMessage
        : null;
}

function automationRunHasMigrationPrivateContent(
    row: AutomationAccountEncryptionMigrationRunRow,
): boolean {
    return row.triggerEvidenceEnvelope !== null
        || row.occurrenceEvidenceEqualityTag !== null
        || row.executionInputEnvelope !== null
        || row.workflowAcceptedSnapshotEnvelope !== null
        || row.workflowCheckpointEnvelope !== null
        || row.resultEnvelope !== null
        || row.replyContextEnvelope !== null
        || currentAutomationRunFailureDetailEnvelope(row) !== null
        || row.summaryCiphertext !== null;
}

function automationRunMigrationCandidateWhere(
    accountId: string,
    afterId?: string,
) {
    return {
        accountId,
        ...(afterId ? { id: { gt: afterId } } : {}),
        OR: [
            { triggerEvidenceEnvelope: { not: null } },
            { occurrenceEvidenceEqualityTag: { not: null } },
            { executionInputEnvelope: { not: null } },
            { workflowAcceptedSnapshotEnvelope: { not: null } },
            { workflowCheckpointEnvelope: { not: null } },
            { resultEnvelope: { not: null } },
            { replyContextEnvelope: { not: null } },
            // Only a valid envelope makes this field a migration participant.
            { errorMessage: { not: null } },
            { summaryCiphertext: { not: null } },
        ],
    };
}

function automationRunMigrationParticipantSelect() {
    return {
        ...automationRunCauseSelect,
        ...workflowRunAccessFactsSelect,
        id: true,
        originKind: true,
        originSessionId: true,
        automationId: true,
        occurrenceEvidenceEqualityTag: true,
        admittedPresetPlacement: true,
        triggerEvidenceEnvelope: true,
        executionInputEnvelope: true,
        workflowAcceptedSnapshotEnvelope: true,
        workflowDisplaySummaryEnvelope: true,
        workflowCheckpointEnvelope: true,
        workflowCheckpointEnvelopeBytes: true,
        resultRecipientSessionId: true,
        resultRecipientEnvelope: true,
        resultEnvelope: true,
        resultEnvelopeBytes: true,
        replyContextEnvelope: true,
        errorMessage: true,
        summaryCiphertext: true,
        originDeliveryAckRevision: true,
        revision: true,
    } satisfies Prisma.AutomationRunSelect;
}

type AutomationAccountEncryptionMigrationRunRow = Prisma.AutomationRunGetPayload<{
    select: ReturnType<typeof automationRunMigrationParticipantSelect>;
}>;

/** Decode only at the migration repository read boundary; retain physical bytes for its CAS. */
function decodeAutomationMigrationRunRow(row: AutomationAccountEncryptionMigrationRunRow): AutomationAccountEncryptionMigrationRunRow {
    return { ...row,
        workflowCheckpointEnvelope: decodeStoredText(row.workflowCheckpointEnvelope, row.workflowCheckpointEnvelopeBytes),
        resultEnvelope: decodeStoredText(row.resultEnvelope, row.resultEnvelopeBytes),
    };
}

const workflowInvocationMigrationParticipantSelect = {
    id: true,
    runId: true,
    sequence: true,
    parentRecordId: true,
    memberOrdinal: true,
    attempt: true,
    contentRevision: true,
    contentEnvelope: true,
} satisfies Prisma.WorkflowRunInvocationSelect;

type WorkflowInvocationEncryptionMigrationRow =
    Prisma.WorkflowRunInvocationGetPayload<{
        select: typeof workflowInvocationMigrationParticipantSelect;
    }>;

function workflowInvocationStoredBinding(
    accountId: string,
    row: WorkflowInvocationEncryptionMigrationRow,
) {
    if (isWorkflowRunRevisionRecordV1(row)) {
        return { v: 1 as const, purpose: "run_revision" as const, accountId, runId: row.runId,
            recordId: row.id, revision: Number(row.attempt) };
    }
    return {
        v: 1 as const,
        purpose: "invocation_progress" as const,
        accountId,
        runId: row.runId,
        recordId: row.id,
        sequence: row.sequence.toString(),
        parentRecordId: row.parentRecordId,
        memberOrdinal: row.memberOrdinal.toString(),
        attempt: row.attempt.toString(),
    };
}

function isAutomationMigrationInvalidContentError(error: unknown): error is AutomationValidationError | WorkflowStoredContentError {
    return error instanceof AutomationValidationError
        || error instanceof WorkflowStoredContentError;
}

type AutomationAccountEncryptionMigrationTriggerDefinitionTarget =
    AutomationAccountEncryptionMigrationTemplateItem["triggerDefinitionEnvelopes"][number];

type AutomationAccountEncryptionMigrationValidatedTriggerDefinition = Readonly<{
    triggerId: string;
    triggerKind: AutomationTriggerDefinitionBindingV1['triggerKind'];
    triggerRevision: number;
    sourceEnvelope: string;
    targetEnvelope: string;
    targetCiphertext: string | null;
}>;

function validateAutomationTriggerDefinitionMigrationTargets(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRow;
    targets: readonly AutomationAccountEncryptionMigrationTriggerDefinitionTarget[];
    sourceMode: "plain" | "e2ee";
    targetMode: "plain" | "e2ee";
}>): readonly AutomationAccountEncryptionMigrationValidatedTriggerDefinition[] {
    const pluginEventTriggers = params.row.triggers.filter(
        automationTriggerHasAccountDefinition,
    );
    if (params.targets.length !== pluginEventTriggers.length) {
        throw new AutomationValidationError(
            "Automation trigger-definition transition must preserve the exact Event trigger set",
        );
    }
    const targetsById = new Map(
        params.targets.map((target) => [target.triggerId, target] as const),
    );
    if (targetsById.size !== pluginEventTriggers.length) {
        throw new AutomationValidationError(
            "Automation trigger-definition transition contains duplicate trigger identities",
        );
    }
    return pluginEventTriggers.map((trigger) => {
        const target = targetsById.get(AutomationTriggerIdSchema.parse(trigger.id));
        if (
            !target
            || target.triggerRevision !== trigger.revision
            || trigger.definitionEnvelope === null
        ) {
            throw new AutomationValidationError(
                "Automation trigger-definition transition lost exact trigger currentness",
            );
        }
        const binding = readAutomationTriggerDefinitionBinding({
            automationId: params.row.id,
            triggerId: trigger.id,
            triggerRevision: trigger.revision,
            triggerKind: trigger.kind,
            triggerEventPluginId: trigger.eventPluginId,
            triggerEventLocalId: trigger.eventLocalId,
            triggerSourceSelectorId: trigger.sourceSelectorId,
        });
        if (!binding) {
            throw new AutomationValidationError(
                "Automation Event trigger identity is incomplete",
            );
        }
        const sourceValidation = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
            raw: trigger.definitionEnvelope,
            mode: params.sourceMode,
            binding,
        });
        const targetValidation = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
            raw: target.envelope,
            mode: params.targetMode,
            binding,
        });
        if (sourceValidation.kind !== "available" || targetValidation.kind !== "available") {
            throw new AutomationValidationError(
                "Automation trigger-definition transition content does not match its mode or binding",
            );
        }
        return {
            triggerId: trigger.id,
            triggerKind: binding.triggerKind,
            triggerRevision: trigger.revision,
            sourceEnvelope: trigger.definitionEnvelope,
            targetEnvelope: target.envelope,
            targetCiphertext: targetValidation.envelope.t === "encrypted" ? targetValidation.envelope.c : null,
        };
    });
}

async function loadAutomationAccountEncryptionMigrationRowsInTx(
    tx: Tx,
    accountId: string,
): Promise<AutomationAccountEncryptionMigrationRow[]> {
    return await tx.automation.findMany({
        where: { accountId, ...publicAutomationVisibility },
        select: automationMigrationDefinitionSelect,
        orderBy: { id: "asc" },
    });
}

async function loadAutomationAccountEncryptionMigrationRunsInTx(
    tx: Tx,
    accountId: string,
    where?: Prisma.AutomationRunWhereInput,
): Promise<AutomationAccountEncryptionMigrationRunRow[]> {
    const rows = await tx.automationRun.findMany({
        where: { ...automationRunMigrationCandidateWhere(accountId), ...(where ? { AND: [where] } : {}) },
        select: automationRunMigrationParticipantSelect(),
        orderBy: { id: "asc" },
    });
    return rows.map(decodeAutomationMigrationRunRow).filter(
        row => automationRunHasMigrationPrivateContent(row) && !isPreCutWorkflowMigrationRun(row),
    );
}

type MigrationMode = "plain" | "e2ee";
type MigrationAutomations = Extract<AccountEncryptionMigrateAutomationsDirective, { action: "migrate" }>;

/** The development cut leaves recognized Account-key Workflow history untouched. */
function classifyMigrationWorkflowSnapshot(raw: string): MigrationMode | "pre-cut" | null {
    const envelope = parseWorkflowStoredContentEnvelopeV1(raw);
    if (envelope?.t === "encrypted") {
        if (isAccountScopedBlobCiphertextForKind({ kind: "workflow_accepted_snapshot", ciphertext: envelope.c })) {
            return "pre-cut";
        }
        return envelope.c.startsWith(WORKFLOW_RUN_CIPHERTEXT_PREFIX) ? "e2ee" : null;
    }
    if (envelope?.t === "plain" && typeof envelope.v === "object"
        && envelope.v !== null && !Array.isArray(envelope.v)) {
        if (envelope.v.v === 1) return "pre-cut";
        if (envelope.v.v === 2) return "plain";
    }
    return null;
}

function isPreCutWorkflowMigrationRun(row: AutomationAccountEncryptionMigrationRunRow): boolean {
    return row.workflowCustodyState !== null && row.workflowAcceptedSnapshotEnvelope !== null
        && classifyMigrationWorkflowSnapshot(row.workflowAcceptedSnapshotEnvelope) === "pre-cut";
}

const migrationSnapshotPrefix = {
    plain: '{"t":"plain","v":{"v":2,',
    e2ee: `{"t":"encrypted","c":"${WORKFLOW_RUN_CIPHERTEXT_PREFIX}`,
} as const;

async function readWorkflowMigrationFinishedCensusInTx(
    tx: Tx,
    accountId: string,
    sourceMode: MigrationMode,
    options?: Readonly<{ sourceOnly?: true; replayRunIds?: ReadonlySet<string> }>,
) {
    const { sourceOnly, replayRunIds } = options ?? {};
    const retainedWhere = workflowRunRetainedHistoryWhere(tx);
    const where = { accountId, ...retainedWhere };
    const otherMode = sourceMode === "e2ee" ? "plain" : "e2ee";
    const ordered = await tx.automationRun.findMany({
        where: sourceOnly
            ? { AND: [where, { NOT: { workflowAcceptedSnapshotEnvelope: { startsWith: migrationSnapshotPrefix[otherMode] } } }] }
            : where,
        select: { id: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const extraRequiredRunIds = new Set<string>();
    if (ordered.length === 0) return { finished: [], retainedWhere, extraRequiredRunIds };

    const liveCauseRunIds = await readAutomationLiveCauseRunIdsTx(tx, accountId, {
        workflowCustodyState: { not: null }, workflowAcceptedSnapshotEnvelope: { not: null }, NOT: retainedWhere,
    });
    // Inventory only needs source content, so its ordered query can supply the candidate IDs.
    const sourceRunIds = new Set((sourceOnly ? ordered : await tx.automationRun.findMany({
        where: { AND: [where, { workflowAcceptedSnapshotEnvelope: { startsWith: migrationSnapshotPrefix[sourceMode] } }] },
        select: { id: true },
    })).map(row => row.id));

    // The usual serializer gives a compact mode census without fetching snapshots.
    // Previously admitted alternate serializations still go through the stored-envelope parser.
    const nonCurrentRunIds = new Set<string>();
    const noncanonicalWhere = { AND: [where, { NOT: { OR: Object.values(migrationSnapshotPrefix).map(startsWith => ({
        workflowAcceptedSnapshotEnvelope: { startsWith },
    })) } }] };
    let cursor: string | undefined;
    while (true) {
        const batch = await tx.automationRun.findMany({
            where: { ...noncanonicalWhere, ...(cursor === undefined ? {} : { id: { gt: cursor } }) },
            select: { id: true, workflowAcceptedSnapshotEnvelope: true },
            orderBy: { id: "asc" },
            take: AUTOMATION_V3_RUN_LIST_MAX_ITEMS,
        });
        for (const row of batch) {
            const mode = classifyMigrationWorkflowSnapshot(row.workflowAcceptedSnapshotEnvelope!);
            if (mode === sourceMode) sourceRunIds.add(row.id);
            else sourceRunIds.delete(row.id);
            if (mode === "pre-cut" || mode === null) nonCurrentRunIds.add(row.id);
            if (mode === null) extraRequiredRunIds.add(row.id);
        }
        if (batch.length < AUTOMATION_V3_RUN_LIST_MAX_ITEMS) break;
        cursor = batch[batch.length - 1]!.id;
    }
    const finished = ordered.flatMap(({ id }) => {
        if (nonCurrentRunIds.has(id)) return [];
        const inSourceMode = sourceRunIds.has(id);
        if (liveCauseRunIds.has(id)) {
            // An already-target cause is readable without a rewrite. A replay
            // still verifies live causes converted by the admitted request.
            if (inSourceMode || replayRunIds?.has(id)) extraRequiredRunIds.add(id);
            return [];
        }
        return [{ id, inSourceMode }];
    });
    return { finished, retainedWhere, extraRequiredRunIds };
}

type WorkflowMigrationFinishedCensus = Awaited<ReturnType<typeof readWorkflowMigrationFinishedCensusInTx>>;

async function loadSelectedWorkflowMigrationRunsInTx(
    tx: Tx,
    accountId: string,
    runIds: readonly string[],
): Promise<AutomationAccountEncryptionMigrationRunRow[]> {
    const rows: AutomationAccountEncryptionMigrationRunRow[] = [];
    for (const chunk of automationPortableQueryChunks({ values: runIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await loadAutomationAccountEncryptionMigrationRunsInTx(tx, accountId, { id: { in: [...chunk] } }));
    }
    return rows;
}

async function loadWorkflowMigrationSwitchRunsInTx(
    tx: Tx,
    accountId: string,
    census: WorkflowMigrationFinishedCensus,
    selectedRunIds: readonly string[],
): Promise<AutomationAccountEncryptionMigrationRunRow[]> {
    const mandatory = await loadAutomationAccountEncryptionMigrationRunsInTx(tx, accountId, { NOT: census.retainedWhere });
    const selected = await loadSelectedWorkflowMigrationRunsInTx(
        tx, accountId, [...census.extraRequiredRunIds, ...selectedRunIds],
    );
    return [...mandatory, ...selected];
}

async function loadAutomationMigrationDirectiveRunsInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sourceMode: MigrationMode;
    directive: AccountEncryptionMigrateAutomationsDirective;
    replay?: boolean;
}>): Promise<AutomationAccountEncryptionMigrationRunRow[] | null> {
    const { tx, accountId, directive } = params;
    if (directive.action !== "migrate" || directive.retainedFinishedRuns === undefined) {
        return await loadAutomationAccountEncryptionMigrationRunsInTx(tx, accountId);
    }
    const { afterRunId, count } = directive.retainedFinishedRuns;
    const submittedIds = params.replay ? new Set(directive.runs.map(run => run.runId)) : undefined;
    const census = await readWorkflowMigrationFinishedCensusInTx(tx, accountId, params.sourceMode, { replayRunIds: submittedIds });
    // On replay, the signed request identifies the formerly source-form rows that already converted.
    const eligible = census.finished.filter(run => run.inSourceMode || submittedIds?.has(run.id));
    const selectedCount = afterRunId === null ? 0 : eligible.findIndex(run => run.id === afterRunId) + 1;
    if ((afterRunId !== null && selectedCount === 0) || eligible.length - selectedCount !== count) return null;
    const selected = eligible.slice(0, selectedCount);
    if (params.replay && selected.some(run => run.inSourceMode)) return null;
    return await loadWorkflowMigrationSwitchRunsInTx(tx, accountId, census, selected.map(run => run.id));
}

type MigrationInvocationRow = InvocationRow & {
    filmEnvelope: string | null;
    destinations: WorkflowRunDestinationWriteV1[];
};

async function loadWorkflowRunInvocationsByRunIdInTx(
    tx: Tx,
    runIds: readonly string[],
    options?: Readonly<{ ordered?: boolean; omitFilms?: boolean }>,
): Promise<Map<string, MigrationInvocationRow[]>> {
    const byRunId = new Map<string, MigrationInvocationRow[]>();
    if (runIds.length === 0) return byRunId;
    const uniqueRunIds = [...new Set(runIds)];
    for (const chunk of automationPortableQueryChunks({
        values: uniqueRunIds,
        bindingsPerValue: 1,
        fixedBindings: 1,
    })) {
        const rows = await tx.workflowRunInvocation.findMany({
            where: { runId: { in: [...chunk] } },
            ...(options?.ordered ? { orderBy: [{ sequence: "asc" }, { id: "asc" }] } : {}),
            select: {
                ...invocationSelect,
                filmEnvelope: options?.omitFilms !== true,
                destinations: { select: { ordinal: true, contentEnvelope: true }, orderBy: { ordinal: "asc" } },
            },
        });
        for (const row of rows) {
            const existing = byRunId.get(row.runId);
            const invocation = { ...row, filmEnvelope: row.filmEnvelope ?? null };
            if (existing) existing.push(invocation);
            else byRunId.set(row.runId, [invocation]);
        }
    }
    return byRunId;
}

async function loadWorkflowRunDataKeyEnvelopeCountsByRunIdInTx(
    tx: Tx,
    runIds: readonly string[],
): Promise<Map<string, number>> {
    const countsByRunId = new Map<string, number>();
    if (runIds.length === 0) return countsByRunId;
    const uniqueRunIds = [...new Set(runIds)];
    for (const chunk of automationPortableQueryChunks({
        values: uniqueRunIds,
        bindingsPerValue: 1,
        fixedBindings: 1,
    })) {
        const grouped = await tx.workflowRunDataKeyEnvelope.groupBy({
            by: ["runId"],
            where: { runId: { in: [...chunk] } },
            _count: { _all: true },
        });
        for (const entry of grouped) {
            countsByRunId.set(entry.runId, entry._count._all);
        }
    }
    return countsByRunId;
}

export async function readAutomationAccountEncryptionMigrationInventoryInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    transition?: Readonly<{ toMode: MigrationMode; beforeRunId?: string }>;
    includeRunFilms?: true;
}>) {
    const { tx, accountId, transition } = params;
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "content");
    if (fence.status !== "ready") throw new AutomationAccountEncryptionMigrationConflictError("automations.inventory-fence");
    const sourceMode = fence.account.currentness.encryptionMode;
    if (transition?.toMode === sourceMode) throw new AutomationAccountEncryptionMigrationConflictError("automations.inventory-mode");
    if (await hasPreSnapshotWorkflowTriggerAdmissionInTx(tx, accountId)) {
        throw new AutomationAccountEncryptionMigrationApprovalPendingError();
    }
    const laterPage = transition?.beforeRunId !== undefined;
    const rows = laterPage ? [] : await loadAutomationAccountEncryptionMigrationRowsInTx(tx, accountId);
    const census = transition && await readWorkflowMigrationFinishedCensusInTx(tx, accountId, sourceMode, { sourceOnly: true });
    const finishedIds = census ? census.finished.filter(run => run.inSourceMode).map(run => run.id) : [];
    const start = laterPage ? finishedIds.indexOf(transition.beforeRunId!) + 1 : 0;
    if (laterPage && start === 0) throw new AutomationAccountEncryptionMigrationConflictError("automations.inventory-cursor");
    const pageIds = finishedIds.slice(start, start + AUTOMATION_V3_RUN_LIST_MAX_ITEMS);
    const [requiredRuns, finishedRuns] = census
        ? await Promise.all([
            laterPage ? [] : loadWorkflowMigrationSwitchRunsInTx(tx, accountId, census, []),
            loadSelectedWorkflowMigrationRunsInTx(tx, accountId, pageIds),
        ])
        : [await loadAutomationAccountEncryptionMigrationRunsInTx(tx, accountId), []];
    const runs = [...requiredRuns, ...finishedRuns];
    const workflowInvocationRunIds = runs
        .filter((row) => row.workflowAcceptedSnapshotEnvelope !== null)
        .map((row) => row.id);
    const invocationsByRunId = await loadWorkflowRunInvocationsByRunIdInTx(
        params.tx,
        workflowInvocationRunIds,
        { ordered: true, omitFilms: params.includeRunFilms !== true },
    );
    const assertWorkflowEnvelope = createWorkflowStoredEnvelopeBatchAssertion();
    for (const row of runs) {
        assertAutomationRunStoredContentForAccountMode({
            row, mode: fence.account.currentness.encryptionMode,
            content: automationRunMigrationStoredContent(row), allowLegacyResultSource: true,
            assertWorkflowEnvelope,
        });
        const invocations = row.workflowAcceptedSnapshotEnvelope === null
            ? []
            : (invocationsByRunId.get(row.id) ?? []);
        for (const invocation of invocations) {
            assertWorkflowEnvelope({
                mode: fence.account.currentness.encryptionMode,
                raw: invocation.contentEnvelope,
                binding: workflowInvocationStoredBinding(params.accountId, invocation),
            });
            for (const { ordinal, contentEnvelope } of invocation.destinations) {
                assertWorkflowEnvelope({
                    raw: contentEnvelope, mode: fence.account.currentness.encryptionMode,
                    binding: { v: 1, purpose: "run_destination", accountId: params.accountId, runId: row.id, ordinal },
                });
            }
        }
    }
    const readKeyCensus = createWorkflowRunKeyProjectionReader(params.accountId);
    const keyCensusByRunId = await readKeyCensus(params.tx, runs.filter(
        (row) => row.workflowCustodyState !== null && row.workflowAcceptedSnapshotEnvelope !== null,
    ));
    const reportFiles = await readWorkflowRunReportFileIdsInTx(tx, {
        accountId: params.accountId, mode: sourceMode, addresses: [...invocationsByRunId].flatMap(([runId, invocations]) =>
            invocations.map(invocation => ({ runId, invocationId: invocation.id }))),
    });
    const inventoryRuns = new Map(runs.map((row) => {
        const invocations = row.workflowAcceptedSnapshotEnvelope === null
            ? []
            : (invocationsByRunId.get(row.id) ?? []);
        return [row.id, {
            runId: row.id, expectedRunRevision: row.revision,
            ...projectRunTriggerDefinitionForMigration(row),
            triggerEvidenceEnvelope: row.triggerEvidenceEnvelope,
            occurrenceEvidenceEqualityTag: row.occurrenceEvidenceEqualityTag,
            executionInputEnvelope: row.executionInputEnvelope,
            resultEnvelope: row.resultEnvelope,
            replyContextEnvelope: row.replyContextEnvelope,
            failureDetailEnvelope: currentAutomationRunFailureDetailEnvelope(row),
            automationId: row.automationId, occurrenceKey: row.occurrenceKey, triggerId: row.triggerId,
            summaryCiphertext: row.summaryCiphertext,
            ...(row.workflowCustodyState !== null && row.workflowAcceptedSnapshotEnvelope !== null ? {
                workflow: {
                    acceptedSnapshotEnvelope: row.workflowAcceptedSnapshotEnvelope,
                    checkpointEnvelope: row.workflowCheckpointEnvelope,
                    ...(row.resultRecipientEnvelope === null ? {} : { resultRecipientEnvelope: row.resultRecipientEnvelope }),
                    keyCensus: keyCensusByRunId.get(row.id)!,
                    invocations: invocations.map((invocation) => {
                        const reportFile = workflowRunReportFileIdV1(params.accountId, row.id, invocation.id);
                        return {
                            index: projectInvocation(invocation), contentEnvelope: invocation.contentEnvelope,
                            ...(invocation.filmEnvelope !== null ? { filmEnvelope: invocation.filmEnvelope } : {}),
                            ...(reportFiles.has(reportFile) ? { reportFile } : {}),
                            ...(invocation.destinations.length ? {
                                destinationEnvelopes: invocation.destinations.map(({ contentEnvelope }) => contentEnvelope),
                            } : {}),
                        };
                    }),
                },
            } : {}),
        }] as const;
    }));
    return {
        templates: rows.map((row) => ({
            automationId: row.id, expectedTemplateVersion: row.templateVersion,
            ...automationMigrationDefinitionSource(row),
        })),
        runs: requiredRuns.map(row => inventoryRuns.get(row.id)!),
        ...(census ? {
            finishedRuns: {
                total: finishedIds.length,
                items: pageIds.map(id => inventoryRuns.get(id)!),
                ...(start + pageIds.length < finishedIds.length ? {
                    nextBeforeRunId: pageIds[pageIds.length - 1]!,
                } : {}),
            },
        } : {}),
    };
}

type AutomationAccountEncryptionMigrationTemplateItem = Extract<
    AccountEncryptionMigrateAutomationsDirective,
    { action: "migrate" }
>["templates"][number];

function migrationItemMatchesTriggerDefinitionPostState(
    row: AutomationAccountEncryptionMigrationRow,
    item: AutomationAccountEncryptionMigrationTemplateItem,
): boolean {
    return pluginJsonValuesEqual(
        automationMigrationDefinitionSource(row).triggerDefinitionEnvelopes,
        item.triggerDefinitionEnvelopes,
    );
}

function hasCompleteTriggerDefinitionMigrationTarget(
    row: AutomationAccountEncryptionMigrationRow,
    item: AutomationAccountEncryptionMigrationTemplateItem,
): boolean {
    const eventTriggers = row.triggers.filter(automationTriggerHasAccountDefinition);
    const targets = item.triggerDefinitionEnvelopes;
    if (
        targets.length !== eventTriggers.length
        || new Set(targets.map((target) => target.triggerId)).size
            !== eventTriggers.length
    ) return false;
    const eventTriggersById = new Map(eventTriggers.map((trigger) => [trigger.id, trigger] as const));
    return targets.every((target) => {
        const trigger = eventTriggersById.get(target.triggerId);
        return trigger !== undefined && target.triggerRevision === trigger.revision;
    });
}

/**
 * Definition content participates with its template at this existing
 * definition-version/CAS owner. Schedule and Manual rows omit it:
 * both source and target must have no retained trigger-definition envelope.
 */
function validateAutomationTriggerDefinitionMigrationCandidate(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRow;
    item: AutomationAccountEncryptionMigrationTemplateItem;
    sourceMode: "plain" | "e2ee";
    toMode: "plain" | "e2ee";
}>): readonly AutomationAccountEncryptionMigrationValidatedTriggerDefinition[] {
    return validateAutomationTriggerDefinitionMigrationTargets({
        row: params.row,
        targets: params.item.triggerDefinitionEnvelopes,
        sourceMode: params.sourceMode,
        targetMode: params.toMode,
    });
}

function assertAutomationTriggerDefinitionMigrationPostState(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRow;
    item: AutomationAccountEncryptionMigrationTemplateItem;
    toMode: "plain" | "e2ee";
}>): void {
    if (!migrationItemMatchesTriggerDefinitionPostState(params.row, params.item)) {
        throw new AutomationValidationError(
            "Automation trigger-definition post-state does not match its migration target",
        );
    }
    validateAutomationTriggerDefinitionMigrationTargets({
        row: params.row,
        targets: params.item.triggerDefinitionEnvelopes,
        sourceMode: params.toMode,
        targetMode: params.toMode,
    });
}

function automationMigrationItemsMatchInventory(
    rows: ReadonlyArray<AutomationAccountEncryptionMigrationRow>,
    templates: Extract<
        AccountEncryptionMigrateAutomationsDirective,
        { action: "migrate" }
    >["templates"],
    params: Readonly<{
        versionOffset: 0 | 1;
        compareTargetContent: boolean;
    }>,
): "match" | "incomplete" | "stale" {
    const templatesById = new Map(
        templates.map((item) => [item.automationId, item] as const),
    );
    if (
        templatesById.size !== templates.length
        || templatesById.size !== rows.length
    ) {
        return "incomplete";
    }
    for (const row of rows) {
        const item = templatesById.get(row.id);
        if (!item) {
            return "incomplete";
        }
        if (
            item.expectedTemplateVersion + params.versionOffset
            !== row.templateVersion
        ) {
            return "stale";
        }
        if (
            params.compareTargetContent
            && (
                // A saved check keeps its input when a signer change travelled with the switch.
                (item.templateCiphertext !== row.templateCiphertext
                    && (row.cloudJobKind !== 'data_view_run' || retireSavedBrokerCheckInput(item.templateCiphertext) !== row.templateCiphertext))
                || !migrationItemMatchesTriggerDefinitionPostState(row, item)
            )
        ) {
            return "stale";
        }
    }
    return "match";
}

function automationMigrationRunItemsMatchInventory(
    rows: ReadonlyArray<AutomationAccountEncryptionMigrationRunRow>,
    runs: NonNullable<Extract<
        AccountEncryptionMigrateAutomationsDirective,
        { action: "migrate" }
    >["runs"]>,
    params: Readonly<{
        revisionOffset: 0 | 1;
        compareTargetContent: boolean;
    }>,
): "match" | "incomplete" | "stale" {
    const runsById = new Map(runs.map((item) => [item.runId, item] as const));
    if (runsById.size !== runs.length || runsById.size !== rows.length) {
        return "incomplete";
    }
    for (const row of rows) {
        const item = runsById.get(row.id);
        if (!item) {
            return "incomplete";
        }
        if (item.expectedRunRevision + params.revisionOffset !== row.revision) {
            return "stale";
        }
        if (
            params.compareTargetContent
            && (
                item.triggerEvidenceEnvelope !== row.triggerEvidenceEnvelope
                || item.triggerDefinitionEnvelope !== readAdmittedTriggerDefinition(row.admittedPresetPlacement)
                || item.occurrenceEvidenceEqualityTag
                    !== row.occurrenceEvidenceEqualityTag
                || item.executionInputEnvelope !== row.executionInputEnvelope
                || item.resultEnvelope !== row.resultEnvelope
                || item.replyContextEnvelope !== row.replyContextEnvelope
                || item.failureDetailEnvelope
                    !== currentAutomationRunFailureDetailEnvelope(row)
            )
        ) {
            return "stale";
        }
    }
    return "match";
}

type AutomationAccountEncryptionMigrationRunStoredContent = Pick<
    AutomationAccountEncryptionMigrationRunRow,
    | "triggerEvidenceEnvelope"
    | "occurrenceEvidenceEqualityTag"
    | "executionInputEnvelope"
    | "workflowAcceptedSnapshotEnvelope"
    | "workflowCheckpointEnvelope"
    | "resultRecipientEnvelope"
    | "resultEnvelope"
    | "replyContextEnvelope"
> & Readonly<{ failureDetailEnvelope: string | null; triggerDefinitionEnvelope?: string }>;

function projectRunTriggerDefinitionForMigration(row: AutomationAccountEncryptionMigrationRunRow) {
    const triggerDefinitionEnvelope = readAdmittedTriggerDefinition(row.admittedPresetPlacement);
    return triggerDefinitionEnvelope === undefined ? {} : { triggerDefinitionEnvelope };
}

function automationRunMigrationStoredContent(
    row: AutomationAccountEncryptionMigrationRunRow,
): AutomationAccountEncryptionMigrationRunStoredContent {
    return {
        ...projectRunTriggerDefinitionForMigration(row),
        triggerEvidenceEnvelope: row.triggerEvidenceEnvelope,
        occurrenceEvidenceEqualityTag: row.occurrenceEvidenceEqualityTag,
        executionInputEnvelope: row.executionInputEnvelope,
        workflowAcceptedSnapshotEnvelope: row.workflowAcceptedSnapshotEnvelope,
        workflowCheckpointEnvelope: row.workflowCheckpointEnvelope,
        resultRecipientEnvelope: row.resultRecipientEnvelope,
        resultEnvelope: row.resultEnvelope,
        replyContextEnvelope: row.replyContextEnvelope,
        failureDetailEnvelope: currentAutomationRunFailureDetailEnvelope(row),
    };
}

function automationRunMigrationDirectiveTargetContent(
    row: AutomationAccountEncryptionMigrationRunRow,
    item: NonNullable<Extract<
        AccountEncryptionMigrateAutomationsDirective,
        { action: "migrate" }
    >["runs"]>[number],
): AutomationAccountEncryptionMigrationRunStoredContent {
    return {
        triggerDefinitionEnvelope: item.triggerDefinitionEnvelope,
        triggerEvidenceEnvelope: item.triggerEvidenceEnvelope,
        occurrenceEvidenceEqualityTag: item.occurrenceEvidenceEqualityTag,
        executionInputEnvelope: item.executionInputEnvelope,
        // Omitted predecessor fields retain their source bytes so unsafe
        // current Workflow flips still fail target-mode admission.
        workflowAcceptedSnapshotEnvelope: item.workflow?.acceptedSnapshotEnvelope
            ?? row.workflowAcceptedSnapshotEnvelope,
        workflowCheckpointEnvelope: item.workflow
            ? item.workflow.checkpointEnvelope : row.workflowCheckpointEnvelope,
        resultRecipientEnvelope: item.workflow?.resultRecipient?.envelope ?? null,
        resultEnvelope: item.resultEnvelope,
        replyContextEnvelope: item.replyContextEnvelope,
        failureDetailEnvelope: item.failureDetailEnvelope,
    };
}

function assertAutomationRunOptionalContentNullnessPreserved(params: Readonly<{
    source: AutomationAccountEncryptionMigrationRunStoredContent;
    target: AutomationAccountEncryptionMigrationRunStoredContent;
}>): void {
    if ((params.source.triggerDefinitionEnvelope === undefined) !== (params.target.triggerDefinitionEnvelope === undefined)) {
        throw new AutomationValidationError("Account migration must preserve the admitted Run trigger definition");
    }
    for (const field of [
        "executionInputEnvelope",
        "workflowAcceptedSnapshotEnvelope",
        "workflowCheckpointEnvelope",
        "resultRecipientEnvelope",
        "resultEnvelope",
        "replyContextEnvelope",
        "failureDetailEnvelope",
    ] as const) {
        if ((params.source[field] === null) !== (params.target[field] === null)) {
            throw new AutomationValidationError(
                "Run Account migration must retain each optional private-content field",
            );
        }
    }
}

function assertAutomationReplyHandoffStoredEnvelopeForAccountMode(params: Readonly<{
    content: "result" | "replyContext";
    raw: string | null;
    mode: "plain" | "e2ee";
    allowLegacyResultSource?: boolean;
}>): string | null {
    if (params.raw === null) return null;
    let envelope: unknown;
    try {
        envelope = JSON.parse(params.raw);
    } catch {
        throw new AutomationValidationError(
            "Run private-content envelope is not valid JSON",
        );
    }
    const validation = validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1({
        content: params.content,
        mode: params.mode,
        envelope,
    });
    if (
        validation.kind === "legacyUnsupported"
        && params.content === "result"
        && params.allowLegacyResultSource === true
    ) {
        return null;
    }
    if (validation.kind !== "available") {
        throw new AutomationValidationError(
            "Run private-content envelope does not match the Account mode",
        );
    }
    return validation.envelope.t === "encrypted" ? validation.envelope.c : null;
}

function assertAutomationRunLegacySummarySource(
    row: AutomationAccountEncryptionMigrationRunRow,
): void {
    if (row.summaryCiphertext === null) return;
    if (row.resultEnvelope === null) {
        throw new AutomationValidationError(
            "Run legacy summary must retain its tagged predecessor result source",
        );
    }
    const parsed = parseAutomationRunResultStoredEnvelopeV1(row.resultEnvelope);
    if (
        parsed === null
        || parsed.t !== "legacySummaryCiphertext"
        || parsed.c !== row.summaryCiphertext
    ) {
        throw new AutomationValidationError(
            "Run legacy summary result source does not match its retained predecessor bytes",
        );
    }
}

function assertAutomationRunStoredContentForAccountMode(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRunRow;
    mode: "plain" | "e2ee";
    content: AutomationAccountEncryptionMigrationRunStoredContent;
    /** Persisted source validation only; new transition targets retain canonical admission. */
    allowLegacyResultSource?: boolean;
    writes?: AccountScopedWrite[];
    assertWorkflowEnvelope?: ReturnType<typeof createWorkflowStoredEnvelopeBatchAssertion>;
}>): void {
    const assertWorkflowEnvelope = params.assertWorkflowEnvelope ?? assertWorkflowStoredEnvelopeOuterForMode;
    const isWorkflowRun = params.row.workflowCustodyState !== null;
    const { resultRecipientEnvelope } = params.content;
    const { resultRecipientSessionId } = params.row;
    if ((resultRecipientEnvelope === null) !== (resultRecipientSessionId === null)) {
        throw new AutomationValidationError("Workflow Run result recipient must retain its envelope");
    }
    if (resultRecipientEnvelope !== null) {
        if (!isWorkflowRun) throw new AutomationValidationError("Result recipient requires a Workflow Run");
        const binding = { v: 1, purpose: "result_recipient", accountId: params.row.accountId, runId: params.row.id } as const;
        if (params.mode === "plain") {
            const opened = openWorkflowResultRecipientStoredEnvelopeV1({ mode: "plain", binding,
                envelope: parseWorkflowStoredContentEnvelopeV1(resultRecipientEnvelope) });
            if (opened.kind !== "available" || opened.recipientSessionId !== resultRecipientSessionId) {
                throw new AutomationValidationError("Workflow Run result recipient does not match the stored Session");
            }
        } else {
            assertWorkflowEnvelope({ raw: resultRecipientEnvelope, mode: params.mode, binding });
        }
    }
    if (
        !isWorkflowRun
        && params.allowLegacyResultSource === true
        && params.row.errorMessage !== null
        && currentAutomationRunFailureDetailEnvelope(params.row) === null
        && parseAutomationRunExecutionRecipeV1(
            params.row.executionInputEnvelope,
        ).kind === "available"
    ) {
        throw new AutomationValidationError(
            "Current Run failure detail is not a valid private-content envelope",
        );
    }
    const cause = decodeAutomationRunCause(params.row);
    const triggerDefinitionEnvelope = params.content.triggerDefinitionEnvelope;
    if (cause === null) {
        if (
            !isWorkflowRun
            || params.row.originKind !== "direct"
            || params.content.workflowAcceptedSnapshotEnvelope === null
        ) {
            throw new AutomationValidationError("Workflow Run has invalid origin correspondence");
        }
        if (
            params.content.executionInputEnvelope !== null
            && params.content.executionInputEnvelope !== params.content.workflowAcceptedSnapshotEnvelope
        ) {
            throw new AutomationValidationError(
                "Direct Workflow Run must retain one accepted-snapshot envelope",
            );
        }
        const baseBinding = { v: 1 as const, accountId: params.row.accountId, runId: params.row.id };
        assertWorkflowEnvelope({
            raw: params.content.workflowAcceptedSnapshotEnvelope,
            mode: params.mode,
            binding: { ...baseBinding, purpose: "accepted_snapshot" },
        });
        if (params.content.workflowCheckpointEnvelope !== null) {
            assertWorkflowEnvelope({
                raw: params.content.workflowCheckpointEnvelope,
                mode: params.mode,
                binding: { ...baseBinding, purpose: "checkpoint" },
            });
        }
        if (params.content.resultEnvelope !== null) {
            assertWorkflowEnvelope({
                raw: params.content.resultEnvelope,
                mode: params.mode,
                binding: { ...baseBinding, purpose: "final_result" },
            });
        }
        if (
            params.content.triggerEvidenceEnvelope !== null
            || triggerDefinitionEnvelope !== undefined
            || params.content.occurrenceEvidenceEqualityTag !== null
            || params.content.replyContextEnvelope !== null
            || params.content.failureDetailEnvelope !== null
            || params.row.summaryCiphertext !== null
        ) {
            throw new AutomationValidationError(
                "Direct Workflow Run must not retain Automation-only private content",
            );
        }
        return;
    }
    const automationId = params.row.automationId;
    const scopedPullRequest = automationId !== null && cause.kind === "conversation" && cause.triggerId !== undefined;
    let definitionBinding: AutomationTriggerDefinitionBindingV1 | undefined;
    if (triggerDefinitionEnvelope !== undefined && isWorkflowRun && automationId !== null
        && cause.kind === "trigger" && (cause.triggerKind === "pluginEvent" || cause.triggerKind === "sessionLifecycle")) {
        const trigger = { v: 1 as const, automationId, triggerId: cause.triggerId, triggerRevision: cause.triggerRevision };
        definitionBinding = cause.triggerKind === "pluginEvent"
            ? {
                ...trigger, triggerKind: cause.triggerKind,
                eventRef: cause.evidence.eventRef, sourceSelectorId: cause.evidence.sourceSelectorId,
            }
            : { ...trigger, triggerKind: cause.triggerKind };
    }
    if (causeCarriesOccurrenceEvidence(cause)) {
        if (
            params.row.occurrenceKey === null
            || params.content.triggerEvidenceEnvelope === null
        ) {
            throw new AutomationValidationError(
                "Event and Conversation Run evidence must be retained during Account migration",
            );
        }
        let evidenceMode = params.mode;
        if (cause.kind === "trigger" && (isHomeMonitorTransitionEventV1(cause.evidence.eventRef)
            || isHomeViewCheckReachedEventV1(cause.evidence.eventRef)) && params.row.triggerEvidenceEnvelope !== null) {
            const retained = validateAutomationStoredContentEnvelopeOuterForMode({
                raw: params.row.triggerEvidenceEnvelope,
                mode: "plain",
            });
            if (retained.kind === "available" && readPublicHomeMonitorOccurrenceEvidenceV1(retained.envelope)) {
                const check = readHomeViewCheckRunEvidenceV1(retained.envelope);
                if (check?.homeViewCheck) {
                    const converted = validateAutomationStoredContentEnvelopeOuterForMode({
                        raw: params.content.triggerEvidenceEnvelope, mode: "plain",
                    });
                    const evidence = converted.kind === "available" ? readHomeViewCheckRunEvidenceV1(converted.envelope) : null;
                    const tag = params.mode === "plain" ? "plain" : "encrypted";
                    if (evidence?.homeViewCheck?.evidence.t !== tag) {
                        throw new AutomationValidationError("Retained Home check evidence must match the Account mode");
                    }
                    if (check.homeViewCheck.at !== evidence.homeViewCheck.at || !pluginJsonValuesEqual(
                        readPublicHomeMonitorOccurrenceEvidenceV1(retained.envelope),
                        readPublicHomeMonitorOccurrenceEvidenceV1({ t: "plain", v: evidence }),
                    )) {
                        throw new AutomationValidationError("Public Home monitor evidence must retain its stored identity");
                    }
                } else if (params.content.triggerEvidenceEnvelope !== params.row.triggerEvidenceEnvelope) {
                    throw new AutomationValidationError("Public Home monitor evidence must retain its stored bytes");
                }
                evidenceMode = "plain";
            }
        }
        const outer = validateAutomationStoredContentEnvelopeOuterForMode({
            raw: params.content.triggerEvidenceEnvelope,
            mode: evidenceMode,
        });
        if (outer.kind !== "available") {
            throw new AutomationValidationError(
                "Run evidence envelope does not match the Account mode",
            );
        }
        if (outer.envelope.t === "encrypted") {
            params.writes?.push({ kind: "automation_trigger_evidence", ciphertext: outer.envelope.c });
        }
        if (evidenceMode === "e2ee") {
            if (
                params.content.occurrenceEvidenceEqualityTag === null
                || !AutomationOccurrenceEvidenceEqualityTagV1Schema.safeParse(
                    params.content.occurrenceEvidenceEqualityTag,
                ).success
            ) {
                throw new AutomationValidationError(
                    "Encrypted Run evidence requires one valid equality tag",
                );
            }
        } else if (params.content.occurrenceEvidenceEqualityTag !== null) {
            throw new AutomationValidationError(
                "Plain Run evidence must not retain an equality tag",
            );
        } else if (outer.envelope.t !== "plain") {
            throw new AutomationValidationError(
                "Plain Run evidence must use a plaintext envelope",
            );
        } else {
            const evidence = (params.allowLegacyResultSource === true
                ? AutomationOccurrenceEvidenceV1ReadSchema
                : AutomationStoredRunOccurrenceEvidenceV1Schema).safeParse(
                outer.envelope.v,
            );
            if (!evidence.success) {
                throw new AutomationValidationError(
                    "Plain Run evidence does not match its immutable occurrence",
                );
            }
            const derivedOccurrenceKey = cause.kind === "conversation"
                ? evidence.data.kind === "conversation"
                    ? deriveAutomationOccurrenceKeyV1(evidence.data)
                    : null
                : evidence.data.kind === "pluginEvent"
                    ? deriveAutomationOccurrenceKeyV1({
                        triggerId: cause.triggerId,
                        evidence: evidence.data,
                    })
                    : null;
            if (derivedOccurrenceKey !== params.row.occurrenceKey) {
                throw new AutomationValidationError(
                    "Plain Run evidence does not match its immutable occurrence",
                );
            }
            if (triggerDefinitionEnvelope !== undefined && scopedPullRequest && evidence.data.kind === "conversation") {
                const scope = evidence.data.hostEvidence;
                if (scope && scope.triggerId === cause.triggerId) {
                    definitionBinding = {
                        v: 1, automationId, triggerId: scope.triggerId, triggerRevision: scope.triggerRevision,
                        triggerKind: scope.triggerKind,
                    };
                }
            }
        }
    } else if (
        params.content.triggerEvidenceEnvelope !== null
        || params.content.occurrenceEvidenceEqualityTag !== null
    ) {
        throw new AutomationValidationError(
            "Scheduled and manual Runs must not retain trigger evidence or an equality tag",
        );
    }

    if (triggerDefinitionEnvelope !== undefined) {
        // Plain PR binding comes from the already-validated immutable occurrence. The
        // E2EE reader verifies the private binding when it opens the scoped content.
        const definition = definitionBinding
            ? validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                raw: triggerDefinitionEnvelope, mode: params.mode, binding: definitionBinding,
            })
            : scopedPullRequest && params.mode === "e2ee"
                ? validateAutomationStoredContentEnvelopeOuterForMode({ raw: triggerDefinitionEnvelope, mode: params.mode })
                : { kind: "contentInvalid" } as const;
        if (definition.kind !== "available" ||
            (!definitionBinding && definition.envelope.t === "encrypted"
                && !isAutomationTriggerDefinitionCiphertextV1(definition.envelope.c))) {
            throw new AutomationValidationError("Run trigger definition does not match the Account mode or occurrence binding");
        }
        if (definition.envelope.t === "encrypted") {
            params.writes?.push({ kind: "automation_trigger_definition", ciphertext: definition.envelope.c });
        }
    }

    if (isWorkflowRun) {
        // An accepted Run keeps its whole definition in the accepted snapshot, checked below.
        // An occurrence skipped at admission is settled at once and never has an input.
        const mayLackInput = params.row.workflowCustodyState === "settled"
            || params.content.workflowAcceptedSnapshotEnvelope !== null;
        if (
            params.row.originKind !== "automation"
            || (params.content.executionInputEnvelope === null && !mayLackInput)
            || params.row.summaryCiphertext !== null
        ) {
            throw new AutomationValidationError(
                "Automation Workflow Run has invalid retained private content",
            );
        }
        const executionInput = params.content.executionInputEnvelope === null
            ? null
            : validateAutomationStoredContentEnvelopeOuterForMode({
                raw: params.content.executionInputEnvelope,
                mode: params.mode,
            });
        if (executionInput?.kind === "available") {
            if (executionInput.envelope.t === "encrypted") {
                params.writes?.push({ kind: "automation_template_payload", ciphertext: executionInput.envelope.c });
            }
        } else if (executionInput !== null) {
            // A schedule still in its 0.2 form starts a Workflow Run whose input keeps that form.
            const retainedV2OriginKind = retainedV2OriginKindForRun(params.row);
            const retained = retainedV2OriginKind === undefined ? null
                : validateRetainedAutomationRunExecutionInputV2OuterForMode({
                    raw: params.content.executionInputEnvelope!, mode: params.mode, retainedV2OriginKind,
                });
            if (retained?.kind !== "available") {
                throw new AutomationValidationError(
                    "Workflow definition envelope does not match the Account mode",
                );
            }
            if (retained.templateCiphertext !== null
                && !isCarriedOverTemplateCiphertext(params.row.executionInputEnvelope, retained.templateCiphertext)) {
                params.writes?.push({ kind: "automation_template_payload", ciphertext: retained.templateCiphertext });
            }
        }
        const baseBinding = {
            v: 1 as const,
            accountId: params.row.accountId,
            runId: params.row.id,
        };
        if (params.content.workflowAcceptedSnapshotEnvelope !== null) {
            assertWorkflowEnvelope({
                raw: params.content.workflowAcceptedSnapshotEnvelope,
                mode: params.mode,
                binding: { ...baseBinding, purpose: "accepted_snapshot" },
            });
        }
        if (params.content.workflowCheckpointEnvelope !== null) {
            assertWorkflowEnvelope({
                raw: params.content.workflowCheckpointEnvelope,
                mode: params.mode,
                binding: { ...baseBinding, purpose: "checkpoint" },
            });
        }
        if (params.content.resultEnvelope !== null) {
            assertWorkflowEnvelope({
                raw: params.content.resultEnvelope,
                mode: params.mode,
                binding: { ...baseBinding, purpose: "final_result" },
            });
        }
        const replyContext = assertAutomationReplyHandoffStoredEnvelopeForAccountMode({
            content: "replyContext",
            raw: params.content.replyContextEnvelope,
            mode: params.mode,
        });
        if (replyContext !== null) params.writes?.push({ kind: "automation_conversation_reply_context", ciphertext: replyContext });
        const failureDetail = params.content.failureDetailEnvelope === null
            ? null
            : validateAutomationRunFailureDetailEnvelopeOuterForMode({
                raw: params.content.failureDetailEnvelope,
                mode: params.mode,
            });
        if (failureDetail !== null && failureDetail.kind !== "available") {
            throw new AutomationValidationError(
                "Run failure detail does not match the Account mode",
            );
        }
        if (failureDetail?.envelope.t === "encrypted") {
            params.writes?.push({ kind: "automation_run_failure_detail", ciphertext: failureDetail.envelope.c });
        }
        return;
    }

    if (params.allowLegacyResultSource === true) {
        assertAutomationRunLegacySummarySource(params.row);
    }

    try {
        const executionInput = assertAutomationExecutionInputEnvelopeOuterForMode({
            raw: params.content.executionInputEnvelope,
            mode: params.mode,
            retainedV2OriginKind: cause.kind === "manual"
                ? "manual"
                : cause.kind === "trigger" && cause.triggerKind === "schedule"
                    ? "scheduled"
                    : undefined,
        });
        if (executionInput?.templateCiphertext
            && !isCarriedOverTemplateCiphertext(params.row.executionInputEnvelope, executionInput.templateCiphertext)) {
            params.writes?.push({ kind: "automation_template_payload", ciphertext: executionInput.templateCiphertext });
        }
        if (executionInput?.evidenceCiphertext) {
            params.writes?.push({ kind: "automation_trigger_evidence", ciphertext: executionInput.evidenceCiphertext });
        }
    } catch (error) {
        if (error instanceof AutomationStoredContentReadError) {
            throw new AutomationValidationError(
                "Run execution input does not match the Account mode",
            );
        }
        throw error;
    }
    const result = assertAutomationReplyHandoffStoredEnvelopeForAccountMode({
        content: "result",
        raw: params.content.resultEnvelope,
        mode: params.mode,
        allowLegacyResultSource: params.allowLegacyResultSource,
    });
    if (result !== null) params.writes?.push({ kind: "automation_run_result", ciphertext: result });
    const replyContext = assertAutomationReplyHandoffStoredEnvelopeForAccountMode({
        content: "replyContext",
        raw: params.content.replyContextEnvelope,
        mode: params.mode,
    });
    if (replyContext !== null) params.writes?.push({ kind: "automation_conversation_reply_context", ciphertext: replyContext });
    if (params.content.failureDetailEnvelope !== null) {
        const failureDetail = validateAutomationRunFailureDetailEnvelopeOuterForMode({
            raw: params.content.failureDetailEnvelope,
            mode: params.mode,
        });
        if (failureDetail.kind !== "available") {
            throw new AutomationValidationError(
                "Run failure detail does not match the Account mode",
            );
        }
        if (failureDetail.envelope.t === "encrypted") {
            params.writes?.push({ kind: "automation_run_failure_detail", ciphertext: failureDetail.envelope.c });
        }
    }
}

async function readAutomationMigrationSourceModeInTx(
    tx: Tx,
    accountId: string,
): Promise<"plain" | "e2ee"> {
    const account = await tx.account.findUnique({
        where: { id: accountId },
        select: {
            publicKey: true,
            encryptionMode: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
        },
    });
    if (!account) {
        throw new AutomationValidationError("Account not found");
    }
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status !== "ready") {
        throw new AutomationValidationError(
            "Account encryption state is inconsistent",
        );
    }
    return currentness.currentness.encryptionMode;
}

function readRetainedMigrationTemplateAdmission(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRow;
    templateCiphertext: string;
}>): AutomationLegacyTemplateEnvelopeAdmission | undefined {
    if (params.templateCiphertext !== params.row.templateCiphertext) {
        return undefined;
    }
    if (!isAutomationLegacyTargetType(params.row.targetType)) {
        return undefined;
    }
    return readLegacyExistingSessionTemplateAdmission(
        params.templateCiphertext,
        params.row.targetType,
    );
}

type AutomationMigrationTemplateClassification =
    | Readonly<{ kind: "observationOnly"; definition: AutomationObservationOnlyDefinitionV1 }>
    | Readonly<{
        kind: "strict";
        recipe: AutomationStoredDefinitionExecutionRecipeV1;
        strictExistingSessionId?: string;
    }>
    | Readonly<{
        kind: "workflow";
        recipe: AutomationStoredWorkflowDefinitionRecipeV2;
        repositoryBinding?: string;
    }>
    | Readonly<{
        kind: "legacy";
        replacedCiphertext: string | null;
        legacyTemplateEnvelopeAdmission?: AutomationLegacyTemplateEnvelopeAdmission;
    }>;

function collectAutomationMigrationDefinitionWrites(
    writes: AccountScopedWrite[],
    template: AutomationMigrationTemplateClassification,
    triggerDefinitions: readonly AutomationAccountEncryptionMigrationValidatedTriggerDefinition[],
): void {
    const envelope = template.kind === "strict" ? template.recipe.template
        : template.kind === "workflow" ? template.recipe.workflow : null;
    const ciphertext = template.kind === "legacy" ? template.replacedCiphertext
        : envelope?.t === "encrypted" ? envelope.c : null;
    if (ciphertext !== null) writes.push({ kind: "automation_template_payload", ciphertext });
    for (const trigger of triggerDefinitions) {
        if (trigger.targetCiphertext !== null) writes.push({ kind: "automation_trigger_definition", ciphertext: trigger.targetCiphertext });
    }
}

/** Definitions have no occurrence evidence; that immutable fact belongs only to Runs. */
function assertStrictAutomationDefinitionMigrationRecipe(
    recipe: AutomationStoredDefinitionExecutionRecipeV1,
): void {
    if (recipe.triggerEvidence !== null) {
        throw new AutomationValidationError(
            "Strict Automation Definition migration recipes must not carry trigger evidence",
        );
    }
}

function assertStrictAutomationMigrationRecipeMode(params: Readonly<{
    recipe: AutomationStoredDefinitionExecutionRecipeV1;
    mode: "plain" | "e2ee";
}>): void {
    const expectedEnvelopeType = params.mode === "plain" ? "plain" : "encrypted";
    if (
        params.recipe.template.t !== expectedEnvelopeType
        || (
            params.recipe.triggerEvidence !== null
            && params.recipe.triggerEvidence.t !== expectedEnvelopeType
        )
    ) {
        throw new AutomationValidationError(
            "Strict Automation migration recipe envelopes do not match the target Account mode",
        );
    }
}

/**
 * Classifies one migration target at the sole Automation owner. Strict
 * current recipes are parsed before the released legacy envelope path, so a
 * current Definition never falls through to a second template reader.
 */
function classifyAutomationMigrationTemplate(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRow;
    templateCiphertext: string;
    expectedTemplateVersion: number;
    toMode: "plain" | "e2ee";
}>): AutomationMigrationTemplateClassification {
    const purpose = isAutomationComposerPurposeV1(params.row.workflowDefinitionId) ? params.row.workflowDefinitionId : undefined;
    if (purpose) {
        const composer = parseAutomationStoredDefinitionExecutionRecipeV1(params.templateCiphertext);
        if (composer.kind !== 'available' || automationComposerPurposeForTargetV1(composer.recipe.target.kind) !== purpose) {
            throw new AutomationValidationError('Scheduled composer migration must preserve its purpose');
        }
    }
    const observationOnly = parseAutomationObservationOnlyDefinitionV1(params.templateCiphertext);
    if (observationOnly) {
        if (params.row.targetType !== null || observationOnly.templateVersion !== params.expectedTemplateVersion + 1) {
            throw new AutomationValidationError("Observation-only migration must preserve its next Definition revision");
        }
        return { kind: "observationOnly", definition: observationOnly };
    }
    const workflow = parseAutomationStoredWorkflowDefinitionRecipeV2(params.templateCiphertext);
    if (workflow.kind === "available") {
        const nextTemplateVersion = params.expectedTemplateVersion + 1;
        if (params.row.targetType !== null || !Number.isSafeInteger(nextTemplateVersion)
            || workflow.recipe.templateVersion !== nextTemplateVersion) {
            throw new AutomationValidationError("Workflow migration recipe must preserve its target and next template version");
        }
        const outer = validateAutomationStoredContentEnvelopeOuterForMode({
            raw: createCanonicalJsonSigningInput(workflow.recipe.workflow), mode: params.toMode,
        });
        if (outer.kind !== "available") {
            throw new AutomationValidationError("Workflow migration recipe does not match the Account mode");
        }
        if (!isRepositoryWorkflowBindingV1(params.row.workflowDefinitionId)) {
            return { kind: "workflow", recipe: workflow.recipe };
        }
        if (workflow.recipe.workflow.t === "encrypted") {
            return { kind: "workflow", recipe: workflow.recipe, repositoryBinding: PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1 };
        }
        const target = readTriggerTargetV1({
            ...params.row, workflowDefinitionId: PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1,
        }, workflow.recipe.workflow.v);
        if (target.kind !== "available" || target.target.kind !== "workflow") {
            throw new AutomationValidationError("Workflow migration recipe does not contain a repository target");
        }
        return { kind: "workflow", recipe: workflow.recipe, repositoryBinding: target.target.ref };
    }
    const strict = parseAutomationStoredDefinitionExecutionRecipeV1(params.templateCiphertext);
    if (strict.kind === "available") {
        assertStrictAutomationDefinitionMigrationRecipe(strict.recipe);
        const nextTemplateVersion = params.expectedTemplateVersion + 1;
        if (
            !Number.isSafeInteger(nextTemplateVersion)
            || strict.recipe.templateVersion !== nextTemplateVersion
        ) {
            throw new AutomationValidationError(
                "Strict Automation migration recipe version must match the next template version",
            );
        }
        if (
            automationRunExecutionTargetTypeV1(strict.recipe.target)
            !== params.row.targetType
        ) {
            throw new AutomationValidationError(
                "Strict Automation migration recipe target does not match the Definition target",
            );
        }
        assertStrictAutomationMigrationRecipeMode({
            recipe: strict.recipe,
            mode: params.toMode,
        });
        return {
            kind: "strict",
            recipe: strict.recipe,
            ...(strict.recipe.target.kind === "existingSession"
                ? { strictExistingSessionId: strict.recipe.target.sessionId }
                : {}),
        };
    }

    if (!isAutomationLegacyTargetType(params.row.targetType)) {
        throw new AutomationValidationError(
            "Legacy Automation migration templates cannot target execution_run",
        );
    }
    const legacyTemplateEnvelopeAdmission = readRetainedMigrationTemplateAdmission({
        row: params.row,
        templateCiphertext: params.templateCiphertext,
    });
    const envelope = assertAutomationTemplateEnvelopeForAccountMode(
        params.templateCiphertext,
        params.toMode,
        params.row.targetType,
        legacyTemplateEnvelopeAdmission,
    );
    return { kind: "legacy", legacyTemplateEnvelopeAdmission,
        replacedCiphertext: "payloadCiphertext" in envelope
            && !isCarriedOverTemplateCiphertext(params.row.templateCiphertext, envelope.payloadCiphertext) ? envelope.payloadCiphertext : null };
}

/** A 0.2 schedule for an encrypted Session keeps its message through both changes; bytes already stored are no new write. */
function isCarriedOverTemplateCiphertext(stored: string | null, ciphertext: string): boolean {
    return stored?.includes(ciphertext) === true;
}

function assertAutomationDefinitionStoredContentForAccountMode(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRow;
    mode: "plain" | "e2ee";
}>): void {
    for (const trigger of params.row.triggers) {
        if (isHomeMonitorTrigger(trigger)) {
            if (!readStoredHomeMonitor(trigger.definitionEnvelope)) throw new AutomationValidationError("Home monitor definition is invalid");
            continue;
        }
        if (isHomeViewCheckTrigger(trigger)) {
            if (!readStoredHomeViewCheckTrigger(trigger.definitionEnvelope)) {
                throw new AutomationStoredContentReadError("contentInvalid");
            }
            continue;
        }
        if (automationTriggerHasPrivateDefinition(trigger) && !automationTriggerHasAccountDefinition(trigger)) continue;
        if (!automationTriggerHasPrivateDefinition(trigger)) {
            if (trigger.definitionEnvelope !== null) {
                throw new AutomationValidationError(
                    "Non-Event Automation triggers must not retain trigger-definition content",
                );
            }
            continue;
        }
        if (trigger.definitionEnvelope === null) {
            throw new AutomationValidationError(
                "Event Automation triggers require retained trigger-definition content",
            );
        }
        const binding = readAutomationTriggerDefinitionBinding({
            automationId: params.row.id,
            triggerId: trigger.id,
            triggerRevision: trigger.revision,
            triggerKind: trigger.kind,
            triggerEventPluginId: trigger.eventPluginId,
            triggerEventLocalId: trigger.eventLocalId,
            triggerSourceSelectorId: trigger.sourceSelectorId,
        });
        if (!binding) {
            throw new AutomationValidationError(
                "Event Automation trigger identity is incomplete",
            );
        }
        const definition = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
            raw: trigger.definitionEnvelope,
            mode: params.mode,
            binding,
        });
        if (definition.kind !== "available") {
            throw new AutomationValidationError(
                "Automation trigger-definition source does not match the Account mode or definition binding",
            );
        }
    }

    const observationOnly = parseAutomationObservationOnlyDefinitionV1(params.row.templateCiphertext);
    if (observationOnly) {
        if (params.row.targetType !== null || observationOnly.templateVersion !== params.row.templateVersion
            || params.row.assignments.length > 0) {
            throw new AutomationValidationError("Stored observation-only definition has an execution context or stale revision");
        }
        return;
    }
    const workflow = parseAutomationStoredWorkflowDefinitionRecipeV2(params.row.templateCiphertext);
    if (workflow.kind === "available") {
        if (params.row.targetType !== null || workflow.recipe.templateVersion !== params.row.templateVersion) {
            throw new AutomationValidationError("Stored Workflow definition does not match its template version or target");
        }
        const outer = validateAutomationStoredContentEnvelopeOuterForMode({
            raw: createCanonicalJsonSigningInput(workflow.recipe.workflow), mode: params.mode,
        });
        if (outer.kind !== "available") {
            throw new AutomationValidationError("Stored Workflow definition does not match the Account mode");
        }
        return;
    }
    const strict = parseAutomationStoredDefinitionExecutionRecipeV1(
        params.row.templateCiphertext,
    );
    if (strict.kind === "available") {
        assertStrictAutomationDefinitionMigrationRecipe(strict.recipe);
        if (
            strict.recipe.templateVersion !== params.row.templateVersion
            || automationRunExecutionTargetTypeV1(strict.recipe.target)
                !== params.row.targetType
        ) {
            throw new AutomationValidationError(
                "Stored strict Automation definition does not match its template version or target",
            );
        }
        assertStrictAutomationMigrationRecipeMode({
            recipe: strict.recipe,
            mode: params.mode,
        });
        return;
    }
    if (!isAutomationLegacyTargetType(params.row.targetType)) {
        throw new AutomationValidationError(
            "Legacy Automation migration templates cannot target execution_run",
        );
    }
    assertAutomationTemplateEnvelopeForAccountMode(
        params.row.templateCiphertext,
        params.mode,
        params.row.targetType,
        readRetainedMigrationTemplateAdmission({
            row: params.row,
            templateCiphertext: params.row.templateCiphertext,
        }),
    );
}

function assertAutomationMigrationSourcePreserved(params: Readonly<{
    row: AutomationAccountEncryptionMigrationRow;
    expectedTemplateVersion: number;
    sourceMode: "plain" | "e2ee";
    target: AutomationMigrationTemplateClassification;
}>): void {
    const observationOnly = parseAutomationObservationOnlyDefinitionV1(params.row.templateCiphertext);
    if (params.target.kind === "observationOnly" || observationOnly) {
        if (params.target.kind !== "observationOnly" || !observationOnly
            || observationOnly.templateVersion !== params.expectedTemplateVersion) {
            throw new AutomationValidationError("Account migration must preserve the observation-only Definition arm");
        }
        assertAutomationDefinitionStoredContentForAccountMode({ row: params.row, mode: params.sourceMode });
        return;
    }
    if (params.target.kind === "workflow") {
        assertAutomationDefinitionStoredContentForAccountMode({ row: params.row, mode: params.sourceMode });
        const source = parseAutomationStoredWorkflowDefinitionRecipeV2(params.row.templateCiphertext);
        if (source.kind !== "available" || params.row.targetType !== null
            || source.recipe.templateVersion !== params.expectedTemplateVersion) {
            throw new AutomationValidationError("Workflow migration cannot replace a different Definition format or version");
        }
        const expectedTarget = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            ...source.recipe, templateVersion: params.target.recipe.templateVersion,
            workflow: params.target.recipe.workflow,
        });
        const actualTarget = serializeAutomationStoredWorkflowDefinitionRecipeV2(params.target.recipe);
        if (expectedTarget.kind !== "available" || actualTarget.kind !== "available"
            || expectedTarget.serialized !== actualTarget.serialized) {
            throw new AutomationValidationError("Workflow migration must preserve its recipe identity");
        }
        return;
    }
    const source = parseAutomationStoredDefinitionExecutionRecipeV1(
        params.row.templateCiphertext,
    );
    if (params.target.kind === "legacy") {
        if (source.kind === "available"
            || parseAutomationStoredWorkflowDefinitionRecipeV2(params.row.templateCiphertext).kind === "available") {
            throw new AutomationValidationError(
                "Strict Automation migration cannot be replaced with a legacy Definition",
            );
        }
        return;
    }
    if (source.kind !== "available") {
        throw new AutomationValidationError(
            "Strict Automation migration cannot replace a legacy Definition",
        );
    }
    assertStrictAutomationDefinitionMigrationRecipe(source.recipe);
    if (
        source.recipe.templateVersion !== params.expectedTemplateVersion
        || automationRunExecutionTargetTypeV1(source.recipe.target)
            !== params.row.targetType
    ) {
        throw new AutomationValidationError(
            "Stored strict Automation definition does not match its template version or target",
        );
    }

    const expectedTarget = serializeAutomationStoredDefinitionExecutionRecipeV1({
        ...source.recipe,
        templateVersion: params.target.recipe.templateVersion,
        template: params.target.recipe.template,
        triggerEvidence: params.target.recipe.triggerEvidence,
    });
    const actualTarget = serializeAutomationStoredDefinitionExecutionRecipeV1(
        params.target.recipe,
    );
    if (
        expectedTarget.kind !== "available"
        || actualTarget.kind !== "available"
        || expectedTarget.serialized !== actualTarget.serialized
    ) {
        throw new AutomationValidationError(
            "Strict Automation migration must preserve the recipe version and target",
        );
    }
}

async function clearLoadedAutomationsForAccountInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    rows: ReadonlyArray<AutomationAccountEncryptionMigrationRow>;
}>): Promise<"cleared" | "retained_runs"> {
    if (params.rows.length === 0) {
        return "cleared";
    }

    // Retained Runs deliberately restrict the Automation relation. Clearing a
    // migration directive must fail closed before a physical delete could
    // erase (or fail after touching) durable history.
    const retainedRunCount = await params.tx.automationRun.count({
        where: {
            accountId: params.accountId,
            automationId: { in: params.rows.map((automation) => automation.id) },
        },
    });
    if (retainedRunCount !== 0) {
        return "retained_runs";
    }

    const deleted = await params.tx.automation.deleteMany({
        where: {
            accountId: params.accountId,
            id: { in: params.rows.map((automation) => automation.id) },
        },
    });
    if (
        deleted.count !== params.rows.length
        || await params.tx.automation.count({
            where: { accountId: params.accountId, ...publicAutomationVisibility },
            take: 1,
        }) !== 0
    ) {
        throw new AutomationAccountEncryptionMigrationConflictError("automations.delete-census");
    }

    if (params.rows.some((automation) =>
        automation.deletedAt === null
        && automation.triggers.some((trigger) => (
            trigger.kind === "pluginEvent"
            && trigger.deletedAt === null
        ))
    )) {
        await ensureAutomationEventCatalogStateTx({
            tx: params.tx,
            accountId: params.accountId,
            projectionChanged: true,
        });
    }

    const deletedAt = new Date();
    for (const automation of params.rows) {
        const cursor = await markAutomationChangedTx(params.tx, {
            accountId: params.accountId,
            automationId: automation.id,
            publication: { previous: automation, current: null },
        });
        afterTx(params.tx, () => {
            emitAutomationDelete({
                accountId: params.accountId,
                automationId: automation.id,
                cursor: cursor.resolveCursor(),
                deletedAt,
            });
            emitAssignmentUpdates({
                accountId: params.accountId,
                automationId: automation.id,
                cursor: cursor.resolveCursor(),
                assignments: buildAssignmentUpdateRows({
                    previousAssignments: automation.assignments,
                    nextAssignments: [],
                }),
            });
        });
    }
    return "cleared";
}

/**
 * Applies one complete Account-encryption Automation directive.
 *
 * The Automation domain owns exact inventory/version comparison, effective-template
 * validation, template CAS/version advance, and the canonical change/event path.
 */
export async function migrateAutomationAccountEncryptionInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    toMode: "plain" | "e2ee";
    directive: AccountEncryptionMigrateAutomationsDirectiveInput;
    ownerContentPublicKeyFingerprint?: string;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
    preparedRunFiles?: PreparedWorkflowRunFileConversions;
}>): Promise<AutomationAccountEncryptionMigrationResult> {
    const accountFence = await acquireAccountEncryptionTransitionFenceInTx(params.tx, params.accountId, "exclusive");
    if (accountFence.status !== "ready") return { status: "invalid_content", check: "Account is not ready" };
    if (await hasPreSnapshotWorkflowTriggerAdmissionInTx(params.tx, params.accountId)) {
        return { status: "workflow_admission_approval_pending" };
    }
    const directive = AccountEncryptionMigrateAutomationsDirectiveSchema.parse(
        params.directive,
    );
    const rows =
        await loadAutomationAccountEncryptionMigrationRowsInTx(
            params.tx,
            params.accountId,
        );
    const runRows = await loadAutomationMigrationDirectiveRunsInTx({
        tx: params.tx,
        accountId: params.accountId,
        sourceMode: accountFence.account.currentness.encryptionMode,
        directive,
    });
    if (runRows === null) return { status: "migration_incomplete" };

    const finish = async (): Promise<AutomationAccountEncryptionMigrationResult> => {
        if (accountFence.account.currentness.encryptionMode === "plain" && params.toMode === "e2ee") {
            // Legacy text has no current reader or client conversion item.
            const rowsWithFailureDetails = await params.tx.automationRun.findMany({
                where: { accountId: params.accountId, errorMessage: { not: null } },
                select: { id: true, errorMessage: true },
            });
            const cleared = await updateRowsFromValuesInTx(params.tx, {
                table: "AutomationRun",
                rows: rowsWithFailureDetails
                    .filter(row => currentAutomationRunFailureDetailEnvelope(row) === null)
                    .map(row => ({
                        where: { id: row.id, accountId: params.accountId },
                        set: { errorMessage: null },
                    })),
            });
            if (!cleared) throw new AutomationAccountEncryptionMigrationConflictError("automations.failure-clear");
        }
        return { status: "applied" };
    };

    if (directive.action === "assert_empty") {
        return rows.length === 0 && runRows.length === 0
            ? await finish()
            : { status: "not_empty" };
    }
    if (directive.action === "clear") {
        if (runRows.length > 0) return { status: "not_empty" };
        const clearResult = await clearLoadedAutomationsForAccountInTx({
            tx: params.tx,
            accountId: params.accountId,
            rows,
        });
        return clearResult === "cleared"
            ? await finish()
            : { status: "not_empty" };
    }
    const directiveRuns = directive.runs;
    const inventoryMatch = automationMigrationItemsMatchInventory(
        rows,
        directive.templates,
        {
            versionOffset: 0,
            compareTargetContent: false,
        },
    );
    if (inventoryMatch === "incomplete") {
        return { status: "migration_incomplete" };
    }
    if (inventoryMatch === "stale") {
        throw new AutomationAccountEncryptionMigrationConflictError("automations.template-revision");
    }
    const runInventoryMatch = automationMigrationRunItemsMatchInventory(
        runRows,
        directiveRuns,
        {
            revisionOffset: 0,
            compareTargetContent: false,
        },
    );
    if (runInventoryMatch !== "match") {
        throw new AutomationAccountEncryptionMigrationConflictError(runInventoryMatch === "stale" ? "automations.run-revision" : "automations.run-census");
    }

    const templatesById = new Map(
        directive.templates.map((item) => [
            item.automationId,
            item,
        ] as const),
    );
    const runsById = new Map(
        directiveRuns.map((item) => [item.runId, item] as const),
    );
    if (rows.some((row) => {
        const item = templatesById.get(row.id)!;
        return !hasCompleteTriggerDefinitionMigrationTarget(row, item);
    })) {
        // The additive directive member can remain absent only for the exact
        // Schedule-or-Manual/null shape. A signed predecessor Event/Conversation
        // request must not flip Account mode around unpaired private bytes.
        return { status: "migration_incomplete" };
    }
    const requiresSourceMode = rows.some((row) =>
        row.triggers.some(automationTriggerHasAccountDefinition))
        || runRows.length > 0;
    const repositoryBindingsById = new Map<string, string>();
    const targetTriggerDefinitionsById = new Map<string, ReturnType<
        typeof validateAutomationTriggerDefinitionMigrationCandidate
    >>();
    const workflowInvocationsByRunId = new Map<string, MigrationInvocationRow[]>();
    const workflowRunIds = runRows
        .filter((row) => runsById.get(row.id)!.workflow !== undefined
            && row.workflowCustodyState !== null
            && row.workflowAcceptedSnapshotEnvelope !== null)
        .map((row) => row.id);
    const loadedWorkflowInvocationsByRunId = await loadWorkflowRunInvocationsByRunIdInTx(
        params.tx,
        workflowRunIds,
    );
    const workflowKeyCensusByRunId = await readWorkflowRunKeyProjectionsInTx(params.tx, {
        actorAccountId: params.accountId,
        runIds: workflowRunIds,
    });
    for (const row of runRows) {
        const workflow = runsById.get(row.id)!.workflow;
        const hasCurrentWorkflow = row.workflowCustodyState !== null
            && row.workflowAcceptedSnapshotEnvelope !== null;
        if (hasCurrentWorkflow && !workflow) return { status: "migration_incomplete" };
        if (!workflow) continue;
        if (!hasCurrentWorkflow) return { status: "invalid_content", check: "Run holds no Workflow content" };
        if (row.resultRecipientEnvelope !== null && workflow.resultRecipient === undefined) {
            return { status: "migration_incomplete" };
        }
        if (workflow.sourceAcceptedSnapshotEnvelope !== row.workflowAcceptedSnapshotEnvelope
            || workflow.sourceCheckpointEnvelope !== row.workflowCheckpointEnvelope
            || (workflow.resultRecipient?.sourceEnvelope ?? null) !== row.resultRecipientEnvelope) {
            throw new AutomationAccountEncryptionMigrationConflictError("automations.run-source-envelopes");
        }
        const invocations = loadedWorkflowInvocationsByRunId.get(row.id) ?? [];
        const byId = new Map(workflow.invocations.map((invocation) => [invocation.id, invocation]));
        if (byId.size !== workflow.invocations.length || byId.size !== invocations.length
            || invocations.some((invocation) => !byId.has(invocation.id))) {
            return { status: "migration_incomplete" };
        }
        for (const invocation of invocations) {
            const target = byId.get(invocation.id)!;
            if ((invocation.filmEnvelope === null) !== (target.film === undefined)) {
                return { status: "migration_incomplete" };
            }
            if (target.film && invocation.filmEnvelope !== target.film.sourceEnvelope) {
                throw new AutomationAccountEncryptionMigrationConflictError("automations.run-film");
            }
            if (invocation.destinations.length !== (target.destinationEnvelopes?.length ?? 0)) {
                return { status: "migration_incomplete" };
            }
            if (invocation.contentEnvelope !== target.sourceContentEnvelope
                || invocation.contentRevision.toString() !== target.expectedContentRevision) {
                throw new AutomationAccountEncryptionMigrationConflictError("automations.invocation-revision");
            }
        }
        const census = workflowKeyCensusByRunId.get(row.id)!;
        if (census.encryptionMode === "e2ee" && census.dataEncryptionKey === null) {
            return { status: "invalid_content", check: "Workflow Run key is missing" };
        }
        if (census.dataEncryptionKey !== workflow.expectedDataEncryptionKey) {
            throw new AutomationAccountEncryptionMigrationConflictError("automations.run-key");
        }
        workflowInvocationsByRunId.set(row.id, invocations);
    }
    const fileWrites = await matchWorkflowRunFileConversionsInTx({
        tx: params.tx, accountId: params.accountId, toMode: params.toMode, runs: directiveRuns, prepared: params.preparedRunFiles,
    });
    if (fileWrites === null) return { status: "migration_incomplete" };
    const writes: AccountScopedWrite[] = [];
    try {
        const sourceMode = requiresSourceMode
            ? await readAutomationMigrationSourceModeInTx(params.tx, params.accountId)
            : null;
        for (const row of rows) {
            const item = templatesById.get(row.id)!;
            const template = classifyAutomationMigrationTemplate({
                row,
                templateCiphertext: item.templateCiphertext,
                expectedTemplateVersion: item.expectedTemplateVersion,
                toMode: params.toMode,
            });
            assertAutomationMigrationSourcePreserved({
                row,
                expectedTemplateVersion: item.expectedTemplateVersion,
                sourceMode: accountFence.account.currentness.encryptionMode,
                target: template,
            });
            await validateConvertedExistingSessionAutomationTargetTx({
                tx: params.tx,
                accountId: params.accountId,
                targetType: row.targetType,
                accountMode: params.toMode,
                ...(template.kind === "strict"
                    ? {
                        strictExistingSessionId:
                            template.strictExistingSessionId,
                    }
                    : template.kind === "legacy" ? {
                        templateCiphertext: item.templateCiphertext,
                        legacyExistingSessionId:
                            template.legacyTemplateEnvelopeAdmission?.existingSessionId,
                    } : {}),
            });
            const targetTriggerDefinitions = validateAutomationTriggerDefinitionMigrationCandidate({
                row, item, sourceMode: sourceMode!, toMode: params.toMode,
            });
            targetTriggerDefinitionsById.set(row.id, targetTriggerDefinitions);
            if (template.kind === "workflow" && template.repositoryBinding !== undefined) {
                repositoryBindingsById.set(row.id, template.repositoryBinding);
            }
            collectAutomationMigrationDefinitionWrites(writes, template, targetTriggerDefinitions);
        }
        if (runRows.length > 0) {
            const assertWorkflowEnvelope = createWorkflowStoredEnvelopeBatchAssertion();
            for (const row of runRows) {
                const item = runsById.get(row.id)!;
                const targetContent = automationRunMigrationDirectiveTargetContent(
                    row,
                    item,
                );
                assertAutomationRunStoredContentForAccountMode({
                    row,
                    mode: sourceMode!,
                    content: automationRunMigrationStoredContent(row),
                    allowLegacyResultSource: true,
                    assertWorkflowEnvelope,
                });
                assertAutomationRunOptionalContentNullnessPreserved({
                    source: automationRunMigrationStoredContent(row),
                    target: targetContent,
                });
                assertAutomationRunStoredContentForAccountMode({
                    row,
                    mode: params.toMode,
                    content: targetContent,
                    assertWorkflowEnvelope,
                    writes,
                });
                const workflow = item.workflow;
                if (workflow) {
                    assertWorkflowEnvelope({ raw: workflow.displaySummaryEnvelope, mode: params.toMode,
                        binding: { v: 1, purpose: "display_summary", accountId: params.accountId, runId: row.id } });
                    const byId = new Map(workflow.invocations.map((invocation) => [invocation.id, invocation]));
                    for (const invocation of workflowInvocationsByRunId.get(row.id)!) {
                        const binding = workflowInvocationStoredBinding(params.accountId, invocation);
                        assertWorkflowEnvelope({ raw: invocation.contentEnvelope, mode: sourceMode!, binding });
                        const target = byId.get(invocation.id)!;
                        assertWorkflowEnvelope({ raw: target.contentEnvelope, mode: params.toMode, binding });
                        if (target.film) {
                            const filmBinding = { v: 1 as const, purpose: "invocation_film" as const,
                                accountId: params.accountId, runId: row.id, recordId: invocation.id };
                            assertWorkflowEnvelope({ raw: target.film.sourceEnvelope, mode: sourceMode!, binding: filmBinding });
                            assertWorkflowEnvelope({ raw: target.film.envelope, mode: params.toMode, binding: filmBinding });
                        }
                        for (const [index, { ordinal, contentEnvelope }] of invocation.destinations.entries()) {
                            if (ordinal !== index) throw new WorkflowStoredContentError("invalid_input");
                            const destinationBinding = { v: 1 as const, purpose: "run_destination" as const,
                                accountId: params.accountId, runId: row.id, ordinal };
                            assertWorkflowEnvelope({ raw: contentEnvelope, mode: sourceMode!, binding: destinationBinding });
                            assertWorkflowEnvelope({ raw: target.destinationEnvelopes![index]!, mode: params.toMode, binding: destinationBinding });
                        }
                    }
                }
            }
        }
    } catch (error) {
        if (isAutomationMigrationInvalidContentError(error)) {
            // What follows a colon may quote the stored content, so only the fixed part is kept.
            return { status: "invalid_content", check: error.message.split(":", 1)[0]! };
        }
        throw error;
    }

    if (await readAccountScopedTargetWritesRejectionInTx(params.tx, params.accountId, params.toMode, writes, accountFence)) {
        return { status: "invalid_content", check: "target write format" };
    }
    for (const row of rows) {
        const item = templatesById.get(row.id)!;
        const repositoryBinding = repositoryBindingsById.get(row.id);
        const updated = await params.tx.automation.updateMany({
            where: {
                id: row.id,
                accountId: params.accountId,
                templateVersion: item.expectedTemplateVersion,
            },
            data: {
                templateCiphertext: item.templateCiphertext,
                templateVersion: { increment: 1 },
                ...(repositoryBinding !== undefined ? { workflowDefinitionId: repositoryBinding } : {}),
                // Same scheduling semantics as the staged transition path: the
                // re-seal changes bytes, never the next-run projection.
                updatedAt: new Date(),
            },
        });
        if (updated.count !== 1) {
            throw new AutomationAccountEncryptionMigrationConflictError("automations.template-write");
        }
        const triggerDefinitionTargets = targetTriggerDefinitionsById.get(row.id) ?? [];
        for (const triggerDefinitionTarget of triggerDefinitionTargets) {
            const triggerUpdated = await params.tx.automationTrigger.updateMany({
                where: {
                    id: triggerDefinitionTarget.triggerId,
                    automationId: row.id,
                    kind: triggerDefinitionTarget.triggerKind,
                    revision: triggerDefinitionTarget.triggerRevision,
                    definitionEnvelope: triggerDefinitionTarget.sourceEnvelope,
                },
                data: {
                    definitionEnvelope: triggerDefinitionTarget.targetEnvelope,
                    updatedAt: new Date(),
                },
            });
            if (triggerUpdated.count !== 1) {
                throw new AutomationAccountEncryptionMigrationConflictError("automations.trigger-definitions-write");
            }
        }

        const automation = await loadAutomationTx(params.tx, {
            accountId: params.accountId,
            automationId: row.id,
            includeDeleted: true,
        });
        if (!automation) {
            throw new AutomationAccountEncryptionMigrationConflictError("automations.readback");
        }
        await markAutomationChangedTx(params.tx, {
            accountId: params.accountId,
            automationId: row.id,
            publication: { previous: automation, current: automation },
        });
    }

    const runUpdates = runRows.map((row): RowValueUpdate => {
        const item = runsById.get(row.id)!;
        const cause = decodeAutomationRunCause(row);
        const sourceStoredCheckpoint = item.workflow ? encodeStoredText(item.workflow.sourceCheckpointEnvelope) : null;
        const storedCheckpoint = item.workflow ? encodeStoredText(item.workflow.checkpointEnvelope) : null;
        const storedResult = encodeStoredText(item.resultEnvelope);
        const placement = updateAdmittedTriggerDefinition(row.admittedPresetPlacement, item.triggerDefinitionEnvelope);
        // Resealing adds a revision without producing a new originating-Session result.
        const preserveAcknowledgement = row.originDeliveryAckRevision === row.revision;
        return {
            where: {
                id: row.id,
                accountId: params.accountId,
                revision: item.expectedRunRevision,
                ...(preserveAcknowledgement ? { originDeliveryAckRevision: row.revision } : {}),
                ...(item.workflow ? {
                    workflowAcceptedSnapshotEnvelope: item.workflow.sourceAcceptedSnapshotEnvelope,
                    resultRecipientEnvelope: item.workflow.resultRecipient?.sourceEnvelope ?? null,
                    workflowCheckpointEnvelope: row.workflowCheckpointEnvelopeBytes != null
                        ? sourceStoredCheckpoint!.value : item.workflow.sourceCheckpointEnvelope,
                    workflowCheckpointEnvelopeBytes: row.workflowCheckpointEnvelopeBytes != null ? sourceStoredCheckpoint!.bytes : null,
                } : {}),
                ...(cause === null
                    ? { originKind: "direct", automationId: null, causeKind: null }
                    : encodeAutomationRunCause(cause, row.causeScheduleTimezone)),
                // Run now can persist a retry key outside the public manual cause.
                ...(cause?.kind === "manual" ? { occurrenceKey: row.occurrenceKey } : {}),
            },
            set: {
                ...(preserveAcknowledgement ? { originDeliveryAckRevision: row.revision + 1 } : {}),
                triggerEvidenceEnvelope: item.triggerEvidenceEnvelope,
                occurrenceEvidenceEqualityTag:
                    item.occurrenceEvidenceEqualityTag,
                executionInputEnvelope: item.executionInputEnvelope,
                ...(placement === undefined ? {} : { admittedPresetPlacement: JSON.stringify(placement) }),
                ...(item.workflow ? {
                    workflowAcceptedSnapshotEnvelope: item.workflow.acceptedSnapshotEnvelope,
                    resultRecipientEnvelope: item.workflow.resultRecipient?.envelope ?? null,
                    workflowCheckpointEnvelope: storedCheckpoint!.value,
                    workflowCheckpointEnvelopeBytes: storedCheckpoint!.bytes,
                    workflowDisplaySummaryEnvelope: item.workflow.displaySummaryEnvelope,
                } : {}),
                resultEnvelope: storedResult.value,
                resultEnvelopeBytes: storedResult.bytes,
                replyContextEnvelope: item.replyContextEnvelope,
                errorMessage: item.failureDetailEnvelope
                    ?? (currentAutomationRunFailureDetailEnvelope(row) === null
                        ? row.errorMessage
                        : null),
                summaryCiphertext: null,
            },
        };
    });
    const updatedAt = new Date();
    const runsUpdated = await updateRowsFromValuesInTx(params.tx, {
        table: "AutomationRun",
        rows: runUpdates,
        matchTypes: {
            revision: "bigint",
            originDeliveryAckRevision: "bigint",
            workflowCheckpointEnvelopeBytes: "bytea",
            causeKind: "enum",
            causeTriggerKind: "enum",
            causeTriggerRevision: "bigint",
            causeOccurredAt: "timestamp",
            causeScheduledFor: "timestamp",
            causeSessionLifecycleEvent: "enum",
            causeSessionLifecycleRequestKind: "enum",
            causeSessionLifecyclePolicyKind: "enum",
            causeSessionLifecycleConfiguredCount: "bigint",
        },
        setTypes: { admittedPresetPlacement: "jsonb", workflowCheckpointEnvelopeBytes: "bytea", resultEnvelopeBytes: "bytea", originDeliveryAckRevision: "bigint" },
        increment: "revision",
        updatedAt,
    });
    if (!runsUpdated) throw new AutomationAccountEncryptionMigrationConflictError("automations.run-write");

    if (accountFence.account.currentness.encryptionMode === "plain" && params.toMode === "e2ee") {
        let afterId: string | undefined;
        while (true) {
            const events = await params.tx.automationRunEvent.findMany({
                where: { run: { accountId: params.accountId }, type: { in: [hostedAlertObservationEvent, hostedAlertReadingEvent] },
                    ...(afterId === undefined ? {} : { id: { gt: afterId } }) },
                select: { id: true, payload: true },
                orderBy: { id: "asc" },
                take: AUTOMATION_V3_RUN_LIST_MAX_ITEMS,
            });
            const readingsUpdated = await updateRowsFromValuesInTx(params.tx, {
                table: "AutomationRunEvent",
                setTypes: { payload: "jsonb" },
                rows: events.flatMap(({ id, payload }) => {
                    const { reading, sealedReading, sealedInboxOwed, ...rest } = readRecord(payload);
                    const seal = BrokerDataViewSealedReadingV1Schema.safeParse(sealedReading).data;
                    const readingAlreadyPublic = reading === undefined || WorkflowPublicCheckReadingV1Schema.safeParse(reading).success;
                    if (readingAlreadyPublic && (sealedReading === undefined || seal) && sealedInboxOwed === undefined) return [];
                    const parsed = WorkflowCheckReadingV1Schema.safeParse(reading).data;
                    const projected = { ...rest,
                        ...(parsed && { reading: projectBrokerDataViewReadingV1(parsed, "e2ee") }),
                        ...(seal && { sealedReading: seal }),
                    };
                    return [{ where: { id }, set: { payload: JSON.stringify(projected) } }];
                }),
            });
            if (!readingsUpdated) throw new AutomationAccountEncryptionMigrationConflictError("automations.readings-write");
            if (events.length < AUTOMATION_V3_RUN_LIST_MAX_ITEMS) break;
            afterId = events[events.length - 1]!.id;
        }
    }

    const invocationUpdates: RowValueUpdate[] = [];
    const destinations: (WorkflowRunDestinationWriteV1 & { rootRecordId: string; sourceContentEnvelope: string })[] = [];
    const workflowKeys: Parameters<typeof replaceWorkflowRunKeyEnvelopesInTx>[1]["runs"][number][] = [];
    for (const row of runRows) {
        const workflow = runsById.get(row.id)!.workflow;
        if (!workflow) continue;
        const targetInvocations = new Map(workflow.invocations.map(invocation => [invocation.id, invocation]));
        for (const source of workflowInvocationsByRunId.get(row.id)!) {
            const invocation = targetInvocations.get(source.id)!;
            invocationUpdates.push({
                where: { id: invocation.id, runId: row.id,
                    contentRevision: BigInt(invocation.expectedContentRevision), contentEnvelope: invocation.sourceContentEnvelope,
                    ...(invocation.film ? { filmEnvelope: invocation.film.sourceEnvelope } : {}) },
                set: { contentEnvelope: invocation.contentEnvelope, ...(invocation.film ? { filmEnvelope: invocation.film.envelope } : {}) },
            });
            for (const { ordinal, contentEnvelope } of source.destinations) {
                destinations.push({ rootRecordId: invocation.id, ordinal, sourceContentEnvelope: contentEnvelope,
                    contentEnvelope: invocation.destinationEnvelopes![ordinal]! });
            }
        }
        workflowKeys.push({ runId: row.id, expectedDataEncryptionKey: workflow.expectedDataEncryptionKey,
            recipientKeyEnvelopes: workflow.recipientKeyEnvelopes });
    }
    const invocationsUpdated = await updateRowsFromValuesInTx(params.tx, {
        table: "WorkflowRunInvocation",
        rows: invocationUpdates,
        matchTypes: { contentRevision: "bigint" },
        increment: "contentRevision",
        updatedAt,
    });
    if (!invocationsUpdated) {
        throw new AutomationAccountEncryptionMigrationConflictError("automations.invocation-write");
    }
    if (!await rewriteWorkflowDestinationsInTx(params.tx, destinations)) {
        throw new AutomationAccountEncryptionMigrationConflictError("automations.destinations-write");
    }
    if (!await activateWorkflowRunFileConversionsInTx(params.tx, params.accountId, fileWrites)) {
        throw new AutomationAccountEncryptionMigrationConflictError("automations.run-files-write");
    }
    try {
        await replaceWorkflowRunKeyEnvelopesInTx(params.tx, {
            actorAccountId: params.accountId, encryptionMode: params.toMode, runs: workflowKeys,
            ownerContentPublicKeyFingerprint: params.ownerContentPublicKeyFingerprint,
            targetAccountRecipient: params.targetAccountRecipient,
        });
    } catch (error) {
        if (error instanceof WorkflowRunAccessError && error.code === "currentness_conflict") {
            throw new AutomationAccountEncryptionMigrationConflictError("automations.run-keys-write");
        }
        throw error;
    }

    const cursors = new Map<string, AccountChangePublication>();
    const automationRunIds = runRows.filter(row => row.automationId !== null).map(row => row.id);
    for (const ids of automationPortableQueryChunks({ values: automationRunIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const updatedRuns = await params.tx.automationRun.findMany({
            where: { id: { in: [...ids] }, accountId: params.accountId },
            select: { ...automationRunUpdateSelect, originKind: true, causeKind: true },
        });
        if (updatedRuns.length !== ids.length) throw new AutomationAccountEncryptionMigrationConflictError("automations.run-readback-census");
        for (const run of updatedRuns) {
            const state = projectAutomationRunState(run.state);
            if (state === null || !isAutomationCauseRow(run)) throw new AutomationAccountEncryptionMigrationConflictError("automations.run-readback-state");
            const automationId = run.automationId;
            let cursor = cursors.get(automationId);
            if (!cursor) {
                cursor = await markAutomationChangedTx(params.tx, { accountId: params.accountId, automationId });
                cursors.set(automationId, cursor);
            }
            const publication = cursor;
            afterTx(params.tx, () => {
                emitAutomationRunUpdated({ accountId: params.accountId, run: { ...run, state }, cursor: publication.resolveCursor() });
            });
        }
    }

    if (rows.some((automation) =>
        automation.enabled
        && automation.deletedAt === null
        && automation.triggers.some((trigger) => (
            trigger.kind === "pluginEvent"
            && trigger.enabled
            && trigger.deletedAt === null
        ))
    )) {
        await ensureAutomationEventCatalogStateTx({
            tx: params.tx,
            accountId: params.accountId,
            projectionChanged: true,
        });
    }

    return await finish();
}

/**
 * Read-only exact Automation post-state matcher for Account-transition replay.
 */
export async function matchAutomationAccountEncryptionMigrationPostStateInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        toMode: "plain" | "e2ee";
        directive: AccountEncryptionMigrateAutomationsDirectiveInput;
        preparedRunFiles?: PreparedWorkflowRunFileConversions;
    }>,
): Promise<AutomationAccountEncryptionMigrationPostStateResult> {
    const directive = AccountEncryptionMigrateAutomationsDirectiveSchema.parse(
        params.directive,
    );
    const rows =
        await loadAutomationAccountEncryptionMigrationRowsInTx(
            params.tx,
            params.accountId,
        );
    const runRows = await loadAutomationMigrationDirectiveRunsInTx({
        tx: params.tx,
        accountId: params.accountId,
        sourceMode: params.toMode === "e2ee" ? "plain" : "e2ee",
        directive,
        replay: true,
    });
    if (runRows === null) return { status: "mismatch" };
    if (
        directive.action === "assert_empty"
        || directive.action === "clear"
    ) {
        return {
            status: rows.length === 0 && runRows.length === 0
                ? "matched"
                : "mismatch",
        };
    }
    if (
        automationMigrationItemsMatchInventory(
            rows,
            directive.templates,
            {
                versionOffset: 1,
                compareTargetContent: true,
            },
        ) !== "match"
    ) {
        return { status: "mismatch" };
    }
    const directiveRuns = directive.runs;
    if (
        automationMigrationRunItemsMatchInventory(
            runRows,
            directiveRuns,
            {
                revisionOffset: 1,
                compareTargetContent: true,
            },
        ) !== "match"
    ) {
        return { status: "mismatch" };
    }
    try {
        const templatesById = new Map(
            directive.templates.map((item) => [item.automationId, item] as const),
        );
        for (const row of rows) {
            const item = templatesById.get(row.id)!;
            const template = classifyAutomationMigrationTemplate({
                row,
                templateCiphertext: row.templateCiphertext,
                expectedTemplateVersion: item.expectedTemplateVersion,
                toMode: params.toMode,
            });
            if (template.kind === "workflow" && template.repositoryBinding !== undefined
                && template.repositoryBinding !== row.workflowDefinitionId) return { status: "mismatch" };
            await validateConvertedExistingSessionAutomationTargetTx({
                tx: params.tx,
                accountId: params.accountId,
                targetType: row.targetType,
                accountMode: params.toMode,
                ...(template.kind === "strict"
                    ? {
                        strictExistingSessionId:
                            template.strictExistingSessionId,
                    }
                    : template.kind === "legacy" ? {
                        templateCiphertext: row.templateCiphertext,
                        legacyExistingSessionId:
                            template.legacyTemplateEnvelopeAdmission?.existingSessionId,
                    } : {}),
            });
            assertAutomationTriggerDefinitionMigrationPostState({
                row,
                item,
                toMode: params.toMode,
            });
        }
        const runsById = new Map(
            directiveRuns.map((item) => [item.runId, item] as const),
        );
        const workflowRunIds = runRows
            .filter((row) => runsById.get(row.id)!.workflow !== undefined)
            .map((row) => row.id);
        const invocationsByRunId = await loadWorkflowRunInvocationsByRunIdInTx(
            params.tx,
            workflowRunIds,
        );
        const physicalKeyCountByRunId = await loadWorkflowRunDataKeyEnvelopeCountsByRunIdInTx(
            params.tx,
            workflowRunIds,
        );
        const keyCensusByRunId = params.toMode === "plain"
            ? null
            : await readWorkflowRunKeyProjectionsInTx(params.tx, {
                actorAccountId: params.accountId,
                runIds: workflowRunIds,
            });
        if (await matchWorkflowRunFileConversionsInTx({
            tx: params.tx, accountId: params.accountId, toMode: params.toMode, runs: directiveRuns,
            prepared: params.preparedRunFiles, replay: true,
        }) === null) return { status: "mismatch" };
        const assertWorkflowEnvelope = createWorkflowStoredEnvelopeBatchAssertion();
        for (const row of runRows) {
            assertAutomationRunStoredContentForAccountMode({
                row,
                mode: params.toMode,
                content: automationRunMigrationStoredContent(row),
                assertWorkflowEnvelope,
            });
            const item = runsById.get(row.id)!;
            if (item.workflow) {
                const workflow = item.workflow;
                if (row.workflowAcceptedSnapshotEnvelope !== workflow.acceptedSnapshotEnvelope
                    || row.workflowDisplaySummaryEnvelope !== workflow.displaySummaryEnvelope
                    || row.workflowCheckpointEnvelope !== workflow.checkpointEnvelope
                    || row.resultRecipientEnvelope !== (workflow.resultRecipient?.envelope ?? null)) {
                    return { status: "mismatch" };
                }
                const invocations = invocationsByRunId.get(row.id) ?? [];
                const byId = new Map(workflow.invocations.map((invocation) => [invocation.id, invocation]));
                if (byId.size !== workflow.invocations.length || byId.size !== invocations.length) {
                    return { status: "mismatch" };
                }
                for (const invocation of invocations) {
                    const target = byId.get(invocation.id);
                    if (!target || invocation.contentRevision !== BigInt(target.expectedContentRevision) + 1n
                        || invocation.contentEnvelope !== target.contentEnvelope
                        || invocation.filmEnvelope !== (target.film?.envelope ?? null)
                        || invocation.destinations.length !== (target.destinationEnvelopes?.length ?? 0)
                        || invocation.destinations.some(({ ordinal, contentEnvelope }, index) =>
                            ordinal !== index || contentEnvelope !== target.destinationEnvelopes?.[index])) return { status: "mismatch" };
                    assertWorkflowEnvelope({ raw: invocation.contentEnvelope,
                        mode: params.toMode, binding: workflowInvocationStoredBinding(params.accountId, invocation) });
                }
                const physicalKeyCount = physicalKeyCountByRunId.get(row.id) ?? 0;
                if (params.toMode === "plain") {
                    if (physicalKeyCount !== 0) return { status: "mismatch" };
                } else {
                    const census = keyCensusByRunId!.get(row.id)!;
                    const preparedById = new Map(workflow.recipientKeyEnvelopes.map((envelope) => [envelope.recipientAccountId, envelope]));
                    const eligible = census.recipients.filter((recipient) => {
                        const prepared = preparedById.get(recipient.recipientAccountId);
                        return prepared && recipient.contentPublicKeyFingerprint === prepared.recipientContentPublicKeyFingerprint;
                    });
                    if (physicalKeyCount !== eligible.length || !eligible.some((recipient) => recipient.recipientAccountId === params.accountId)
                        || eligible.some((recipient) => {
                            const prepared = preparedById.get(recipient.recipientAccountId)!;
                            return recipient.encryptedDataKey !== prepared.encryptedDataKey
                                || recipient.recipientContentPublicKeyFingerprint !== prepared.recipientContentPublicKeyFingerprint;
                        })) return { status: "mismatch" };
                }
            } else if (row.workflowAcceptedSnapshotEnvelope !== null && row.workflowCustodyState !== null) {
                return { status: "mismatch" };
            }
            if (
                item.triggerEvidenceEnvelope !== row.triggerEvidenceEnvelope
                || item.triggerDefinitionEnvelope !== readAdmittedTriggerDefinition(row.admittedPresetPlacement)
                || item.occurrenceEvidenceEqualityTag
                    !== row.occurrenceEvidenceEqualityTag
                || item.executionInputEnvelope !== row.executionInputEnvelope
                || item.resultEnvelope !== row.resultEnvelope
                || item.replyContextEnvelope !== row.replyContextEnvelope
                || item.failureDetailEnvelope
                    !== currentAutomationRunFailureDetailEnvelope(row)
                || row.summaryCiphertext !== null
            ) {
                return { status: "mismatch" };
            }
        }
    } catch {
        return { status: "mismatch" };
    }
    return { status: "matched" };
}

/** The Environment whose saved checks this change is about: null for none, undefined when it is not known to be one. */
export function readSavedCheckEnvironment({ previous, current }: AutomationMutationPublication): string | null | undefined {
    const own = (current ?? previous)?.deploymentEnvironmentId;
    const environments = new Set([own ?? null, ...[previous, current].flatMap(item => (item?.triggers ?? []).filter(isHomeMonitorTrigger)
        .map(trigger => homeMonitorEnvironmentId(readStoredHomeMonitor(trigger.definitionEnvelope))))].filter(id => id !== null));
    return own === undefined || environments.size > 1 ? undefined : [...environments][0] ?? null;
}

export async function markAutomationChangedTx(tx: Tx, params: {
    accountId: string; automationId: string; publication?: AutomationMutationPublication; savedCheckEnvironmentId?: string | null;
}): Promise<AccountChangePublication> {
    const needsSharedWorkflowSummary = params.publication === undefined
        || params.publication.previous?.workflowDefinitionId != null
        || params.publication.current?.workflowDefinitionId != null;
    if (needsSharedWorkflowSummary) {
        const previous = params.publication?.previous;
        await markSharedWorkflowTriggerSummaryChangedInTx(tx, params.automationId,
            previous?.templateCiphertext === undefined || previous.workflowDefinitionId === null
                ? undefined : { ...previous, templateCiphertext: previous.templateCiphertext });
    }
    const environmentId = params.publication ? readSavedCheckEnvironment(params.publication) : params.savedCheckEnvironmentId;
    const cursor = await markAccountChanged(tx, {
        accountId: params.accountId,
        kind: "automation",
        entityId: params.automationId,
        ...(environmentId === undefined ? {} : { hint: { deploymentSavedCheckEnvironmentId: environmentId } }),
    });
    if (params.publication) {
        await publishAutomationMutationInTx(tx, { ...params.publication, ownerCursor: cursor });
        const { previous, current } = params.publication;
        const homeTriggers = (item: AutomationMutationPublication['current']) => item?.enabled && !item.deletedAt
            ? item.triggers.filter(isHomeMonitorTrigger).map(trigger => `${trigger.id}:${trigger.revision}`).join(',') : '';
        if (homeTriggers(previous) !== homeTriggers(current)) afterTx(tx, publishHomeMonitorWake);

        const socialSchedule = (item: AutomationMutationPublication['current']) =>
            item?.cloudJobKind === 'social_publish' && !item.deletedAt ? item : undefined;
        const before = socialSchedule(previous);
        const after = socialSchedule(current);
        const selectedRevision = (item: typeof before) =>
            item?.triggers.find(trigger => !trigger.deletedAt && trigger.kind === 'schedule' && trigger.scheduleKind === 'once')?.revision;
        if (previous && (before?.enabled !== after?.enabled || selectedRevision(before) !== selectedRevision(after))) {
            await signalSocialHistoryChanged(tx, params.accountId);
        }
    }
    return cursor;
}

/** Publish a dedicated monitor edit through the same revision and catalog owners as Event CRUD. */
export async function publishHomeMonitorTriggerMutationInTx(tx: Tx, automation: AutomationListItem, triggerId: string, now: Date) {
    await advanceAutomationTriggerSetRevisionTx(tx, automation, now, triggerId);
    if (automation.enabled) await ensureAutomationEventCatalogStateTx({ tx, accountId: automation.accountId, projectionChanged: true });
    await deleteSupersededAutomationEventSourceStatusTx({ tx, triggerId });
    const updated = await loadAutomationTx(tx, { accountId: automation.accountId, automationId: automation.id });
    if (!updated) throw new Error('Failed to load Automation after Home monitor update');
    const forPublication = (item: AutomationListItem): NonNullable<AutomationMutationPublication['current']> => ({
        ...item, triggers: item.triggers.map(trigger => ({ ...trigger, definitionEnvelope: trigger.definitionEnvelope ?? null })),
    });
    await markAutomationChangedTx(tx, { accountId: automation.accountId, automationId: automation.id,
        publication: { previous: forPublication(automation), current: forPublication(updated) } });
}

const settledWorkflowCustody = "settled" as const;

/**
 * A Run may leave retained history only after both its execution lifecycle and
 * any Conversation reply custody have reached terminal states. Retention and
 * the user-initiated clear operation share this exact predicate so neither
 * path can make a still-actionable Run disappear.
 */
export function automationRunCustodyTerminalWhere() {
    return {
        state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] },
        replyHandoffState: { in: [...AUTOMATION_RUN_REPLY_HANDOFF_TERMINAL_STATES] },
        AND: [{ OR: [
            { workflowCustodyState: null },
            { workflowCustodyState: settledWorkflowCustody },
        ] }],
    };
}

/** Finished Workflow history can keep its own stored form after an Account transition. */
export function workflowRunRetainedHistoryWhere(tx: Tx): Prisma.AutomationRunWhereInput {
    return {
        // Keep the inverse predicate exhaustive for legacy rows with no custody.
        workflowCustodyState: { equals: "settled", not: null },
        workflowAcceptedSnapshotEnvelope: { not: null },
        finishedAt: { not: null },
        workflowInvocations: { none: { lifecycle: { in: [...WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1] } } },
        AND: [
            automationRunCustodyTerminalWhere(),
            { OR: [
                { originDeliveryAckRevision: null },
                { revision: { lte: tx.automationRun.fields.originDeliveryAckRevision } },
            ] },
        ],
    };
}

/** Actual live Run/turn publishers keep their retained cause ancestors readable. */
export async function readAutomationLiveCauseRunIdsTx(
    tx: Tx,
    accountId: string,
    additionalLiveRunWhere?: Prisma.AutomationRunWhereInput,
): Promise<ReadonlySet<string>> {
    const { sql, dialect } = storageSql();
    const roots = new Set<string>();
    const retain = (runs: readonly { id: string }[]) => {
        for (const { id } of runs) roots.add(id);
    };
    if (dialect === "sqlite") {
        const { state, replyHandoffState } = automationRunCustodyTerminalWhere();
        // Prisma cannot pin SQLite's indexes. Resolve handoff rowids from the covering
        // handoff index before reading Account ownership from the few matching rows.
        retain(await tx.$queryRaw<{ id: string }[]>(sql.sql`
            SELECT "id" FROM "AutomationRun" INDEXED BY "AutomationRun_accountId_state_dueAt_idx"
            WHERE "accountId" = ${accountId} AND "state" NOT IN (${sql.join(state.in)})
            UNION
            SELECT "id" FROM "AutomationRun"
            WHERE "rowid" IN (
                SELECT "rowid" FROM "AutomationRun" INDEXED BY "AutomationRun_replyHandoffState_replyHandoffDueAt_idx"
                WHERE "replyHandoffState" NOT IN (${sql.join(replyHandoffState.in)})
            ) AND "accountId" = ${accountId}
            UNION
            SELECT "id" FROM "AutomationRun" INDEXED BY "workflow_repo_lookup"
            WHERE "accountId" = ${accountId} AND "workflowCustodyState" <> ${settledWorkflowCustody}
        `));
        if (additionalLiveRunWhere) {
            retain(await tx.automationRun.findMany({
                where: { accountId, OR: [additionalLiveRunWhere] }, select: { id: true },
            }));
        }
    } else {
        const liveWhere = { NOT: automationRunCustodyTerminalWhere() };
        retain(await tx.automationRun.findMany({ where: {
            accountId, ...(additionalLiveRunWhere ? { OR: [liveWhere, additionalLiveRunWhere] } : liveWhere),
        }, select: { id: true } }));
    }
    const liveTurns = await tx.sessionTurn.findMany({ where: {
        status: "in_progress", initiator: "workflow", session: { accountId },
    }, select: { initiator: true, workDepth: true, workflowInvocationJson: true } });
    for (const turn of liveTurns) {
        const runId = parseStoredSessionTurnFacts(turn).workflowInvocation?.runId;
        if (runId !== undefined) roots.add(runId);
    }
    return (await readAutomationRunCauseChainTx(tx, [...roots])).runIds;
}

export type ClearAutomationRunHistoryResult =
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "cleared"; clearedRuns: number }>;

/**
 * The one user-facing history clear owner. It intentionally never cancels or
 * terminalizes a Run: the lifecycle owner remains authoritative for any work
 * that has not reached the shared retained-history predicate above.
 */
export async function clearAutomationRunHistory(params: {
    accountId: string;
    automationId: string;
}): Promise<ClearAutomationRunHistoryResult> {
    const result = await inTx<Extract<ClearAutomationRunHistoryResult, { status: "not_found" }> | {
        status: "cleared"; clearedRuns: number; uploads: Awaited<ReturnType<typeof deleteWorkflowRunsWithFilesInTx>>["uploads"];
    }>(async (tx) => {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId, automationIds: [params.automationId],
            runWhere: { accountId: params.accountId, automationId: params.automationId } });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
            tx,
            params.accountId, "content",
        );
        if (accountFence.status !== "ready") {
            return { status: "not_found" };
        }
        const automation = await loadAutomationTx(tx, {
            accountId: params.accountId,
            automationId: params.automationId,
        });
        if (!automation) {
            return { status: "not_found" };
        }
        // Live descendants and exact in-progress Workflow turns still publish
        // events. Their canonical cause chains must survive an ordinary clear.
        const retainedRunIds = await readAutomationLiveCauseRunIdsTx(tx, params.accountId);
        const candidates = await tx.automationRun.findMany({
            where: {
                accountId: params.accountId,
                automationId: automation.id,
                ...automationRunCustodyTerminalWhere(),
            },
            select: { id: true },
        });
        const runIdsToDelete = candidates.filter(run => !retainedRunIds.has(run.id)).map(run => run.id);
        const followAudience = await readWorkflowRunsFollowAudienceInTx(tx, runIdsToDelete);
        let clearedRuns = 0;
        const uploads: Awaited<ReturnType<typeof deleteWorkflowRunsWithFilesInTx>>["uploads"][number][] = [];
        for (const ids of automationPortableQueryChunks({
            values: runIdsToDelete,
            bindingsPerValue: 1,
            fixedBindings: 3 + AUTOMATION_RUN_TERMINAL_STATES.length + AUTOMATION_RUN_REPLY_HANDOFF_TERMINAL_STATES.length,
        })) {
            const deletion = await deleteWorkflowRunsWithFilesInTx(tx, params.accountId, {
                id: { in: [...ids] }, accountId: params.accountId, automationId: automation.id,
                ...automationRunCustodyTerminalWhere(),
            });
            clearedRuns += deletion.count;
            uploads.push(...deletion.uploads);
        }
        if (clearedRuns > 0) {
            await publishDeletedWorkflowRunsFollowWakesInTx(tx, followAudience);
            await markAutomationChangedTx(tx, {
                accountId: params.accountId,
                automationId: automation.id,
                publication: { previous: automation, current: automation },
            });
        }
        return { status: "cleared" as const, clearedRuns, uploads };
    }, { transactionClass: "automation-history-clear" });
    if (result.status !== "cleared") return { status: "not_found" };
    await cleanupDeletedWorkflowRunFiles(result.uploads);
    return { status: "cleared", clearedRuns: result.clearedRuns };
}

function emitAssignmentUpdates(params: {
    accountId: string;
    automationId: string;
    cursor: number;
    assignments: ReadonlyArray<{ machineId: string; enabled: boolean; updatedAt?: Date }>;
}): void {
    for (const assignment of params.assignments) {
        emitAutomationAssignmentUpdated({
            accountId: params.accountId,
            machineId: assignment.machineId,
            automationId: params.automationId,
            enabled: assignment.enabled,
            cursor: params.cursor,
            updatedAt: assignment.updatedAt ?? new Date(),
        });
    }
}

function buildAssignmentUpdateRows(params: {
    previousAssignments: ReadonlyArray<{ machineId: string; enabled: boolean; updatedAt?: Date }>;
    nextAssignments: ReadonlyArray<{ machineId: string; enabled: boolean; updatedAt?: Date }>;
}): Array<{ machineId: string; enabled: boolean; updatedAt?: Date }> {
    const nextByMachineId = new Map(
        params.nextAssignments.map((assignment) => [assignment.machineId, assignment] as const),
    );
    const rows: Array<{ machineId: string; enabled: boolean; updatedAt?: Date }> = [];
    const seenMachineIds = new Set<string>();

    for (const assignment of params.previousAssignments) {
        const nextAssignment = nextByMachineId.get(assignment.machineId);
        rows.push(nextAssignment ?? {
            machineId: assignment.machineId,
            enabled: false,
            updatedAt: assignment.updatedAt,
        });
        seenMachineIds.add(assignment.machineId);
    }

    for (const assignment of params.nextAssignments) {
        if (seenMachineIds.has(assignment.machineId)) {
            continue;
        }
        rows.push(assignment);
        seenMachineIds.add(assignment.machineId);
    }

    return rows;
}

type NormalizedAutomationTriggerWrite = Readonly<{
    data: Omit<Prisma.AutomationTriggerUncheckedCreateInput,
        "automationId" | "id" | "revision" | "createdAt" | "updatedAt">;
    isEvent: boolean;
    watchDeadline?: AutomationTriggerItem["watchDeadline"];
}>;

const AUTOMATION_TRIGGER_PRIVATE_FIELDS_CLEARED = {
    ...AUTOMATION_ACTION_TRIGGER_FIELDS_CLEARED,
    scheduleKind: null,
    scheduleExpr: null,
    everyMs: null,
    timezone: null,
    nextRunAt: null,
    scheduledAt: null,
    observationTransport: null,
    webhookEndpointId: null,
    observationStartsAt: null,
    checkpointedPullStartsAt: null,
    watcherMachineId: null,
    watcherMachineInstallationId: null,
    watcherPluginId: null,
    watcherMaterializationId: null,
    definitionEnvelope: null,
    schedulePolicyEnvelope: null,
    chartArtifactId: null,
    chartHeaderVersion: null,
    chartBodyVersion: null,
    sessionLifecycleEventsJson: null,
    sessionLifecycleFilterJson: null,
    sessionLifecyclePolicyKind: null,
    sessionLifecycleMatchCount: null,
    remainingOccurrences: null,
    sourceSessionId: null,
    sourceTurnId: null,
    sourceRunId: null,
    sourceRunMachineId: null,
    runLifecycleConfigurationJson: null,
} as const;

const AUTOMATION_TRIGGER_KIND_FIELDS_CLEARED = {
    ...AUTOMATION_TRIGGER_PRIVATE_FIELDS_CLEARED,
    eventPluginId: null,
    eventLocalId: null,
    sourceSelectorId: null,
    sourceContractVersion: null,
} as const;

function clearSharedChartConsentOnRepoint(
    data: Prisma.AutomationTriggerUncheckedUpdateInput,
    previousChartArtifactId: string | null | undefined,
): void {
    if (data.chartArtifactId !== undefined && data.chartArtifactId !== (previousChartArtifactId ?? null)) {
        data.sharedChartNoticeRecipientsJson = null;
    }
}

export function automationTriggerTombstoneUpdate(
    deletedAt: Date,
    kind: AutomationTriggerItem["kind"],
): Prisma.AutomationTriggerUncheckedUpdateInput {
    return {
        enabled: false,
        deletedAt,
        sharedChartNoticeRecipientsJson: null,
        ...(kind === "pluginEvent"
            ? AUTOMATION_TRIGGER_PRIVATE_FIELDS_CLEARED
            : AUTOMATION_TRIGGER_KIND_FIELDS_CLEARED),
        revision: { increment: 1 },
        updatedAt: deletedAt,
    };
}

function readAutomationExistingSessionTargetId(
    automation: Pick<AutomationListItem, "targetType" | "templateCiphertext">,
): string | null {
    if (automation.targetType !== "existing_session") return null;
    const parsed = parseAutomationStoredDefinitionExecutionRecipeV1(
        automation.templateCiphertext,
    );
    return parsed.kind === "available"
        && parsed.recipe.target.kind === "existingSession"
        ? parsed.recipe.target.sessionId
        : null;
}

/** Validate the retained target even when the trigger needs no database write. */
async function validateRetainedSessionLifecycleTriggerTargetTx(
    tx: Tx,
    automation: Pick<AutomationListItem, "targetType" | "templateCiphertext">,
    trigger: AutomationTriggerItem,
    serverIdentityId: string | null,
): Promise<void> {
    if (automation.targetType !== "existing_session" || trigger.kind !== "sessionLifecycle") return;
    validateSessionLifecycleExecutionTargetInequality({
        automationTargetType: automation.targetType,
        automationExistingSessionId: readAutomationExistingSessionTargetId(automation),
        input: decodeAutomationSessionLifecycleConfiguration(trigger).definition,
        serverIdentityId: serverIdentityId ?? await readCurrentServerIdentityId(process.env, tx),
    });
}

async function readHomeViewCheckStartsWriteInTx(tx: Tx, accountId: string) {
    const account = await tx.account.findUniqueOrThrow({
        where: { id: accountId }, select: { encryptionModeUpdatedAt: true },
    });
    return { subjectKind: homeViewCheckStartsSubjectKind, subjectKey: String(account.encryptionModeUpdatedAt.getTime()) };
}

function assertAutomationTriggerKindsForDefinition(
    definition: Pick<AutomationListItem, "templateCiphertext" | "cloudDataViewId" | "workflowDefinitionId">,
    triggers: readonly (AutomationTriggerDefinitionInput | AutomationTriggerDefinition | AutomationTriggerItem | undefined)[],
): void {
    if (isAutomationComposerPurposeV1(definition.workflowDefinitionId)) {
        const [trigger] = triggers;
        if (triggers.length !== 1 || trigger?.kind !== 'schedule'
            || ('schedule' in trigger ? trigger.schedule.kind : trigger.scheduleKind) !== 'once') {
            throw new AutomationValidationError('A scheduled composer item requires one once trigger');
        }
        return;
    }
    for (const trigger of triggers) {
        const eventRef = trigger?.kind === "pluginEvent"
            ? "eventRef" in trigger ? trigger.eventRef
                : trigger.eventPluginId && trigger.eventLocalId ? { pluginId: trigger.eventPluginId, localId: trigger.eventLocalId } : undefined
            : undefined;
        const refusal = readRepositoryWorkflowTriggerKindRefusalV1(definition.workflowDefinitionId, { kind: trigger?.kind, eventRef });
        if (refusal) throw new AutomationValidationError(refusal);
    }
    if (definition.cloudDataViewId === null && parseAutomationObservationOnlyDefinitionV1(definition.templateCiphertext) !== null
        && triggers.some(trigger => trigger?.kind !== "pluginEvent")) {
        throw new AutomationValidationError("Observation-only definitions support plugin Event sources only");
    }
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(definition.templateCiphertext);
    if (recipe.kind !== "available") return;
    if (recipe.recipe.placement === "action_invocation" && triggers.some(trigger => trigger?.kind !== "action")) {
        throw new AutomationValidationError("Invocation placement supports Action triggers only");
    }
    if (recipe.recipe.placement === "source_session"
        && triggers.some(trigger => !trigger || !isAccountSessionLifecycleTriggerV1(trigger))) {
        throw new AutomationValidationError("Source Session placement requires Account lifecycle triggers");
    }
}

async function normalizeAutomationTriggerWriteTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    authentication?: DeploymentAuthentication;
    automation: Pick<AutomationListItem,
        "id" | "targetType" | "templateCiphertext" | "templateVersion" | "scopeSessionId" | "workflowDefinitionId" | "cloudDataViewId"
        | "deploymentEnvironmentId">;
    triggerId: string;
    triggerRevision: number;
    input: AutomationTriggerDefinitionInput;
    serverIdentityId: string | null;
    accountCurrentness?: AutomationAccountCurrentnessWitnessV1;
    accountFence: ReadyAccountEncryptionTransitionFence;
    now: Date;
    existing?: AutomationTriggerItem | null;
    initializeScheduleCursor?: boolean;
    newbornSession?: AutomationSessionBirthContext;
}>): Promise<NormalizedAutomationTriggerWrite> {
    assertAutomationTriggerKindsForDefinition(params.automation, [params.input]);
    if (isPullRequestWatchDeadlineId(params.triggerId)) {
        throw new AutomationValidationError("Trigger identity is reserved for a PR watch deadline");
    }
    if ("triggerDefinitionEnvelope" in params.input && params.input.triggerDefinitionEnvelope?.t === "encrypted") {
        await assertAutomationAccountCiphertextWriteInTx(params.tx, params.accountId, params.accountFence, {
            kind: "automation_trigger_definition", ciphertext: params.input.triggerDefinitionEnvelope.c,
        });
    }
    const isPullRequest = params.input.kind === "prComment" || params.input.kind === "ciFailed";
    const deadline = isPullRequest ? params.input.deadline : undefined;
    const deadlineSchedule = deadline ? resolveTriggerDefinitionScheduleDbFields(deadline) : null;
    const watchDeadline = deadlineSchedule || params.existing?.watchDeadline
        ? await writeAutomationPullRequestWatchDeadlineTx({
            tx: params.tx, automationId: params.automation.id, triggerId: params.triggerId,
            revision: params.triggerRevision, enabled: params.input.enabled,
            scheduledAt: deadlineSchedule?.scheduledAt ?? null,
            existing: params.existing ?? undefined,
            initialNextRunAt: deadlineSchedule && params.initializeScheduleCursor && params.input.enabled
                ? resolveScheduledRunDueAt({ now: params.now, ...deadlineSchedule, nextRunAt: null }) : null,
        }) : undefined;
    const common = {
        enabled: params.input.enabled,
        deletedAt: null,
        ...AUTOMATION_TRIGGER_KIND_FIELDS_CLEARED,
    } as const;

    if (params.input.kind === "action") {
        if ('consentFor' in params.input) {
            return { isEvent: false, data: { ...common, kind: 'action',
                consentForAutomationId: params.input.consentFor.automationId,
                consentForTriggerId: params.input.consentFor.triggerId,
                consentedWorkflowRevision: params.input.consentedWorkflowRevision } };
        }
        return { isEvent: false, data: { ...common,
            ...await normalizeAutomationActionTriggerWriteInTx({ ...params, input: params.input }) } };
    }

    if (params.input.kind === "prComment" || params.input.kind === "ciFailed") {
        if (!params.automation.scopeSessionId) {
            throw new AutomationValidationError("Pull-request triggers require a scoped session");
        }
        const currentness = params.accountCurrentness
            ?? await fetchAutomationAccountCurrentnessWitnessTx(params.tx, params.accountId);
        if (!currentness) throw new AutomationStoredContentReadError("contentInvalid");
        const binding = {
            v: 1 as const, automationId: params.automation.id,
            triggerId: AutomationTriggerIdSchema.parse(params.triggerId),
            triggerRevision: params.triggerRevision, triggerKind: params.input.kind,
        };
        let envelope: string;
        if ("triggerDefinitionEnvelope" in params.input) {
            envelope = JSON.stringify(params.input.triggerDefinitionEnvelope);
            if (validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                raw: envelope, mode: currentness.mode, binding,
            }).kind !== "available") throw new AutomationStoredContentReadError("modeMismatch");
        } else {
            if (currentness.mode !== "plain") throw new AutomationStoredContentReadError("modeMismatch");
            const definition = projectAutomationPullRequestTriggerDefinitionV1(params.input);
            envelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "plain", binding, definition }));
        }
        return { isEvent: false, watchDeadline, data: { ...common, kind: params.input.kind,
            sourceSessionId: params.automation.scopeSessionId, definitionEnvelope: envelope } };
    }

    if (params.input.kind === "schedule") {
        const schedule = resolveTriggerDefinitionScheduleDbFields(params.input.schedule);
        const sameSchedule = params.existing?.kind === "schedule"
            && hasSameAutomationScheduleFields(params.existing, schedule);
        if (!sameSchedule) assertNewOnceScheduleIsFuture(schedule, params.now);
        const previousChartRef = params.existing ? projectAutomationCheckChartRef(params.existing) : undefined;
        const requestedChartRef = params.input.chartRef;
        const chartRef = requestedChartRef ?? previousChartRef;
        if (requestedChartRef && !sameAutomationCheckChartRef(previousChartRef, requestedChartRef)) {
            const chart = await readArtifactForCallerInTx(params.tx, {
                actorAccountId: params.accountId, authentication: sessionAccessAuthenticationFromTeamOperation(params.authentication), artifactId: requestedChartRef.artifactId,
            });
            if (!chart.ok || chart.artifact.kindHint !== ANALYTICS_VIEW_ARTIFACT_KIND_V1
                || chart.artifact.headerVersion !== requestedChartRef.revision.headerVersion
                || chart.artifact.bodyVersion !== requestedChartRef.revision.bodyVersion) {
                throw new AutomationValidationError("Check chart is unavailable");
            }
        }
        const policyEnvelope = encodeScheduleTriggerPolicyEnvelopeV1({
            overlapPolicy: params.input.overlapPolicy,
        }, params.existing?.kind === "schedule" ? params.existing.schedulePolicyEnvelope ?? null : undefined);
        const pause = resolveScheduleTriggerPauseV1(decodeScheduleTriggerPolicyEnvelopeV1(policyEnvelope));
        const unchangedSchedule = sameSchedule
            && ((params.existing?.schedulePolicyEnvelope ?? null) === policyEnvelope || pause.pausedUntil !== undefined);
        return {
            isEvent: false,
            data: {
                ...common,
                kind: "schedule",
                ...schedule,
                chartArtifactId: chartRef?.artifactId ?? null,
                chartHeaderVersion: chartRef?.revision.headerVersion ?? null,
                chartBodyVersion: chartRef?.revision.bodyVersion ?? null,
                schedulePolicyEnvelope: policyEnvelope,
                remainingOccurrences: schedule.scheduleKind === "once"
                    ? unchangedSchedule ? params.existing?.remainingOccurrences ?? 1 : 1
                    : null,
                // Effective enablement owns the cursor, independent of the
                // request shape: a paused trigger has no next occurrence even
                // when the same definition is redundantly supplied, an
                // unchanged active cadence retains its cursor (a null cursor
                // is then initialized from the transaction clock by the
                // canonical schedule-cursor owner), and a changed cadence
                // resets it.
                nextRunAt: params.initializeScheduleCursor && params.input.enabled
                    ? resolveScheduledRunDueAt({ now: params.now, ...schedule, nextRunAt: null, pause })
                    : params.input.enabled && unchangedSchedule ? params.existing?.nextRunAt ?? null : null,
            },
        };
    }

    if (params.input.kind === "runLifecycle") {
        const definition = { kind: "runLifecycle" as const, source: params.input.source, condition: params.input.condition };
        await validateAutomationRunLifecycleSourceTx(params.tx, params.accountId, definition);
        const encoded = createCanonicalJsonSigningInput(definition);
        const retains = params.existing?.kind === "runLifecycle"
            && createCanonicalJsonSigningInput(decodeAutomationRunLifecycleConfiguration(params.existing)) === encoded;
        return { isEvent: false, data: { ...common, kind: "runLifecycle", sourceRunId: definition.source.runId,
            sourceRunMachineId: definition.source.kind === "execution_run" ? definition.source.machineId : null,
            runLifecycleConfigurationJson: encoded, remainingOccurrences: retains ? params.existing?.remainingOccurrences ?? 1 : 1 } };
    }

    if (params.input.kind === 'sessionLifecycle') {
        const serverIdentityId = params.serverIdentityId ?? await readCurrentServerIdentityId(process.env, params.tx);
        const currentness = params.accountCurrentness
            ?? await fetchAutomationAccountCurrentnessWitnessTx(params.tx, params.accountId);
        if (!currentness) throw new AutomationStoredContentReadError('contentInvalid');
        const binding = { v: 1 as const, automationId: params.automation.id,
            triggerId: AutomationTriggerIdSchema.parse(params.triggerId),
            triggerRevision: params.triggerRevision, triggerKind: 'sessionLifecycle' as const };
        const { enabled: _enabled, ...submitted } = params.input;
        const structural = 'triggerDefinitionEnvelope' in submitted
            ? (({ triggerDefinitionEnvelope: _envelope, ...facts }) => facts)(submitted)
            : projectAutomationSessionLifecycleStructuralTrigger(submitted);
        const envelope = 'triggerDefinitionEnvelope' in submitted ? submitted.triggerDefinitionEnvelope
            : currentness.mode === 'plain' ? sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain', binding, definition: AutomationSessionLifecycleTriggerSchema.parse(submitted),
            }) : null;
        if (!envelope || validateAutomationTriggerDefinitionEnvelopeOuterForMode({
            raw: JSON.stringify(envelope), mode: currentness.mode, binding,
        }).kind !== 'available') throw new AutomationStoredContentReadError('modeMismatch');
        if (envelope.t === 'plain') {
            const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding, envelope });
            if (opened.kind !== 'available') throw new AutomationStoredContentReadError('contentInvalid');
            const projection = projectAutomationSessionLifecycleStructuralTrigger(
                AutomationSessionLifecycleTriggerSchema.parse(opened.definition),
            );
            if (!pluginJsonValuesEqual(projection, structural)) throw new AutomationStoredContentReadError('contentInvalid');
        }
        const retainsRegistration = params.existing?.kind === 'sessionLifecycle'
            && automationSessionLifecycleConfigurationsEqual(params.existing, structural);
        const retainsPolicy = params.existing?.kind === 'sessionLifecycle'
            && automationSessionLifecyclePoliciesEqual(params.existing, structural);
        const automationExistingSessionId = readAutomationExistingSessionTargetId(params.automation);
        const reArms = params.existing?.enabled === false && params.input.enabled;
        if (retainsRegistration && !reArms) validateSessionLifecycleExecutionTargetInequality({
            automationTargetType: params.automation.targetType,
            automationExistingSessionId, input: structural, serverIdentityId,
        });
        const lifecycle = !retainsRegistration || reArms
            ? await validateSessionLifecycleTriggerRegistrationTx({
                tx: params.tx, accountId: params.accountId,
                automationTargetType: params.automation.targetType, automationExistingSessionId,
                input: { ...structural, enabled: params.input.enabled }, newbornSession: params.newbornSession,
                serverIdentityId,
            }) : structural;
        const encoded = encodeAutomationSessionLifecycleConfiguration(lifecycle);
        return { isEvent: false, data: {
            ...common, kind: 'sessionLifecycle', ...encoded,
            definitionEnvelope: JSON.stringify(envelope),
            // Selection, event membership and enablement edits do not refund the
            // policy's consumed authoritative occurrence budget.
            remainingOccurrences: retainsPolicy && params.existing
                ? params.existing.remainingOccurrences
                : encoded.remainingOccurrences,
        } };
    }

    if (params.input.kind !== "pluginEvent") {
        throw new AutomationValidationError("Unsupported Automation trigger kind");
    }
    if ("homeViewCheck" in params.input) {
        const { homeViewCheck, eventRef, sourceSelectorId, sourceContractVersion } = params.input;
        if (!params.automation.workflowDefinitionId || params.automation.cloudDataViewId !== null
            || parseAutomationStoredWorkflowDefinitionRecipeV2(params.automation.templateCiphertext).kind !== "available") {
            throw new AutomationValidationError("A Home check trigger requires a saved Workflow");
        }
        const check = await params.tx.automationTrigger.findFirst({
            where: { id: homeViewCheck.triggerId, automationId: homeViewCheck.automationId, kind: "schedule",
                enabled: true, deletedAt: null, automation: {
                    accountId: params.accountId, enabled: true, deletedAt: null, cloudJobKind: "data_view_run",
                    cloudDataViewRevision: homeViewCheck.viewRevision,
                } },
            select: { automation: { select: { cloudDataViewId: true, templateCiphertext: true } } },
        });
        const hostedViewId = check?.automation.cloudDataViewId;
        if (!check || !hostedViewId
            || !parseAutomationObservationOnlyDefinitionV1(check.automation.templateCiphertext)?.brokerDelivery) {
            throw new AutomationValidationError("The saved Home check is unavailable");
        }
        const view = await params.tx.dataView.findFirst({
            where: { id: hostedViewId, accountId: params.accountId, viewArtifactId: homeViewCheck.viewId,
                revision: homeViewCheck.viewRevision, sourceKind: "broker_delivery", invalidatedAt: null },
            select: { id: true },
        });
        if (!view) throw new AutomationValidationError("The saved Home check View revision is unavailable");
        return { isEvent: false, data: { ...common, kind: "pluginEvent",
            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId, sourceContractVersion,
            observationTransport: "checkpointedPull", subjectKind: homeViewCheckSubjectKind,
            subjectKey: homeViewCheckSubjectKey(homeViewCheck),
            definitionEnvelope: JSON.stringify(StoredHomeViewCheckTriggerSchema.parse({ homeViewCheck })),
        } };
    }
    if (isHomeViewCheckReachedEventV1(params.input.eventRef)) {
        throw new AutomationValidationError("A Home check trigger requires its saved source");
    }
    const recordsPullStart = params.input.observationTransport.kind === "checkpointedPull"
        && readAutomationEventFilterPolicyV1(params.automation.workflowDefinitionId, params.input.eventRef) === "activePullRequest";
    const checkpointedPullStart = (sameSource: boolean) => recordsPullStart && params.input.enabled
        ? (sameSource && params.existing?.enabled ? (params.existing.checkpointedPullStartsAt ?? null) : params.now)
        : null;
    const placement = resolveEnvironmentAutomationPlacement({ templateCiphertext: params.automation.templateCiphertext,
        cloudJobKind: null, triggers: [] });
    const observationEnvironment = placement.kind === 'observation'
        ? parseAutomationObservationOnlyDefinitionV1(params.automation.templateCiphertext)?.deploymentEnvironment : undefined;
    let hostedPushTransport: HostedPushTransport | undefined;
    let allowSharedEnvironmentWatcher = false;
    if (placement.kind === 'hosted') {
        const transport = params.input.observationTransport;
        if (transport.kind !== 'durablePush') throw new AutomationValidationError('endpoint_unavailable');
        const target = { accountId: params.accountId, webhookEndpointId: transport.webhookEndpointId,
            sourceInstanceId: transport.webhookRoutingSourceInstanceId };
        if (transport.endpointMaterializationRef) {
            if (readManagedGithubRepositoryEventV1(params.input.eventRef) !== 'push'
                || !await readBrokerGithubPushWebhookEndpointInTx(params.tx, target)) {
                throw new AutomationValidationError('github_app_not_installed');
            }
        } else if (transport.setup || !await readHostedRepositoryWebhookEndpointTx(params.tx, { ...target, event: params.input.eventRef })) {
            throw new AutomationValidationError('endpoint_unavailable');
        }
        hostedPushTransport = transport;
    } else if (observationEnvironment) {
        const transport = params.input.observationTransport;
        if (transport.kind !== 'checkpointedPull') {
            throw new AutomationValidationError('Environment Event sources require checkpointed observation');
        }
        allowSharedEnvironmentWatcher = isSavedEnvironmentHealthStatusEvent({ eventPluginId: params.input.eventRef.pluginId,
            eventLocalId: params.input.eventRef.localId, sourceContractVersion: params.input.sourceContractVersion });
        if (!allowSharedEnvironmentWatcher) {
            const environment = await params.tx.deploymentEnvironment.findUnique({ where: { id: observationEnvironment.environmentId },
                select: { controllerMachineId: true } });
            if (transport.watcherMaterializationRef.machineId !== environment?.controllerMachineId) {
                throw new AutomationValidationError('Change the Environment controller to move this Event source');
            }
        }
    } else if (params.automation.deploymentEnvironmentId && params.input.observationTransport.kind === 'checkpointedPull'
        && isEnvironmentDeploymentSucceededTriggerV1(params.input, { environmentId: params.automation.deploymentEnvironmentId })) {
        // A manager's check after each deploy of this Environment is watched where the Environment is deployed from.
        const environment = await params.tx.deploymentEnvironment.findUnique({ where: { id: params.automation.deploymentEnvironmentId },
            select: { controllerMachineId: true } });
        allowSharedEnvironmentWatcher = params.input.observationTransport.watcherMaterializationRef.machineId === environment?.controllerMachineId;
    }
    if ("triggerDefinitionEnvelope" in params.input) {
        const event = await normalizeEncryptedAutomationPluginEventWriteTx({
            tx: params.tx,
            accountId: params.accountId,
            automationId: params.automation.id,
            triggerId: params.triggerId,
            triggerRevision: params.triggerRevision,
            serverIdentityId: params.serverIdentityId,
            accountCurrentness: params.accountCurrentness,
            input: params.input,
            allowSharedEnvironmentWatcher,
            hostedPushTransport,
            now: params.now,
        });
        return {
            isEvent: true,
            data: {
                ...common,
                kind: "pluginEvent",
                eventPluginId: params.input.eventRef.pluginId,
                eventLocalId: params.input.eventRef.localId,
                ...event,
                checkpointedPullStartsAt: checkpointedPullStart(params.existing?.observationTransport === "checkpointedPull"
                    && params.existing.sourceSelectorId === event.sourceSelectorId),
            },
        };
    }

    const event = await normalizeAutomationPluginEventWriteTx({
        tx: params.tx,
        accountId: params.accountId,
        triggerId: params.triggerId,
        triggerRevision: params.triggerRevision,
        serverIdentityId: params.serverIdentityId,
        accountCurrentness: params.accountCurrentness,
        input: params.input,
        allowSharedEnvironmentWatcher,
        hostedPushTransport,
    });
    const previousDefinition = params.existing?.kind === "pluginEvent" && !isHomeMonitorTrigger(params.existing)
        ? readPlainAutomationPluginEventDefinition(params.automation, params.existing)
        : null;
    const sameSourceIdentity = params.existing?.kind === "pluginEvent"
        && params.existing.eventPluginId === event.eventRef.pluginId
        && params.existing.eventLocalId === event.eventRef.localId
        && previousDefinition?.sourceInstanceId === event.definition.sourceInstanceId;
    const sourceSelectorId = sameSourceIdentity
        ? AutomationSourceSelectorIdV1Schema.parse(params.existing?.sourceSelectorId)
        : AutomationSourceSelectorIdV1Schema.parse(randomUUID());
    let retainedObservationStartsAt: Date | null = null;
    if (
        params.existing?.kind === "pluginEvent"
        && event.observationTransport === "durablePush"
        && params.existing.observationTransport === "durablePush"
        && params.existing.observationStartsAt !== null
        && params.existing.enabled
        && params.input.enabled
        && previousDefinition
        && durablePushObservationEligibilityFingerprint(event)
            === durablePushObservationEligibilityFingerprint({
                ...event,
                eventRef: {
                    pluginId: params.existing.eventPluginId ?? "",
                    localId: params.existing.eventLocalId ?? "",
                },
                definition: previousDefinition,
                sourceContractVersion: params.existing.sourceContractVersion ?? 0,
                webhookEndpointId: params.existing.webhookEndpointId ?? "",
                webhookRoutingSourceInstanceId:
                    previousDefinition.webhookRoutingSourceInstanceId ?? "",
            })
    ) {
        retainedObservationStartsAt = params.existing.observationStartsAt;
    }
    return {
        isEvent: true,
        data: {
            ...common,
            kind: "pluginEvent",
            eventPluginId: event.eventRef.pluginId,
            eventLocalId: event.eventRef.localId,
            sourceSelectorId,
            sourceContractVersion: event.sourceContractVersion,
            ...projectAutomationSubjectStructuralV1(event.definition.subject),
            ...automationPluginEventTransportColumns(
                event,
                params.now,
                retainedObservationStartsAt,
            ),
            checkpointedPullStartsAt: checkpointedPullStart(sameSourceIdentity && params.existing?.observationTransport === "checkpointedPull"),
            definitionEnvelope: sealPlainAutomationPluginEventDefinition({
                automationId: params.automation.id,
                triggerId: params.triggerId,
                triggerRevision: params.triggerRevision,
                sourceSelectorId,
                event,
            }),
        },
    };
}

/** Assignment deltas reuse the cursor allocated by the canonical mutation publisher. */
export function emitAutomationAssignmentMutationAfterTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    automation: AutomationListItem;
    cursor: AccountChangePublication;
    previousAssignments: AutomationListItem["assignments"];
}>): void {
    afterTx(params.tx, () => {
        emitAssignmentUpdates({
            accountId: params.accountId,
            automationId: params.automation.id,
            cursor: params.cursor.resolveCursor(),
            assignments: buildAssignmentUpdateRows({
                previousAssignments: params.previousAssignments,
                nextAssignments: params.automation.assignments,
            }),
        });
    });
}

const AUTOMATION_DEFINITION_LIST_CURSOR_PREFIX = "automation-definition-v1";

function encodeAutomationDefinitionListCursor(
    row: Pick<AutomationListItem, "id" | "updatedAt">,
): string {
    return Buffer.from(JSON.stringify([
        AUTOMATION_DEFINITION_LIST_CURSOR_PREFIX,
        row.updatedAt.getTime(),
        row.id,
    ]), "utf8").toString("base64url");
}

function decodeAutomationDefinitionListCursor(
    cursor: string | null | undefined,
): Readonly<{ updatedAt: Date; id: string }> | null {
    if (!cursor) return null;
    try {
        const decoded: unknown = JSON.parse(
            Buffer.from(cursor, "base64url").toString("utf8"),
        );
        if (!Array.isArray(decoded) || decoded.length !== 3) {
            throw new Error("invalid shape");
        }
        const [prefix, updatedAtMs, id] = decoded;
        if (
            prefix !== AUTOMATION_DEFINITION_LIST_CURSOR_PREFIX
            || typeof updatedAtMs !== "number"
            || !Number.isSafeInteger(updatedAtMs)
            || updatedAtMs < 0
            || typeof id !== "string"
            || id.length === 0
        ) {
            throw new Error("invalid fields");
        }
        const updatedAt = new Date(updatedAtMs);
        if (Number.isNaN(updatedAt.getTime())) throw new Error("invalid timestamp");
        return { updatedAt, id };
    } catch {
        throw new AutomationValidationError("Invalid Automation definition list cursor");
    }
}

/**
 * Current V3 definition paging through the canonical list projection. The
 * cursor carries exactly the stable public ordering tuple; it is not a
 * snapshot, count ceiling, or second catalog revision.
 */
export async function listAutomationDefinitionsPage(params: Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    actionId?: string;
    phase?: AutomationActionTrigger['phase'];
    subject?: AutomationSubjectV1;
    contextSubjects?: readonly AutomationSubjectV1[];
    limit?: number;
    cursor?: string | null;
    automationIds?: readonly string[];
    workflowDefinitionId?: string;
    workflowDefinitionIds?: readonly string[];
    scopeSessionId?: string;
    scope?: "account_inline" | "account_saved";
    managedTarget?: AutomationManagedTargetV1;
    includeUnindexedManagedTargets?: true;
    managedTargetUnindexed?: true;
    healthCheckSources?: AutomationDefinitionListRequest['healthCheckSources'];
    deploymentPreviewEnrollment?: AutomationDefinitionListRequest['deploymentPreviewEnrollment'];
    retainedPreviewEnrollments?: true;
    hostedDataViewArtifactId?: string;
    homeViewCheckSource?: AutomationDefinitionListRequest['homeViewCheckSource'];
    /** The explicit private-detail query uses the canonical full definition selection. */
    details?: true;
    renewalCandidates?: true;
    legacySessionLifecycleSelections?: true;
}>): Promise<Readonly<{
    automations: AutomationListItem[];
    nextCursor: string | null;
    attached?: WorkflowAttachedTriggerPageV1["attached"];
    skippedNotSharedCount?: number;
    legacySessionLifecycleSelections?: AutomationDefinitionDetailsResponse['legacySessionLifecycleSelections'];
}>> {
    if (params.subject !== undefined) {
        return { automations: [], ...await listAutomationAttachedTriggers({ ...params, subject: params.subject }) };
    }
    if (params.actionId !== undefined) {
        return { automations: [], ...await listAutomationAttachedTriggers({ ...params, actionId: params.actionId, phase: params.phase }) };
    }
    const previewEnrollment = params.deploymentPreviewEnrollment;
    if (previewEnrollment && previewEnrollment.serverId !== await getOrCreateServerIdentityId()) {
        return { automations: [], nextCursor: null };
    }
    const limit = Math.min(
        Math.max(Math.floor(params.limit ?? AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS), 1),
        AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS,
    );
    const cursor = decodeAutomationDefinitionListCursor(params.cursor);
    if (params.legacySessionLifecycleSelections) {
        const serverId = await getOrCreateServerIdentityId();
        const rows = await db.automation.findMany({
            where: { accountId: params.accountId, deletedAt: null,
                triggers: { some: legacyAutomationSessionSelectionWhere },
                ...(cursor ? { OR: [{ updatedAt: { lt: cursor.updatedAt } },
                    { updatedAt: cursor.updatedAt, id: { gt: cursor.id } }] } : {}) },
            select: { id: true, templateVersion: true, updatedAt: true,
                triggers: { where: legacyAutomationSessionSelectionWhere, select: legacyAutomationSessionSelectionSelect } },
            orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: limit + 1,
        });
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        return { automations: [], nextCursor: rows.length > limit && last ? encodeAutomationDefinitionListCursor(last) : null,
            legacySessionLifecycleSelections: page.map(row => AutomationLegacySessionLifecycleSelectionsV1Schema.parse({
                automationId: row.id,
                expectedTemplateVersion: row.templateVersion,
                selections: row.triggers.map(trigger => ({ triggerId: trigger.id, triggerRevision: trigger.revision,
                    ...readLegacyAutomationSessionSelection(trigger, serverId) })),
            })) };
    }
    const dataViewIds = params.hostedDataViewArtifactId === undefined ? undefined
        : await readHostedDataViewIdsForArtifact(db, { accountId: params.accountId, viewArtifactId: params.hostedDataViewArtifactId });
    if (dataViewIds?.length === 0) return { automations: [], nextCursor: null };
    const healthSelection = params.healthCheckSources;
    const exactHealthSources = healthSelection && 'sources' in healthSelection ? healthSelection.sources : undefined;
    const includeHomeMonitors = healthSelection !== undefined && 'includeHomeMonitors' in healthSelection && healthSelection.includeHomeMonitors === true;
    const healthEnvironmentId = healthSelection && 'environmentId' in healthSelection ? healthSelection.environmentId : undefined;
    const healthEventRefs = includeHomeMonitors
        ? [...HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.eventRefs, HOME_MONITOR_EVENT_REFS_V1.monitor]
        : HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.eventRefs;
    // The Home reads its own checks, so it finds the ones added for this Environment by what they say they are about.
    const environmentHomeChecks = healthEnvironmentId === undefined ? undefined : homeMonitorEnvironmentWhere(healthEnvironmentId);
    const healthTriggers: Prisma.AutomationTriggerWhereInput | undefined = healthSelection ? { kind: 'pluginEvent', deletedAt: null,
        sourceContractVersion: HEALTH_CHECK_EVENT_SOURCE_SELECTION_V1.sourceContractVersion,
        OR: [...healthEventRefs.map(ref => ({ eventPluginId: ref.pluginId, eventLocalId: ref.localId })),
            ...(environmentHomeChecks ? [environmentHomeChecks] : [])],
        ...(exactHealthSources ? { id: { in: exactHealthSources.map(source => source.triggerId) } } : {}),
    } : undefined;
    const andClauses: Prisma.AutomationWhereInput[] = [...listedAutomationVisibility.AND];
    if (params.renewalCandidates) {
        // Hosted arms and Restricted computer grants have an explicit grant. A Full computer can
        // keep the start in the sealed recipe, so use the assignment to discover it without opening recipes.
        andClauses.push({ enabled: true, OR: [
            { armedWorkflowGrant: { not: prismaRuntime.DbNull } },
            { assignments: { some: { enabled: true, machine: { accountId: { not: params.accountId } } } } },
        ] });
    }
    if (previewEnrollment) {
        andClauses.push({ OR: [
            { deploymentPreviewRole: 'preview_admission' },
            { deploymentPreviewRole: null, triggers: { some: { deletedAt: null, kind: 'pluginEvent',
                eventPluginId: DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.pluginId,
                eventLocalId: DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId, sourceContractVersion: 1 } } },
        ] });
    }
    if (params.retainedPreviewEnrollments) andClauses.push(retainedPreviewEnrollmentCandidates);
    if (healthTriggers) andClauses.push({ triggers: { some: healthTriggers } });
    if (params.homeViewCheckSource) andClauses.push({ triggers: { some: {
        kind: 'pluginEvent', deletedAt: null, subjectKind: homeViewCheckSubjectKind,
        subjectKey: homeViewCheckSubjectKey(params.homeViewCheckSource),
    } } });
    if (environmentHomeChecks) {
        andClauses.push({ OR: [{ deploymentEnvironmentId: healthEnvironmentId }, { triggers: { some: environmentHomeChecks } }] });
    }
    if (exactHealthSources) {
        andClauses.push({ OR: exactHealthSources.map(source => ({
            id: source.automationId, triggers: { some: { id: source.triggerId } },
        })) });
    }
    if (params.scope === "account_saved") andClauses.push({ workflowDefinitionId: { not: null }, scopeSessionId: null });
    if (params.managedTarget) {
        const managedTargetOr: Prisma.AutomationWhereInput[] = [
            { managedTargetIndexed: true, managedTargetHomeId: params.managedTarget.homeId, managedTargetManagedId: params.managedTarget.managedId },
        ];
        if (params.includeUnindexedManagedTargets) managedTargetOr.push({ managedTargetIndexed: false });
        andClauses.push({ OR: managedTargetOr });
    } else if (params.managedTargetUnindexed) {
        andClauses.push({ managedTargetIndexed: false });
    }
    if (cursor) {
        andClauses.push({ OR: [
            { updatedAt: { lt: cursor.updatedAt } },
            { updatedAt: cursor.updatedAt, id: { gt: cursor.id } },
        ] });
    }
    const baseSelect = params.details ? automationListItemSelect : automationDefinitionListItemSelect;
    const rows = await db.automation.findMany({
        where: {
            accountId: params.accountId,
            ...listedAutomationVisibility,
            ...(dataViewIds === undefined ? {} : { cloudJobKind: 'data_view_run', cloudDataViewId: { in: dataViewIds } }),
            ...(params.automationIds === undefined ? {} : { id: { in: [...new Set(params.automationIds)] } }),
            ...(params.workflowDefinitionId !== undefined ? { workflowDefinitionId: params.workflowDefinitionId } : {}),
            ...(params.workflowDefinitionIds !== undefined ? { workflowDefinitionId: { in: [...new Set(params.workflowDefinitionIds)] } } : {}),
            ...(params.scopeSessionId !== undefined ? { scopeSessionId: params.scopeSessionId } : {}),
            ...(params.scope === "account_inline" ? { workflowDefinitionId: null, scopeSessionId: null } : {}),
            ...(previewEnrollment ? { deploymentEnvironmentId: previewEnrollment.environmentId } : {}),
            AND: andClauses,
        },
        select: healthTriggers ? { ...baseSelect, triggers: { ...baseSelect.triggers,
            where: { ...baseSelect.triggers.where, ...healthTriggers },
        } } : baseSelect,
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        take: limit + 1,
    });
    const page = (rows.slice(0, limit) as AutomationListItem[]).map(projectAutomationPullRequestWatches);
    const last = page[page.length - 1];
    return {
        automations: page,
        nextCursor: rows.length > limit && last
            ? encodeAutomationDefinitionListCursor(last)
            : null,
    };
}

const retainedPreviewEnrollmentCandidates: Prisma.AutomationWhereInput = {
    deploymentEnvironmentId: null, workflowDefinitionId: null, scopeSessionId: null, targetType: null,
    triggers: { some: { kind: 'pluginEvent', observationTransport: { in: ['checkpointedPull', 'durablePush'] }, deletedAt: null } },
};

/** The purpose selection pages by saved time, including spent once triggers. */
export async function listScheduledComposerItems(params: Readonly<{
    accountId: string;
    purpose: AutomationComposerPurposeV1;
    scopeSessionId?: string;
    cursor?: string;
    limit: number;
}>) {
    const cursor = decodeAutomationDefinitionListCursor(params.cursor);
    return inReadSnapshot(async tx => {
        const rows = await tx.automationTrigger.findMany({
            where: {
                deletedAt: null, kind: 'schedule', scheduleKind: 'once', scheduledAt: { not: null },
                automation: { accountId: params.accountId, ...publicAutomationVisibility, deletedAt: null,
                    workflowDefinitionId: params.purpose, scopeSessionId: params.scopeSessionId ?? null },
                ...(cursor ? { OR: [
                    { scheduledAt: { gt: cursor.updatedAt } },
                    { scheduledAt: cursor.updatedAt, id: { gt: cursor.id } },
                ] } : {}),
            },
            select: { id: true, scheduledAt: true, automationId: true },
            orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
            take: params.limit + 1,
        });
        const page = rows.slice(0, params.limit);
        const last = page.at(-1);
        const definitions = page.length === 0 ? [] : await tx.automation.findMany({
            where: { id: { in: page.map(row => row.automationId) } },
            select: automationDefinitionListItemSelect,
        });
        const { sql, identifier } = storageSql();
        // One indexed top-one lookup per displayed trigger, in a single page read.
        const lastRuns = page.length === 0 ? [] : await tx.$queryRaw<{
            id: string;
            triggerId: string;
            state: string;
            errorCode: string | null;
            errorMessage: string | null;
            producedSessionId: string | null;
            createdAt: Date | bigint | number | string;
        }[]>(sql.sql`
            SELECT r.${identifier('id')}, t.${identifier('id')} AS ${identifier('triggerId')},
                r.${identifier('state')}, r.${identifier('errorCode')}, r.${identifier('errorMessage')},
                r.${identifier('createdAt')}, s.${identifier('id')} AS ${identifier('producedSessionId')}
            FROM ${identifier('AutomationTrigger')} t
            JOIN ${identifier('AutomationRun')} r ON r.${identifier('id')} = (
                SELECT candidate.${identifier('id')}
                FROM ${identifier('AutomationRun')} candidate
                WHERE candidate.${identifier('triggerId')} = t.${identifier('id')}
                  AND candidate.${identifier('causeTriggerRevision')} = t.${identifier('revision')}
                  AND candidate.${identifier('automationId')} = t.${identifier('automationId')}
                  AND candidate.${identifier('accountId')} = ${params.accountId}
                  AND candidate.${identifier('causeKind')} = 'trigger'
                  AND candidate.${identifier('causeTriggerKind')} = 'schedule'
                ORDER BY candidate.${identifier('createdAt')} DESC, candidate.${identifier('id')} DESC
                LIMIT 1
            )
            LEFT JOIN ${identifier('Session')} s ON s.${identifier('id')} = r.${identifier('producedSessionId')}
                AND s.${identifier('accountId')} = ${params.accountId}
            WHERE t.${identifier('id')} IN (${sql.join(page.map(row => row.id))})
        `);
        const definitionById = new Map(definitions.map(definition => [definition.id, definition as AutomationListItem]));
        const lastRunByTriggerId = new Map(lastRuns.map(({ createdAt, ...run }) =>
            [run.triggerId, { ...run, createdAt: storedDateTimestamp(createdAt) }]));
        return {
            items: page.flatMap(row => {
                const definition = definitionById.get(row.automationId);
                return definition ? [{ definition, lastRun: lastRunByTriggerId.get(row.id) ?? null }] : [];
            }),
            nextCursor: rows.length > params.limit && last?.scheduledAt
                ? encodeAutomationDefinitionListCursor({ updatedAt: last.scheduledAt, id: last.id }) : null,
        };
    });
}

/** Retention can remove the definition before the worker rereads its exact assignment. */
export async function hasDeletedAutomationForWorker(accountId: string, automationId: string): Promise<boolean> {
    return inReadSnapshot(async tx => {
        const automation = await tx.automation.findFirst({
            where: { id: automationId, accountId },
            select: { deletedAt: true },
        });
        if (automation) return automation.deletedAt !== null;

        const changeKey = { kind: 'automation', entityId: automationId };
        if (
            !isAutomationDefinitionChangeV1(changeKey)
            || automationId === AUTOMATION_SETTINGS_CHANGE_ENTITY_ID
            || isMachineAutomationAssignmentResidencyChangeEntityIdV1(automationId)
        ) return false;
        const change = await tx.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId, ...changeKey } },
            select: { entityId: true },
        });
        return change !== null;
    });
}

export async function hasPendingAutomationBackfill(accountId: string): Promise<boolean> {
    const [unindexedManagedTarget, legacySessionSelection, retainedPreview] = await Promise.all([
        db.automation.findFirst({
            where: { accountId, deletedAt: null, managedTargetIndexed: false },
            select: { id: true },
        }),
        db.automation.findFirst({
            where: {
                accountId,
                deletedAt: null,
                triggers: { some: legacyAutomationSessionSelectionWhere },
            },
            select: { id: true },
        }),
        db.automation.findFirst({ where: { accountId, deletedAt: null, ...retainedPreviewEnrollmentCandidates }, select: { id: true } }),
    ]);
    return unindexedManagedTarget !== null || legacySessionSelection !== null || retainedPreview !== null;
}

export async function getAutomation(params: {
    accountId: string;
    automationId: string;

}): Promise<AutomationListItem | null> {
    return await inReadSnapshot(async (tx) => {
        return await loadAutomationTx(tx, params);
    }, { transactionClass: "automation-definition-get" });
}

async function assertWorkflowPresetSetupTx(tx: Tx, params: Readonly<{
    accountId: string;
    accountFence: ReadyAccountEncryptionTransitionFence;
    authentication?: DeploymentAuthentication;
    recipe: ReturnType<typeof parseAutomationStoredWorkflowDefinitionRecipeV2>;
    enabled: boolean;
    checkTerms?: boolean;
    previousTemplateCiphertext?: string;
    enablesPreset?: boolean;
}>): Promise<void> {
    if (params.recipe.kind !== 'available' || !params.recipe.recipe.presetTarget) return;
    const target = params.recipe.recipe.presetTarget;
    const previous = params.previousTemplateCiphertext === undefined ? undefined
        : parseAutomationStoredWorkflowDefinitionRecipeV2(params.previousTemplateCiphertext);
    const previousTarget = previous?.kind === 'available' ? previous.recipe.presetTarget : undefined;
    const needsTerms = params.checkTerms !== false && requiresHappierCloudTerms(process.env)
        && (params.enablesPreset || previousTarget?.homeId !== target.homeId || previousTarget?.presetId !== target.presetId);
    if (!params.enabled && !needsTerms) return;
    if (await readCurrentServerIdentityId(process.env, tx) !== target.homeId) return;

    const { getMachinePresetInTx, requirePlainHostedPresetTermsInTx, resolveMachinePresetForAcquireInTx } =
        await import('@/app/machines/managed/machinePresetService');
    const caller = { accountId: params.accountId, authentication: params.authentication };
    const found = await getMachinePresetInTx(tx, { ...caller, includeLastUsedAt: false,
        input: { homeId: target.homeId, id: target.presetId } });
    if (found.kind === 'refused') {
        if (params.enabled) throw new AutomationValidationError(found.code);
        return;
    }
    if (params.enabled) {
        if (found.preset.archivedAt !== undefined) throw new AutomationValidationError('preset_archived');
        if ((await readPresetsManagedByOtherMembersInTx(tx, { accountId: params.accountId, presetIds: [target.presetId] })).size > 0) {
            if (params.accountFence.account.currentness.encryptionMode !== 'plain') {
                throw new AutomationValidationError(PRESET_MANAGED_BY_OTHER_MEMBER);
            }
            const { ManagedMachineError } = await import('@/app/machines/managed/managedRows');
            try {
                const { preset } = found;
                // Setup needs the Preset's permission but does not choose the Run's controller.
                const { readManagedPresetPoolCandidatesInTx } = await import('@/app/machines/managed/machinePresetPool');
                const pool = preset.controllerPoolId ? await readManagedPresetPoolCandidatesInTx(tx, caller, preset) : undefined;
                const eligible = await resolveMachinePresetForAcquireInTx(tx, {
                    accountId: params.accountId, authentication: { authenticationAuthority: 'account_automation' },
                    homeId: target.homeId, id: target.presetId, checkCapacity: false,
                    boundController: pool?.candidates[0]?.controller });
                if (eligible.kind !== 'ready') {
                    throw new AutomationValidationError(eligible.kind === 'refused' ? eligible.accessError ?? eligible.code : 'request_conflict');
                }
                const { assertScheduledManagedPresetSetupInTx } = await import('@/app/machines/managed/managedAcquire');
                await assertScheduledManagedPresetSetupInTx(tx, { selected: eligible, accountId: params.accountId });
            } catch (error) {
                if (error instanceof ManagedMachineError) throw new AutomationValidationError(error.code);
                throw error;
            }
        }
    }
    if (needsTerms) {
        await requirePlainHostedPresetTermsInTx(tx, { accountId: params.accountId, preset: found.preset, env: process.env });
    }
}

function composerDefinitionDisplay(binding: string | null | undefined) {
    return isAutomationComposerPurposeV1(binding)
        ? { name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null }
        : undefined;
}

/** Validates the scope and assignment of the one existing trigger-set owner. */
async function assertWorkflowTriggerContextTx(tx: Tx, params: Readonly<{
    accountId: string;
    accountFence: ReadyAccountEncryptionTransitionFence;
    authentication?: DeploymentAuthentication;
    targetType: AutomationTargetType | null;
    workflowDefinitionId: string | null;
    scopeSessionId: string | null;
    enabled: boolean;
    assignments: readonly AutomationAssignmentInput[];
    existingAssignments?: AutomationListItem['assignments'];
    previousTemplateCiphertext?: string;
    enablesPreset?: boolean;
    templateCiphertext: string;
    consentOnly?: boolean;
    cloudTarget?: boolean;
}>): Promise<void> {
    const execution = parseAutomationStoredDefinitionExecutionRecipeV1(params.templateCiphertext);
    const purpose = execution.kind === 'available' ? automationComposerPurposeForTargetV1(execution.recipe.target.kind) : undefined;
    if (purpose !== undefined || isAutomationComposerPurposeV1(params.workflowDefinitionId)) {
        const scopeSessionId = params.scopeSessionId;
        if (purpose === undefined || purpose !== params.workflowDefinitionId || params.targetType !== null
            || params.cloudTarget || params.consentOnly || params.assignments.length !== 1
            || (purpose === COMPOSER_MESSAGE_PURPOSE_V1) !== (scopeSessionId !== null)) {
            throw new AutomationValidationError('Scheduled composer item has invalid context');
        }
        if (scopeSessionId !== null && !await tx.session.findFirst({
            where: { id: scopeSessionId, accountId: params.accountId }, select: { id: true },
        })) {
            throw new AutomationValidationError('Scheduled message Session is unavailable');
        }
        assertAutomationAssignmentLiveness({ ...params, observationOnly: false, hasPresetTarget: false });
        return;
    }
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(params.templateCiphertext);
    if (isRepositoryWorkflowBindingV1(params.workflowDefinitionId)) {
        const encrypted = params.accountFence.account.currentness.encryptionMode === 'e2ee';
        if (encrypted !== (params.workflowDefinitionId === PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1)) {
            throw new AutomationValidationError('source_unavailable');
        }
        const [assignment] = params.assignments;
        if (params.cloudTarget || params.targetType !== null || params.assignments.length > 1
            || (params.enabled && !assignment) || recipe.kind !== 'available' || choosesComputerAtAdmission(recipe.recipe)
            || recipe.recipe.placement !== undefined) {
            throw new AutomationValidationError(WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1);
        }
        if (recipe.recipe.workflow.t === 'plain') {
            if (readTriggerTargetV1(params, recipe.recipe.workflow.v).kind !== 'available') {
                throw new AutomationValidationError('source_unavailable');
            }
            const workspace = AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.recipe.workflow.v).workspace;
            const machineId = assignment?.machineId
                ?? (workspace?.sessionPlacement?.kind === 'machine' ? workspace.sessionPlacement.target.machineId : undefined);
            if (!workspace || !usesExistingRepositoryWorkflowCheckoutV1({ ...workspace, machineId })) {
                throw new AutomationValidationError(WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1);
            }
        }
    }
    if (recipe.kind === 'available' && recipe.recipe.placement === 'hosted_deploy_on_push') {
        if (params.targetType !== null || params.workflowDefinitionId !== null || params.scopeSessionId !== null
            || params.cloudTarget || params.consentOnly) {
            throw new AutomationValidationError('Hosted Deploy on push requires an inline Account Workflow');
        }
        return;
    }
    if (params.cloudTarget) {
        if (params.targetType !== null || params.scopeSessionId !== null || params.assignments.length !== 0 || params.consentOnly) {
            throw new AutomationValidationError('Cloud execution requires an unassigned Account workflow');
        }
        if (params.enabled) {
            const pin = parseAutomationObservationOnlyDefinitionV1(params.templateCiphertext)?.brokerDelivery;
            if (pin && !pin.input) throw new AutomationValidationError('data_view_rearm_required');
        }
        return;
    }
    const observationOnly = parseAutomationObservationOnlyDefinitionV1(params.templateCiphertext) !== null;
    if (recipe.kind === "available" && recipe.recipe.placement !== undefined) {
        if (params.targetType !== null || params.workflowDefinitionId === null || params.scopeSessionId !== null
            || params.assignments.length !== 0) {
            throw new AutomationValidationError(recipe.recipe.placement === "source_session"
                ? "Source Session placement requires an unassigned Account Workflow"
                : "Invocation placement requires an unassigned Account Workflow");
        }
        return;
    }
    const hasPresetTarget = recipe.kind === "available" && choosesComputerAtAdmission(recipe.recipe);
    assertAutomationAssignmentLiveness({ ...params, observationOnly, hasPresetTarget });
    if (observationOnly) {
        if (params.targetType !== null || params.workflowDefinitionId !== null || params.scopeSessionId !== null
            || params.assignments.length > 0) {
            throw new AutomationValidationError("Observation-only definitions have no execution context");
        }
        return;
    }
    if (params.targetType !== null) {
        if (params.workflowDefinitionId !== null || params.scopeSessionId !== null) {
            throw new AutomationValidationError("Workflow trigger context requires a workflow recipe");
        }
        return;
    }
    if (!params.consentOnly) {
        await assertWorkflowPresetSetupTx(tx, { accountId: params.accountId, accountFence: params.accountFence,
            authentication: params.authentication, recipe, enabled: params.enabled,
            previousTemplateCiphertext: params.previousTemplateCiphertext, enablesPreset: params.enablesPreset });
    }
    // New authoring remains single-project. Drafts and managed presets can
    // have no assignment. An edit can keep its exact existing placement.
    if (!params.consentOnly && params.assignments.length !== 1
        && !(params.assignments.length === 0 && (!params.enabled || hasPresetTarget))
        && !(params.existingAssignments
            && automationAssignmentsMatch(params.existingAssignments, params.assignments))) {
        throw new AutomationValidationError("A workflow trigger set requires exactly one machine assignment");
    }
    // Assignment writes separately admit Workflow starts as this Account.
    if (params.scopeSessionId !== null && !await tx.session.findFirst({
        where: { id: params.scopeSessionId, accountId: params.accountId }, select: { id: true },
    })) {
        throw new AutomationValidationError("Workflow trigger scope session is unavailable");
    }
}

function isHostedDeploymentReceiptTrigger(
    trigger: Extract<AutomationTriggerDefinitionInput | AutomationTriggerDefinition, { kind: 'pluginEvent' }>,
    environment: { serverId: string; environmentId: string; previewRole?: string },
): boolean {
    if (environment.previewRole !== undefined) return false;
    if (!('sourceConfig' in trigger) && !('triggerDefinitionEnvelope' in trigger)) return false;
    // Home uses its own receipt for the admitted Environment. The Account's private watcher definition can stay opaque.
    return 'triggerDefinitionEnvelope' in trigger
        ? isSuccessfulDeploymentReceiptEventV1(trigger)
        : isCloudDeploymentReceiptTriggerV1(trigger, environment);
}

function hasSavedCloudExecutionTarget(automation: Pick<AutomationListItem, 'cloudJobKind' | 'cloudSiteId' | 'cloudDataViewId'>) {
    return automation.cloudJobKind === 'workflow_template' || automation.cloudSiteId !== null || automation.cloudDataViewId !== null;
}

function assertAuthoredCloudGscCredential(target: Extract<AutomationCloudGrowthTarget, { jobKind: 'gsc_sync' }>): void {
    if (target.secret?.issuer === 'private_broker' || (target.secret === undefined) === (target.broker === undefined)) {
        throw new AutomationValidationError('Search Console schedule needs exactly one supported credential');
    }
}

async function assertCurrentCloudGrowthTargetTx(tx: Tx, input: Readonly<{
    accountId: string; workflow: unknown; target: { siteId: string | null; jobKind: string }; enabled: boolean;
    termsAcceptance?: HostedTermsAcceptance;
}>): Promise<void> {
    if (input.target.jobKind === 'workflow_template') {
        if (!await readCloudGrowthLearningTemplate(input.target, input.workflow)) {
            throw new AutomationValidationError('Hosted Workflow template is unavailable');
        }
        if (input.enabled) {
            try {
                await requireHostedGrowthPlacementPlanInTx(tx, input.accountId, process.env);
            } catch (error) {
                if (error instanceof HostedGrowthPlacementPlanError) throw new AutomationValidationError(error.code);
                throw error;
            }
            await acceptHostedTermsOptInInTx(tx, { accountId: input.accountId,
                context: 'always_on', acceptance: input.termsAcceptance, env: process.env });
            const readiness = await readCloudWorkflowTemplateRecipientInTx(tx, input.accountId);
            if (!readiness.ok) throw new AccountRecipientKeyUnavailableError(readiness.error);
        }
    }
    if (input.target.siteId === null && input.target.jobKind === 'workflow_template') return;
    const placement = input.target.siteId === null ? null
        : await readGrowthPlacementForAdmissionInTx(tx, input.accountId, input.target.siteId);
    if (placement?.placement.kind !== 'cloud') throw new AutomationValidationError('Cloud Growth site is unavailable');
}

async function assertCurrentCloudDataViewTargetTx(tx: Tx, accountId: string, target: Readonly<{
    dataViewId: string; revision: number;
}>, brokerDelivery: boolean): Promise<void> {
    const view = await tx.dataView.findFirst({
        where: { id: target.dataViewId, accountId, revision: target.revision, invalidatedAt: null },
        select: { sourceKind: true },
    });
    if (!view) throw new AutomationValidationError('Hosted Data View target is unavailable');
    if (brokerDelivery !== (view.sourceKind === 'broker_delivery')) {
        throw new AutomationValidationError('automation_rearm_required');
    }
    const refusal = readHostedDataViewAdmissionRefusal(view.sourceKind);
    if (refusal) throw new AutomationValidationError(refusal);
}

function resolveAutomationCreateTriggerInputs(input: AutomationUpsertInput): readonly AutomationTriggerCreateRequest[] {
    return isAutomationCurrentUpsertInput(input)
            ? input.triggers
            : input.schedule.kind === "manual" ? [] : [{
                triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
                trigger: {
                    kind: "schedule",
                    enabled: true,
                    schedule: input.schedule.kind === "interval"
                        ? {
                            kind: "interval",
                            scheduleExpr: null,
                            everyMs: input.schedule.everyMs,
                            timezone: input.schedule.timezone ?? null,
                        }
                        : {
                            kind: "cron",
                            scheduleExpr: input.schedule.scheduleExpr,
                            everyMs: null,
                            timezone: input.schedule.timezone ?? null,
                        },
                },
            }];
}

const automationScalarSelect = {
    id: true, accountId: true, name: true, description: true, enabled: true,
    cloudSiteId: true, cloudJobKind: true, cloudScheduledPostId: true, cloudTeamId: true, cloudMediaHandoffs: true, cloudGrowthTarget: true,
    cloudDataViewId: true, cloudDataViewRevision: true,
    priority: true, maxConcurrentRuns: true,
    workflowDefinitionId: true, scopeSessionId: true,
    deploymentEnvironmentId: true,
    deploymentPreviewRole: true,
    managedTargetHomeId: true, managedTargetManagedId: true, managedTargetIndexed: true,
    targetType: true, templateCiphertext: true, templateVersion: true,
    createdAt: true, updatedAt: true,
} satisfies Prisma.AutomationSelect;

/** Canonical Automation create writer, composable with Session birth in its transaction. */
export async function createAutomationInTx(tx: Tx, params: Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    termsAcceptance?: HostedTermsAcceptance;
    input: AutomationUpsertInput;
    serverIdentityId?: string | null;
    newbornSession?: AutomationSessionBirthContext;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
}>): Promise<AutomationListItem> {
    const currentUpsert = isAutomationCurrentUpsertInput(params.input) ? params.input : null;
    const requestedDeploymentEnvironment = currentUpsert
        ? currentUpsert.observationOnly?.deploymentEnvironment
            ?? (currentUpsert.executionRecipe?.v === 2 ? currentUpsert.executionRecipe.deploymentEnvironment : undefined)
        : undefined;
    // One pre-existence + deploymentEnvironment lookup avoids duplicate findUnique,
    // empty-row publication audience scans, and duplicate Account fences on fresh creates.
    const existingAutomationRef = currentUpsert
        ? await tx.automation.findUnique({
            where: { id: currentUpsert.automationId },
            select: { deploymentEnvironmentId: true },
        })
        : null;
    if (existingAutomationRef?.deploymentEnvironmentId) {
        await lockAutomationDeploymentEnvironmentInTx(tx, {
            automationId: currentUpsert!.automationId,
            deploymentEnvironment: requestedDeploymentEnvironment,
        });
    } else if (requestedDeploymentEnvironment) {
        await lockAutomationDeploymentEnvironmentInTx(tx, {
            deploymentEnvironment: requestedDeploymentEnvironment,
        });
    }
    const triggerInputs = resolveAutomationCreateTriggerInputs(params.input);
    const hasRunLifecycleTrigger = triggerInputs.some((item) => item.trigger.kind === "runLifecycle");
    if (currentUpsert && existingAutomationRef !== null) {
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId: params.accountId,
            automationIds: [currentUpsert.automationId],
            sourceTriggerWhere: { automationId: currentUpsert.automationId },
            automationDefinitionWrite: {
                id: currentUpsert.automationId,
                accountId: params.accountId,
                workflowDefinitionId: currentUpsert.workflowDefinitionId,
                scopeSessionId: currentUpsert.scopeSessionId,
                executionRecipe: currentUpsert.executionRecipe,
            },
            ...requestedLifecycleSourceScope(triggerInputs.map(item => item.trigger), currentUpsert.scopeSessionId),
            machineIds: (currentUpsert.assignments ?? []).map(assignment => assignment.machineId),
        }, hasRunLifecycleTrigger ? { intent: "exclusive" } : undefined);
        const rejoined = await tryRejoinAutomationCreateTx({
            tx,
            accountId: params.accountId,
            authentication: params.authentication,
            input: currentUpsert,
            termsAcceptance: params.termsAcceptance,
            skipLocks: true,
        });
        if (rejoined) return rejoined;
        throw new AutomationDefinitionCreateConflictError();
    }
    await acquireWorkflowPublicationLocksInTx(tx, {
        accountId: params.accountId,
        ...(currentUpsert && (currentUpsert.workflowDefinitionId != null || hasRunLifecycleTrigger)
            ? {
                automationDefinitionWrite: {
                    id: currentUpsert.automationId,
                    accountId: params.accountId,
                    workflowDefinitionId: currentUpsert.workflowDefinitionId,
                    scopeSessionId: currentUpsert.scopeSessionId,
                    executionRecipe: currentUpsert.executionRecipe,
                },
            }
            : {}),
        ...requestedLifecycleSourceScope(triggerInputs.map(item => item.trigger), params.input.scopeSessionId),
        machineIds: (params.input.assignments ?? []).map(assignment => assignment.machineId),
    }, hasRunLifecycleTrigger ? { intent: "exclusive" } : undefined);
    const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
    if (accountFence.status === "account_not_found") throw new Error("Account not found");
    if (accountFence.status === "account_inconsistent") throw new Error("Account encryption state is inconsistent");
    let currentDefinition: CurrentAutomationDefinitionWrite | null = null;
    let legacyDefinition: Readonly<{
        targetType: AutomationLegacyTargetType;
        templateCiphertext: string;
        accountMode: "e2ee" | "plain";
        legacyExistingSessionId?: string;
    }> | null = null;

    if (isAutomationCurrentUpsertInput(params.input)) {
        currentDefinition = await normalizeCurrentAutomationDefinitionWriteTx({
            tx,
            accountId: params.accountId,
            authentication: params.authentication,
            executionRecipe: params.input.executionRecipe,
            observationOnly: params.input.observationOnly,
            cloudDataView: params.input.cloudDataView,
            expectedTemplateVersion: 1,
            accountFence,
        });
    } else {
        legacyDefinition = {
            targetType: params.input.targetType,
            templateCiphertext: params.input.templateCiphertext,
            accountMode: await assertAutomationTemplateMatchesCurrentAccountModeTx(tx, {
                accountId: params.accountId,
                accountFence,
                targetType: params.input.targetType,
                templateCiphertext: params.input.templateCiphertext,
                legacyTemplateEnvelopeAdmission:
                    params.input.legacyTemplateEnvelopeAdmission,
            }),
            ...(params.input.legacyTemplateEnvelopeAdmission
                ? {
                    legacyExistingSessionId:
                        params.input.legacyTemplateEnvelopeAdmission.existingSessionId,
                }
                : {}),
        };
    }
    const definition = currentDefinition ?? legacyDefinition;
    if (!definition) {
        throw new Error("Automation definition normalization failed");
    }
    if (isAutomationComposerPurposeV1(params.input.workflowDefinitionId)) {
        assertAutomationTriggerKindsForDefinition({
            cloudDataViewId: null, templateCiphertext: definition.templateCiphertext,
            workflowDefinitionId: params.input.workflowDefinitionId,
        }, triggerInputs.map(item => item.trigger));
        if (!params.input.enabled || !triggerInputs[0]?.trigger.enabled || params.input.assignments?.[0]?.enabled === false
            || currentUpsert?.restrictedArmingGrant || params.input.maxConcurrentRuns != null) {
            throw new AutomationValidationError('A scheduled composer item requires an enabled schedule and assignment');
        }
    }
    const consentOnly = isAutomationConsentDefinition(triggerInputs.map(item => item.trigger));
    const cloudGrowth = isAutomationCurrentUpsertInput(params.input) ? params.input.cloudGrowth : undefined;
    const cloudDataView = isAutomationCurrentUpsertInput(params.input) ? params.input.cloudDataView : undefined;
    const privateGsc = cloudGrowth?.jobKind === 'gsc_sync' && cloudGrowth.broker !== undefined;
    if (cloudGrowth?.jobKind === 'gsc_sync') assertAuthoredCloudGscCredential(cloudGrowth);
    const firstOccurrence = triggerInputs[0]?.intervalStartsAt;
    if (privateGsc ? firstOccurrence === undefined || !params.input.enabled || triggerInputs.length !== 1
        || triggerInputs[0]?.trigger.kind !== 'schedule' || !triggerInputs[0].trigger.enabled
        || triggerInputs[0].trigger.schedule.kind !== 'interval'
        : !cloudDataView && triggerInputs.some(trigger => trigger.intervalStartsAt !== undefined)) {
        throw new AutomationValidationError('A reviewed first occurrence requires an enabled private Search Console interval');
    }
    if (cloudGrowth && cloudDataView) throw new AutomationValidationError('Choose one Cloud target');
    const brokerDelivery = currentUpsert?.observationOnly?.brokerDelivery !== undefined;
    if (brokerDelivery && !cloudDataView) throw new AutomationValidationError('Hosted Data View target is unavailable');
    if (cloudDataView) {
        if (triggerInputs.length !== 1 || triggerInputs[0]?.trigger.kind !== 'schedule') {
            throw new AutomationValidationError('Hosted Data View schedule is unavailable');
        }
        const trigger = triggerInputs[0].trigger;
        assertHostedDataViewSchedule(trigger.schedule);
        if (firstOccurrence !== undefined) {
            if (!params.input.enabled || !trigger.enabled) {
                throw new AutomationValidationError('A reviewed start requires an enabled hosted Data View schedule');
            }
            assertReviewedHostedDataViewStart(trigger.schedule, firstOccurrence, new Date());
        }
        await assertCurrentCloudDataViewTargetTx(tx, params.accountId, cloudDataView, brokerDelivery);
    }
    const storedCloudMediaHandoffs: StoredCloudMediaHandoff[] = [];
    if (cloudGrowth) {
        await assertCurrentCloudGrowthTargetTx(tx, { accountId: params.accountId,
            workflow: params.input.workflowDefinitionId, target: cloudGrowth, enabled: params.input.enabled,
            termsAcceptance: params.termsAcceptance });
        const schedule = triggerInputs[0]?.trigger;
        const deploymentEnvironment = currentUpsert?.executionRecipe?.v === 2 ? currentUpsert.executionRecipe.deploymentEnvironment : undefined;
        const hostedDeployment = schedule?.kind === 'pluginEvent' && deploymentEnvironment !== undefined
            && currentDefinition?.deploymentEnvironmentId === deploymentEnvironment.environmentId
            && isHostedDeploymentReceiptTrigger(schedule, deploymentEnvironment);
        const validTriggers = cloudGrowth.jobKind === 'seo_crawl'
            ? readCloudSeoCrawlTarget(cloudGrowth) !== null
                && (triggerInputs.length === 0 || (triggerInputs.length === 1 && (schedule?.kind === 'schedule' || hostedDeployment)))
            : triggerInputs.length === 1 && schedule?.kind === 'schedule'
                && (cloudGrowth.jobKind !== 'social_publish' || schedule.schedule.kind === 'once');
        if (!isVerifiedCloudGrowthJobKind(cloudGrowth.jobKind) || !validTriggers) {
            throw new AutomationValidationError('Cloud Growth job or schedule is unavailable');
        }
        if (cloudGrowth.jobKind === 'social_publish' && cloudGrowth.teamId && !await resolveGrantableTeamForActorInTx(tx, {
            actorAccountId: params.accountId, teamId: cloudGrowth.teamId,
        })) throw new AutomationValidationError('Selected Team is unavailable');
        if (cloudGrowth.jobKind === 'social_publish' && params.input.enabled) {
            const entitlement = await admitHostedGrowthSocialScheduleInTx(tx, params.accountId, process.env,
                new Date(), cloudGrowth.teamId);
            if (!entitlement.ok) throw new AutomationValidationError(entitlement.error);
        }
        const scheduledAt = schedule?.kind === 'schedule' && schedule.schedule.kind === 'once'
            ? schedule.schedule.scheduledAt : null;
        const social = cloudGrowth.jobKind === 'social_publish' ? cloudGrowth : null;
        const mediaLimits = (social?.mediaHandoffs?.length ?? 0) > 0
            ? readConfiguredGrowthMediaDeliveryLimits(process.env) : null;
        if ((social?.mediaHandoffs?.length ?? 0) > 0 && !mediaLimits) {
            throw new AutomationValidationError('growth_media_delivery_unavailable');
        }
        for (const handoff of social?.mediaHandoffs ?? []) {
            if (handoff.binding.requesterAccountId !== params.accountId
                || handoff.binding.teamId !== (social?.teamId ?? null)
                || (handoff.binding.scheduledPostId !== social?.scheduledPostId
                    && !social?.additionalScheduledPostIds?.includes(handoff.binding.scheduledPostId))
                || handoff.binding.scheduledAt !== scheduledAt) {
                throw new AutomationValidationError('Cloud media handoff does not match the scheduled occurrence');
            }
            const admitted = await admitScheduledArtifactBlobInTx(tx, handoff, mediaLimits!);
            if (!admitted.ok) throw new AutomationValidationError(admitted.error);
            storedCloudMediaHandoffs.push({ handoff, ownerAccountId: admitted.ownerAccountId,
                storedSizeBytes: admitted.storedSizeBytes });
        }
    }
    await assertWorkflowTriggerContextTx(tx, {
        accountId: params.accountId, accountFence, authentication: params.authentication, targetType: definition.targetType,
        workflowDefinitionId: params.input.workflowDefinitionId ?? null,
        scopeSessionId: params.input.scopeSessionId ?? null,
        enabled: params.input.enabled,
        assignments: params.input.assignments ?? [],
        consentOnly,
        cloudTarget: cloudGrowth !== undefined || cloudDataView !== undefined,
        templateCiphertext: definition.templateCiphertext,
    });

    await validateExistingSessionAutomationTargetTx({
        tx,
        accountId: params.accountId,
        targetType: definition.targetType,
        templateCiphertext: definition.templateCiphertext,
        accountMode: definition.accountMode,
        ...(currentDefinition?.strictExistingSessionId
            ? { strictExistingSessionId: currentDefinition.strictExistingSessionId }
            : {}),
        ...(legacyDefinition?.legacyExistingSessionId
            ? { legacyExistingSessionId: legacyDefinition.legacyExistingSessionId }
            : {}),
    });

    const now = new Date();
    const automationId = isAutomationCurrentUpsertInput(params.input)
        ? params.input.automationId
        : randomUUID();
    const armedWorkflowGrant = currentUpsert?.restrictedArmingGrant
        ? await prepareArmedWorkflowGrantInTx(tx, {
            accountId: params.accountId, automationId, enabled: params.input.enabled,
            scopeSessionId: params.input.scopeSessionId ?? null, templateCiphertext: definition.templateCiphertext,
            templateVersion: 1, cloudDataView, grant: currentUpsert.restrictedArmingGrant, termsAcceptance: params.termsAcceptance,
            assignments: params.input.assignments ?? [],
        })
        : undefined;
    const growthTarget = cloudGrowth ? projectCloudGrowthTarget(cloudGrowth) : null;
    const created = await tx.automation.create({
        data: {
            id: automationId,
            accountId: params.accountId,
            name: params.input.name,
            description: params.input.description ?? null,
            ...composerDefinitionDisplay(params.input.workflowDefinitionId),
            enabled: params.input.enabled,
            ...(growthTarget ? { ...growthTarget, cloudGrowthTarget: growthTarget.cloudGrowthTarget ?? undefined }
                : cloudDataView ? { cloudJobKind: 'data_view_run' } : {}),
            cloudDataViewId: cloudDataView?.dataViewId ?? null,
            cloudDataViewRevision: cloudDataView?.revision ?? null,
            cloudMediaHandoffs: cloudGrowth ? storedCloudMediaHandoffs : undefined,
            ...automationDispatchChanges(params.input),
            targetType: definition.targetType,
            workflowDefinitionId: params.input.workflowDefinitionId ?? null,
            scopeSessionId: params.input.scopeSessionId ?? null,
            templateCiphertext: definition.templateCiphertext,
            deploymentEnvironmentId: currentDefinition?.deploymentEnvironmentId ?? null,
            deploymentPreviewRole: currentDefinition?.deploymentPreviewRole ?? null,
            ...(currentDefinition?.managedTarget ?? {
                managedTargetIndexed: true, managedTargetHomeId: null, managedTargetManagedId: null,
            }),
            ...(armedWorkflowGrant ? { armedWorkflowGrant } : {}),
            templateVersion: 1,
        },
        select: automationScalarSelect,
    });
    let hasEnabledEventTrigger = false;
    let hasEnabledScheduleTrigger = false;
    let hasEnabledRunLifecycleTrigger = false;
    let hasCreatedScheduleCursor = false;
    const createdTriggers: AutomationTriggerItem[] = [];
    const signedStart = readBrokerSignedIntervalStart(armedWorkflowGrant);
    const homeCheckStarts = brokerDelivery && currentUpsert?.observationOnly?.brokerDeliveryReview && created.enabled
        ? await readHomeViewCheckStartsWriteInTx(tx, params.accountId) : undefined;
    for (const { triggerId, trigger: input, intervalStartsAt: reviewedStart } of triggerInputs) {
        const intervalStartsAt = signedStart?.triggerId === triggerId && (signedStart.triggerRevision === undefined || signedStart.triggerRevision === 0)
            && input.kind === "schedule" && input.schedule.kind === "interval" ? signedStart.startsAt : reviewedStart;
        const normalized = await normalizeAutomationTriggerWriteTx({
            tx,
            accountId: params.accountId,
            authentication: params.authentication,
            automation: created,
            triggerId,
            triggerRevision: 0,
            input,
            serverIdentityId: params.serverIdentityId ?? null,
            accountFence,
            ...(currentDefinition ? { accountCurrentness: currentDefinition.accountCurrentness } : {}),
            initializeScheduleCursor: params.input.enabled && input.enabled,
            newbornSession: params.newbornSession,
            now,
        });
        const createdTrigger = await tx.automationTrigger.create({
            data: {
                id: triggerId,
                automationId: created.id,
                revision: 0,
                ...normalized.data,
                ...(input.kind === "schedule" && input.enabled ? homeCheckStarts : undefined),
                ...(intervalStartsAt === undefined ? {} : { nextRunAt: new Date(intervalStartsAt) }),
            },
            select: automationTriggerSelect,
        });
        if (intervalStartsAt !== undefined) afterTx(tx, emitAutomationScheduleWake);
        createdTriggers.push({ ...createdTrigger, ...(normalized.watchDeadline ? { watchDeadline: normalized.watchDeadline } : {}) } as AutomationTriggerItem);
        hasEnabledEventTrigger ||= normalized.isEvent && input.enabled;
        hasEnabledScheduleTrigger ||= input.kind === "schedule" && input.enabled;
        hasEnabledRunLifecycleTrigger ||= params.input.enabled && input.kind === "runLifecycle" && input.enabled;
        hasCreatedScheduleCursor ||= normalized.data.kind === "schedule" && normalized.data.nextRunAt !== null;
    }

    if (hasEnabledEventTrigger) {
        await ensureAutomationEventCatalogStateTx({
            tx,
            accountId: params.accountId,
            projectionChanged: params.input.enabled,
        });
    }

    const { assignments } = await replaceAutomationAssignmentsTx({
        tx,
        accountId: params.accountId,
        authentication: params.authentication,
        automationId: created.id,
        templateCiphertext: definition.templateCiphertext,
        assignments: params.input.assignments ?? [],
    });

    // A new schedule has its cursor already; preserve the old schedule-gated
    // lifecycle catch-up, including its selected Preset routing.
    const ranLifecycleCatchUp = params.input.enabled && hasEnabledScheduleTrigger && hasEnabledRunLifecycleTrigger;
    if (ranLifecycleCatchUp) {
        await catchUpAutomationRunLifecycleSourcesTx(tx, created.id,
            params.presetPoolSelections ? new Map([[params.accountId, params.presetPoolSelections]]) : undefined);
    }

    if (hasCreatedScheduleCursor) afterTx(tx, emitAutomationScheduleWake);

    let automation: AutomationListItem | null;
    if (ranLifecycleCatchUp) {
        // Catch-up can reserve the fresh watcher. Return the persisted projection.
        automation = await loadAutomationTx(tx, { accountId: params.accountId, automationId: created.id });
    } else {
        const sortedTriggers = createdTriggers.length <= 1
            ? createdTriggers
            : [...createdTriggers].sort((left, right) => {
                const timeDiff = left.createdAt.getTime() - right.createdAt.getTime();
                return timeDiff !== 0 ? timeDiff : left.id.localeCompare(right.id);
            });
        automation = projectAutomationPullRequestWatches({
            ...(created as Omit<AutomationListItem, "assignments" | "triggers">),
            assignments,
            triggers: sortedTriggers,
        } as AutomationListItem);
    }
    if (!automation) throw new Error("Failed to load created automation");

    const cursor = await markAutomationChangedTx(tx, {
        accountId: params.accountId,
        automationId: created.id,
        publication: { previous: null, current: automation },
    });

    afterTx(tx, () => {
        emitAssignmentUpdates({
            accountId: params.accountId,
            automationId: automation.id,
            cursor: cursor.resolveCursor(),
            assignments,
        });
    });

    return automation;
}

type AutomationCrudPoolPreflight = Readonly<{
    io?: MachineDaemonPresenceSocketServer;
}>;

async function prepareAutomationCrudPoolSelections(params: AutomationCrudPoolPreflight & Readonly<{
    accountId: string;
    automationId: string;
    executionRecipe?: AutomationStoredWorkflowDefinitionRecipeV2;
}>): Promise<WorkflowLifecyclePoolSelections | undefined> {
    if (!params.io) return undefined;
    const selected = await resolveAutomationPresetPoolSelections({ accountId: params.accountId,
        requests: [{ automationId: params.automationId, requestKey: params.automationId,
            ...(params.executionRecipe ? { executionRecipe: params.executionRecipe } : {}) }],
        io: params.io });
    return new Map([[params.accountId, selected]]);
}

/** Resolve the identity before the authoring client seals a new trigger definition. */
export async function resolveAutomationTriggerSuccessor(accountId: string, triggerId: string): Promise<string> {
    const prefix = automationTriggerSuccessorPrefix(triggerId);
    const rows = await db.automationTrigger.findMany({
        where: { automation: { accountId }, OR: [{ id: triggerId }, { id: { startsWith: prefix } }] },
        select: { id: true, deletedAt: true, automation: { select: { deletedAt: true } } },
    });
    const active = rows.find(row => row.deletedAt === null && row.automation.deletedAt === null);
    if (active) return active.id;
    const retired = new Set(rows.map(({ id }) => id));
    let candidate = triggerId;
    for (let generation = 1; retired.has(candidate); generation++) {
        candidate = `${prefix}${generation}`;
    }
    return candidate;
}

export async function createAutomation(params: AutomationCrudPoolPreflight & {
    accountId: string;
    authentication?: DeploymentAuthentication;
    termsAcceptance?: HostedTermsAcceptance;
    input: AutomationUpsertInput;
}): Promise<AutomationListItem> {
    const triggerInputs = resolveAutomationCreateTriggerInputs(params.input);
    // Durable-push correspondence is resolved against this host's server
    // identity; acquiring it must not nest inside the definition transaction.
    const durablePushEvent = triggerInputs.find(({ trigger }) =>
        trigger.kind === "pluginEvent"
        && trigger.observationTransport.kind === "durablePush",
    );
    const serverIdentityId = await resolveAutomationDurablePushServerIdentityId(
        durablePushEvent?.trigger.kind === "pluginEvent" ? durablePushEvent.trigger : null,
    );
    const currentInput = isAutomationCurrentUpsertInput(params.input) ? params.input : null;
    const needsPresetPoolPreflight = currentInput !== null
        && currentInput.enabled
        && currentInput.executionRecipe?.v === 2
        && choosesComputerAtAdmission(currentInput.executionRecipe)
        && triggerInputs.some(({ trigger }) =>
            trigger.enabled && (trigger.kind === "schedule" || trigger.kind === "runLifecycle"),
        );
    const presetPoolSelections = needsPresetPoolPreflight
        ? await prepareAutomationCrudPoolSelections({
            ...params,
            automationId: currentInput.automationId,
            executionRecipe: currentInput.executionRecipe as AutomationStoredWorkflowDefinitionRecipeV2,
        })
        : undefined;
    const create = async () => await inTx((tx) => createAutomationInTx(tx, { ...params, serverIdentityId,
        ...(presetPoolSelections ? { presetPoolSelections: presetPoolSelections.get(params.accountId) } : {}),
    }), {
        // Ordered audience locks, mode fences and source Run CAS serialize
        // registration. A Serializable snapshot taken before those locks
        // instead conflicts with unrelated Account cursor publications.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-definition-create",
    });
    try {
        return await create();
    } catch (error) {
        if (!isAutomationCurrentUpsertInput(params.input) || !isPrismaErrorCode(error, "P2002")) {
            throw error;
        }
        const currentInput = params.input;
        const rejoined = await inTx(async (tx) => await tryRejoinAutomationCreateTx({
            tx,
            accountId: params.accountId,
            authentication: params.authentication,
            input: currentInput,
            termsAcceptance: params.termsAcceptance,
        }), {
            isolationLevel: "ReadCommitted",
            transactionClass: "automation-definition-create-rejoin",
        });
        if (!rejoined) {
            const identityIsBound = await db.automation.findUnique({
                where: { id: params.input.automationId },
                select: { id: true },
            });
            if (identityIsBound) throw new AutomationDefinitionCreateConflictError();
            if (await db.automationTrigger.findFirst({
                where: { id: { in: currentInput.triggers.map(({ triggerId }) => triggerId) } },
                select: { id: true },
            })) throw new AutomationDefinitionCreateConflictError();
            throw error;
        }
        return rejoined;
    }
}

function assertRetainedLegacyAutomationTemplateForAccountMode(
    row: Pick<AutomationListItem, "targetType" | "templateCiphertext">,
    mode: "plain" | "e2ee",
): void {
    if (
        !isAutomationLegacyTargetType(row.targetType)
        || parseAutomationStoredDefinitionExecutionRecipeV1(row.templateCiphertext).kind === "available"
    ) return;
    assertAutomationTemplateEnvelopeForAccountMode(
        row.templateCiphertext,
        mode,
        row.targetType,
        readLegacyExistingSessionTemplateAdmission(row.templateCiphertext, row.targetType),
    );
}

async function attachRetainedPreviewEnrollmentTx(tx: Tx, input: Readonly<{
    row: AutomationListItem;
    attachment: NonNullable<AutomationDefinitionPatchRequest['retainedPreviewEnrollment']>;
    authentication?: DeploymentAuthentication;
    mode: 'plain' | 'e2ee';
}>): Promise<AutomationListItem> {
    const { row, attachment } = input;
    const receipt = attachment.kind === 'receipt';
    const role = receipt ? null : 'preview_admission';
    const retained = parseAutomationStoredWorkflowDefinitionRecipeV2(row.templateCiphertext);
    const trigger = row.triggers.find(item => item.id === attachment.triggerId);
    if (retained.kind !== 'available' || row.workflowDefinitionId !== null || row.scopeSessionId !== null
        || !trigger || trigger.revision !== attachment.expectedRevision || trigger.kind !== 'pluginEvent'
        || (trigger.observationTransport !== 'checkpointedPull' && (receipt || trigger.observationTransport !== 'durablePush'))
        || !trigger.eventPluginId || !trigger.eventLocalId
        || trigger.sourceContractVersion === null || receipt !== isDeploymentReceiptChangedEventV1({
            eventRef: { pluginId: trigger.eventPluginId, localId: trigger.eventLocalId },
            sourceContractVersion: trigger.sourceContractVersion,
        })) {
        throw new AutomationValidationError('Preview attachment requires its retained registration');
    }
    if (row.deploymentEnvironmentId === attachment.environmentId && row.deploymentPreviewRole === role
        && retained.recipe.deploymentEnvironment?.serverId === attachment.serverId) return row;
    if (row.deploymentEnvironmentId !== null || retained.recipe.deploymentEnvironment !== undefined) {
        throw new AutomationValidationError('An Automation Environment relationship cannot be changed');
    }
    if (input.mode === 'plain') {
        if (retained.recipe.workflow.t !== 'plain') throw new AutomationValidationError('Retained preview content is unavailable');
        const address = receipt ? readDeploymentPreviewReceiptTemplateV1(readPlainAutomationPluginEventDefinition(row, trigger).sourceConfig)
            : AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(retained.recipe.workflow.v).data?.deploymentPreview;
        if (address?.serverId !== attachment.serverId || address.environmentId !== attachment.environmentId) {
            throw new AutomationValidationError('Preview attachment must preserve the retained Environment');
        }
    }
    const admitted = await admitAutomationDeploymentEnvironmentInTx(tx, {
        accountId: row.accountId, authentication: input.authentication,
        retainedPreviewEnvironment: { serverId: attachment.serverId, environmentId: attachment.environmentId,
            ...(role ? { previewRole: role } : {}) },
    });
    if (!admitted) throw new AutomationValidationError('Preview Environment is unavailable');
    await assertEnvironmentTriggerPlacementChangeInTx(tx, admitted.controller, row);
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        ...retained.recipe, deploymentEnvironment: admitted.reference,
    });
    if (serialized.kind !== 'available') throw new AutomationValidationError('Retained preview recipe is unavailable');
    // The existing recipe payload, trigger registration, queued Runs and checkpoint remain byte-for-byte intact.
    const changed = await tx.automation.update({ where: { id: row.id }, data: {
        deploymentEnvironmentId: admitted.reference.environmentId, deploymentPreviewRole: role,
        templateCiphertext: serialized.serialized,
    }, select: { updatedAt: true } });
    const updated = { ...row, ...changed, deploymentEnvironmentId: admitted.reference.environmentId,
        deploymentPreviewRole: role, templateCiphertext: serialized.serialized };
    if (row.enabled && trigger.enabled && !receipt) {
        await ensureAutomationEventCatalogStateTx({ tx, accountId: row.accountId, projectionChanged: true });
    }
    await markAutomationChangedTx(tx, { accountId: row.accountId, automationId: row.id, publication: { previous: row, current: updated } });
    return updated;
}

function scheduledComposerActiveRunsWhere(accountId: string, automationId: string): Prisma.AutomationRunWhereInput {
    return { accountId, automationId, state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
        automation: { workflowDefinitionId: { in: [...AUTOMATION_COMPOSER_PURPOSES_V1] } } };
}

async function cancelWaitingScheduledComposerRunsTx(
    tx: Tx,
    input: Readonly<{ automation: AutomationListItem; accountEncryptionMode: 'plain' | 'e2ee'; refuseIfClaimed: boolean }>,
): Promise<boolean> {
    const { automation, accountEncryptionMode, refuseIfClaimed } = input;
    if (!isAutomationComposerPurposeV1(automation.workflowDefinitionId)) return false;
    const runs = await tx.automationRun.findMany({
        where: scheduledComposerActiveRunsWhere(automation.accountId, automation.id),
        select: { ...automationRunCancellationSelect, attempt: true },
    });
    if (refuseIfClaimed && runs.some(run => run.state !== 'queued' || run.attempt > 0)) {
        throw new ScheduledMessageClaimedError();
    }
    let cancelled = false;
    for (const run of runs) {
        if (run.state !== 'queued') continue;
        await cancelAutomationRunRowTx({
            tx, accountId: automation.accountId, previousRun: { ...run, automationId: automation.id },
            accountEncryptionMode, presentUserCancellation: true,
            progressedError: () => new ScheduledMessageClaimedError(),
        });
        cancelled = true;
    }
    return cancelled;
}

export async function updateAutomation(params: AutomationCrudPoolPreflight & {
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    input: AutomationPatchInput;

    expectedTemplateVersion?: number;
    retainedLegacyTemplateRecovery?: boolean;
    retainedPreviewEnrollment?: AutomationDefinitionPatchRequest['retainedPreviewEnrollment'];
    sessionLifecycleMigrations?: AutomationDefinitionPatchRequest['sessionLifecycleMigrations'];
}): Promise<AutomationListItem | null> {
    const skipPresetPoolPreflight = params.retainedPreviewEnrollment !== undefined || params.input.enabled === false
        || params.input.observationOnly !== undefined
        || params.input.executionRecipe?.v === 1
        || (params.input.executionRecipe?.v === 2 && !choosesComputerAtAdmission(params.input.executionRecipe));
    const presetPoolSelections = skipPresetPoolPreflight
        ? undefined
        : await prepareAutomationCrudPoolSelections({ ...params,
            ...(params.input.executionRecipe?.v === 2 ? { executionRecipe: params.input.executionRecipe } : {}),
        });
    return await inTx(async (tx) => {
        await lockAutomationDeploymentEnvironmentInTx(tx, { automationId: params.automationId,
            deploymentEnvironment: params.retainedPreviewEnrollment });
        const lockIntent = params.input.enabled !== false ? "exclusive" as const : "content" as const;
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId, automationIds: [params.automationId],
            runWhere: [
                queuedArmedWorkflowRunsWhere(params.accountId, params.automationId),
                scheduledComposerActiveRunsWhere(params.accountId, params.automationId),
            ],
            sourceTriggerWhere: { automationId: params.automationId },
            automationDefinitionWrite: { id: params.automationId, accountId: params.accountId,
                workflowDefinitionId: params.input.workflowDefinitionId, scopeSessionId: params.input.scopeSessionId,
                executionRecipe: params.input.executionRecipe },
            machineIds: (params.input.assignments ?? []).map(assignment => assignment.machineId) }, { intent: lockIntent });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, lockIntent);
        if (accountFence.status !== "ready") return null;
        const existing = await loadAutomationTx(tx, {
            accountId: params.accountId,
            automationId: params.automationId,
            lockForMutation: true,
        });
        if (!existing) {
            return null;
        }
        if (hasSavedCloudExecutionTarget(existing)) {
            throw new AutomationValidationError('Cloud schedules require an atomic trigger reconciliation');
        }
        if (
            params.expectedTemplateVersion !== undefined
            && existing.templateVersion !== params.expectedTemplateVersion
        ) {
            throw new AutomationTemplateMutationConflictError();
        }
        if (params.retainedPreviewEnrollment !== undefined) {
            if (params.expectedTemplateVersion === undefined) throw new AutomationTemplateMutationConflictError();
            return attachRetainedPreviewEnrollmentTx(tx, { row: existing, attachment: params.retainedPreviewEnrollment,
                authentication: params.authentication, mode: accountFence.account.currentness.encryptionMode });
        }
        if (params.sessionLifecycleMigrations !== undefined) {
            const serverId = await readCurrentServerIdentityId(process.env, tx);
            if (!serverId || params.expectedTemplateVersion === undefined) {
                throw new AutomationValidationError('Session selection repair requires its retained inventory');
            }
            return migrateLegacyAutomationSessionSelectionsTx(tx, { automation: existing,
                migrations: params.sessionLifecycleMigrations, serverId,
                accountFence });
        }

        const legacyInput = isAutomationCurrentPatchInput(params.input)
            ? null
            : params.input;
        const dispatchUpdate = automationDispatchChanges(params.input, existing);
        const dispatchChanged = Object.keys(dispatchUpdate).length > 0;
        const cleanupOnly = params.input.enabled === false && !dispatchChanged
            && params.input.executionRecipe === undefined && params.input.observationOnly === undefined
            && legacyInput?.templateCiphertext === undefined && legacyInput?.targetType === undefined
            && legacyInput?.schedule === undefined
            && (params.input.name === undefined || params.input.name === existing.name)
            && (params.input.description === undefined || params.input.description === existing.description)
            && (params.input.workflowDefinitionId === undefined || params.input.workflowDefinitionId === existing.workflowDefinitionId)
            && (params.input.scopeSessionId === undefined || params.input.scopeSessionId === existing.scopeSessionId)
            && (params.input.assignments === undefined || automationAssignmentsMatch(existing.assignments, params.input.assignments));
        if (params.retainedLegacyTemplateRecovery) {
            if (
                accountFence.account.currentness.encryptionMode !== "plain"
                || params.expectedTemplateVersion === undefined
                || !legacyInput?.templateCiphertext
                || legacyInput.targetType !== undefined
                || !isAutomationLegacyTargetType(existing.targetType)
                || parseAutomationStoredDefinitionExecutionRecipeV1(existing.templateCiphertext).kind === "available"
            ) {
                throw new AutomationValidationError("Only a stored predecessor template in a plain Account can be recovered");
            }
            let source;
            try {
                source = normalizeAutomationTemplateEnvelopeStoredRead(JSON.parse(existing.templateCiphertext));
            } catch {
                throw new AutomationValidationError("Stored predecessor template is invalid");
            }
            if (!source) throw new AutomationValidationError("Stored predecessor template is invalid");
            if (source.legacyExistingSessionId && source.envelope.kind === AUTOMATION_TEMPLATE_ENCRYPTED_V1_KIND) {
                const session = await tx.session.findFirst({
                    where: { id: source.legacyExistingSessionId, accountId: params.accountId },
                    select: { encryptionMode: true },
                });
                if (session?.encryptionMode === "e2ee") {
                    throw new AutomationValidationError("Retained E2EE Session templates must remain encrypted");
                }
            }
            assertAutomationTemplateEnvelopeForAccountMode(
                legacyInput.templateCiphertext, "plain", existing.targetType,
            );
            const target = normalizeAutomationTemplateEnvelopeStoredRead(JSON.parse(legacyInput.templateCiphertext));
            const targetPayload = target && "payload" in target.envelope
                ? AutomationTemplatePayloadV1Schema.safeParse(target.envelope.payload)
                : null;
            if (!targetPayload?.success
                || targetPayload.data.sessionEncryptionKeyBase64 !== undefined
                || targetPayload.data.sessionEncryptionVariant !== undefined
                || targetPayload.data.sessionEncryptionMode === "e2ee"
                || (existing.targetType === "new_session" && targetPayload.data.existingSessionId !== undefined)) {
                throw new AutomationValidationError("Recovered predecessor template must contain a valid plain Automation payload");
            }
            if (existing.targetType === "existing_session") {
                const sourcePayload = "payload" in source.envelope
                    ? AutomationTemplatePayloadV1Schema.safeParse(source.envelope.payload)
                    : null;
                const sourceSessionId = source.legacyExistingSessionId
                    ?? (sourcePayload?.success
                        ? sourcePayload.data.existingSessionId
                        : undefined);
                const targetSessionId = targetPayload.data.existingSessionId;
                if (!sourceSessionId || sourceSessionId !== targetSessionId) {
                    throw new AutomationValidationError("Predecessor template recovery must preserve its existing Session target");
                }
            }
        }
        const currentDefinition = isAutomationCurrentPatchInput(params.input)
            ? await normalizeCurrentAutomationDefinitionWriteTx({
                tx,
                accountId: params.accountId,
                authentication: params.authentication,
                existing,
                executionRecipe: params.input.executionRecipe,
                observationOnly: params.input.observationOnly,
                expectedTemplateVersion: existing.templateVersion + 1,
                accountFence,
            })
            : null;
        if (!currentDefinition) {
            await admitAutomationDeploymentEnvironmentInTx(tx, { accountId: params.accountId, existing, authentication: params.authentication,
                ...(cleanupOnly ? { removal: true } : {}) });
            if (existing.deploymentEnvironmentId && typeof legacyInput?.templateCiphertext === 'string') {
                throw new AutomationValidationError('An Environment Automation cannot discard its controller provenance');
            }
        }
        const effectiveTargetType = currentDefinition
            ? currentDefinition.targetType
            : legacyInput?.targetType ?? existing.targetType;
        const inputSuppliesTemplate = currentDefinition !== null
            || typeof legacyInput?.templateCiphertext === "string";
        const inputSuppliesTarget = currentDefinition !== null
            || legacyInput?.targetType !== undefined;
        const effectiveTemplateCiphertext = currentDefinition?.templateCiphertext
            ?? legacyInput?.templateCiphertext
            ?? existing.templateCiphertext;
        assertAutomationTriggerKindsForDefinition({ cloudDataViewId: existing.cloudDataViewId, templateCiphertext: effectiveTemplateCiphertext,
            workflowDefinitionId: params.input.workflowDefinitionId === undefined ? existing.workflowDefinitionId : params.input.workflowDefinitionId },
            existing.triggers);
        // A retained predecessor template is a read compatibility shape, not
        // a new writer input. Derive its admission only from the exact loaded
        // row when a target-only edit revalidates that same stored byte string.
        const retainedLegacyTemplateEnvelopeAdmission = !inputSuppliesTemplate
            ? (isAutomationLegacyTargetType(existing.targetType)
                ? readLegacyExistingSessionTemplateAdmission(
                    existing.templateCiphertext,
                    existing.targetType,
                )
                : undefined)
            : undefined;
        const effectiveLegacyTemplateEnvelopeAdmission = inputSuppliesTemplate && currentDefinition === null
            ? legacyInput?.legacyTemplateEnvelopeAdmission
            : retainedLegacyTemplateEnvelopeAdmission;
        const legacyDefinitionMutation = currentDefinition === null
            && (
                typeof legacyInput?.templateCiphertext === "string"
                || legacyInput?.targetType !== undefined
            );
        let accountMode = currentDefinition?.accountMode ?? accountFence.account.currentness.encryptionMode;
        if (legacyDefinitionMutation) {
            if (!isAutomationLegacyTargetType(effectiveTargetType)) {
                throw new AutomationValidationError(
                    "Legacy Automation definition writes cannot target execution_run",
                );
            }
            accountMode = await assertAutomationTemplateMatchesCurrentAccountModeTx(tx, {
                accountId: params.accountId,
                targetType: effectiveTargetType,
                templateCiphertext: effectiveTemplateCiphertext,
                legacyTemplateEnvelopeAdmission:
                    effectiveLegacyTemplateEnvelopeAdmission,
                accountFence,
                retainsExistingTemplate: effectiveTemplateCiphertext === existing.templateCiphertext,
            });
        } else if (!currentDefinition) {
            assertRetainedLegacyAutomationTemplateForAccountMode(existing, accountMode);
        }

        // The retained strict recipe already carries the schema-owned target
        // identity; a non-template patch (enable/disable/rename) must revalidate
        // against that same target instead of reparsing the stored recipe as a
        // legacy template envelope.
        const effectiveExistingSessionId = currentDefinition?.strictExistingSessionId
            ?? readAutomationExistingSessionTargetId({
                targetType: effectiveTargetType,
                templateCiphertext: effectiveTemplateCiphertext,
            });
        await validateExistingSessionAutomationTargetTx({
            tx,
            accountId: params.accountId,
            targetType: effectiveTargetType,
            templateCiphertext: effectiveTemplateCiphertext,
            accountMode,
            ...(effectiveExistingSessionId
                ? { strictExistingSessionId: effectiveExistingSessionId }
                : {}),
            ...(effectiveLegacyTemplateEnvelopeAdmission
                ? {
                    legacyExistingSessionId:
                        effectiveLegacyTemplateEnvelopeAdmission.existingSessionId,
                }
                : {}),
        });
        const sessionLifecycleTriggers = existing.triggers.filter((trigger) => trigger.kind === "sessionLifecycle");
        if (sessionLifecycleTriggers.length > 0) {
            const serverIdentityId = await readCurrentServerIdentityId(process.env, tx);
            for (const trigger of sessionLifecycleTriggers) {
                validateSessionLifecycleExecutionTargetInequality({
                    automationTargetType: effectiveTargetType,
                    automationExistingSessionId: effectiveExistingSessionId,
                    input: decodeAutomationSessionLifecycleConfiguration(trigger).definition,
                    serverIdentityId,
                });
            }
        }

        const schedule = legacyInput?.schedule;
        const effectiveEnabled = params.input.enabled ?? existing.enabled;
        const consentOnly = isAutomationConsentDefinition(existing.triggers);
        const effectiveWorkflowDefinitionId = params.input.workflowDefinitionId === undefined
            ? existing.workflowDefinitionId : params.input.workflowDefinitionId;
        const effectiveScopeSessionId = params.input.scopeSessionId === undefined
            ? existing.scopeSessionId : params.input.scopeSessionId;
        const composerItem = isAutomationComposerPurposeV1(existing.workflowDefinitionId);
        if (composerItem && (effectiveScopeSessionId !== existing.scopeSessionId
            || effectiveWorkflowDefinitionId !== existing.workflowDefinitionId
            || params.input.restrictedArmingGrant || params.input.maxConcurrentRuns != null)) {
            throw new AutomationValidationError('Scheduled composer item context cannot change');
        }
        if (existing.triggers.some((trigger) => (trigger.kind === "prComment" || trigger.kind === "ciFailed")
            && trigger.sourceSessionId !== effectiveScopeSessionId)) {
            throw new AutomationValidationError("Pull-request trigger session scope cannot be changed independently");
        }
        await assertWorkflowTriggerContextTx(tx, {
            accountId: params.accountId, accountFence, authentication: params.authentication, targetType: effectiveTargetType,
            workflowDefinitionId: effectiveWorkflowDefinitionId, scopeSessionId: effectiveScopeSessionId,
            enabled: effectiveEnabled,
            enablesPreset: !existing.enabled && effectiveEnabled,
            existingAssignments: existing.assignments,
            previousTemplateCiphertext: existing.templateCiphertext,
            assignments: params.input.assignments ?? existing.assignments,
            consentOnly,
            cloudTarget: hasSavedCloudExecutionTarget(existing),
            templateCiphertext: effectiveTemplateCiphertext,
        });
        const targetTypeChanged =
            inputSuppliesTarget
            && effectiveTargetType !== existing.targetType;
        const templateSemanticsWritten = (currentDefinition?.changed
            ?? (inputSuppliesTemplate && effectiveTemplateCiphertext !== existing.templateCiphertext)) || targetTypeChanged;
        if (composerItem && templateSemanticsWritten) {
            const replaced = await cancelWaitingScheduledComposerRunsTx(tx, {
                automation: existing, accountEncryptionMode: accountFence.account.currentness.encryptionMode, refuseIfClaimed: true,
            });
            if (replaced) {
                const trigger = existing.triggers[0];
                if (!trigger?.scheduledAt || trigger.scheduleKind !== 'once') {
                    throw new AutomationValidationError('Scheduled composer item has no saved time');
                }
                const rearmed = await tx.automationTrigger.updateMany({
                    where: { id: trigger.id, automationId: existing.id, revision: trigger.revision, deletedAt: null },
                    data: { revision: { increment: 1 }, nextRunAt: trigger.scheduledAt, remainingOccurrences: 1 },
                });
                if (rearmed.count !== 1) throw new AutomationTriggerMutationConflictError();
            }
        }
        const restrictedArmingGrant = params.input.restrictedArmingGrant;
        const effectiveAssignments = params.input.assignments ?? existing.assignments;
        const revisionUpdate = templateSemanticsWritten
            ? { templateVersion: existing.templateVersion + 1 }
            : (dispatchChanged || restrictedArmingGrant)
                ? advanceAutomationDefinitionRevision(existing)
                : undefined;
        const clearsArmedWorkflowGrant = (!effectiveEnabled && existing.enabled)
            || revisionUpdate !== undefined
            || effectiveScopeSessionId !== existing.scopeSessionId
            || effectiveWorkflowDefinitionId !== existing.workflowDefinitionId;
        const retainedGrant = !restrictedArmingGrant && clearsArmedWorkflowGrant
            ? null
            : (await tx.automation.findUniqueOrThrow({
                where: { id: existing.id }, select: { armedWorkflowGrant: true },
            })).armedWorkflowGrant;
        const retainedKept = readAutomationKeptStartGrant(retainedGrant);
        const movesKept = retainedKept && (
            effectiveAssignments.filter(assignment => assignment.enabled !== false).length !== 1
            || !effectiveAssignments.some(assignment => assignment.enabled !== false && assignment.machineId === retainedKept.machineId)
        );
        const armedWorkflowGrant = restrictedArmingGrant
            ? await prepareArmedWorkflowGrantInTx(tx, {
                accountId: params.accountId, automationId: existing.id, enabled: effectiveEnabled,
                scopeSessionId: effectiveScopeSessionId, templateCiphertext: effectiveTemplateCiphertext,
                templateVersion: existing.templateVersion + 1, grant: restrictedArmingGrant,
                assignments: effectiveAssignments, retainedGrant,
            })
            : (clearsArmedWorkflowGrant || movesKept)
                ? prismaRuntime.DbNull
                : undefined;
        const observationBoundaryNow = new Date();
        const replacementKept = readAutomationKeptStartGrant(armedWorkflowGrant);
        if (armedWorkflowGrant !== undefined && !(replacementKept && retainedKept
            && matchesAutomationKeptStartPlacement(replacementKept, retainedKept))) {
            await withdrawQueuedArmedWorkflowStartsInTx(tx, { accountId: params.accountId, automationId: existing.id, now: observationBoundaryNow });
        }
        const automationUpdate = {
            ...dispatchUpdate,
            ...(effectiveWorkflowDefinitionId !== existing.workflowDefinitionId ? { workflowDefinitionId: effectiveWorkflowDefinitionId } : {}),
            ...(effectiveScopeSessionId !== existing.scopeSessionId ? { scopeSessionId: effectiveScopeSessionId } : {}),
            ...(!composerItem && typeof params.input.name === "string" && params.input.name !== existing.name
                ? { name: params.input.name }
                : {}),
            ...(!composerItem && params.input.description !== undefined && (params.input.description ?? null) !== existing.description
                ? { description: params.input.description ?? null }
                : {}),
            ...(effectiveEnabled !== existing.enabled
                ? { enabled: effectiveEnabled }
                : {}),
            ...(templateSemanticsWritten
                ? {
                    targetType: effectiveTargetType,
                    templateCiphertext: effectiveTemplateCiphertext,
                    ...(currentDefinition?.managedTarget ?? {
                        managedTargetIndexed: true, managedTargetHomeId: null, managedTargetManagedId: null,
                    }),
                }
                : {}),
            ...revisionUpdate,
            ...(armedWorkflowGrant !== undefined ? { armedWorkflowGrant } : {}),
        };

        if (revisionUpdate) {
            const updated = await tx.automation.updateMany({
                where: {
                    id: existing.id,
                    accountId: params.accountId,
                    templateVersion: existing.templateVersion,
                },
                data: { ...automationUpdate, updatedAt: observationBoundaryNow },
            });
            if (updated.count !== 1) {
                throw new AutomationTemplateMutationConflictError();
            }
        } else if (Object.keys(automationUpdate).length > 0) {
            const updated = await tx.automation.updateMany({
                where: {
                    id: existing.id,
                    accountId: params.accountId,
                },
                data: { ...automationUpdate, updatedAt: observationBoundaryNow },
            });
            if (updated.count !== 1) {
                return null;
            }
        }

        let scheduleChanged = false;
        if (schedule) {
            if (!isRetainedAutomationSingleScheduleDefinition(existing)) {
                throw new AutomationTemplateMutationConflictError();
            }
            const trigger = existing.triggers[0];
            if (schedule.kind === "manual") {
                if (trigger) {
                    scheduleChanged = true;
                    const triggerUpdated = await tx.automationTrigger.updateMany({
                        where: {
                            id: trigger.id,
                            automationId: existing.id,
                            revision: trigger.revision,
                            deletedAt: null,
                            kind: "schedule",
                        },
                        data: automationTriggerTombstoneUpdate(
                            observationBoundaryNow,
                            "schedule",
                        ),
                    });
                    if (triggerUpdated.count !== 1) {
                        throw new AutomationTemplateMutationConflictError();
                    }
                }
            } else {
                const fields = resolveScheduleDbFields(schedule);
                scheduleChanged = !trigger || !hasSameAutomationScheduleFields(trigger, fields);
                if (scheduleChanged) assertNewOnceScheduleIsFuture(fields, observationBoundaryNow);
                if (!trigger) {
                    await tx.automationTrigger.create({
                        data: {
                            id: AutomationTriggerIdSchema.parse(randomUUID()),
                            automationId: existing.id,
                            revision: 0,
                            kind: "schedule",
                            enabled: true,
                            deletedAt: null,
                            ...AUTOMATION_TRIGGER_KIND_FIELDS_CLEARED,
                            ...fields,
                            nextRunAt: null,
                            createdAt: observationBoundaryNow,
                            updatedAt: observationBoundaryNow,
                        },
                    });
                } else if (scheduleChanged) {
                    const triggerUpdated = await tx.automationTrigger.updateMany({
                        where: {
                            id: trigger.id,
                            automationId: existing.id,
                            revision: trigger.revision,
                            deletedAt: null,
                            kind: "schedule",
                        },
                        data: {
                            ...fields,
                            ...(scheduleChanged
                                ? { nextRunAt: null, revision: { increment: 1 } }
                                : {}),
                            updatedAt: observationBoundaryNow,
                        },
                    });
                    if (triggerUpdated.count !== 1) {
                        throw new AutomationTemplateMutationConflictError();
                    }
                }
            }
        }

        if (scheduleChanged && !revisionUpdate) {
            const changedTrigger = existing.triggers[0]?.id ?? (await tx.automationTrigger.findFirstOrThrow({
                where: { automationId: existing.id, kind: 'schedule', deletedAt: null }, select: { id: true },
            })).id;
            await advanceAutomationTriggerSetRevisionTx(tx, existing, observationBoundaryNow, changedTrigger);
        }

        const assignments = params.input.assignments ?? (existing.deploymentEnvironmentId
            && (effectiveTemplateCiphertext !== existing.templateCiphertext || (!existing.enabled && effectiveEnabled))
            && resolveEnvironmentAutomationPlacement({ ...existing, templateCiphertext: effectiveTemplateCiphertext }).kind === 'hosted'
            ? existing.assignments : undefined);
        const assignmentChange = assignments && !cleanupOnly
            ? await replaceAutomationAssignmentsTx({ tx, accountId: params.accountId,
                authentication: params.authentication, automationId: existing.id,
                templateCiphertext: effectiveTemplateCiphertext,
                assignments })
            : null;
        if (Object.keys(automationUpdate).length === 0 && !scheduleChanged && !assignmentChange?.changed) return existing;

        await applyAutomationEnabledTransitionTx({
            tx,
            accountId: params.accountId,
            existing,
            enabled: effectiveEnabled,
            now: observationBoundaryNow,
            eventProjectionChanged: effectiveEnabled
                && existing.triggers.some(trigger => trigger.kind === "pluginEvent" && trigger.enabled)
                && (parseAutomationObservationOnlyDefinitionV1(existing.templateCiphertext) !== null)
                    !== (parseAutomationObservationOnlyDefinitionV1(effectiveTemplateCiphertext) !== null),
        });

        const now = new Date();
        const ranScheduleCursors = effectiveEnabled && (scheduleChanged || existing.triggers.some((trigger) => trigger.kind === "schedule" && trigger.enabled));
        if (ranScheduleCursors) {
            await startSignedIntervalInTx(tx, existing.id, armedWorkflowGrant);
            await ensureAutomationScheduleCursorsTx({
                tx,
                automationId: existing.id,
                now,
                ...(presetPoolSelections ? { presetPoolSelections } : {}),
            });
            if (templateSemanticsWritten || replacementKept) wakeParkedAutomationScheduleTx(tx, existing, now);
        }

        const enabledTransitionMutatedTriggers = (!existing.enabled && effectiveEnabled
                && existing.triggers.some(trigger => trigger.kind === "pluginEvent" && trigger.enabled && trigger.observationTransport === "durablePush"))
            || (existing.enabled && !effectiveEnabled
                && existing.triggers.some(trigger => trigger.kind === "schedule"));
        let updated: AutomationListItem | null;
        if (scheduleChanged || ranScheduleCursors || enabledTransitionMutatedTriggers) {
            updated = await loadAutomationTx(tx, {
                accountId: params.accountId,
                automationId: existing.id,
            });
        } else {
            const nextManagedTarget = templateSemanticsWritten
                ? (currentDefinition?.managedTarget ?? {
                    managedTargetIndexed: true,
                    managedTargetHomeId: null,
                    managedTargetManagedId: null,
                })
                : {};
            updated = {
                ...existing,
                ...dispatchUpdate,
                workflowDefinitionId: effectiveWorkflowDefinitionId,
                scopeSessionId: effectiveScopeSessionId,
                ...(typeof params.input.name === "string" && params.input.name !== existing.name ? { name: params.input.name } : {}),
                ...(params.input.description !== undefined && (params.input.description ?? null) !== existing.description
                    ? { description: params.input.description ?? null } : {}),
                enabled: effectiveEnabled,
                ...(templateSemanticsWritten
                    ? { targetType: effectiveTargetType, templateCiphertext: effectiveTemplateCiphertext }
                    : {}),
                ...nextManagedTarget,
                ...revisionUpdate,
                ...(Object.keys(automationUpdate).length > 0 ? { updatedAt: observationBoundaryNow } : {}),
                assignments: assignmentChange?.assignments ?? existing.assignments,
            };
        }
        if (!updated) {
            return null;
        }

        const cursor = await markAutomationChangedTx(tx, {
            accountId: params.accountId,
            automationId: existing.id,
            publication: { previous: existing, current: updated },
        });

        emitAutomationAssignmentMutationAfterTx({
            tx,
            accountId: params.accountId,
            automation: updated,
            cursor,
            previousAssignments: existing.assignments,
        });
        await publishRaisedAutomationRuleCapInTx(tx, { accountId: params.accountId, before: existing, after: updated, cursor });

        return updated;
    }, {
        // Ordered publication locks, mode fences and row CAS protect authoring.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-definition-update",
    });
}

/**
 * Canonical whole-editor mutation. Definition, independent recipe revision,
 * assignments, and the complete trigger census commit together; a stale row
 * or membership witness rolls the entire save back.
 */
export async function reconcileAutomationDefinition(params: AutomationCrudPoolPreflight & Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    input: AutomationDefinitionReconcileRequest;
    onDeletedWebhookConsumer?: (consumer: DeletedManagedWebhookConsumer) => void;
}>): Promise<AutomationListItem | null> {
    const durablePushInput = params.input.triggers.find((item) =>
        (item.kind === "new" && item.trigger.kind === "pluginEvent"
            && item.trigger.observationTransport.kind === "durablePush")
        || (item.kind === "existing" && item.trigger?.kind === "pluginEvent"
            && item.trigger.observationTransport.kind === "durablePush"),
    );
    const durablePushTrigger = durablePushInput?.kind === "new"
        ? durablePushInput.trigger
        : durablePushInput?.kind === "existing" ? durablePushInput.trigger : null;
    const serverIdentityId = await resolveAutomationDurablePushServerIdentityId(
        durablePushTrigger?.kind === "pluginEvent" ? durablePushTrigger : null,
    );
    const skipPresetPoolPreflight = !params.input.enabled
        || params.input.observationOnly !== undefined
        || params.input.executionRecipe?.v === 1
        || (params.input.executionRecipe?.v === 2 && !choosesComputerAtAdmission(params.input.executionRecipe));
    const presetPoolSelections = skipPresetPoolPreflight
        ? undefined
        : await prepareAutomationCrudPoolSelections({ ...params,
            ...(params.input.executionRecipe?.v === 2 ? { executionRecipe: params.input.executionRecipe } : {}),
        });

    return await inTx(async (tx) => {
        await lockAutomationDeploymentEnvironmentInTx(tx, { automationId: params.automationId });
        const clearsSpendingPause = params.input.triggers.some(item => item.kind === 'existing' && item.clearSpendingLimitPause);
        const lockIntent = params.input.enabled !== false || clearsSpendingPause ? "exclusive" : "content";
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId, automationIds: [params.automationId],
            runWhere: [
                queuedArmedWorkflowRunsWhere(params.accountId, params.automationId),
                scheduledComposerActiveRunsWhere(params.accountId, params.automationId),
            ],
            sourceTriggerWhere: { automationId: params.automationId },
            ...requestedLifecycleSourceScope(params.input.triggers.map(item => item.trigger), params.input.scopeSessionId),
            automationDefinitionWrite: { id: params.automationId, accountId: params.accountId,
                workflowDefinitionId: params.input.workflowDefinitionId, scopeSessionId: params.input.scopeSessionId,
                executionRecipe: params.input.executionRecipe },
            machineIds: params.input.assignments.map(assignment => assignment.machineId) }, { intent: lockIntent });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
            tx,
            params.accountId, lockIntent,
        );
        if (accountFence.status !== "ready") return null;
        const existing = await loadAutomationTx(tx, {
            accountId: params.accountId,
            automationId: params.automationId,
            lockForMutation: true,
        });
        if (!existing) return null;
        if (existing.templateVersion !== params.input.expectedTemplateVersion) {
            throw new AutomationTemplateMutationConflictError();
        }

        const composerItem = isAutomationComposerPurposeV1(existing.workflowDefinitionId);
        if (composerItem && (params.input.triggers.length !== 1 || params.input.triggers[0]?.kind !== 'existing'
            || params.input.removedTriggers.length !== 0 || params.input.restrictedArmingGrant
            || params.input.cloudGrowth || params.input.cloudDataView || params.input.maxConcurrentRuns != null
            || (params.input.workflowDefinitionId !== undefined && params.input.workflowDefinitionId !== existing.workflowDefinitionId)
            || (params.input.scopeSessionId !== undefined && params.input.scopeSessionId !== existing.scopeSessionId))) {
            throw new AutomationValidationError('Scheduled composer item context cannot change');
        }
        const existingTriggersById = new Map(existing.triggers.map(trigger => [trigger.id, trigger]));
        const retained = new Map(params.input.triggers.flatMap((item) =>
            item.kind === "existing" ? [[item.triggerId, item] as const] : [],
        ));
        const removed = new Map(params.input.removedTriggers.map((item) =>
            [item.triggerId, item] as const,
        ));
        if (retained.size + removed.size !== existing.triggers.length) {
            throw new AutomationTriggerMutationConflictError();
        }
        for (const trigger of existing.triggers) {
            const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
            const witness = retained.get(triggerId) ?? removed.get(triggerId);
            if (!witness || witness.expectedRevision !== trigger.revision) {
                throw new AutomationTriggerMutationConflictError();
            }
        }
        const settledWebhookFingerprints = await readSettledAutomationWebhookFingerprintsTx(tx, params.accountId,
            [...retained.values()].map(item => ({ existing: existingTriggersById.get(item.triggerId), requested: item.trigger })));
        const consentOnly = isAutomationConsentDefinition(params.input.triggers.map(item =>
            item.trigger ?? existingTriggersById.get(item.triggerId)!));
        const cloudGrowth = params.input.cloudGrowth;
        if (cloudGrowth?.jobKind === 'gsc_sync') {
            assertAuthoredCloudGscCredential(cloudGrowth);
            const triggerItem = params.input.triggers[0];
            if (cloudGrowth.broker && (triggerItem?.kind !== 'existing' || triggerItem.intervalStartsAt === undefined)) {
                throw new AutomationValidationError('A reviewed first occurrence requires a Search Console interval');
            }
        }
        const cloudDataView = params.input.cloudDataView;
        if (cloudGrowth && cloudDataView) throw new AutomationValidationError('Choose one Cloud target');
        if (cloudDataView) {
            const triggerItem = params.input.triggers[0];
            const trigger = triggerItem?.kind === 'existing' ? existingTriggersById.get(triggerItem.triggerId) : null;
            const effectiveTrigger = triggerItem?.trigger ?? trigger;
            if (params.input.triggers.length !== 1 || params.input.removedTriggers.length !== 0
                || params.input.assignments.length !== 0
                || effectiveTrigger?.kind !== 'schedule') {
                throw new AutomationValidationError('Hosted Data View schedule is unavailable');
            }
            if ('scheduleKind' in effectiveTrigger) {
                assertHostedDataViewSchedule({ kind: effectiveTrigger.scheduleKind ?? '', everyMs: effectiveTrigger.everyMs,
                    scheduleExpr: effectiveTrigger.scheduleExpr, timezone: effectiveTrigger.timezone });
            } else {
                assertHostedDataViewSchedule(effectiveTrigger.schedule);
            }
            const observation = params.input.observationOnly ?? parseAutomationObservationOnlyDefinitionV1(existing.templateCiphertext);
            await assertCurrentCloudDataViewTargetTx(tx, params.accountId, cloudDataView, observation?.brokerDelivery !== undefined);
        }
        const storedCloudMediaHandoffs: StoredCloudMediaHandoff[] = [];
        if (cloudGrowth) {
            await assertCurrentCloudGrowthTargetTx(tx, { accountId: params.accountId,
                workflow: params.input.workflowDefinitionId ?? existing.workflowDefinitionId,
                target: cloudGrowth, enabled: params.input.enabled, termsAcceptance: params.input.termsAcceptance });
            const triggerItem = params.input.triggers[0];
            const trigger = triggerItem?.kind === 'existing' ? existingTriggersById.get(triggerItem.triggerId) : null;
            const authoredTrigger = triggerItem?.trigger;
            const schedule = authoredTrigger?.kind === 'schedule' ? authoredTrigger.schedule : null;
            const scheduledAt = schedule?.kind === 'once' ? schedule.scheduledAt
                : trigger?.kind === 'schedule' && trigger.scheduleKind === 'once' ? trigger.scheduledAt?.getTime() : null;
            const deploymentEnvironment = params.input.executionRecipe?.v === 2 ? params.input.executionRecipe.deploymentEnvironment : undefined;
            const hostedDeployment = authoredTrigger?.kind === 'pluginEvent' && deploymentEnvironment !== undefined
                && isHostedDeploymentReceiptTrigger(authoredTrigger, deploymentEnvironment);
            const retainedHostedDeployment = authoredTrigger === undefined && trigger?.kind === 'pluginEvent'
                && existing.cloudJobKind === 'seo_crawl' && existing.deploymentEnvironmentId !== null
                && (params.input.executionRecipe === undefined || deploymentEnvironment?.environmentId === existing.deploymentEnvironmentId)
                && trigger.eventPluginId !== null && trigger.eventLocalId !== null && trigger.sourceContractVersion !== null
                && isSuccessfulDeploymentReceiptEventV1({ sourceContractVersion: trigger.sourceContractVersion,
                    eventRef: { pluginId: trigger.eventPluginId, localId: trigger.eventLocalId } });
            const validTriggers = cloudGrowth.jobKind === 'seo_crawl'
                ? readCloudSeoCrawlTarget(cloudGrowth) !== null && (params.input.triggers.length === 0
                    || (params.input.triggers.length === 1 && ((authoredTrigger ?? trigger)?.kind === 'schedule'
                        || hostedDeployment || retainedHostedDeployment)))
                : params.input.triggers.length === 1 && params.input.removedTriggers.length === 0;
            if (!isVerifiedCloudGrowthJobKind(cloudGrowth.jobKind)
                || !validTriggers
                || (cloudGrowth.jobKind === 'social_publish' && (scheduledAt === null || !cloudGrowth.scheduledPostId))
                || ((cloudGrowth.jobKind === 'gsc_sync' || cloudGrowth.jobKind === 'workflow_template')
                    && (authoredTrigger ?? trigger)?.kind !== 'schedule')
                || params.input.assignments.length !== 0) {
                throw new AutomationValidationError('Cloud Growth job or schedule is unavailable');
            }
            if (cloudGrowth.jobKind === 'social_publish' && cloudGrowth.teamId && !await resolveGrantableTeamForActorInTx(tx, {
                actorAccountId: params.accountId, teamId: cloudGrowth.teamId,
            })) throw new AutomationValidationError('Selected Team is unavailable');
            if (cloudGrowth.jobKind === 'social_publish' && params.input.enabled) {
                const entitlement = await admitHostedGrowthSocialScheduleInTx(tx, params.accountId, process.env,
                    new Date(), cloudGrowth.teamId);
                if (!entitlement.ok) throw new AutomationValidationError(entitlement.error);
            }
            const social = cloudGrowth.jobKind === 'social_publish' ? cloudGrowth : null;
            const mediaLimits = (social?.mediaHandoffs?.length ?? 0) > 0
                ? readConfiguredGrowthMediaDeliveryLimits(process.env) : null;
            if ((social?.mediaHandoffs?.length ?? 0) > 0 && !mediaLimits) {
                throw new AutomationValidationError('growth_media_delivery_unavailable');
            }
            for (const handoff of social?.mediaHandoffs ?? []) {
                if (handoff.binding.requesterAccountId !== params.accountId
                    || handoff.binding.teamId !== social?.teamId
                    || (handoff.binding.scheduledPostId !== social?.scheduledPostId
                        && !social?.additionalScheduledPostIds?.includes(handoff.binding.scheduledPostId))
                    || handoff.binding.scheduledAt !== scheduledAt) {
                    throw new AutomationValidationError('Cloud media handoff does not match the scheduled occurrence');
                }
                const admitted = await admitScheduledArtifactBlobInTx(tx, handoff, mediaLimits!);
                if (!admitted.ok) throw new AutomationValidationError(admitted.error);
                storedCloudMediaHandoffs.push({ handoff, ownerAccountId: admitted.ownerAccountId,
                    storedSizeBytes: admitted.storedSizeBytes });
            }
        }
        const cloudTargetUpdate = cloudGrowth
            ? { ...projectCloudGrowthTarget(cloudGrowth), cloudMediaHandoffs: storedCloudMediaHandoffs,
                cloudDataViewId: null, cloudDataViewRevision: null }
            : cloudDataView
                ? { cloudSiteId: null, cloudJobKind: 'data_view_run',
                    cloudScheduledPostId: null, cloudTeamId: null, cloudMediaHandoffs: [], cloudGrowthTarget: null,
                    cloudDataViewId: cloudDataView.dataViewId, cloudDataViewRevision: cloudDataView.revision }
                : {};
        const dispatchUpdate = automationDispatchChanges(params.input, existing);
        const dispatchChanged = Object.keys(dispatchUpdate).length > 0;
        const retainsDefinition = !dispatchChanged && params.input.executionRecipe === undefined && params.input.observationOnly === undefined
            && params.input.name === existing.name && params.input.description === existing.description
            && (params.input.workflowDefinitionId === undefined || params.input.workflowDefinitionId === existing.workflowDefinitionId)
            && (params.input.scopeSessionId === undefined || params.input.scopeSessionId === existing.scopeSessionId)
            && automationAssignmentsMatch(existing.assignments, params.input.assignments);
        const savedDataViewSchedule = params.input.triggers[0];
        const savedTrigger = savedDataViewSchedule?.kind === 'existing' ? existingTriggersById.get(savedDataViewSchedule.triggerId) : undefined;
        const resumedDataViewTrigger = cloudDataView && retainsDefinition && params.input.enabled && savedTrigger
            && (!existing.enabled || !savedTrigger.enabled) && savedDataViewSchedule?.kind === 'existing'
            && savedDataViewSchedule.enabled === true && savedDataViewSchedule.trigger === undefined
            && savedDataViewSchedule.triggerDefinitionEnvelope === undefined
            && existing.cloudJobKind === 'data_view_run' && cloudDataView.dataViewId === existing.cloudDataViewId
            && cloudDataView.revision === existing.cloudDataViewRevision
            && parseAutomationObservationOnlyDefinitionV1(existing.templateCiphertext)?.brokerDelivery?.input
            ? savedTrigger : undefined;
        const retainsTriggers = (matches: (item: AutomationTriggerMutationPatch) => boolean) =>
            params.input.triggers.every(item => item.kind === 'existing'
                && (automationTriggerPatchMatches(existing, existingTriggersById.get(item.triggerId)!, item, settledWebhookFingerprints)
                    || matches(item)));
        // Cleanup may outlive its Environment; a mixed editor save remains authoring.
        const cleanupOnly = retainsDefinition && (params.input.enabled === existing.enabled || !params.input.enabled)
            && retainsTriggers(automationTriggerPatchOnlyDisables);
        const retainedLearningTarget = !cloudGrowth && !cloudDataView && existing.cloudJobKind === 'workflow_template'
            && params.input.enabled && !cleanupOnly && retainsDefinition && params.input.removedTriggers.length === 0
            && retainsTriggers(item => item.enabled === true && item.trigger === undefined && item.triggerDefinitionEnvelope === undefined)
            ? AutomationCloudGrowthLearningTargetSchema.safeParse(existing.cloudGrowthTarget).data
            : undefined;
        const hasSavedCloudTarget = hasSavedCloudExecutionTarget(existing);
        if (hasSavedCloudTarget && !cloudGrowth && !cloudDataView && !cleanupOnly && !retainedLearningTarget) {
            throw new AutomationValidationError('Cloud target replacement is required');
        }
        if (retainedLearningTarget) {
            await assertCurrentCloudGrowthTargetTx(tx, { accountId: params.accountId,
                workflow: existing.workflowDefinitionId, target: retainedLearningTarget, enabled: true,
                termsAcceptance: params.input.termsAcceptance });
        }

        const currentDefinition = params.input.executionRecipe || params.input.observationOnly
            ? await normalizeCurrentAutomationDefinitionWriteTx({
                tx,
                accountId: params.accountId,
                authentication: params.authentication,
                existing,
                executionRecipe: params.input.executionRecipe,
                observationOnly: params.input.observationOnly,
                cloudDataView,
                expectedTemplateVersion: existing.templateVersion + 1,
                accountFence,
            })
            : null;
        if (!currentDefinition) {
            await admitAutomationDeploymentEnvironmentInTx(tx, { accountId: params.accountId, existing, authentication: params.authentication,
                ...(cleanupOnly ? { removal: true } : {}) });
            assertRetainedLegacyAutomationTemplateForAccountMode(
                existing,
                accountFence.account.currentness.encryptionMode,
            );
        }
        const revisionUpdate = currentDefinition?.changed
            ? { templateVersion: existing.templateVersion + 1, templateCiphertext: currentDefinition.templateCiphertext }
            : advanceAutomationDefinitionRevision(existing);
        const effectiveAutomation: AutomationListItem = {
            ...existing,
            ...revisionUpdate,
            ...(currentDefinition ? { targetType: currentDefinition.targetType } : {}),
            workflowDefinitionId: params.input.workflowDefinitionId === undefined
                ? existing.workflowDefinitionId : params.input.workflowDefinitionId,
            scopeSessionId: params.input.scopeSessionId === undefined
                ? existing.scopeSessionId : params.input.scopeSessionId,
            ...cloudTargetUpdate,
        };
        assertAutomationTriggerKindsForDefinition(effectiveAutomation,
            params.input.triggers.map(item => item.trigger ?? existingTriggersById.get(item.triggerId)));
        if (params.input.triggers.some((item) => item.kind === "existing"
            && existing.triggers.some((trigger) => trigger.id === item.triggerId
                && (trigger.kind === "prComment" || trigger.kind === "ciFailed")
                && trigger.sourceSessionId !== effectiveAutomation.scopeSessionId))) {
            throw new AutomationValidationError("Pull-request trigger session scope cannot be changed independently");
        }
        const effectiveExistingSessionId = currentDefinition?.strictExistingSessionId
            ?? readAutomationExistingSessionTargetId(effectiveAutomation);
        await assertWorkflowTriggerContextTx(tx, {
            accountId: params.accountId, accountFence, authentication: params.authentication, targetType: effectiveAutomation.targetType,
            workflowDefinitionId: params.input.workflowDefinitionId === undefined
                ? existing.workflowDefinitionId : params.input.workflowDefinitionId,
            scopeSessionId: params.input.scopeSessionId === undefined
                ? existing.scopeSessionId : params.input.scopeSessionId,
            enabled: params.input.enabled,
            enablesPreset: params.input.enabled && (!existing.enabled || params.input.triggers.some(item =>
                (item.kind === 'existing' ? item.enabled : item.trigger.enabled) === true
                    && !existingTriggersById.get(item.triggerId)?.enabled)),
            existingAssignments: existing.assignments,
            previousTemplateCiphertext: existing.templateCiphertext,
            assignments: params.input.assignments,
            consentOnly,
            cloudTarget: cloudGrowth !== undefined || cloudDataView !== undefined
                || (hasSavedCloudTarget && cleanupOnly) || retainedLearningTarget !== undefined,
            ...(!existing.enabled || currentDefinition?.changed || params.input.termsAcceptance
                ? { arming: { termsAcceptance: params.input.termsAcceptance } } : {}),
            templateCiphertext: effectiveAutomation.templateCiphertext,
        });
        await validateExistingSessionAutomationTargetTx({
            tx,
            accountId: params.accountId,
            targetType: effectiveAutomation.targetType,
            templateCiphertext: effectiveAutomation.templateCiphertext,
            accountMode: currentDefinition?.accountMode ?? accountFence.account.currentness.encryptionMode,
            ...(effectiveExistingSessionId ? { strictExistingSessionId: effectiveExistingSessionId } : {}),
            ...(!currentDefinition && isAutomationLegacyTargetType(existing.targetType)
                ? { legacyExistingSessionId: readLegacyExistingSessionTemplateAdmission(
                    existing.templateCiphertext, existing.targetType,
                )?.existingSessionId }
                : {}),
        });
        const homeCheckStarts = cloudDataView && params.input.observationOnly?.brokerDelivery
            && params.input.observationOnly.brokerDeliveryReview && params.input.enabled
            ? await readHomeViewCheckStartsWriteInTx(tx, params.accountId) : undefined;
        const changedTriggerIds = new Set<string>();
        for (const item of params.input.triggers) {
            if (item.kind === "new") {
                changedTriggerIds.add(item.triggerId);
                continue;
            }
            const trigger = existingTriggersById.get(item.triggerId)!;
            const resumingDataView = trigger.id === resumedDataViewTrigger?.id;
            if (resumingDataView && trigger.scheduleKind === 'interval' && item.intervalStartsAt === undefined) {
                throw new AutomationValidationError('A reviewed start requires an enabled hosted schedule');
            }
            if (item.intervalStartsAt !== undefined && !(resumingDataView && trigger.scheduleKind === 'interval')) {
                const retainedGsc = cloudGrowth?.jobKind === 'gsc_sync' && cloudGrowth.broker !== undefined
                    && existing.cloudJobKind === 'gsc_sync' && existing.cloudSiteId === cloudGrowth.siteId
                    && trigger.scheduleKind === 'interval';
                const savedGsc = retainedGsc ? AutomationCloudGscTargetSchema.safeParse(existing.cloudGrowthTarget).data : undefined;
                const reviewedGsc = retainedGsc && savedGsc !== undefined && savedGsc.gscProperty === cloudGrowth.gscProperty
                    && cloudGrowth.secret === undefined;
                const reviewedDataView = cloudDataView && (!existing.enabled || !trigger.enabled
                    || (params.input.observationOnly?.brokerDelivery !== undefined
                        && params.input.observationOnly.brokerDeliveryReview !== undefined));
                if ((!reviewedGsc && !reviewedDataView) || !params.input.enabled || !(item.enabled ?? trigger.enabled)
                    || trigger.kind !== 'schedule' || item.trigger?.kind !== 'schedule'
                    || (reviewedGsc && item.trigger.schedule.kind !== 'interval') || !item.trigger.advanceRevision) {
                    throw new AutomationValidationError('A reviewed start requires an enabled hosted schedule');
                }
                if (reviewedDataView) assertReviewedHostedDataViewStart(item.trigger.schedule, item.intervalStartsAt, new Date());
            }
            const unchanged = automationTriggerPatchMatches(existing, trigger, item, settledWebhookFingerprints);
            if (!unchanged || resumingDataView || (homeCheckStarts && item.trigger?.kind === "schedule" && (item.enabled ?? trigger.enabled))) {
                changedTriggerIds.add(item.triggerId);
            }

            // A changed definition or re-arm checks the target during registration.
            if (unchanged || (!item.trigger && (trigger.enabled || item.enabled !== true))) {
                await validateRetainedSessionLifecycleTriggerTargetTx(tx, effectiveAutomation, trigger, serverIdentityId);
            }
        }
        const definitionChanged = dispatchChanged || currentDefinition?.changed === true
            || params.input.restrictedArmingGrant !== undefined
            || cloudGrowth !== undefined || cloudDataView !== undefined
            || params.input.name !== existing.name || params.input.description !== existing.description
            || params.input.enabled !== existing.enabled
            || effectiveAutomation.workflowDefinitionId !== existing.workflowDefinitionId
            || effectiveAutomation.scopeSessionId !== existing.scopeSessionId;
        const composerTrigger = composerItem ? existing.triggers[0] : undefined;
        const replacesWaitingComposer = composerTrigger !== undefined
            && (currentDefinition?.changed === true || changedTriggerIds.has(composerTrigger.id))
            && await cancelWaitingScheduledComposerRunsTx(tx, {
                automation: existing, accountEncryptionMode: accountFence.account.currentness.encryptionMode, refuseIfClaimed: true,
            });
        if (replacesWaitingComposer && composerTrigger) changedTriggerIds.add(composerTrigger.id);
        const triggersChanged = changedTriggerIds.size > 0 || params.input.removedTriggers.length > 0;
        const deferPlacement = Boolean(existing.deploymentEnvironmentId && triggersChanged && !cleanupOnly);
        const writeAssignments = () => replaceAutomationAssignmentsTx({ tx, accountId: params.accountId,
            authentication: params.authentication, automationId: existing.id,
            templateCiphertext: effectiveAutomation.templateCiphertext, assignments: params.input.assignments });
        const assignmentChange = cleanupOnly || deferPlacement ? null : await writeAssignments();
        const now = new Date();
        if (!definitionChanged && !assignmentChange?.changed && !triggersChanged) {
            // Saved as it is with a new sign-in for another person's computer: this save is what the schedule runs with from now on.
            const hold = (await readScheduleComputerHolds(tx, params.accountId, [existing])).get(existing.id);
            if (hold !== 'sign_in_ended' && hold !== 'signed_out') return existing;
            if (params.input.enabled) wakeParkedAutomationScheduleTx(tx, existing, now);
        }

        // Channels consent belongs to the pinned View revision. Schedule edits (including
        // pause and re-arm) keep its sealed material and delivery-row key identity.
        const retainsDataViewDelivery = existing.cloudDataViewId !== null && !cloudGrowth && !currentDefinition?.changed
            && (!cloudDataView || (cloudDataView.dataViewId === existing.cloudDataViewId
                && cloudDataView.revision === existing.cloudDataViewRevision));
        const { armedWorkflowGrant: retainedGrant } = await tx.automation.findUniqueOrThrow({
            where: { id: existing.id }, select: { armedWorkflowGrant: true },
        });
        const retainedKept = readAutomationKeptStartGrant(retainedGrant);
        const requestedGrant = params.input.restrictedArmingGrant;
        const removedTriggerIds = new Set<string>(params.input.removedTriggers.map(item => item.triggerId));
        const triggerWrites = new Map<string, typeof params.input.triggers[number]>(params.input.triggers.map(item => [item.triggerId, item]));
        const withdrawnScheduleIds = retainedKept || requestedGrant?.issuerMode === 'kept_start' ? existing.triggers.flatMap(trigger => {
            if (!trigger.enabled || trigger.kind !== 'schedule' || trigger.deletedAt !== null) return [];
            const patch = triggerWrites.get(trigger.id);
            return removedTriggerIds.has(trigger.id) || patch?.kind === 'existing'
                && (patch.enabled === false || patch.trigger && patch.trigger.kind !== 'schedule') ? [trigger.id] : [];
        }) : [];
        const continuingSchedule = existing.triggers.some(trigger => {
            if (trigger.deletedAt !== null || removedTriggerIds.has(trigger.id)) return false;
            const patch = triggerWrites.get(trigger.id);
            return patch?.kind === 'existing' ? (patch.enabled ?? trigger.enabled)
                && (patch.trigger?.kind ?? trigger.kind) === 'schedule' : trigger.enabled && trigger.kind === 'schedule';
        })
            || params.input.triggers.some(item => item.kind === 'new' && item.trigger.kind === 'schedule' && item.trigger.enabled);
        const retiresKeptSchedules = withdrawnScheduleIds.length > 0 && !continuingSchedule;
        const enabledMachineIds = params.input.assignments.filter(assignment => assignment.enabled !== false).map(assignment => assignment.machineId);
        const retainsKept = retainedKept && params.input.enabled && !currentDefinition?.changed && !dispatchChanged
            && enabledMachineIds.length === 1 && enabledMachineIds[0] === retainedKept.machineId
            && effectiveAutomation.workflowDefinitionId === existing.workflowDefinitionId
            && effectiveAutomation.scopeSessionId === existing.scopeSessionId
            && !retiresKeptSchedules;
        const armedWorkflowGrant = requestedGrant && !(requestedGrant.issuerMode === 'kept_start' && retiresKeptSchedules)
            ? await prepareArmedWorkflowGrantInTx(tx, {
                accountId: params.accountId, automationId: existing.id, enabled: params.input.enabled,
                scopeSessionId: effectiveAutomation.scopeSessionId, templateCiphertext: effectiveAutomation.templateCiphertext,
                templateVersion: revisionUpdate.templateVersion, cloudDataView, grant: requestedGrant,
                termsAcceptance: params.input.termsAcceptance,
                assignments: params.input.assignments, retainedGrant,
            })
            : retainsDataViewDelivery || retainsKept ? undefined : prismaRuntime.DbNull;
        const replacementKept = readAutomationKeptStartGrant(armedWorkflowGrant);
        const compatibleKept = retainsKept && armedWorkflowGrant === undefined || replacementKept && retainedKept
            && matchesAutomationKeptStartPlacement(replacementKept, retainedKept);
        await withdrawQueuedArmedWorkflowStartsInTx(tx, { accountId: params.accountId, automationId: existing.id, now,
            ...(compatibleKept ? { triggerIds: withdrawnScheduleIds } : {}) });
        const definitionUpdated = await tx.automation.updateMany({
            where: {
                id: existing.id,
                accountId: params.accountId,
                deletedAt: null,
                templateVersion: existing.templateVersion,
            },
            data: {
                name: params.input.name,
                description: params.input.description,
                ...composerDefinitionDisplay(existing.workflowDefinitionId),
                enabled: params.input.enabled,
                updatedAt: now,
                ...dispatchUpdate,
                ...revisionUpdate,
                ...(armedWorkflowGrant === undefined ? {} : { armedWorkflowGrant }),
                ...cloudTargetUpdate,
                ...(params.input.workflowDefinitionId !== undefined ? { workflowDefinitionId: params.input.workflowDefinitionId } : {}),
                ...(params.input.scopeSessionId !== undefined ? { scopeSessionId: params.input.scopeSessionId } : {}),
                ...(currentDefinition ? {
                    targetType: currentDefinition.targetType,
                    ...currentDefinition.managedTarget,
                } : {}),
            },
        });
        if (definitionUpdated.count !== 1) {
            throw new AutomationTemplateMutationConflictError();
        }
        let eventProjectionChanged = params.input.enabled
            && existing.triggers.some(trigger => trigger.kind === "pluginEvent" && trigger.enabled)
            && (parseAutomationObservationOnlyDefinitionV1(existing.templateCiphertext) !== null)
                !== (parseAutomationObservationOnlyDefinitionV1(effectiveAutomation.templateCiphertext) !== null);
        const changedEventTriggerIds = new Set<string>();

        for (const item of params.input.removedTriggers) {
            const trigger = existing.triggers.find((candidate) => candidate.id === item.triggerId)!;
            const deleted = await tx.automationTrigger.updateMany({
                where: {
                    id: trigger.id,
                    automationId: existing.id,
                    revision: item.expectedRevision,
                    deletedAt: null,
                },
                data: automationTriggerTombstoneUpdate(now, trigger.kind),
            });
            if (deleted.count !== 1) throw new AutomationTriggerMutationConflictError();
            if (trigger.watchDeadline) await writeAutomationPullRequestWatchDeadlineTx({
                tx, automationId: existing.id, triggerId: trigger.id, revision: trigger.revision,
                enabled: false, scheduledAt: null, existing: trigger,
            });
            notifyDetachedWebhookConsumerAfterTx(tx, trigger, null, params.onDeletedWebhookConsumer);
            if (trigger.kind === "pluginEvent") {
                // Removed Event triggers change checkpoint-retirement truth
                // even when the definition or trigger was already paused.
                eventProjectionChanged = true;
                changedEventTriggerIds.add(trigger.id);
            }
        }

        const accountCurrentness = currentDefinition?.accountCurrentness
            ?? projectAutomationAccountCurrentnessWitnessFromFence(accountFence)
            ?? undefined;

        for (const item of params.input.triggers) {
            if (item.kind === 'existing' && item.clearSpendingLimitPause) {
                const trigger = existingTriggersById.get(item.triggerId)!;
                if (!params.input.executionRecipe || !currentDefinition?.changed
                    || trigger.kind !== 'schedule' || !isCanonicalScheduleKind(trigger.scheduleKind)
                    || (item.trigger && item.trigger.kind !== 'schedule')) {
                    throw new AutomationValidationError('A changed schedule definition is required to clear its spending-limit pause');
                }
                const updated = await updateAutomationSchedulePauseTx({ tx, automation: existing, trigger,
                    scheduleKind: trigger.scheduleKind, now, change: { kind: 'spending_limit', pausedUntil: null } });
                if (updated.kind === 'conflict') throw new AutomationTriggerMutationConflictError();
                if (updated.kind === 'updated') existingTriggersById.set(item.triggerId, { ...trigger, ...updated.trigger });
            }
            if (!changedTriggerIds.has(item.triggerId)) continue;
            if (item.kind === "new") {
                const normalized = await normalizeAutomationTriggerWriteTx({
                    tx,
                    accountId: params.accountId,
                    authentication: params.authentication,
                    automation: effectiveAutomation,
                    triggerId: item.triggerId,
                    triggerRevision: 0,
                    input: item.trigger,
                    serverIdentityId,
                    accountCurrentness,
                    accountFence,
                    now,
                });
                await tx.automationTrigger.create({
                    data: {
                        id: item.triggerId,
                        automationId: existing.id,
                        revision: 0,
                        ...normalized.data,
                        ...(item.trigger.kind === "schedule" && item.trigger.enabled ? homeCheckStarts : undefined),
                    },
                });
                if (normalized.isEvent) eventProjectionChanged ||= params.input.enabled && item.trigger.enabled;
                continue;
            }
            const rearmComposer = replacesWaitingComposer && item.triggerId === composerTrigger?.id;
            if (item.enabled === undefined && item.trigger === undefined && !rearmComposer) continue;
            const trigger = existingTriggersById.get(item.triggerId)!;
            const nextEnabled = item.enabled ?? trigger.enabled;
            const { intervalStartsAt } = item;
            const resumingDataView = trigger.id === resumedDataViewTrigger?.id;
            const nextRevision = resumingDataView ? trigger.revision : trigger.revision + 1;
            let nextKind = trigger.kind;
            let data: Prisma.AutomationTriggerUncheckedUpdateInput;
            if (item.trigger) {
                const normalized = await normalizeAutomationTriggerWriteTx({
                    tx,
                    accountId: params.accountId,
                    authentication: params.authentication,
                    automation: effectiveAutomation,
                    triggerId: trigger.id,
                    triggerRevision: nextRevision,
                    input: { ...item.trigger, enabled: nextEnabled },
                    serverIdentityId,
                    accountCurrentness,
                    accountFence,
                    now,
                    existing: trigger,
                });
                data = { ...normalized.data, revision: nextRevision, updatedAt: now,
                    ...(item.trigger.kind === "schedule" && nextEnabled ? homeCheckStarts : undefined) };
                if (intervalStartsAt !== undefined) {
                    const startsAt = new Date(intervalStartsAt);
                    const policyEnvelope = normalized.data.schedulePolicyEnvelope;
                    const policy = decodeScheduleTriggerPolicyEnvelopeV1(policyEnvelope);
                    const pause = resolveScheduleTriggerPauseV1(policy);
                    const pausedThrough = resolveSchedulePauseThrough(pause);
                    const schedule = item.trigger.kind === 'schedule' ? item.trigger.schedule : null;
                    if (cloudDataView && pausedThrough !== undefined && pausedThrough > now.getTime()) {
                        data.schedulePolicyEnvelope = encodeScheduleTriggerPolicyEnvelopeV1(
                            { ...policy, pausedIntervalAnchor: intervalStartsAt }, policyEnvelope,
                        );
                    }
                    data.nextRunAt = pausedThrough !== undefined && pausedThrough >= intervalStartsAt && schedule?.kind === 'interval'
                        ? resolveScheduledRunDueAt({ ...schedule, scheduleKind: schedule.kind, now: startsAt, nextRunAt: null,
                            intervalAnchor: startsAt, pause })
                        : startsAt;
                    afterTx(tx, emitAutomationScheduleWake);
                }
                nextKind = item.trigger.kind;
            } else {
                if (trigger.watchDeadline) await writeAutomationPullRequestWatchDeadlineTx({
                    tx, automationId: existing.id, triggerId: trigger.id, revision: nextRevision,
                    enabled: nextEnabled, scheduledAt: trigger.watchDeadline.scheduledAt, existing: trigger,
                });
                data = {
                    enabled: nextEnabled,
                    revision: nextRevision,
                    updatedAt: now,
                    ...(!nextEnabled ? { nextRunAt: null,
                        ...(trigger.kind === "schedule" && trigger.subjectKind === homeViewCheckStartsSubjectKind
                            ? { subjectKind: null, subjectKey: null } : {}) } : {}),
                };
                if (resumingDataView && intervalStartsAt !== undefined) {
                    const intervalAnchor = new Date(intervalStartsAt);
                    const policy = decodeScheduleTriggerPolicyEnvelopeV1(trigger.schedulePolicyEnvelope);
                    const pause = resolveScheduleTriggerPauseV1(policy);
                    if ((resolveSchedulePauseThrough(pause) ?? 0) > now.getTime()) {
                        data.schedulePolicyEnvelope = encodeScheduleTriggerPolicyEnvelopeV1(
                            { ...policy, pausedIntervalAnchor: intervalStartsAt }, trigger.schedulePolicyEnvelope,
                        );
                    }
                    data.nextRunAt = resolveScheduledRunDueAt({
                        ...trigger, scheduleKind: 'interval', now, nextRunAt: null, intervalAnchor, pause,
                    });
                    afterTx(tx, emitAutomationScheduleWake);
                }
                if (trigger.kind === "sessionLifecycle" && !trigger.enabled && nextEnabled) {
                    await validateSessionLifecycleTriggerRegistrationTx({
                        tx,
                        accountId: params.accountId,
                        automationTargetType: effectiveAutomation.targetType,
                        automationExistingSessionId: effectiveExistingSessionId,
                        serverIdentityId: serverIdentityId ?? await readCurrentServerIdentityId(process.env, tx),
                        input: {
                            ...decodeAutomationSessionLifecycleConfiguration(trigger).definition,
                            enabled: true,
                        },
                    });
                }
                if (trigger.kind === "runLifecycle" && !trigger.enabled && nextEnabled) {
                    await validateAutomationRunLifecycleSourceTx(tx, params.accountId, decodeAutomationRunLifecycleConfiguration(trigger));
                }
                if (item.triggerDefinitionEnvelope?.t === "encrypted") {
                    await assertAutomationAccountCiphertextWriteInTx(tx, params.accountId, accountFence, {
                        kind: "automation_trigger_definition", ciphertext: item.triggerDefinitionEnvelope.c,
                    });
                }
                if (trigger.kind === 'action' && automationTriggerHasPrivateDefinition(trigger)) {
                    Object.assign(data, await resealAutomationActionTriggerWriteInTx({ tx,
                        accountId: params.accountId, authentication: params.authentication,
                        automation: existing, trigger, enabled: nextEnabled, nextEnvelope: item.triggerDefinitionEnvelope }));
                } else if (automationTriggerHasPrivateDefinition(trigger)) {
                    const currentness = accountCurrentness
                        ?? await fetchAutomationAccountCurrentnessWitnessTx(tx, params.accountId);
                    if (!currentness) throw new AutomationStoredContentReadError("contentInvalid");
                    const binding = readAutomationTriggerDefinitionBinding({
                        automationId: existing.id,
                        triggerId: trigger.id,
                        triggerRevision: nextRevision,
                        triggerKind: trigger.kind,
                        triggerEventPluginId: trigger.eventPluginId,
                        triggerEventLocalId: trigger.eventLocalId,
                        triggerSourceSelectorId: trigger.sourceSelectorId,
                    });
                    if (!binding) throw new AutomationStoredContentReadError("contentInvalid");
                    if (item.triggerDefinitionEnvelope) {
                        if (validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                            raw: JSON.stringify(item.triggerDefinitionEnvelope),
                            mode: currentness.mode,
                            binding,
                        }).kind !== "available") {
                            throw new AutomationStoredContentReadError("contentInvalid");
                        }
                        data.definitionEnvelope = JSON.stringify(item.triggerDefinitionEnvelope);
                    } else if (currentness.mode === "e2ee") {
                        throw new AutomationValidationError(
                            "Encrypted Automation Event enablement requires a next-revision trigger definition envelope",
                        );
                    } else {
                        data.definitionEnvelope = JSON.stringify(
                            sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: "plain",
                                binding,
                                definition: readPlainAutomationPrivateTriggerDefinition(existing, trigger),
                            }),
                        );
                    }
                    if (!trigger.enabled && nextEnabled) {
                        Object.assign(data, startAutomationEventObservationWindow(existing.workflowDefinitionId, trigger, now));
                    }
                } else if (item.triggerDefinitionEnvelope) {
                    throw new AutomationValidationError(
                        "Only an Automation Event trigger accepts a resealed definition envelope",
                    );
                }
            }
            if (rearmComposer) {
                const replacement = item.trigger?.kind === 'schedule' && item.trigger.schedule.kind === 'once'
                    ? new Date(item.trigger.schedule.scheduledAt) : trigger.scheduledAt;
                data.remainingOccurrences = 1;
                data.nextRunAt = nextEnabled ? replacement : null;
            }
            clearSharedChartConsentOnRepoint(data, trigger.chartArtifactId);
            const updated = await tx.automationTrigger.updateMany({
                where: {
                    id: trigger.id,
                    automationId: existing.id,
                    revision: item.expectedRevision,
                    deletedAt: null,
                },
                data,
            });
            if (updated.count !== 1) throw new AutomationTriggerMutationConflictError();
            notifyDetachedWebhookConsumerAfterTx(tx, trigger, data.webhookEndpointId, params.onDeletedWebhookConsumer);
            if (trigger.kind === "pluginEvent" || nextKind === "pluginEvent") {
                eventProjectionChanged ||= params.input.enabled;
                changedEventTriggerIds.add(trigger.id);
            }
        }

        if (deferPlacement) await writeAssignments();
        await applyAutomationEnabledTransitionTx({
            tx,
            accountId: params.accountId,
            existing,
            enabled: params.input.enabled,
            now,
            eventProjectionChanged,
        });
        for (const triggerId of changedEventTriggerIds) {
            await deleteSupersededAutomationEventSourceStatusTx({ tx, triggerId });
        }
        if (params.input.enabled) {
            await startSignedIntervalInTx(tx, existing.id, armedWorkflowGrant);
            await ensureAutomationScheduleCursorsTx({ tx, automationId: existing.id, now,
                ...(presetPoolSelections ? { presetPoolSelections } : {}) });
            if (currentDefinition?.changed || replacementKept) wakeParkedAutomationScheduleTx(tx, existing, now);
        }
        // An admitted Growth Run finishes with its own target; a data view Run reads the edited view.
        if (existing.cloudJobKind === 'data_view_run') {
            await invalidateCloudAutomationRunsInTx(tx, {
                accountId: params.accountId, automationId: existing.id, now,
            });
        }

        const result = await loadAutomationTx(tx, {
            accountId: params.accountId,
            automationId: existing.id,
        });
        if (!result) throw new Error("Failed to load reconciled Automation");
        const cursor = await markAutomationChangedTx(tx, {
            accountId: params.accountId,
            automationId: existing.id,
            publication: { previous: existing, current: result },
        });
        emitAutomationAssignmentMutationAfterTx({
            tx,
            accountId: params.accountId,
            automation: result,
            cursor,
            previousAssignments: existing.assignments,
        });
        await publishRaisedAutomationRuleCapInTx(tx, { accountId: params.accountId, before: existing, after: result, cursor });
        return result;
    }, {
        // The locked publication audience and complete revision census protect this save.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-definition-reconcile",
    }).catch(async (error: unknown) => {
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        const newTriggerIds = params.input.triggers.flatMap(item => item.kind === "new" ? [item.triggerId] : []);
        if (newTriggerIds.length > 0 && await db.automationTrigger.findFirst({
            where: { id: { in: newTriggerIds } }, select: { id: true },
        })) throw new AutomationTriggerMutationConflictError();
        throw error;
    });
}

export async function createAutomationTrigger(params: AutomationCrudPoolPreflight & Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    triggerId: string;
    trigger: AutomationTriggerDefinitionInput;
}>): Promise<AutomationListItem | null> {
    const serverIdentityId = await resolveAutomationDurablePushServerIdentityId(
        params.trigger.kind === "pluginEvent" ? params.trigger : null,
    );
    const onlyDisablesPreflight = automationTriggerPatchOnlyDisables(params);
    const presetPoolSelections = onlyDisablesPreflight
        ? undefined
        : await prepareAutomationCrudPoolSelections(params);
    const request = { triggerId: params.triggerId, trigger: params.trigger };
    const create = async () => await inTx(async (tx) => {
        const preflight = await tryRejoinAutomationTriggerCreateTx({
            tx,
            accountId: params.accountId,
            authentication: params.authentication,
            automationId: params.automationId,
            request,
        });
        if (preflight.rejoined) return preflight.rejoined;
        if (!preflight.accountFence || !preflight.automation) return null;
        const automation = preflight.automation;

        if (isAutomationComposerPurposeV1(automation.workflowDefinitionId)) {
            throw new AutomationValidationError('A scheduled composer item already has a trigger');
        }
        if (hasSavedCloudExecutionTarget(automation)) {
            throw new AutomationValidationError('Cloud schedules require an atomic trigger reconciliation');
        }
        if (params.trigger.enabled) {
            await assertWorkflowPresetSetupTx(tx, { accountId: params.accountId, accountFence: preflight.accountFence,
                authentication: params.authentication, enabled: automation.enabled,
                recipe: parseAutomationStoredWorkflowDefinitionRecipeV2(automation.templateCiphertext),
                checkTerms: params.trigger.kind === 'schedule' });
        }

        const now = new Date();
        const normalized = await normalizeAutomationTriggerWriteTx({
            tx,
            accountId: params.accountId,
            authentication: params.authentication,
            automation,
            triggerId: params.triggerId,
            triggerRevision: 0,
            input: params.trigger,
            serverIdentityId,
            accountFence: preflight.accountFence,
            now,
        });
        await tx.automationTrigger.create({
            data: {
                id: params.triggerId,
                automationId: automation.id,
                revision: 0,
                ...normalized.data,
            },
        });
        await advanceAutomationTriggerSetRevisionTx(tx, automation, now, params.triggerId);
        if (normalized.isEvent) {
            await ensureAutomationEventCatalogStateTx({
                tx,
                accountId: params.accountId,
                projectionChanged: automation.enabled && params.trigger.enabled,
            });
        }
        if (automation.enabled) {
            await ensureAutomationScheduleCursorsTx({
                tx,
                automationId: automation.id,
                now,
                ...(presetPoolSelections ? { presetPoolSelections } : {}),
            });
        }
        const updated = await loadAutomationTx(tx, {
            accountId: params.accountId,
            automationId: automation.id,
        });
        if (!updated) throw new Error("Failed to load Automation after trigger creation");
        await assertEnvironmentTriggerPlacementChangeInTx(tx, preflight.environmentController, updated);
        await markAutomationChangedTx(tx, {
            accountId: params.accountId,
            automationId: automation.id,
            publication: { previous: automation, current: updated },
        });

        return updated;
    }, {
        // Publication locks serialize the parent revision and source Run catch-up.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-trigger-create",
    });
    try {
        return await create();
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        const rejoined = await inTx(async (tx) =>
            (await tryRejoinAutomationTriggerCreateTx({
                tx,
                accountId: params.accountId,
                authentication: params.authentication,
                automationId: params.automationId,
                request,
            })).rejoined, {
                // The same publication and mode locks protect semantic rejoin.
                isolationLevel: "ReadCommitted",
                transactionClass: "automation-trigger-create-rejoin",
            },
        );
        if (!rejoined) {
            const identityIsBound = await db.automationTrigger.findUnique({
                where: { id: params.triggerId },
                select: { id: true },
            });
            if (identityIsBound) throw new AutomationTriggerCreateConflictError();
            throw error;
        }
        return rejoined;
    }
}

type EnvironmentTriggerWithdrawal = Readonly<{ withdrawn: true; automationAccountId: string }>;

type AutomationTriggerUpdate = AutomationCrudPoolPreflight & Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    triggerId: string;
    expectedRevision: number;
    enabled?: boolean;
    trigger?: AutomationTriggerDefinition;
    pausedUntil?: number | null;
    onDeletedWebhookConsumer?: (consumer: DeletedManagedWebhookConsumer) => void;
    triggerDefinitionEnvelope?: AutomationTriggerPatchRequest["triggerDefinitionEnvelope"];
}>;

export function updateAutomationTrigger(params: AutomationTriggerUpdate & { allowEnvironmentWithdrawal: true }):
    Promise<AutomationListItem | EnvironmentTriggerWithdrawal | null>;
export function updateAutomationTrigger(params: AutomationTriggerUpdate): Promise<AutomationListItem | null>;
export async function updateAutomationTrigger(params: AutomationTriggerUpdate & { allowEnvironmentWithdrawal?: true }):
    Promise<AutomationListItem | EnvironmentTriggerWithdrawal | null> {
    if (params.pausedUntil === undefined && params.enabled === undefined && params.trigger === undefined) {
        throw new AutomationValidationError(
            "Automation trigger patch must change enablement or definition",
        );
    }
    if (params.trigger !== undefined && params.triggerDefinitionEnvelope !== undefined) {
        throw new AutomationValidationError(
            "A trigger semantic patch must carry its definition envelope in the trigger arm",
        );
    }
    const serverIdentityId = await resolveAutomationDurablePushServerIdentityId(
        params.trigger?.kind === "pluginEvent" ? params.trigger : null,
    );
    const onlyDisablesPreflight = automationTriggerPatchOnlyDisables(params);
    const presetPoolSelections = onlyDisablesPreflight || params.pausedUntil !== undefined
        ? undefined
        : await prepareAutomationCrudPoolSelections(params);
    return await inTx(async (tx) => {
        const admitted = await admitAutomationTriggerMutationInTx(tx, { ...params,
            ...(onlyDisablesPreflight ? { removal: true } : {}),
            ...(onlyDisablesPreflight && params.allowEnvironmentWithdrawal
                ? { environmentWithdrawal: 'pauseSchedule' } : {}),
        });
        if (!admitted) return null;
        const { automationAccountId, controller } = admitted;
        const receipt = admitted.kind === 'environmentWithdrawal' ? { withdrawn: true as const, automationAccountId } : null;
        const lockIntent = onlyDisablesPreflight ? "content" as const : "exclusive" as const;
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: automationAccountId,
            automationIds: [params.automationId],
            runWhere: [
                queuedArmedWorkflowRunsWhere(automationAccountId, params.automationId),
                scheduledComposerActiveRunsWhere(automationAccountId, params.automationId),
            ],
            ...requestedLifecycleSourceScope([params.trigger]),
            sourceTriggerWhere: { automationId: params.automationId } }, { intent: lockIntent });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
            tx,
            automationAccountId, lockIntent,
        );
        if (accountFence.status !== "ready") return null;
        const automation = await loadAutomationTx(tx, {
            accountId: automationAccountId,
            automationId: params.automationId,
            lockForMutation: true,
        });
        if (!automation) return null;
        if (params.pausedUntil === undefined && hasSavedCloudExecutionTarget(automation)) {
            throw new AutomationValidationError('Cloud schedules require an atomic trigger reconciliation');
        }
        const existing = automation.triggers.find(
            (trigger) => trigger.id === params.triggerId,
        );
        if (!existing) return null;
        if (existing.revision !== params.expectedRevision) {
            throw new AutomationTriggerMutationConflictError();
        }
        if (isHomeMonitorTrigger(existing) && params.trigger === undefined) {
            throw new AutomationValidationError('Use the Home monitor placement Action to edit enablement');
        }

        const now = new Date();
        if (params.pausedUntil !== undefined) {
            const { scheduleKind } = existing;
            if (existing.kind !== 'schedule' || !isCanonicalScheduleKind(scheduleKind)) {
                throw new AutomationValidationError('Only a schedule can be paused until a date');
            }
            const policy = decodeScheduleTriggerPolicyEnvelopeV1(existing.schedulePolicyEnvelope);
            if (existing.schedulePolicyEnvelope !== null && policy.overlapPolicy === undefined
                && policy.pausedUntil === undefined && policy.spendingLimitPausedUntil === undefined) {
                throw new AutomationStoredContentReadError('contentInvalid');
            }
            const result = await updateAutomationSchedulePauseTx({ tx, automation, trigger: existing, scheduleKind, now,
                change: { kind: 'person', pausedUntil: params.pausedUntil } });
            if (result.kind === 'unchanged') return automation;
            if (result.kind === 'conflict') throw new AutomationTriggerMutationConflictError();
            const updated = await loadAutomationTx(tx, { accountId: automationAccountId, automationId: automation.id });
            if (!updated) throw new Error('Failed to load Automation after schedule policy update');
            await markAutomationChangedTx(tx, { accountId: automationAccountId, automationId: automation.id,
                publication: { previous: automation, current: updated } });
            return updated;
        }
        const nextEnabled = params.enabled ?? existing.enabled;
        const settledWebhookFingerprints = await readSettledAutomationWebhookFingerprintsTx(tx, automationAccountId,
            [{ existing, requested: params.trigger }]);
        if (automationTriggerPatchMatches(automation, existing, params, settledWebhookFingerprints)) {
            await validateRetainedSessionLifecycleTriggerTargetTx(tx, automation, existing, serverIdentityId);
            return receipt ?? automation;
        }
        const nextTriggerKind = params.trigger?.kind ?? existing.kind;
        if (nextEnabled && (!existing.enabled || nextTriggerKind !== existing.kind)) {
            await assertWorkflowPresetSetupTx(tx, { accountId: automationAccountId, accountFence,
                authentication: params.authentication, enabled: automation.enabled,
                recipe: parseAutomationStoredWorkflowDefinitionRecipeV2(automation.templateCiphertext),
                checkTerms: !existing.enabled && nextTriggerKind === 'schedule' });
        }
        const nextRevision = existing.revision + 1;
        let data: Prisma.AutomationTriggerUncheckedUpdateInput;
        let nextKind = existing.kind;
        let resolvedNextEnabled = nextEnabled;
        if (params.trigger) {
            const input: AutomationTriggerDefinitionInput = {
                ...params.trigger,
                enabled: resolvedNextEnabled,
            };
            const normalized = await normalizeAutomationTriggerWriteTx({
                tx,
                accountId: automationAccountId,
                authentication: params.authentication,
                automation,
                triggerId: existing.id,
                triggerRevision: nextRevision,
                input,
                serverIdentityId,
                accountFence,
                now,
                existing,
            });
            data = { ...normalized.data, revision: nextRevision, updatedAt: now };
            nextKind = input.kind;
            resolvedNextEnabled = input.enabled;
        } else {
            if (existing.watchDeadline) await writeAutomationPullRequestWatchDeadlineTx({
                tx, automationId: automation.id, triggerId: existing.id, revision: nextRevision,
                enabled: resolvedNextEnabled, scheduledAt: existing.watchDeadline.scheduledAt, existing,
            });
            if (existing.kind === "sessionLifecycle" && !existing.enabled && resolvedNextEnabled) {
                await validateSessionLifecycleTriggerRegistrationTx({
                    tx,
                    accountId: automationAccountId,
                    automationTargetType: automation.targetType,
                    automationExistingSessionId: readAutomationExistingSessionTargetId(automation),
                    serverIdentityId: serverIdentityId ?? await readCurrentServerIdentityId(process.env, tx),
                    input: {
                        ...decodeAutomationSessionLifecycleConfiguration(existing).definition,
                        enabled: true,
                    },
                });
            }
            if (existing.kind === "runLifecycle" && !existing.enabled && resolvedNextEnabled) {
                await validateAutomationRunLifecycleSourceTx(tx, automationAccountId, decodeAutomationRunLifecycleConfiguration(existing));
            }
            data = {
                enabled: resolvedNextEnabled,
                revision: nextRevision,
                updatedAt: now,
                ...(!resolvedNextEnabled ? { nextRunAt: null,
                    ...(existing.kind === "schedule" && existing.subjectKind === homeViewCheckStartsSubjectKind
                        ? { subjectKind: null, subjectKey: null } : {}) } : {}),
            };
            if (params.triggerDefinitionEnvelope?.t === "encrypted") {
                await assertAutomationAccountCiphertextWriteInTx(tx, automationAccountId, accountFence, {
                    kind: "automation_trigger_definition", ciphertext: params.triggerDefinitionEnvelope.c,
                });
            }
            if (existing.kind === 'action' && automationTriggerHasPrivateDefinition(existing)) {
                Object.assign(data, await resealAutomationActionTriggerWriteInTx({ tx,
                    accountId: automationAccountId, authentication: params.authentication,
                    automation, trigger: existing, enabled: resolvedNextEnabled, nextEnvelope: params.triggerDefinitionEnvelope }));
            } else if (automationTriggerHasPrivateDefinition(existing)) {
                const accountCurrentness = projectAutomationAccountCurrentnessWitnessFromFence(accountFence);
                if (!accountCurrentness) {
                    throw new AutomationStoredContentReadError("contentInvalid");
                }
                if (accountCurrentness.mode === "e2ee") {
                    if (!params.triggerDefinitionEnvelope) {
                        throw new AutomationValidationError(
                            "Encrypted Automation Event enablement requires a next-revision trigger definition envelope",
                        );
                    }
                    const binding = readAutomationTriggerDefinitionBinding({
                        automationId: automation.id,
                        triggerId: existing.id,
                        triggerRevision: nextRevision,
                        triggerKind: existing.kind,
                        triggerEventPluginId: existing.eventPluginId,
                        triggerEventLocalId: existing.eventLocalId,
                        triggerSourceSelectorId: existing.sourceSelectorId,
                    });
                    if (!binding || validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                        raw: JSON.stringify(params.triggerDefinitionEnvelope),
                        mode: "e2ee",
                        binding,
                    }).kind !== "available") {
                        throw new AutomationStoredContentReadError("contentInvalid");
                    }
                    data.definitionEnvelope = JSON.stringify(params.triggerDefinitionEnvelope);
                } else {
                    if (params.triggerDefinitionEnvelope) {
                        throw new AutomationValidationError(
                            "Plain Automation Event enablement must not supply an encrypted definition envelope",
                        );
                    }
                    const definition = readPlainAutomationPrivateTriggerDefinition(
                        automation,
                        existing,
                    );
                    data.definitionEnvelope = JSON.stringify(
                        sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: "plain",
                            binding: readAutomationTriggerDefinitionBinding({ automationId: automation.id,
                                triggerId: existing.id, triggerRevision: nextRevision, triggerKind: existing.kind,
                                triggerEventPluginId: existing.eventPluginId, triggerEventLocalId: existing.eventLocalId,
                                triggerSourceSelectorId: existing.sourceSelectorId })!,
                            definition,
                        }),
                    );
                }
                if (!existing.enabled && resolvedNextEnabled) {
                    Object.assign(data, startAutomationEventObservationWindow(automation.workflowDefinitionId, existing, now));
                }
            } else if (params.triggerDefinitionEnvelope) {
                throw new AutomationValidationError(
                    "Only an encrypted Automation Event trigger accepts a resealed definition envelope",
                );
            }
        }

        if (isAutomationComposerPurposeV1(automation.workflowDefinitionId) && params.trigger !== undefined) {
            const replaced = await cancelWaitingScheduledComposerRunsTx(tx, {
                automation, accountEncryptionMode: accountFence.account.currentness.encryptionMode, refuseIfClaimed: true,
            });
            if (replaced && params.trigger.kind === 'schedule' && params.trigger.schedule.kind === 'once') {
                data.remainingOccurrences = 1;
                data.nextRunAt = resolvedNextEnabled ? new Date(params.trigger.schedule.scheduledAt) : null;
            }
        }
        clearSharedChartConsentOnRepoint(data, existing.chartArtifactId);
        const updatedTrigger = await tx.automationTrigger.updateMany({
            where: {
                id: existing.id,
                automationId: automation.id,
                revision: params.expectedRevision,
                deletedAt: null,
            },
            data,
        });
        if (updatedTrigger.count !== 1) {
            throw new AutomationTriggerMutationConflictError();
        }
        await advanceAutomationTriggerSetRevisionTx(tx, automation, now, existing.id);
        notifyDetachedWebhookConsumerAfterTx(tx, existing, data.webhookEndpointId, params.onDeletedWebhookConsumer);
        const eventProjectionChanged = automation.enabled && (
            existing.kind === "pluginEvent" || nextKind === "pluginEvent"
        );
        if (eventProjectionChanged) {
            await ensureAutomationEventCatalogStateTx({
                tx,
                accountId: automationAccountId,
                projectionChanged: true,
            });
        }
        if (existing.kind === "pluginEvent" || nextKind === "pluginEvent") {
            await deleteSupersededAutomationEventSourceStatusTx({
                tx,
                triggerId: existing.id,
            });
        }
        if (automation.enabled && resolvedNextEnabled) {
            await ensureAutomationScheduleCursorsTx({
                tx,
                automationId: automation.id,
                now,
                ...(presetPoolSelections ? { presetPoolSelections } : {}),
            });
        }
        const updated = await loadAutomationTx(tx, {
            accountId: automationAccountId,
            automationId: automation.id,
        });
        if (!updated) throw new Error("Failed to load Automation after trigger update");
        await assertEnvironmentTriggerPlacementChangeInTx(tx, controller, updated);
        await markAutomationChangedTx(tx, {
            accountId: automationAccountId,
            automationId: automation.id,
            publication: { previous: automation, current: updated },
        });

        return receipt ?? updated;
    }, {
        // Publication locks and trigger/parent revision CAS protect this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-trigger-update",
    });
}

type AutomationTriggerDelete = Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    triggerId: string;
    expectedRevision: number;
    onDeletedWebhookConsumer?: (consumer: DeletedManagedWebhookConsumer) => void;
}>;

export function deleteAutomationTrigger(params: AutomationTriggerDelete & { allowEnvironmentWithdrawal: true }):
    Promise<AutomationListItem | EnvironmentTriggerWithdrawal | null>;
export function deleteAutomationTrigger(params: AutomationTriggerDelete): Promise<AutomationListItem | null>;
export async function deleteAutomationTrigger(params: AutomationTriggerDelete & { allowEnvironmentWithdrawal?: true }):
    Promise<AutomationListItem | EnvironmentTriggerWithdrawal | null> {
    return await inTx(async (tx) => {
        const admitted = await admitAutomationTriggerMutationInTx(tx, { ...params, removal: true,
            ...(params.allowEnvironmentWithdrawal ? { environmentWithdrawal: 'remove' } : {}),
        });
        if (!admitted) return null;
        const { automationAccountId } = admitted;
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: automationAccountId, automationIds: [params.automationId], includeSourceWatchers: true,
            runWhere: queuedArmedWorkflowRunsWhere(automationAccountId, params.automationId) });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
            tx,
            automationAccountId, "content",
        );
        if (accountFence.status !== "ready") return null;
        const automation = await loadAutomationTx(tx, {
            accountId: automationAccountId,
            automationId: params.automationId,
            lockForMutation: true,
        });
        if (!automation) return null;
        if (isAutomationComposerPurposeV1(automation.workflowDefinitionId)) {
            throw new AutomationValidationError('Cancel the scheduled composer item to remove its trigger');
        }
        if (hasSavedCloudExecutionTarget(automation)) {
            throw new AutomationValidationError('Cloud schedules require an atomic trigger reconciliation');
        }
        const existing = automation.triggers.find(
            (trigger) => trigger.id === params.triggerId,
        );
        if (!existing) return null;
        if (existing.revision !== params.expectedRevision) {
            throw new AutomationTriggerMutationConflictError();
        }
        const now = new Date();
        const deleted = await tx.automationTrigger.updateMany({
            where: {
                id: existing.id,
                automationId: automation.id,
                revision: params.expectedRevision,
                deletedAt: null,
            },
            data: automationTriggerTombstoneUpdate(now, existing.kind),
        });
        if (deleted.count !== 1) {
            throw new AutomationTriggerMutationConflictError();
        }
        if (existing.watchDeadline) await writeAutomationPullRequestWatchDeadlineTx({
            tx, automationId: automation.id, triggerId: existing.id, revision: existing.revision,
            enabled: false, scheduledAt: null, existing,
        });
        await advanceAutomationTriggerSetRevisionTx(tx, automation, now, existing.id);
        notifyDetachedWebhookConsumerAfterTx(tx, existing, null, params.onDeletedWebhookConsumer);
        if (existing.kind === "pluginEvent") {
            await ensureAutomationEventCatalogStateTx({
                tx,
                accountId: automationAccountId,
                // A disabled Event trigger still owns checkpoint continuity.
                // Deletion changes its retirement classification even though
                // it was absent from active admission, so the provider must
                // observe a new catalog revision and reclassify it.
                projectionChanged: true,
            });
            await deleteSupersededAutomationEventSourceStatusTx({
                tx,
                triggerId: existing.id,
            });
        }
        const updated = await loadAutomationTx(tx, {
            accountId: automationAccountId,
            automationId: automation.id,
        });
        if (!updated) throw new Error("Failed to load Automation after trigger deletion");
        await markAutomationChangedTx(tx, {
            accountId: automationAccountId,
            automationId: automation.id,
            publication: { previous: automation, current: updated },
        });

        return admitted.kind === 'environmentWithdrawal' ? { withdrawn: true, automationAccountId } : updated;
    }, {
        // Publication locks and trigger/parent revision CAS protect this mutation.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-trigger-delete",
    });
}

export async function deleteAutomation(params: {
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    onDeletedWebhookConsumer?: (consumer: DeletedManagedWebhookConsumer) => void;
}): Promise<Readonly<{ removedRevision: number }> | false> {
    return await inTx(async (tx) => {
        await admitAutomationDeploymentMutationInTx(tx, { ...params, removal: true });
        return deleteAutomationTx(tx, { ...params, refuseClaimedComposerItem: true });
    }, {
        // Publication locks and canonical cancellation CAS protect deletion.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-definition-delete",
    });
}

/** Session deletion composes the same soft-deletion owner in its transaction. */
export async function deleteAutomationTx(tx: Tx, params: {
    accountId: string;
    automationId: string;
    hostedDataViewIds?: string[];
    refuseClaimedComposerItem?: true;
    onDeletedWebhookConsumer?: (consumer: DeletedManagedWebhookConsumer) => void;
}): Promise<Readonly<{ removedRevision: number }> | false> {
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId, automationIds: [params.automationId], includeSourceWatchers: true,
            runWhere: { accountId: params.accountId, automationId: params.automationId } });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "content");
        if (accountFence.status !== "ready") return false;
        const existing = await loadAutomationTx(tx, {
            accountId: params.accountId,
            automationId: params.automationId,
            lockForMutation: true,
            hostedDataViewIds: params.hostedDataViewIds,
        });

        if (!existing) {
            if (params.hostedDataViewIds) {
                const retired = await tx.automation.findFirst({
                    where: {
                        id: params.automationId, accountId: params.accountId, deletedAt: { not: null },
                        ...hostedDataViewAutomationTargetWhere(params.hostedDataViewIds),
                    },
                    select: { templateCiphertext: true },
                });
                if (retired) {
                    const scrubbed = scrubHostedDataViewReview(retired.templateCiphertext);
                    if (scrubbed !== retired.templateCiphertext) {
                        await tx.automation.update({ where: { id: params.automationId }, data: { templateCiphertext: scrubbed } });
                    }
                }
            }
            return false;
        }

        const deletedAt = new Date();
        const templateCiphertext = existing.cloudJobKind !== 'data_view_run' ? existing.templateCiphertext
            : params.hostedDataViewIds ? scrubHostedDataViewReview(existing.templateCiphertext)
            : retireSavedBrokerCheckInput(existing.templateCiphertext);
        await cancelWaitingScheduledComposerRunsTx(tx, {
            automation: existing, accountEncryptionMode: accountFence.account.currentness.encryptionMode,
            refuseIfClaimed: params.refuseClaimedComposerItem === true,
        });
        await withdrawQueuedArmedWorkflowStartsInTx(tx, { accountId: params.accountId, automationId: existing.id, now: deletedAt });
        const softDeleted = await tx.automation.updateMany({
            where: {
                id: existing.id,
                accountId: params.accountId,
                deletedAt: null,
            },
            data: {
                enabled: false,
                armedWorkflowGrant: prismaRuntime.DbNull,
                ...(templateCiphertext !== existing.templateCiphertext ? { templateCiphertext } : {}),
                deletedAt,
            },
        });
        if (softDeleted.count !== 1) {
            return false;
        }
        if (hasSavedCloudExecutionTarget(existing)) {
            await invalidateCloudAutomationRunsInTx(tx, {
                accountId: params.accountId, automationId: existing.id, now: deletedAt,
                keepRunning: params.hostedDataViewIds !== undefined,
            });
        }

        // Source status is current projection state, not history. Delete every
        // child row, including any row attached to an already-retired trigger;
        // immutable Run causes and trigger tombstones retain historical truth.
        await tx.automationAssignment.deleteMany({
            where: { automationId: existing.id },
        });
        await tx.automationTrigger.updateMany({
            where: { automationId: existing.id, deletedAt: null },
            data: { enabled: false, nextRunAt: null, sharedChartNoticeRecipientsJson: null, updatedAt: deletedAt },
        });
        await tx.automationEventSourceStatus.deleteMany({
            where: { trigger: { automationId: existing.id } },
        });

        if (params.onDeletedWebhookConsumer) {
            for (const trigger of existing.triggers) {
                notifyDetachedWebhookConsumerAfterTx(tx, trigger, null, params.onDeletedWebhookConsumer);
            }
        }
        if (existing.triggers.some((trigger) => trigger.kind === "pluginEvent")) {
            await ensureAutomationEventCatalogStateTx({
                tx,
                accountId: params.accountId,
                // Definition deletion changes checkpoint-retirement truth even
                // when the Automation was already paused. The same catalog
                // owner tells providers to reclassify; no deletion watcher or
                // provider-specific invalidation path is needed.
                projectionChanged: true,
            });
        }

        const cursor = await markAutomationChangedTx(tx, {
            accountId: params.accountId,
            automationId: existing.id,
            publication: { previous: existing, current: null },
        });

        afterTx(tx, () => {
            emitAutomationDelete({
                accountId: params.accountId,
                automationId: existing.id,
                cursor: cursor.resolveCursor(),
                deletedAt,
            });
            emitAssignmentUpdates({
                accountId: params.accountId,
                automationId: existing.id,
                cursor: cursor.resolveCursor(),
                assignments: buildAssignmentUpdateRows({
                    previousAssignments: existing.assignments,
                    nextAssignments: [],
                }),
            });
        });

        return { removedRevision: existing.templateVersion };
}

function scrubHostedDataViewReview(templateCiphertext: string): string {
    const observation = parseAutomationObservationOnlyDefinitionV1(templateCiphertext);
    if (!observation?.brokerDelivery && !observation?.brokerDeliveryReview) return templateCiphertext;
    const { brokerDelivery, brokerDeliveryReview, ...retained } = observation;
    return createCanonicalJsonSigningInput(retained);
}

export async function retireHostedDataViewAutomationsInTx(tx: Tx, accountId: string, targetIds: string[]): Promise<void> {
    const schedules = await tx.automation.findMany({
        where: { accountId, ...hostedDataViewAutomationTargetWhere(targetIds) },
        select: { id: true },
        orderBy: { id: 'asc' },
    });
    for (const { id } of schedules) {
        await deleteAutomationTx(tx, { accountId, automationId: id, hostedDataViewIds: targetIds });
    }
}

/**
 * The second phase of `deleteAutomation`. The first phase soft-deletes the
 * definition and drops its mutable assignments, but it cannot
 * remove the row: `AutomationRun` restricts its parent, so the definition must
 * outlive every retained Run. Retention removes those Runs, and finishes the
 * deletion here — otherwise a deleted Automation stays in the table forever.
 *
 * There is no separate age rule. A soft-deleted definition with no retained Run
 * is already unreachable by every product path, so the relation emptiness is
 * the exact currentness proof. This helper is deliberately Account-scoped: the
 * Account transition fence must precede both the candidate scan and delete.
 * The relation filter is repeated on the delete so a Run created between the
 * scan and the delete simply excludes that row rather than raising the restrict
 * error.
 */
export async function finalizeDeletedAutomationsWithoutRetainedRunsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    limit: number;
}>): Promise<number> {
    const accountFence = await acquireAccountEncryptionTransitionFenceInTx(
        params.tx,
        params.accountId, "content",
    );
    if (accountFence.status !== "ready") return 0;
    const candidates = await params.tx.automation.findMany({
        where: {
            accountId: params.accountId,
            deletedAt: { not: null },
            runs: { none: {} },
        },
        orderBy: { deletedAt: "asc" },
        take: params.limit,
        select: { id: true },
    });
    if (candidates.length === 0) return 0;
    const deleted = await params.tx.automation.deleteMany({
        where: {
            id: { in: candidates.map((candidate) => candidate.id) },
            accountId: params.accountId,
            deletedAt: { not: null },
            runs: { none: {} },
        },
    });
    return deleted.count;
}

/**
 * Retire future admission in the caller's transaction after its lifecycle
 * authority and Environment locks are established. Already-disabled rows are
 * silent; admitted Runs and their runtime custody are unaffected.
 */
export async function disableAutomationInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; automationId: string }>,
): Promise<AutomationListItem | null> {
    await acquireWorkflowPublicationLocksInTx(tx, {
        accountId: params.accountId,
        automationIds: [params.automationId],
        sourceTriggerWhere: { automationId: params.automationId },
    });
    const existing = await loadAutomationTx(tx, { ...params, lockForMutation: true });
    if (!existing || !existing.enabled) return existing;

    const now = new Date();
    const changed = await tx.automation.updateMany({
        where: { id: existing.id, accountId: params.accountId, enabled: true, deletedAt: null },
        data: { enabled: false, updatedAt: now },
    });
    if (changed.count !== 1) return null;
    await applyAutomationEnabledTransitionTx({
        tx,
        accountId: params.accountId,
        existing,
        enabled: false,
        now,
    });
    const disabled = await loadAutomationTx(tx, params);
    if (!disabled) return null;
    await markAutomationChangedTx(tx, { ...params, publication: { previous: existing, current: disabled } });
    return disabled;
}

export async function setAutomationEnabled(params: AutomationCrudPoolPreflight & {
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    enabled: boolean;

}): Promise<AutomationListItem | null> {
    return await updateAutomation({
        accountId: params.accountId,
        ...(params.io ? { io: params.io } : {}),
        authentication: params.authentication,
        automationId: params.automationId,
        input: { enabled: params.enabled },
    });
}

export async function runAutomationNow(params: {
    accountId: string;
    authentication?: DeploymentAuthentication;
    automationId: string;
    idempotencyKey?: string;
    scheduledOccurrence?: AutomationRunNowBodyV1['scheduledOccurrence'];
    /** An authorized immediate look at one saved check trigger. */
    checkTriggerId?: string;
    workflowDefinition?: import('@happier-dev/protocol/automations/automationApiV3').AutomationRunNowBodyV1['workflowDefinition'];
    privateProvisionPress?: PrivateProvisionBrokerPressV1;
    socialBrokerPress?: import('@happier-dev/protocol/broker/brokerJobV1').SignedBrokerPressV1;
    /** This Account's person pressed Run now, as the route verified. */
    invokedByOwner?: true;
    scheduledSocialPostId?: string;
    scheduledSocialDraftRevision?: number;
    expectedCloudSeoTarget?: NonNullable<ReturnType<typeof readCloudSeoCrawlTarget>>;
    io?: MachineDaemonPresenceSocketServer;

}): Promise<AutomationRunItem | null> {
    const checkNow = params.checkTriggerId !== undefined;
    const explicitKey = checkNow ? undefined : params.idempotencyKey?.trim();
    if (!checkNow && params.idempotencyKey !== undefined && !explicitKey) {
        throw new AutomationValidationError("Idempotency-Key must not be empty");
    }
    const idempotencyKey = checkNow ? undefined
        : explicitKey ?? (params.invokedByOwner ? params.socialBrokerPress?.request.operationId : undefined);
    if (params.workflowDefinition && !explicitKey) {
        throw new AutomationRunTargetUnavailableError('invalid_input');
    }
    const presetPoolSelections = !params.scheduledOccurrence && !checkNow && params.io ? await resolveAutomationPresetPoolSelections({
        accountId: params.accountId, io: params.io, startOrigin: 'press',
        requests: [{ automationId: params.automationId,
            requestKey: idempotencyKey ?? randomUUID() }],
    }) : undefined;
    return await rejoinAutomationOccurrenceInsertRace(async () => await inTx(async (tx) => {
        await admitAutomationDeploymentMutationInTx(tx, params);
        await acquireWorkflowPublicationLocksInTx(tx, { accountId: params.accountId, automationIds: [params.automationId] }, { intent: "exclusive" });
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "exclusive");
        if (accountFence.status !== "ready") return null;
        if (params.expectedCloudSeoTarget) {
            const expected = params.expectedCloudSeoTarget;
            const definition = await tx.automation.findFirst({
                where: { id: params.automationId, accountId: params.accountId, deletedAt: null,
                    cloudSiteId: expected.siteId, cloudJobKind: 'seo_crawl' },
                select: { id: true },
            });
            if (!definition) return null;
        }

        const now = new Date();
        if (params.scheduledOccurrence) {
            const { triggerId, triggerRevision, scheduledFor, retryOfRunId } = params.scheduledOccurrence;
            const definition = await tx.automation.findFirst({
                where: { id: params.automationId, accountId: params.accountId,
                    workflowDefinitionId: { in: [...AUTOMATION_COMPOSER_PURPOSES_V1] } },
                select: { deletedAt: true },
            });
            if (!definition) return null;
            const occurrenceKey = scheduledComposerOccurrenceKey({
                automationId: params.automationId, triggerId, triggerRevision, scheduledFor, retryOfRunId,
            });
            const prior = await tx.automationRun.findFirst({
                where: { accountId: params.accountId, automationId: params.automationId, occurrenceKey,
                    causeTriggerRevision: triggerRevision },
                select: automationRunItemSelect,
            });
            if (prior) {
                const run = projectAutomationOriginRun(prior);
                if (!run) return null;
                const currentTrigger = await tx.automationTrigger.findFirst({
                    where: { id: triggerId, automationId: params.automationId, deletedAt: null },
                    select: { id: true },
                });
                return { ...run, triggerRetired: currentTrigger === null };
            }
            if (definition.deletedAt !== null) return null;
            if (retryOfRunId !== undefined) {
                const trigger = await tx.automationTrigger.findFirst({
                    where: { id: triggerId, automationId: params.automationId, revision: triggerRevision,
                        kind: 'schedule', scheduleKind: 'once', scheduledAt: new Date(scheduledFor),
                        enabled: true, deletedAt: null, nextRunAt: null },
                    select: { timezone: true },
                });
                const last = trigger && await tx.automationRun.findFirst({
                    where: { accountId: params.accountId, automationId: params.automationId, triggerId,
                        causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: triggerRevision },
                    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                    select: { id: true, state: true },
                });
                if (!last || last.id !== retryOfRunId || (last.state !== 'failed' && last.state !== 'missed')) {
                    throw new AutomationRunTargetUnavailableError('currentness_conflict');
                }
                const retried = await admitAutomationRunTx({
                    tx, accountId: params.accountId, automationId: params.automationId, accountFence, now,
                    earlySchedulePress: true,
                    ...(trigger?.timezone ? { scheduleTimezone: trigger.timezone } : {}),
                    cause: { kind: 'trigger', triggerId, triggerRevision, triggerKind: 'schedule', occurrenceKey,
                        occurredAt: now.getTime(), evidence: { scheduledFor: now.getTime() } },
                });
                if (retried.kind === 'ineligible') throw new AutomationRunTargetUnavailableError(
                    retried.reason === 'featureDisabled' ? 'feature_disabled' : 'target_unavailable',
                );
                return { ...retried.run, triggerRetired: false };
            }

            const expectedNextRunAt = new Date(scheduledFor);
            const [result] = await admitDueAutomationScheduleTriggersTx({
                tx, accountId: params.accountId, accountFence, now, pressedComposerAutomationId: params.automationId,
                candidates: [{ triggerId, expectedRevision: triggerRevision, expectedNextRunAt }],
            });
            if (result?.kind === 'ineligible') throw new AutomationRunTargetUnavailableError('feature_disabled');
            if (!result) throw new AutomationRunTargetUnavailableError('currentness_conflict');
            return { ...result.run, triggerRetired: false };
        }
        const admitted = await admitAutomationRunTx({
            tx,
            automationId: params.automationId,
            accountId: params.accountId,
            now,
            cause: { kind: "manual", invokedAt: now.getTime() },
            ...(params.checkTriggerId !== undefined ? {
                checkTriggerId: params.checkTriggerId,
            } : {}),
            ...(params.invokedByOwner ? { invokedByOwner: true } : {}),
            workflowDefinition: params.workflowDefinition,
            privateProvisionPress: params.privateProvisionPress,
            socialBrokerPress: params.socialBrokerPress,
            accountFence,
            expectedCloudSeoTarget: params.expectedCloudSeoTarget,
            scheduledSocialPostId: params.scheduledSocialPostId,
            scheduledSocialDraftRevision: params.scheduledSocialDraftRevision,
            ...(idempotencyKey ? { manualIdempotencyKey: idempotencyKey } : {}),
            ...(presetPoolSelections ? { presetPoolSelections } : {}),
            ...(checkNow && params.io ? { checkNowMachineDaemonPresence: params.io } : {}),
        });
        if (admitted.kind === "ineligible") {
            if (admitted.writePolicyRefusal) throw new AccountScopedWritePolicyChangedError(admitted.writePolicyRefusal.currentness);
            if (admitted.reason === "automationNotFound") return null;
            if (admitted.reason === "automationDisabled" && checkNow) {
                throw new AutomationRunTargetUnavailableError("check_now_paused");
            }
            if (admitted.reason === "automationDisabled") throw new AutomationDisabledError();
            if (admitted.reason === "triggerDisabled" && checkNow) {
                throw new AutomationRunTargetUnavailableError("check_now_paused");
            }
            if (admitted.reason === "triggerDisabled") throw new AutomationDisabledError();
            if (admitted.reason === "scheduled_occurrence_required") throw new AutomationRunTargetUnavailableError(admitted.reason);
            if (admitted.reason === "featureDisabled") throw new AutomationRunTargetUnavailableError("feature_disabled");
            if (admitted.reason === "target_unavailable" || admitted.reason === "check_now_unsupported"
                || admitted.reason === "machine_offline" || admitted.reason === "seo_crawl_definition_changed"
                || admitted.reason === "currentness_conflict" || admitted.reason === PRESET_MANAGED_BY_OTHER_MEMBER
                || isMachinePoolRefusalCode(admitted.reason) || ManagedRefusalCodeV1Schema.safeParse(admitted.reason).success) {
                throw new AutomationRunTargetUnavailableError(admitted.reason);
            }
            throw new AutomationValidationError(`Cannot admit manual Automation Run: ${admitted.reason}`);
        }
        return admitted.run as AutomationRunItem;
    }, { transactionClass: "automation-run-now" }));
}

const outsideDeploymentVersionCloseWhere = {
    OR: [{ cloudJobKind: null }, { cloudJobKind: { not: DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND } }],
} satisfies Prisma.AutomationWhereInput & Prisma.AutomationRunWhereInput;

const publicAutomationVisibility = {
    ...outsideManagedRepairHomeMonitorWhere,
    ...outsideDeploymentVersionCloseWhere,
} satisfies Prisma.AutomationWhereInput;

const outsideComposerPurposeWhere = {
    OR: [
        { workflowDefinitionId: null },
        { workflowDefinitionId: { notIn: [...AUTOMATION_COMPOSER_PURPOSES_V1] } },
    ],
} satisfies Prisma.AutomationWhereInput;

const listedAutomationVisibility = {
    AND: [outsideComposerPurposeWhere],
    ...publicAutomationVisibility,
    deletedAt: null,
    triggers: { none: { consentForAutomationId: { not: null } } },
};

type AutomationRunListParams = Readonly<{
    accountId: string;
    limit: number;
    cursor?: string | null;
    automationId?: string;
    attention?: "required";
}>;

type AutomationRunListResult = {
    runs: AutomationRunV3ListItem[];
    nextCursor: string | null;
};
export function listAutomationRuns(params: AutomationRunListParams & { automationId?: never }): Promise<AutomationRunListResult>;
export function listAutomationRuns(params: AutomationRunListParams): Promise<AutomationRunListResult | null>;
export async function listAutomationRuns(params: AutomationRunListParams): Promise<AutomationRunListResult | null> {
    const normalizedLimit = Math.min(
        Math.max(Math.floor(params.limit || 20), 1),
        AUTOMATION_V3_RUN_LIST_MAX_ITEMS,
    );
    if (params.automationId !== undefined) {
        const automationExists = await db.automation.findFirst({
            where: { id: params.automationId, accountId: params.accountId, ...publicAutomationVisibility, AND: [outsideComposerPurposeWhere] },
            select: { id: true },
        });
        if (!automationExists) return null;
    }

    const rows = await db.automationRun.findMany({
        where: {
            accountId: params.accountId,
            automationId: params.automationId,
            originKind: "automation",
            causeKind: { not: null },
            AND: [outsideDeploymentVersionCloseWhere],
            automation: { is: params.automationId === undefined && params.attention === undefined
                ? listedAutomationVisibility : outsideComposerPurposeWhere },
            // Exclude the anchor by identity rather than skipping the first match:
            // its attention state may have changed since the previous page.
            ...(params.cursor ? { id: { not: params.cursor } } : {}),
            ...(params.attention === "required" ? {
                // Accepted managed Runs already belong to the Workflow attention predicate.
                // Before acceptance, ordinary failures must be visible even without a Session.
                workflowAcceptedSnapshotEnvelope: null,
                OR: [
                    { state: { in: ["failed", "dispatch_failed", "outcome_uncertain"] } },
                    { replyHandoffState: "blocked" },
                ],
            } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: normalizedLimit + 1,
        ...(params.cursor
            ? {
                cursor: { id: params.cursor },
            }
            : {}),
        select: automationRunV3ListItemSelect,
    });
    const hasNext = rows.length > normalizedLimit;
    const rawResultRows = hasNext ? rows.slice(0, normalizedLimit) : rows;
    const resultRows: AutomationRunV3ListItem[] = [];
    for (const run of rawResultRows) {
        const state = projectAutomationRunState(run.state);
        if (!isAutomationCauseRow(run)) {
            throw new Error("Stored Automation history Run has invalid origin correspondence");
        }
        if (state === null) continue;
        resultRows.push(run as AutomationRunV3ListItem);
    }
    const nextCursor = hasNext ? rawResultRows[rawResultRows.length - 1]?.id ?? null : null;

    const triggerIds = resultRows.flatMap((run) => run.triggerId === null ? [] : [run.triggerId]);
    const currentTriggerIds = new Set(triggerIds.length === 0 ? [] : (await db.automationTrigger.findMany({
        where: {
            id: { in: triggerIds },
            deletedAt: null,
        },
        select: { id: true },
    })).map((trigger) => trigger.id));
    return {
        runs: resultRows.map((run) => ({
            ...run,
            triggerRetired: run.triggerId !== null && !currentTriggerIds.has(run.triggerId),
        })),
        nextCursor,
    };
}

/** Exact Run lookup for authenticated current-version detail reads. */
export async function getAutomationRun(params: {
    accountId: string;
    automationId: string;
    runId: string;
    includeManagedRentalWakeHold?: boolean;
}): Promise<AutomationRunDetailItem | null> {
    return inReadSnapshot(async tx => {
        const row = await tx.automationRun.findFirst({
            where: {
                id: params.runId,
                accountId: params.accountId,
                automationId: params.automationId,
                originKind: "automation",
                causeKind: { not: null },
                ...outsideDeploymentVersionCloseWhere,
            },
            select: { ...automationRunDetailSelect, account: { select: automationAccountCurrentnessSelect } },
        });
        if (!row) return null;
        const { account, resultEnvelopeBytes, cloudDataViewId, cloudDataViewRevision, ...run } = row;
        const accountMode = deriveAutomationAccountCurrentnessWitness(account)?.mode ?? null;
        const [currentTrigger, hostedView, retainedReadinessHold] = await Promise.all([
            row.triggerId === null ? null : tx.automationTrigger.findFirst({
                where: { id: row.triggerId, deletedAt: null },
                select: { id: true },
            }),
            // Use the publication frozen at Run admission, rather than the mutable schedule target.
            // A row never changes its View, so a later publication keeps this Run's way back to it.
            cloudDataViewId === null || cloudDataViewRevision === null ? null : tx.dataView.findFirst({
                where: { id: cloudDataViewId, accountId: params.accountId },
                select: { viewArtifactId: true },
            }),
            readAutomationRunDetailReadinessHoldInTx(tx, params.accountId, run,
                accountMode === 'e2ee' && isUnstartedRetainedAutomationRun(run, accountMode),
                params.includeManagedRentalWakeHold === true && run.state === 'queued'
                    && run.causeKind === 'trigger' && run.causeTriggerKind === 'schedule'),
        ]);
        return {
            ...run,
            accountMode,
            resultEnvelope: decodeStoredText(row.resultEnvelope, resultEnvelopeBytes),
            triggerRetired: row.triggerId !== null && currentTrigger === null,
            ...(hostedView ? { hostedDataViewArtifactId: hostedView.viewArtifactId } : {}),
            ...(retainedReadinessHold ? { retainedReadinessHold } : {}),
        } as AutomationRunDetailItem;
    });
}

async function readAutomationRunDetailReadinessHoldInTx(
    tx: Tx,
    accountId: string,
    run: CauseRow & Readonly<{ id: string; automationId: string | null; executionInputEnvelope: string | null }>,
    includeRetainedEncryptionHold: boolean,
    includeManagedRentalWakeHold: boolean,
) {
    const readEncryptionHold = includeRetainedEncryptionHold && (run.executionInputEnvelope === null
        ? Boolean(retainedV2OriginKindForRun(run)) : Boolean(readRetainedAutomationRunInput(run, 'e2ee')));
    if (!includeManagedRentalWakeHold && !readEncryptionHold) return null;
    const targets = await readWorkflowRunMachineTargetsInTx(tx, { accountId, run });
    const selected = targets.length === 1 ? targets[0] : undefined;
    if (includeManagedRentalWakeHold && selected) {
        const binding = await readManagedWakeTargetBindingInTx(tx, { actorAccountId: accountId, machineId: selected.machineId });
        if (binding?.wakeState === 'asleep' && binding.rentalWakeOwnerAccountId) {
            return { reason: MANAGED_RENTAL_OWNER_WAKE_REQUIRED, ownerAccountId: binding.rentalWakeOwnerAccountId, machineId: selected.machineId } as const;
        }
    }
    if (!readEncryptionHold) return null;
    if (run.executionInputEnvelope === null) {
        const prepared = await prepareUnstartedPredecessorInputTx(tx, {
            accountId, candidate: run, accountMode: 'e2ee',
            assignmentMachineIds: targets.map(target => target.machineId),
        });
        if (!prepared?.predecessorInput) return null;
    }
    const machine = selected?.custodianAccountId === accountId && selected.installationId
        ? { machineId: selected.machineId, installationId: selected.installationId } : undefined;
    return await readRetainedAutomationRunHoldInTx(tx, { accountId, machine });
}
