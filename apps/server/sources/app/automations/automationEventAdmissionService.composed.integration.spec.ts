import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { encodeHex } from "privacy-kit";
import { AccountEncryptionMigrateAutomationsInventoryResponseSchema, buildAccountStoredContentCompatibilityHttpHeadersV1,
    SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1, type AccountEncryptionMigrateUnsignedRequest } from "@happier-dev/protocol";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { openXWingBoxV1 } from "@happier-dev/protocol/crypto/xWingBoxV1";
import { PluginWebhookDeliveryContentV1Schema } from "@happier-dev/protocol/plugins/webhooks/deliveryV1";
import { GITHUB_PLUGIN_ID } from "../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts";
import { buildAccountEncryptionMigrationAutomations } from "../../../../ui/sources/sync/ops/account/buildAccountEncryptionMigrationAutomations";
import { registerAccountEncryptionMigrateRoutes } from "@/app/api/routes/account/registerAccountEncryptionMigrateRoutes";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { serializeMachineKeyBasis } from "@/app/machines/machineSerialization";
import { createPluginWebhookEndpointActionsV1 } from "@/app/plugins/webhooks/endpointActions";
import { claimPluginWebhookDeliveryV1, renewPluginWebhookDeliveryV1, completePluginWebhookDeliveryV1 } from "@/app/plugins/webhooks/claimStore";
import { signAccountPqModeConversion } from "@/testkit/accountEncryption";

import { ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1, ASSIGNMENT_FIX_STARTER_KEY_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { readWorkflowActionFieldTextEncodingV1 } from '@happier-dev/protocol/workflows/workflowActionTextV1';
import { matchesCauseEvidence } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { bindAutomationWorkflowInputs, readBoundPluginEventTrigger, resolveAutomationWorkflowOccurrenceSeed, resolveWorkflowActionFieldBinding } from '../../../../cli/src/daemon/workflows/input';
import { PLUGIN_MANIFEST as triageManifest } from '../../../../../packages/plugins/triage/src/manifest';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { sealWorkflowTriggerEventValuesV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import {
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    sealWorkflowRunAcceptedEnvelopesV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { AutomationStoredContentEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { AutomationOccurrenceEvidenceV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '../../../../cli/scripts/testkit/workflowCoordinator';
import { withoutWorkflowStepRole } from '../../../../cli/src/daemon/workflows/workflowCoordinator.testkit';
import {
    initializeWorkflowRunExecution,
    reserveWorkflowRunObservation,
    resolveAutomationWorkflowAcceptedSnapshot,
    transitionWorkflowRun,
} from '@/app/workflows/workflowRunService';
import { createDeferred } from '@/testkit/createDeferred';
import { readIndexedBundledDeclarationManifest } from '../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { createHash, createHmac, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFolderArrivalEventSourceAdapter, FOLDER_FILE_ARRIVED_EVENT, FOLDER_WATCH_SETUP_ACTION_ID, folderArrivalEventActions, FolderFileArrivedPayloadV1Schema } from "../../../../../packages/plugins/machine-services/src/folderArrivalEvents";
import { projectMachineServiceObservationForSource, projectNativeEventObservationAdmissionInput } from "../../../../../packages/plugins/machine-services/src/machineOutcomeEvents";
import { MACHINE_SERVICES_PLUGIN_ID } from "../../../../../packages/plugins/machine-services/src/healthSetup";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol";
import tweetnacl from "tweetnacl";
import { createPluginHttpFixture } from "@happier-dev/plugin-sdk/testing";
import { createInMemoryAccountCollection } from "@happier-dev/plugin-sdk/collections";
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext } from "@happier-dev/plugin-sdk/background-services";
import type { PluginInvocationContext } from "@happier-dev/plugin-sdk";
import { InternalTaskActionIdSchema } from "@happier-dev/protocol/actions/internalTaskActions";
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from "@happier-dev/protocol/todos/todoActionOperationsV1";
import { createTaskEventSourceAdapter, taskEventActions } from "../../../../../packages/plugins/triage/src/internalTasks/automationEvents";
import { TASK_EVENT_CHECKPOINTS } from "../../../../../packages/plugins/triage/src/internalTasks/eventCheckpoints";
import { buildAutomationRunSummaryChangeEntityIdV1, buildAutomationTriggerDispositionChangeEntityIdV1, readWorkflowRunChangeHintV1 } from "@happier-dev/protocol/changes";

import {
    admitAccountWritePolicy,
    signAccountContentKeyBindingV1,
    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
    AutomationEventActionHttpPathsV1,
    AutomationEventActionHttpRequestSchemasV1,
    AutomationEventAdmitHttpResultV1Schema,
    AutomationEventAdmitInputV1Schema,
    AutomationEventAdmitEncryptedHostEvidenceV1Schema,
    AutomationEventAdmitHostEvidenceV1Schema,
    AutomationEventAdmitResultV1Schema,
    AutomationEventStoredDefinitionsReadHttpRequestV1Schema,
    AutomationEventSourcesListInputV1Schema,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    buildAutomationPluginEventOccurrenceEvidenceV1,
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
    computeAccountEncryptionMigrateKeyFingerprintV1,
    createPluginInstallationManifestPublisherSigningInputV1,
    createAccountScopedCryptoMaterialSnapshotV1,
    deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1,
    deriveAutomationOccurrenceKeyV1,
    freezeAutomationRunPluginEventExecutionRecipeV1,
    normalizePluginReleaseFactsV1,
    parseAutomationRunExecutionRecipeV1,
    materializeAutomationRunExecutionRecipeV1,
    serializeAutomationRunExecutionRecipeV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    openAccountScopedBlobCiphertext,
    sealAccountScopedBlobCiphertext,
    sealAutomationOccurrenceTriggerEvidenceEnvelopeV1,
    sealAutomationRunTriggerEvidenceEnvelopeV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    stringifyPluginInstallationManifestCanonicalJsonV1,
    type AccountEncryptionCurrentnessResponse,
    type AutomationEventDeclarationReleaseV1,
    type AutomationSourceSelectorIdV1,
    type PluginJsonSchemaV2,
    type PluginJsonValueV2,
} from "@happier-dev/protocol";
import { AutomationV3RunListResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import {
    buildSep3415EventSourceInstanceIdV1,
    MCP_EVENTS_EXTENSION_ID,
    McpEventsListRequestSchema,
    McpEventsPollRequestSchema,
    type McpEventDefinitionV1,
} from "@happier-dev/protocol/mcp/protocol2026V1";
import { DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1 } from "@happier-dev/protocol/automations/automationTriggerDispositionV1";
import { WorkflowRunCancelResultV1Schema } from "@happier-dev/protocol/workflows/actionsV1";
import { createPluginEventAutomationSetupResultV1JsonSchema } from "@happier-dev/protocol/automations/event-setup-result";
import { deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { isAvailableE2eeAutomationAccountEncryptionV1, resolveValidatedAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { AutomationPluginEventOccurrenceEvidenceV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationObservationOnlyDefinitionV1Schema } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1 } from "@happier-dev/protocol/deployments/healthCheckV1";
import {
    HealthCheckSourceConfigV1ProtocolSchema,
    HealthCheckTransitionV1ProtocolSchema,
} from "@happier-dev/protocol/deployments/healthCheckSourceV1";
import { createHealthCheckSourceInstanceIdV1 } from "@happier-dev/protocol/deployments/healthCheckSubjectV1";
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1, DeploymentFailedEventV1Schema, DeploymentReceiptEventSourceConfigV1Schema } from "@happier-dev/protocol/deployments/deploymentReceiptEventsV1";
import type { AutomationSubjectV1, AutomationSubjectContextV1 } from "@happier-dev/protocol/automations/automationSubjectV1";

import { readGithubPullRequestChecks } from "../../../../../packages/plugins/scm-github/src/triage/checks";
import { githubChecksSourceInstanceId, projectGithubChecksEventObservation, projectGithubChecksSourceEvents } from "../../../../../packages/plugins/scm-github/src/observations/githubChecksSource";
import { GITHUB_AUTOMATION_EVENT_CATALOG, GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from "../../../../../packages/plugins/scm-github/src/githubAutomationEvents";
import { normalizeGithubWebhookDelivery } from "../../../../../packages/plugins/scm-github/src/observations/githubWebhookNormalization";
import { LINEAR_AUTOMATION_EVENT_CATALOG, LINEAR_AUTOMATION_EVENT_REF, normalizeLinearWebhookAutomationEvent } from "../../../../../packages/plugins/linear/src/automationEvents";
import { normalizeGithubRepositoryEventForAutomation } from "../../../../../packages/plugins/scm-github/src/observations/githubRepositoryEventNormalization";
import { buildTriageEntryRouteSegmentV1, TriageIssueTransitionV1Schema } from "@happier-dev/triage-protocol/v1";
import { POSTHOG_PLUGIN_ID, POSTHOG_SOURCE_CONTRIBUTION_ID } from "../../../../../packages/plugins/posthog/src/posthogContracts";
import { buildPosthogEntryLocator } from "../../../../../packages/plugins/posthog/src/source/identity";
import { POSTHOG_ENTRY_KIND } from "../../../../../packages/plugins/posthog/src/source/map/entrySnapshot";
import { normalizePosthogApiOrigin } from "../../../../../packages/plugins/posthog/src/connect/origin";
import { SENTRY_CONTRIBUTION_ID, SENTRY_ENTRY_KIND_ID, SENTRY_PLUGIN_ID } from "../../../../../packages/plugins/sentry/src/sentryContracts";

import { eventRouter } from "@/app/events/eventRouter";
import { readStoredPluginManifestV2 } from "@/app/plugins/availability/currentDeclaration";
import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { createReleaseLessDeclarationV1 } from "@/app/plugins/availability/currentDeclaration";
import { registerAutomationEventRoutes } from "@/app/api/routes/automations/registerAutomationEventRoutes";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { applyAccountEncryptionTransitionInTx } from "@/app/encryption/accountEncryptionTransition";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { validateCurrentPluginWebhookInvocationReferenceTxV1 } from "@/app/plugins/webhooks/claimStore";
import { retargetPluginWebhookEndpointV1 } from "@/app/plugins/webhooks/endpointStore";
import { setupSep3415WebhookSubscriptionV1 } from "@/app/plugins/webhooks/sep3415WebhookIngress";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { enrollE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } from "@/testkit/accountEncryption";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';

import {
    AutomationEventAdmissionError,
    admitAutomationEventV1 as admitAutomationEventV1Impl,
} from "./automationEventAdmissionService";
import { claimAutomationRun, toAutomationV3WorkerClaimResponse } from "./automationClaimService";
import { AUTOMATION_V3_CLAIM_EVENT_SUBJECT_HEADER, AutomationV3WorkerClaimResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { readAutomationEventStoredDefinitionsV1 } from "./automationEventStoredDefinitionService";
import { decodeAutomationRunCause } from "./automationRunCauseCodec";
import { createAutomation, getAutomation, setAutomationEnabled } from "./automationCrudService";
import { incrementAutomationEventCatalogRevisionsTx } from "./automationEnabledTransition";
import { loadAutomationEventStatusProjections } from "./automationEventStatusProjection";
import { AutomationEventSourceStatusReportError, reportAutomationEventSourceStatusV1 } from "./automationEventSourceStatusService";
import type { AutomationEventAdoptedDefinitionSetV1 } from "../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSet";
import { startAutomationRun } from "./automationRunService";
import { failAutomationRunWithoutContentInTx } from "./automationRunSucceeded";
import { appendAutomationTriggerDispositionsInTx, listAutomationTriggerDispositionsInSnapshot } from "./automationTriggerDispositionStore";

const ACCOUNT_ID = "account-automation-event-admission";
const MACHINE_ID = "machine-automation-event-admission";
const MACHINE_INSTALLATION_ID = "installation-automation-event-admission";
const MATERIALIZATION_ID = "materialization-automation-event-admission";
const SERVER_IDENTITY_ID = "srv_automationEventAdmissionCurrent1";
const PLUGIN_ID = "com.acme.github";
const PLUGIN_VERSION = "1.0.0";
const EVENT_LOCAL_ID = "repository-event";
const SETUP_ACTION_LOCAL_ID = "setup-repository-source";
const AUTOMATION_ID = "automation-event-admission";
const TRIGGER_ID = AutomationTriggerIdSchema.parse("automation-event-admission-trigger");
const SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse(
    "8123c1f4-5566-4f77-8a88-1234567890ab",
);
const SECOND_AUTOMATION_ID = "automation-event-admission-second";
const SECOND_TRIGGER_ID = AutomationTriggerIdSchema.parse("automation-event-admission-trigger-second");
const SECOND_SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse(
    "7123c1f4-5566-4f77-8a88-1234567890ab",
);
const DURABLE_PUSH_ENDPOINT_ID = "wh_ep_AAECAwQFBgcICQoLDA0ODw";
const GITHUB_AUTOMATION_SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse(
    "95e0d5ef-0d4f-40b5-b539-1b4a4e996313",
);
const GITHUB_IMMUTABLE_GENERATION_ID = "github-composed-admission-generation";
const GITHUB_OCCURRENCE_ID = "github-composed-admission-occurrence";
const GITHUB_SOURCE_CUSTODY = {
    kind: "managed" as const,
    immutableGenerationId: GITHUB_IMMUTABLE_GENERATION_ID,
    installSource: "archive" as const,
};
const GITHUB_SOURCE_INSTANCE_ID = "github:repository:77";

const EVENT_PAYLOAD_SCHEMA = {
    type: "object",
    properties: { action: { type: "string" } },
    required: ["action"],
    additionalProperties: false,
} satisfies PluginJsonSchemaV2;

const GITHUB_EVENT_PAYLOAD_SCHEMA = {
    type: "object",
    additionalProperties: true,
} satisfies PluginJsonSchemaV2;

const GITHUB_SOURCE_CONFIG_SCHEMA = {
    type: "object",
    additionalProperties: true,
} satisfies PluginJsonSchemaV2;

const caller = {
    pluginId: PLUGIN_ID,
    occurrenceId: "occurrence-automation-event-admission",
    machineId: MACHINE_ID,
    machineInstallationId: MACHINE_INSTALLATION_ID,
    materializationId: MATERIALIZATION_ID,
    sourceCustody: {
        kind: "managed",
        immutableGenerationId: "generation-automation-event-admission",
        installSource: "archive",
    },
} as const;

type DynamicRecord = Readonly<Record<string, unknown>>;
type GithubCheckpointRow = DynamicRecord;
type StoredGithubCheckpointRow = Readonly<{
    rowId: string;
    revision: number;
    value: GithubCheckpointRow;
}>;
type DynamicEventActionExecutor = (args: DynamicRecord) => Promise<unknown>;
type DynamicAdoptedDefinitionSet = DynamicRecord & Pick<AutomationEventAdoptedDefinitionSetV1, "invalidate" | "listPublicProjection"> & Readonly<{
    refresh(signal?: AbortSignal): Promise<unknown>;
    listPublicProjection(params: DynamicRecord): Promise<unknown>;
    prepareAdmission(params: DynamicRecord): Promise<AsyncIterable<unknown> | null>;
}>;
type DynamicGithubObserver = Readonly<{
    runCycle(context: unknown): Promise<void>;
    runSourceAttempt(input: unknown, context: unknown): Promise<unknown>;
}>;
type CurrentAutomationAdmissionSources = Readonly<{
    createEventActionExecutor(params: DynamicRecord): DynamicEventActionExecutor;
    createAdoptedDefinitionSet(params: DynamicRecord): DynamicAdoptedDefinitionSet;
    workflowSubjectIndexSupport: symbol;
    missedIssueEvidenceSupport: symbol | undefined;
    createGithubObserver(params: DynamicRecord): DynamicGithubObserver;
    createGithubCheckpointRowId(params: DynamicRecord): string;
    createGithubCheckpointRow(params: DynamicRecord): GithubCheckpointRow;
    checkpointFields: Readonly<{ id: string; payload: string }>;
    github: Readonly<{
        pluginId: string;
        connectedAccountId: string;
        eventId: string;
        backgroundServiceId: string;
        sourceAttemptActionId: string;
        sourceContractVersion: number;
    }>;
}>;

function isRecord(value: unknown): value is DynamicRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(record: DynamicRecord, key: string): string {
    const value = record[key];
    if (typeof value !== "string" || !value) throw new Error(`missing current-source export: ${key}`);
    return value;
}

function readRequiredPositiveInteger(record: DynamicRecord, key: string): number {
    const value = record[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
        throw new Error(`missing current-source export: ${key}`);
    }
    return value;
}

function readRequiredFunction<T>(record: DynamicRecord, key: string): T {
    const value = record[key];
    if (typeof value !== "function") throw new Error(`missing current-source export: ${key}`);
    // Dynamic current-source imports are a test boundary; validate each required export before narrowing it.
    return value as T;
}

async function loadCurrentAutomationAdmissionSources(): Promise<CurrentAutomationAdmissionSources> {
    const cliAutomationSourceRoot = "../../../../cli/src/plugins/runtime/automations/";
    const githubPluginSourceRoot = "../../../../../packages/plugins/scm-github/src/";
    const githubObservationSourceRoot = `${githubPluginSourceRoot}observations/`;
    const [
        executorModule,
        adoptedSetModule,
        adoptedSetCoreModule,
        observerModule,
        checkpointModule,
        contractsModule,
        eventsModule,
    ] = await Promise.all([
        import(/* @vite-ignore */ new URL(
            `${cliAutomationSourceRoot}automationEventActionExecutor.ts`,
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            `${cliAutomationSourceRoot}automationEventAdoptedDefinitionSetHost.ts`,
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            `${cliAutomationSourceRoot}automationEventAdoptedDefinitionSet.ts`,
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            `${githubObservationSourceRoot}githubAutomationEventObserver.ts`,
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            `${githubObservationSourceRoot}githubAutomationEventCheckpoint.ts`,
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            `${githubObservationSourceRoot}githubProviderContracts.ts`,
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            `${githubPluginSourceRoot}githubAutomationEvents.ts`,
            import.meta.url,
        ).href),
    ]);
    if (
        !isRecord(executorModule)
        || !isRecord(adoptedSetModule)
        || !isRecord(adoptedSetCoreModule)
        || typeof adoptedSetCoreModule.automationEventWorkflowSubjectIndexSupport !== "symbol"
        || !isRecord(observerModule)
        || !isRecord(checkpointModule)
        || !isRecord(contractsModule)
        || !isRecord(eventsModule)
        || !isRecord(checkpointModule.GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD)
        || !isRecord(eventsModule.GITHUB_AUTOMATION_EVENT_LOCAL_IDS)
    ) {
        throw new Error("current Automation Event sources are unavailable");
    }
    const checkpointFields = checkpointModule.GITHUB_AUTOMATION_EVENT_CHECKPOINT_FIELD;
    const eventLocalIds = eventsModule.GITHUB_AUTOMATION_EVENT_LOCAL_IDS;
    return {
        createEventActionExecutor: readRequiredFunction<
            CurrentAutomationAdmissionSources["createEventActionExecutor"]
        >(executorModule, "createAutomationEventActionExecutor"),
        createAdoptedDefinitionSet: readRequiredFunction<
            CurrentAutomationAdmissionSources["createAdoptedDefinitionSet"]
        >(adoptedSetModule, "createAutomationEventAdoptedDefinitionSetHostV1"),
        workflowSubjectIndexSupport: adoptedSetCoreModule.automationEventWorkflowSubjectIndexSupport,
        missedIssueEvidenceSupport: typeof adoptedSetCoreModule.automationEventMissedIssueEvidenceSupport === "symbol"
            ? adoptedSetCoreModule.automationEventMissedIssueEvidenceSupport : undefined,
        createGithubObserver: readRequiredFunction<
            CurrentAutomationAdmissionSources["createGithubObserver"]
        >(observerModule, "createGithubAutomationEventCheckpointedPullObserver"),
        createGithubCheckpointRowId: readRequiredFunction<
            CurrentAutomationAdmissionSources["createGithubCheckpointRowId"]
        >(checkpointModule, "createGithubAutomationEventCheckpointRowId"),
        createGithubCheckpointRow: readRequiredFunction<
            CurrentAutomationAdmissionSources["createGithubCheckpointRow"]
        >(checkpointModule, "createGithubAutomationEventCheckpointRowV1"),
        checkpointFields: {
            id: readRequiredString(checkpointFields, "id"),
            payload: readRequiredString(checkpointFields, "payload"),
        },
        github: {
            pluginId: readRequiredString(contractsModule, "GITHUB_PLUGIN_ID"),
            connectedAccountId: readRequiredString(contractsModule, "GITHUB_CONNECTED_ACCOUNT_ID"),
            eventId: readRequiredString(eventLocalIds, "push"),
            backgroundServiceId: readRequiredString(
                contractsModule,
                "GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID",
            ),
            sourceAttemptActionId: readRequiredString(
                contractsModule,
                "GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID",
            ),
            sourceContractVersion: readRequiredPositiveInteger(
                contractsModule,
                "GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION",
            ),
        },
    };
}

function createGithubCheckpointCollection(
    initialRows: readonly GithubCheckpointRow[],
    idField: string,
): Readonly<{
    collection: Readonly<{
        get(rowId: string): Promise<StoredGithubCheckpointRow | null>;
        query(request: Readonly<{ cursor?: string; limit?: number }>): Promise<Readonly<{
            rows: readonly StoredGithubCheckpointRow[];
            nextCursor?: string;
            changeCursor: number;
        }>>;
        put(
            value: GithubCheckpointRow,
            options: Readonly<{ expectedRevision: number | "absent" }>,
        ): Promise<StoredGithubCheckpointRow>;
        delete(
            rowId: string,
            options: Readonly<{ expectedRevision: number }>,
        ): Promise<Readonly<{ rowId: string; revision: number; deleted: true }>>;
    }>;
    read(rowId: string): StoredGithubCheckpointRow | null;
}> {
    const rows = new Map<string, StoredGithubCheckpointRow>();
    for (const value of initialRows) {
        const rowId = value[idField];
        if (typeof rowId !== "string") throw new Error("GitHub checkpoint fixture row has no id");
        rows.set(rowId, { rowId, revision: 1, value: structuredClone(value) });
    }

    const collection = {
        async get(rowId: string) {
            const row = rows.get(rowId);
            return row === undefined ? null : structuredClone(row);
        },
        async query(request: Readonly<{ cursor?: string; limit?: number }>) {
            const ordered = [...rows.values()].sort((left, right) => left.rowId.localeCompare(right.rowId));
            const available = request.cursor === undefined
                ? ordered
                : ordered.filter((row) => row.rowId > request.cursor!);
            const pageRows = available.slice(0, request.limit ?? 50);
            const lastRowId = pageRows.at(-1)?.rowId;
            return {
                rows: pageRows.map((row) => structuredClone(row)),
                ...(lastRowId !== undefined && available.length > pageRows.length
                    ? { nextCursor: lastRowId }
                    : {}),
                changeCursor: 0,
            };
        },
        async put(
            value: GithubCheckpointRow,
            options: Readonly<{ expectedRevision: number | "absent" }>,
        ) {
            const rowId = value[idField];
            if (typeof rowId !== "string") throw new Error("GitHub checkpoint fixture row has no id");
            const current = rows.get(rowId);
            const expectedMatches = options.expectedRevision === "absent"
                ? current === undefined
                : current?.revision === options.expectedRevision;
            if (!expectedMatches) throw new Error("github checkpoint CAS conflict");
            const row = {
                rowId,
                revision: (current?.revision ?? 0) + 1,
                value: structuredClone(value),
            } satisfies StoredGithubCheckpointRow;
            rows.set(rowId, row);
            return structuredClone(row);
        },
        async delete(rowId: string, options: Readonly<{ expectedRevision: number }>) {
            const current = rows.get(rowId);
            if (current === undefined || current.revision !== options.expectedRevision) {
                throw new Error("github checkpoint delete CAS conflict");
            }
            rows.delete(rowId);
            return { rowId, revision: current.revision + 1, deleted: true as const };
        },
    };

    return {
        collection,
        read(rowId) {
            const row = rows.get(rowId);
            return row === undefined ? null : structuredClone(row);
        },
    };
}

function createSignedPublisherHeader(params: Readonly<{
    body: unknown;
    keyPair: tweetnacl.SignKeyPair;
    path: string;
}>): string {
    const proof = {
        v: 1 as const,
        alg: "ml-dsa-65-machine-installation-v1" as const,
        machineId: MACHINE_ID,
        installationId: MACHINE_INSTALLATION_ID,
        issuedAt: Date.now(),
        nonce: randomUUID(),
        method: "POST" as const,
        path: params.path,
        bodySha256Base64Url: createHash("sha256")
            .update(stringifyPluginInstallationManifestCanonicalJsonV1(params.body))
            .digest("base64url"),
        signatureBase64Url: "",
    };
    const signature = signMachineInstallationMessage(
        createPluginInstallationManifestPublisherSigningInputV1({
            proof: {
                v: proof.v,
                alg: proof.alg,
                machineId: proof.machineId,
                installationId: proof.installationId,
                issuedAt: proof.issuedAt,
                nonce: proof.nonce,
                method: proof.method,
                path: proof.path,
                bodySha256Base64Url: proof.bodySha256Base64Url,
            },
        }),
        params.keyPair.secretKey,
    );
    return Buffer.from(JSON.stringify({
        proof: {
            ...proof,
            signatureBase64Url: Buffer.from(signature).toString("base64url"),
        },
    }), "utf8").toString("base64url");
}

function releaseFacts(params: Readonly<{
    eventRef?: Readonly<{ pluginId: string; localId: string }>;
    archiveDigestSha256?: string;
    healthObservation?: boolean;
    pluginSubject?: boolean;
    payloadSchema?: PluginJsonSchemaV2;
    sourceContractVersion?: number;
    supportedObservationTransports?: readonly ("checkpointedPull" | "durablePush")[];
    version?: string;
}> = {}) {
    const version = params.version ?? PLUGIN_VERSION;
    const sourceContractVersion = params.sourceContractVersion ?? 1;
    const supportedObservationTransports = params.supportedObservationTransports
        ?? ["checkpointedPull"];
    const supportsDurablePush = supportedObservationTransports.includes("durablePush");
    const eventRef = params.healthObservation
        ? HEALTH_CHECK_EVENT_REFS_V1.failed
        : (params.eventRef ?? { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID });
    const sourceConfigSchema = params.healthObservation
        ? HealthCheckSourceConfigV1ProtocolSchema.jsonSchema
        : { type: "object", additionalProperties: false } as const;
    return normalizePluginReleaseFactsV1({
        ref: { pluginId: eventRef.pluginId, version },
        archiveDigestSha256: params.archiveDigestSha256 ?? `sha256:${"a".repeat(64)}`,
        normalizedManifest: {
            schemaVersion: 2,
            id: eventRef.pluginId,
            version,
            displayName: "Automation Event admission fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: "./dist/index.js" },
            contributes: {
                ...(params.pluginSubject ? { subjectKinds: [{ id: "repository", label: "Repository",
                    identitySchema: { type: "string" as const }, listAction: "list-repositories" }] } : {}),
                actions: [{
                    id: SETUP_ACTION_LOCAL_ID,
                    title: "Set up repository source",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    inputSchema: sourceConfigSchema,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(
                        sourceContractVersion,
                        sourceConfigSchema,
                    ),
                }, ...(params.pluginSubject ? [{ id: "list-repositories", title: "List repositories",
                    scopes: ["global"], surfaces: ["plugin"], dangerLevel: "safe", readOnly: true,
                    execution: { target: "daemon" } }] : []), ...(supportsDurablePush ? [{
                    id: "receive-repository-events",
                    title: "Receive repository events",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                }] : [])],
                events: [{
                    id: eventRef.localId,
                    kind: "event",
                    title: "Repository event",
                    payloadSchema: params.payloadSchema ?? (params.healthObservation
                        ? HealthCheckTransitionV1ProtocolSchema.jsonSchema
                        : EVENT_PAYLOAD_SCHEMA),
                    automation: {
                        v: 1,
                        eligible: true,
                        ...(params.pluginSubject ? { subjects: [{ kind: "plugin", subjectKindId: "repository", identityField: "action" }] } : {}),
                        source: {
                            sourceContractVersion,
                            ...(params.healthObservation ? { observationOnly: { kind: "observationOnly" } } : {}),
                            supportedObservationTransports,
                            ...(supportsDurablePush ? {
                                webhookContributionRef: {
                                    pluginId: eventRef.pluginId,
                                    localId: "repository-events",
                                },
                            } : {}),
                            sourceConfigSchema,
                            setupActionRef: { pluginId: eventRef.pluginId, localId: SETUP_ACTION_LOCAL_ID },
                        },
                    },
                }],
                webhooks: supportsDurablePush ? [{
                    id: "repository-events",
                    title: "Repository events",
                    verifier: { kind: "github_hmac_sha256_v1", routing: "accountEndpoint" },
                    handlerAction: { localId: "receive-repository-events" },
                }] : [],
            },
        },
        collectionContracts: [],
        uiSlots: [],
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"d".repeat(64)}`,
            resources: [],
        },
    });
}

function githubReleaseFacts(params: Readonly<{
    eventId: string;
    pluginId: string;
    sourceContractVersion: number;
}>) {
    return normalizePluginReleaseFactsV1({
        ref: { pluginId: params.pluginId, version: PLUGIN_VERSION },
        archiveDigestSha256: `sha256:${"c".repeat(64)}`,
        normalizedManifest: {
            schemaVersion: 2,
            id: params.pluginId,
            version: PLUGIN_VERSION,
            displayName: "GitHub checkpointed-pull admission fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: "./dist/index.js" },
            contributes: {
                actions: [{
                    id: SETUP_ACTION_LOCAL_ID,
                    title: "Set up GitHub repository source",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    inputSchema: GITHUB_SOURCE_CONFIG_SCHEMA,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(
                        params.sourceContractVersion,
                        GITHUB_SOURCE_CONFIG_SCHEMA,
                    ),
                }],
                events: [{
                    id: params.eventId,
                    kind: "event",
                    title: "GitHub repository Event",
                    payloadSchema: GITHUB_EVENT_PAYLOAD_SCHEMA,
                    automation: {
                        v: 1,
                        eligible: true,
                        source: {
                            sourceContractVersion: params.sourceContractVersion,
                            supportedObservationTransports: ["checkpointedPull"],
                            sourceConfigSchema: GITHUB_SOURCE_CONFIG_SCHEMA,
                            setupActionRef: { pluginId: params.pluginId, localId: SETUP_ACTION_LOCAL_ID },
                        },
                    },
                }],
                webhooks: [],
            },
        },
        collectionContracts: [],
        uiSlots: [],
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"e".repeat(64)}`,
            resources: [],
        },
    });
}

function strictEventDefinitionRecipe(params: Readonly<{
    prompt: string;
    templateVersion?: number;
}>): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: params.templateVersion ?? 1,
        template: { t: "plain", v: { v: 1, prompt: params.prompt } },
        // A Definition carries no occurrence evidence. Admission freezes the
        // authoritative Event occurrence into the Run-owned recipe.
        triggerEvidence: null,
        target: eventAdmissionSpawnTarget(),
    });
    if (serialized.kind !== "available") {
        throw new Error("Event admission fixture must use a valid strict recipe");
    }
    return serialized.serialized;
}

function encryptedStrictEventDefinitionRecipe(params: Readonly<{
    snapshot: ReturnType<typeof createAccountScopedCryptoMaterialSnapshotV1>;
    prompt: string;
    templateVersion?: number;
    accountScopedWriteV2At?: number | null;
}>): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: params.templateVersion ?? 1,
        template: {
            t: "encrypted",
            c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: params.accountScopedWriteV2At ?? null }),
                kind: "automation_template_payload",
                material: params.snapshot.material,
                payload: { v: 1, prompt: params.prompt },
                randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 31),
            }),
        },
        triggerEvidence: null,
        target: eventAdmissionSpawnTarget(),
    });
    if (serialized.kind !== "available") {
        throw new Error("Encrypted Event admission fixture must use a valid strict recipe");
    }
    return serialized.serialized;
}

function eventAdmissionSpawnTarget() {
    return {
        kind: "newSession" as const,
        spawn: {
            executionTarget: { serverId: "server-event-admission", machineId: MACHINE_ID },
            directory: { kind: "path" as const, path: "/tmp/event-admission" },
            agentTarget: {
                kind: "agent" as const,
                identity: { pluginId: "happier.agent.codex", localId: "codex" },
            },
        },
    };
}

const EVENT_ADMISSION_SOURCE_INSTANCE_ID = "repository-happier-example";
const CAPACITY_SEED_PROMPT = "frozen capacity seed";

function capacityPluginEventOccurrenceEvidence(params: Readonly<{
    occurrenceId: string;
    sourceSelectorId?: AutomationSourceSelectorIdV1;
}>) {
    return buildAutomationPluginEventOccurrenceEvidenceV1({
        eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
        sourceSelectorId: params.sourceSelectorId ?? SOURCE_SELECTOR_ID,
        occurrenceId: params.occurrenceId,
        occurredAt: 1_723_247_200_000,
        payload: { action: "opened" },
    });
}

/** Freezes the current strict definition recipe into a truthful queued Run input. */
function frozenPluginEventRunExecutionInput(params: Readonly<{
    evidence: ReturnType<typeof capacityPluginEventOccurrenceEvidence>;
    prompt?: string;
}>): string {
    const frozen = freezeAutomationRunPluginEventExecutionRecipeV1({
        definitionRecipe: strictEventDefinitionRecipe({
            prompt: params.prompt ?? CAPACITY_SEED_PROMPT,
        }),
        templateVersion: 1,
        triggerEvidence: {
            t: "plain" as const,
            v: {
                ...params.evidence,
                sourceInstanceId: EVENT_ADMISSION_SOURCE_INSTANCE_ID,
                sourceContractVersion: 1,
                observationReceivedAt: 1_723_247_201_000,
                filter: { version: null, result: "matched" as const },
            },
        },
        assignmentMachineIds: [],
    });
    if (frozen.kind !== "available") {
        throw new Error("capacity seed must freeze a valid strict recipe");
    }
    return frozen.serialized;
}

/** One truthful claimable/capacity pluginEvent Run row that satisfies the physical CHECK arms. */
function pluginEventCapacityRunSeed(params: Readonly<{
    id: string;
    automationId: string;
    triggerId: string;
    sourceSelectorId: AutomationSourceSelectorIdV1;
    occurrenceId: string;
    scheduledAt: Date;
    dueAt: Date;
    prompt?: string;
}>) {
    const evidence = capacityPluginEventOccurrenceEvidence({
        occurrenceId: params.occurrenceId,
        sourceSelectorId: params.sourceSelectorId,
    });
    return {
        id: params.id,
        automationId: params.automationId,
        accountId: ACCOUNT_ID, linkedAccountId: ACCOUNT_ID,
        state: "queued" as const,
        triggerId: params.triggerId,
        causeKind: "trigger" as const,
        causeTriggerKind: "pluginEvent" as const,
        causeTriggerRevision: 1,
        causeEventPluginId: PLUGIN_ID,
        causeEventLocalId: EVENT_LOCAL_ID,
        causeOccurredAt: new Date(evidence.occurredAt),
        occurrenceKey: deriveAutomationOccurrenceKeyV1({
            triggerId: AutomationTriggerIdSchema.parse(params.triggerId),
            evidence,
        }),
        causeSourceSelectorId: params.sourceSelectorId,
        triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: evidence }),
        executionInputEnvelope: frozenPluginEventRunExecutionInput({
            evidence,
            prompt: params.prompt,
        }),
        scheduledAt: params.scheduledAt,
        dueAt: params.dueAt,
    };
}

function frozenConversationRunExecutionInput(params: Readonly<{
    evidence: Readonly<{
        v: 1;
        kind: "conversation";
        bindingId: string;
        occurrenceId: string;
        occurredAt: number;
        caller: Readonly<{ pluginId: string; contributionLocalId: string; machineId: string }>;
        input: PluginJsonValueV2;
        replyContextIdentity: string;
    }>;
    prompt?: string;
}>): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: "plain", v: { v: 1, prompt: params.prompt ?? CAPACITY_SEED_PROMPT } },
        triggerEvidence: {
            t: "plain" as const,
            v: { ...params.evidence, observationReceivedAt: params.evidence.occurredAt },
        },
        target: eventAdmissionSpawnTarget(),
        assignmentMachineIds: [],
    });
    if (serialized.kind !== "available") {
        throw new Error("conversation capacity seed must freeze a valid strict recipe");
    }
    return serialized.serialized;
}

function frozenE2eeRunExecutionInput(params: Readonly<{
    definitionRecipe: string;
    triggerEvidenceEnvelope: unknown;
}>): string {
    const frozen = freezeAutomationRunPluginEventExecutionRecipeV1({
        definitionRecipe: params.definitionRecipe,
        templateVersion: 1,
        triggerEvidence: params.triggerEvidenceEnvelope,
        assignmentMachineIds: [],
    });
    if (frozen.kind !== "available") {
        throw new Error("E2EE rejoin seed must freeze a valid strict recipe");
    }
    return frozen.serialized;
}

function triggerDefinitionEnvelope(params: Readonly<{
    eventRef?: Readonly<{ pluginId: string; localId: string }>;
    automationId?: string;
    triggerId?: string;
    triggerRevision?: number;
    filter?: PluginJsonValueV2;
    maximumObservationAgeMs?: number | null;
    sourceSelectorId?: AutomationSourceSelectorIdV1;
    sourceInstanceId?: string;
    sourceConfig?: PluginJsonValueV2;
    webhookRoutingSourceInstanceId?: string;
    subject?: AutomationSubjectV1;
}> = {}): string {
    return JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: "plain",
        binding: {
            v: 1,
            automationId: params.automationId ?? AUTOMATION_ID,
            triggerId: AutomationTriggerIdSchema.parse(params.triggerId ?? TRIGGER_ID),
            triggerRevision: params.triggerRevision ?? 1,
            triggerKind: "pluginEvent",
            eventRef: params.eventRef ?? { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
            sourceSelectorId: params.sourceSelectorId ?? SOURCE_SELECTOR_ID,
        },
        definition: {
            v: 1,
            ...(params.subject === undefined ? {} : { subject: params.subject }),
            sourceInstanceId: params.sourceInstanceId ?? "repository-happier-example",
            ...(params.webhookRoutingSourceInstanceId === undefined
                ? {}
                : { webhookRoutingSourceInstanceId: params.webhookRoutingSourceInstanceId }),
            sourceConfig: params.sourceConfig ?? {},
            displayLabel: "Repository happier/example",
            filter: params.filter ?? null,
            maximumObservationAgeMs: params.maximumObservationAgeMs ?? null,
        },
    }));
}

function githubTriggerDefinitionEnvelope(
    github: CurrentAutomationAdmissionSources["github"],
    params: Readonly<{
        automationId?: string;
        triggerId?: string;
        triggerRevision?: number;
        sourceSelectorId?: AutomationSourceSelectorIdV1;
    }> = {},
): string {
    return JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: "plain",
        binding: {
            v: 1,
            automationId: params.automationId ?? AUTOMATION_ID,
            triggerId: AutomationTriggerIdSchema.parse(params.triggerId ?? TRIGGER_ID),
            triggerRevision: params.triggerRevision ?? 1,
            triggerKind: "pluginEvent",
            eventRef: {
                pluginId: github.pluginId,
                localId: github.eventId,
            },
            sourceSelectorId: params.sourceSelectorId ?? GITHUB_AUTOMATION_SOURCE_SELECTOR_ID,
        },
        definition: {
            v: 1,
            sourceInstanceId: GITHUB_SOURCE_INSTANCE_ID,
            sourceConfig: {
                v: 1,
                credentialRef: {
                    service: { pluginId: github.pluginId, localId: github.connectedAccountId },
                    accountId: "github-composed-admission-account",
                },
                repository: {
                    v: 1,
                    repositoryId: "77",
                    owner: "acme",
                    name: "widgets",
                    nameWithOwner: "acme/widgets",
                },
            },
            displayLabel: "GitHub acme/widgets",
            filter: null,
            maximumObservationAgeMs: null,
        },
    }));
}

function input(params: Readonly<{
    occurrenceId?: string;
    occurredAt?: number;
    triggerRevision?: number;
    payload?: PluginJsonValueV2;
}> = {}) {
    return {
        eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
        occurrenceId: params.occurrenceId ?? "delivery-1",
        occurredAt: params.occurredAt ?? 1_723_247_200_000,
        observationReceivedAt: 1_723_247_201_000,
        payload: params.payload ?? { action: "opened" },
        definitions: [{
            automationId: AUTOMATION_ID,
            triggerId: TRIGGER_ID,
            triggerRevision: params.triggerRevision ?? 1,
            sourceSelectorId: SOURCE_SELECTOR_ID,
        }],
    };
}

const SENTRY_TEST_SOURCE_INSTANCE_ID = "00000000-0000-4000-8000-000000000042";
const SENTRY_TEST_EVENT_REF = { pluginId: SENTRY_PLUGIN_ID, localId: "issue-transition" };

function sentryIssueTransition(entryId: string, phase: "open" | "updated" | "resolved" = "open") {
    return TriageIssueTransitionV1Schema.parse({
        phase,
        sourceInstanceId: SENTRY_TEST_SOURCE_INSTANCE_ID,
        issueFingerprint: `fingerprint-${entryId}`,
        issueRef: buildTriageEntryRouteSegmentV1({
            source: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONTRIBUTION_ID },
            kindId: SENTRY_ENTRY_KIND_ID,
            collisionScope: "https://sentry.io\u001facme",
            entryId,
        }),
        providerUpdatedAt: 123,
        evidence: { v: 1, items: [{ source: { kind: "alert", label: "Sentry" },
            author: { kind: "unknown" }, text: "Checkout timeout" }] },
    });
}

async function plainHostEvidence() {
    const account = await db.account.findUniqueOrThrow({
        where: { id: ACCOUNT_ID },
        select: { seq: true },
    });
    return {
        v: 1,
        t: "plain" as const,
        accountCurrentness: {
            mode: "plain" as const,
            version: account.seq,
            contentKeyFingerprint: null,
        },
    };
}

async function admitAutomationEventV1Raw(params: Readonly<{
    accountId: string;
    caller: Parameters<typeof admitAutomationEventV1Impl>[0]["caller"] & Readonly<{ occurrenceId: string }>;
    input: unknown;
    hostEvidence?: unknown;
    io?: Parameters<typeof admitAutomationEventV1Impl>[0]['io'];
}>) {
    const hostEvidence = AutomationEventAdmitHostEvidenceV1Schema.parse(
        params.hostEvidence ?? await plainHostEvidence(),
    );
    const response = await admitAutomationEventV1Impl({
        accountId: params.accountId,
        caller: params.caller,
        ...(params.io ? { io: params.io } : {}),
        request: hostEvidence.t === "encrypted"
            ? {
                v: 1,
                caller: {
                    pluginId: params.caller.pluginId,
                    occurrenceId: params.caller.occurrenceId,
                    sourceCustody: params.caller.sourceCustody,
                    materialization: {
                        pluginId: params.caller.pluginId,
                        machineId: params.caller.machineId,
                        materializationId: params.caller.materializationId,
                    },
                },
                hostEvidence,
            }
            : {
                v: 1,
                caller: {
                    pluginId: params.caller.pluginId,
                    occurrenceId: params.caller.occurrenceId,
                    sourceCustody: params.caller.sourceCustody,
                    materialization: {
                        pluginId: params.caller.pluginId,
                        machineId: params.caller.machineId,
                        materializationId: params.caller.materializationId,
                    },
                },
                input: params.input,
                hostEvidence,
            },
    });
    return response;
}

async function admitAutomationEventV1(params: Parameters<typeof admitAutomationEventV1Raw>[0]) {
    const response = await admitAutomationEventV1Raw(params);
    return { results: response.results };
}

async function configureE2eeAccount(recoverySecret?: Uint8Array) {
    const signing = recoverySecret ? tweetnacl.sign.keyPair.fromSeed(recoverySecret) : tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();

    await db.account.update({
        where: { id: ACCOUNT_ID },
        data: {
            encryptionMode: "e2ee",
            publicKey: encodeHex(signing.publicKey),
            contentPublicKey: new Uint8Array(content.publicKey),
            contentPublicKeySig: new Uint8Array(
                signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey,
                    contentPublicKey: content.publicKey,
                }),
            ),
        },
    });
    const enrollment = recoverySecret ? await enrollE2eeFixtureAccount(ACCOUNT_ID, recoverySecret) : undefined;
    const account = await db.account.findUniqueOrThrow({
        where: { id: ACCOUNT_ID },
        select: { seq: true, accountScopedWriteV2At: true },
    });
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: "e2ee",
        material: { type: "dataKey", machineKey: content.secretKey,
            ...(recoverySecret ? { contentRoot: deriveAccountContentRootV2(recoverySecret) } : {}) },
        dataKeyPublicKey: content.publicKey,
    });
    return {
        snapshot,
        enrollment,
        accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null,
        accountCurrentness: {
            mode: "e2ee" as const,
            version: account.seq,
            contentKeyFingerprint:
                convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    snapshot.contentPublicKeyFingerprint,
                ),
        },
    };
}

function encryptedHostEvidence(params: Readonly<{
    adoptedRevision?: string;
    sourceInstanceId?: string;
    eventDeclarationRelease?: AutomationEventDeclarationReleaseV1;
    event: unknown;
    snapshot: ReturnType<typeof createAccountScopedCryptoMaterialSnapshotV1>;
    accountCurrentness: Readonly<{
        mode: "e2ee";
        version: number;
        contentKeyFingerprint: string;
    }>;
}>) {
    const event = AutomationEventAdmitInputV1Schema.parse(params.event);
    const hostEvidence = {
        v: 1,
        t: "encrypted" as const,
        accountCurrentness: params.accountCurrentness,
        adoptedRevision: params.adoptedRevision ?? "0",
        eventRef: event.eventRef,
        eventDeclarationRelease: params.eventDeclarationRelease ?? {
            release: { pluginId: event.eventRef.pluginId, version: PLUGIN_VERSION },
            archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        },
        definitions: event.definitions.map((definition) => {
            const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
                eventRef: event.eventRef,
                sourceSelectorId: definition.sourceSelectorId,
                occurrenceId: event.occurrenceId,
                occurredAt: event.occurredAt,
                payload: event.payload,
            });
            const base = {
                automationId: definition.automationId,
                triggerId: definition.triggerId,
                triggerRevision: definition.triggerRevision,
                sourceSelectorId: definition.sourceSelectorId,
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull" as const,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: definition.triggerId,
                    evidence,
                }),
                occurredAt: event.occurredAt,
                triggerEvidenceEnvelope: sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: params.snapshot.material,
                    evidence,
                    randomBytes: (length) => Uint8Array.from(
                        { length },
                        (_, index) => index + 1,
                    ),
                }),
                occurrenceEvidenceEqualityTag:
                    deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
                        material: params.snapshot.material,
                        accountId: ACCOUNT_ID,
                        automationId: definition.automationId,
                        triggerId: definition.triggerId,
                        evidence,
                    }),
            };
            const triggerEvidence = sealAutomationRunTriggerEvidenceEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: params.snapshot.material,
                evidence: {
                    ...evidence,
                    sourceInstanceId: params.sourceInstanceId ?? "repository-happier-example",
                    sourceContractVersion: 1,
                    observationReceivedAt: event.observationReceivedAt,
                    filter: { version: null, result: "matched" as const },
                },
                randomBytes: (length) => Uint8Array.from(
                    { length },
                    (_, index) => index + 17,
                ),
            });
            return {
                ...base,
                triggerEvidenceEnvelope: triggerEvidence,
                outcome: { kind: "matched" as const },
            };
        }),
    };
    return AutomationEventAdmitEncryptedHostEvidenceV1Schema.parse(hostEvidence);
}

describe("Automation Event admission", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automation-event-admission-",
            initAuth: false,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
        });
    }, 120_000);

    afterAll(async () => await harness?.close());

    afterEach(async () => {
        vi.restoreAllMocks();
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.deploymentEnvironment.deleteMany(),
            () => db.projectSource.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.managedMachinePreset.deleteMany(),
            () => db.machinePoolMember.deleteMany(),
            () => db.machinePool.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.session.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seed(params: Readonly<{
        eventRef?: Readonly<{ pluginId: string; localId: string }>;
        filter?: PluginJsonValueV2;
        healthObservation?: boolean;
        pluginSubject?: boolean;
        payloadSchema?: PluginJsonSchemaV2;
        maximumObservationAgeMs?: number | null;
        sourceInstanceId?: string;
        sourceConfig?: PluginJsonValueV2;
        subject?: AutomationSubjectV1;
        sourceContractVersion?: number;
        supportedObservationTransports?: readonly ("checkpointedPull" | "durablePush")[];
    }> = {}): Promise<void> {
        const release = releaseFacts({
            healthObservation: params.healthObservation,
            eventRef: params.eventRef,
            pluginSubject: params.pluginSubject,
            payloadSchema: params.payloadSchema,
            sourceContractVersion: params.sourceContractVersion,
            supportedObservationTransports: params.supportedObservationTransports,
        });
        const eventRef = params.healthObservation
            ? HEALTH_CHECK_EVENT_REFS_V1.failed
            : (params.eventRef ?? { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID });
        await db.account.create({
            data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
        });
        await db.automationEventCatalogState.create({
            data: { accountId: ACCOUNT_ID, eventSourceDefinitionsRevision: 0n },
        });
        await db.machine.create({
            data: {
                id: MACHINE_ID,
                accountId: ACCOUNT_ID,
                metadata: "{}",
                installationId: MACHINE_INSTALLATION_ID,
                pluginMaterializationRevision: 1n,
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: eventRef.pluginId,
                desiredVersion: PLUGIN_VERSION,
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: eventRef.pluginId,
                version: PLUGIN_VERSION,
                archiveDigestSha256: release.archiveDigestSha256,
                normalizedManifest: release.normalizedManifest,
                collectionContracts: [],
                uiSlots: [],
                packageAssetArchive: release.packageAssetArchive,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: MATERIALIZATION_ID,
                pluginId: eventRef.pluginId,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: release.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-10T00:00:00.000Z"),
            },
        });
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Handle repository events",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: strictEventDefinitionRecipe({ prompt: "frozen v1" }),
                templateVersion: 1,
                triggers: {
                    create: {
                        id: TRIGGER_ID,
                        kind: "pluginEvent",
                        enabled: true,
                        revision: 1,
                        eventPluginId: eventRef.pluginId,
                        eventLocalId: eventRef.localId,
                        sourceSelectorId: SOURCE_SELECTOR_ID,
                        sourceContractVersion: params.sourceContractVersion ?? 1,
                        observationTransport: "checkpointedPull",
                        watcherMachineId: MACHINE_ID,
                        watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
                        watcherPluginId: eventRef.pluginId,
                        watcherMaterializationId: MATERIALIZATION_ID,
                        definitionEnvelope: triggerDefinitionEnvelope(params),
                    },
                },
            },
        });
        // Assignment-liveness: an enabled Automation must keep one enabled
        // execution assignment or canonical admission refuses every occurrence.
        await db.automationAssignment.create({
            data: { automationId: AUTOMATION_ID, machineId: MACHINE_ID, enabled: true },
        });
    }

    async function seedGithubCheckpointedPull(params: Readonly<{
        github: CurrentAutomationAdmissionSources["github"];
        keyPair: tweetnacl.SignKeyPair;
    }>): Promise<void> {
        await seed();
        const release = githubReleaseFacts({
            pluginId: params.github.pluginId,
            eventId: params.github.eventId,
            sourceContractVersion: params.github.sourceContractVersion,
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: params.github.pluginId,
                desiredVersion: PLUGIN_VERSION,
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: params.github.pluginId,
                version: PLUGIN_VERSION,
                archiveDigestSha256: release.archiveDigestSha256,
                normalizedManifest: release.normalizedManifest,
                collectionContracts: [],
                uiSlots: [],
                packageAssetArchive: release.packageAssetArchive,
            },
        });
        await db.machine.update({
            where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { installationMlDsa65PublicKey: new Uint8Array(params.keyPair.publicKey) },
        });
        await db.pluginMachineMaterialization.update({
            where: {
                machineId_materializationId: {
                    machineId: MACHINE_ID,
                    materializationId: MATERIALIZATION_ID,
                },
            },
            data: {
                pluginId: params.github.pluginId,
                version: PLUGIN_VERSION,
                archiveDigestSha256: release.archiveDigestSha256,
            },
        });
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                name: "Handle GitHub repository Events",
            },
        });
        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                eventPluginId: params.github.pluginId,
                eventLocalId: params.github.eventId,
                sourceSelectorId: GITHUB_AUTOMATION_SOURCE_SELECTOR_ID,
                sourceContractVersion: params.github.sourceContractVersion,
                watcherPluginId: params.github.pluginId,
                definitionEnvelope: githubTriggerDefinitionEnvelope(params.github),
            },
        });
    }

    async function seedGithubBoundedAdmissionDefinitions(params: Readonly<{
        github: CurrentAutomationAdmissionSources["github"];
        keyPair: tweetnacl.SignKeyPair;
    }>): Promise<ReadonlyArray<Readonly<{
        automationId: string;
        triggerId: string;
        triggerRevision: number;
        sourceSelectorId: AutomationSourceSelectorIdV1;
    }>>> {
        await seedGithubCheckpointedPull(params);
        for (let index = 1; index < 31; index += 1) {
            const automationId = `${AUTOMATION_ID}-bounded-${String(index).padStart(2, "0")}`;
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(
                `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            );
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: ACCOUNT_ID,
                    name: `Handle GitHub repository Event ${index}`,
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: strictEventDefinitionRecipe({ prompt: `bounded ${index}` }),
                    templateVersion: 1,
                    triggers: { create: {
                        id: `${automationId}-trigger`,
                        kind: "pluginEvent",
                        enabled: true,
                        revision: 1,
                        eventPluginId: params.github.pluginId,
                        eventLocalId: params.github.eventId,
                        sourceSelectorId,
                        sourceContractVersion: params.github.sourceContractVersion,
                        observationTransport: "checkpointedPull",
                        watcherMachineId: MACHINE_ID,
                        watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
                        watcherPluginId: params.github.pluginId,
                        watcherMaterializationId: MATERIALIZATION_ID,
                        definitionEnvelope: githubTriggerDefinitionEnvelope(params.github, {
                            automationId,
                            triggerId: `${automationId}-trigger`,
                            sourceSelectorId,
                        }),
                    } },
                },
            });
            await db.automationAssignment.create({
                data: { automationId, machineId: MACHINE_ID, enabled: true },
            });
        }
        const triggers = await db.automationTrigger.findMany({
            where: {
                automation: { accountId: ACCOUNT_ID },
                eventPluginId: params.github.pluginId,
                eventLocalId: params.github.eventId,
            },
            select: {
                id: true,
                automationId: true,
                revision: true,
                sourceSelectorId: true,
            },
            orderBy: { id: "asc" },
        });
        return triggers.map((trigger) => {
            if (trigger.sourceSelectorId === null) {
                throw new Error("bounded Event admission fixture lost its source selector");
            }
            return {
                automationId: trigger.automationId,
                triggerId: trigger.id,
                triggerRevision: trigger.revision,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(
                    trigger.sourceSelectorId,
                ),
            };
        });
    }

    async function executeGithubBoundedAdmission(params: Readonly<{
        sources: CurrentAutomationAdmissionSources;
        keyPair: tweetnacl.SignKeyPair;
        definitions: ReadonlyArray<Readonly<{
            automationId: string;
            triggerId: string;
            triggerRevision: number;
            sourceSelectorId: AutomationSourceSelectorIdV1;
        }>>;
        beforeFirstAdmit?: () => Promise<void>;
    }>) {
        const { github } = params.sources;
        const githubMaterialization = {
            pluginId: github.pluginId,
            machineId: MACHINE_ID,
            materializationId: MATERIALIZATION_ID,
        } as const;
        const githubActionCaller = {
            kind: "plugin" as const,
            pluginId: github.pluginId,
            contributionLocalId: github.backgroundServiceId,
            occurrenceId: GITHUB_OCCURRENCE_ID,
            sourceCustody: GITHUB_SOURCE_CUSTODY,
            materialization: githubMaterialization,
        };
        const credentials = {
            token: "bounded-automation-event-token",
            encryption: { type: "legacy" as const, secret: new Uint8Array(32).fill(8) },
        };
        const revalidateCallerMaterialization = async (candidate: Readonly<{
            pluginId: string;
            machineId: string;
            materializationId: string;
        }>) => (
            candidate.pluginId === githubMaterialization.pluginId
            && candidate.machineId === githubMaterialization.machineId
            && candidate.materializationId === githubMaterialization.materializationId
        );
        const readAccountCurrentness = async (): Promise<AccountEncryptionCurrentnessResponse> => {
            const account = await db.account.findUniqueOrThrow({
                where: { id: ACCOUNT_ID },
                select: { seq: true, updatedAt: true },
            });
            return {
                mode: "plain",
                version: Number(account.seq),
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
                updatedAt: account.updatedAt.getTime(),
                recipientEnvelopeReadiness: { status: "available" },
            };
        };
        const app = createAuthenticatedTestApp();
        registerAutomationEventRoutes(app as never);
        await app.ready();
        try {
            const injectSigned = async (path: string, body: unknown) => await app.inject({
                method: "POST",
                url: path,
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": ACCOUNT_ID,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                        body,
                        keyPair: params.keyPair,
                        path,
                    }),
                },
                payload: JSON.stringify(body),
            });
            const adoptedSet = params.sources.createAdoptedDefinitionSet({
                credentials,
                caller: githubMaterialization,
                occurrenceId: GITHUB_OCCURRENCE_ID,
                sourceCustody: GITHUB_SOURCE_CUSTODY,
                transport: { kind: "checkpointedPull" },
                occurrenceSignal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async (request: DynamicRecord) => {
                    if (
                        !isRecord(request.caller)
                        || typeof request.caller.occurrenceId !== "string"
                        || !isRecord(request.caller.sourceCustody)
                        || !isRecord(request.caller.materialization)
                        || !isRecord(request.input)
                    ) {
                        throw new Error("stored Event definition request is incompatible");
                    }
                    const body = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
                        v: 1,
                        caller: {
                            pluginId: request.caller.pluginId,
                            occurrenceId: request.caller.occurrenceId,
                            sourceCustody: request.caller.sourceCustody,
                            materialization: request.caller.materialization,
                        },
                        input: request.input,
                    });
                    const response = await injectSigned(
                        AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
                        body,
                    );
                    if (response.statusCode !== 200) {
                        throw new Error(`stored Event definition route failed: ${response.statusCode}`);
                    }
                    return response.json();
                },
                resolveAccountEncryptionCurrentness: readAccountCurrentness,
                resolveAccountEncryptionMaterial: async () => null,
            });
            await expect(adoptedSet.refresh()).resolves.toEqual({ kind: "adopted", revision: "0" });

            const witnessVersions: number[] = [];
            const continuations: unknown[] = [];
            let admitRouteCalls = 0;
            let beforeFirstAdmitPending = true;
            const transport = {
                async execute(actionId: unknown, request: unknown): Promise<unknown> {
                    if (actionId !== "automation.event.admit") {
                        throw new Error(`unexpected bounded Event transport action: ${String(actionId)}`);
                    }
                    const body = AutomationEventActionHttpRequestSchemasV1[actionId].parse(request);
                    if (!("input" in body)) {
                        throw new Error("bounded GitHub fixture expected a plain admission request");
                    }
                    witnessVersions.push(body.hostEvidence.accountCurrentness.version);
                    if (beforeFirstAdmitPending) {
                        beforeFirstAdmitPending = false;
                        await params.beforeFirstAdmit?.();
                    }
                    const response = await injectSigned(AutomationEventActionHttpPathsV1[actionId], body);
                    if (response.statusCode !== 200) {
                        throw new Error(`Automation Event route failed: ${response.statusCode}`);
                    }
                    admitRouteCalls += 1;
                    const result = AutomationEventAdmitHttpResultV1Schema.parse(response.json());
                    continuations.push(result.continuation);
                    return result;
                },
            };
            const executor = params.sources.createEventActionExecutor({
                credentials,
                transport,
                revalidateCallerMaterialization,
                revalidateCallerOccurrence: async () => true,
                resolveAccountId: async () => ACCOUNT_ID,
                resolveAdoptedDefinitionSet: (
                    candidate: DynamicRecord,
                    occurrenceId: string,
                    transportKind: DynamicRecord,
                ) => (
                    transportKind.kind === "checkpointedPull"
                    && occurrenceId === GITHUB_OCCURRENCE_ID
                    && candidate.pluginId === githubMaterialization.pluginId
                    && candidate.machineId === githubMaterialization.machineId
                    && candidate.materializationId === githubMaterialization.materializationId
                        ? adoptedSet
                        : null
                ),
            });
            const result = AutomationEventAdmitResultV1Schema.parse(await executor({
                actionId: "automation.event.admit",
                input: {
                    eventRef: { pluginId: github.pluginId, localId: github.eventId },
                    occurrenceId: "github:repository:77:event:bounded",
                    occurredAt: 1_723_247_200_000,
                    observationReceivedAt: 1_723_247_201_000,
                    payload: { action: "opened" },
                    definitions: params.definitions,
                },
                caller: githubActionCaller,
            }));
            return { admitRouteCalls, continuations, result, witnessVersions };
        } finally {
            await app.close();
        }
    }

    async function seedCurrentDurablePushDelivery(pluginId = PLUGIN_ID, sourceInstanceId = "repository-happier-example") {
        const now = new Date();
        await db.machine.update({
            where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: {
                operationProtocolCapabilities: {
                    pluginWebhookClaim: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        const route = await db.pluginWebhookRoute.create({
            data: {
                id: "route-automation-event-admission",
                opaqueRouteId: "opaque-automation-event-admission",
                verifierKind: "github_hmac_sha256_v1",
                routingKind: "accountEndpoint",
            },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: DURABLE_PUSH_ENDPOINT_ID,
                accountId: ACCOUNT_ID,
                pluginId,
                webhookContributionId: "repository-events",
                handlerActionId: "receive-repository-events",
                sourceInstanceId,
                ensureIdempotencyKey: "automation-event-admission-endpoint-key",
                ensureRequestFingerprint: "a".repeat(64),
                setupKind: "accountEndpointV1",
                routeId: route.id,
                routingKind: "accountEndpoint",
                targetMachineId: MACHINE_ID,
                targetMachineInstallationId: MACHINE_INSTALLATION_ID,
                targetMaterializationId: MATERIALIZATION_ID,
                targetPluginVersion: PLUGIN_VERSION,
            },
        });
        await db.pluginWebhookRoute.update({
            where: { id: route.id },
            data: { accountEndpointId: endpoint.id },
        });
        const leaseId = "wh_lease_AAECAwQFBgcICQoLDA0ODw";
        await db.pluginWebhookDelivery.create({
            data: {
                id: "delivery-automation-event-admission",
                endpointId: endpoint.id,
                accountId: ACCOUNT_ID,
                routeId: route.id,
                deliveryIdentityDigest: "b".repeat(64),
                verifierKind: "github_hmac_sha256_v1",
                targetMachineId: MACHINE_ID,
                targetMachineInstallationId: MACHINE_INSTALLATION_ID,
                targetMaterializationId: MATERIALIZATION_ID,
                targetPluginId: pluginId,
                targetPluginVersion: PLUGIN_VERSION,
                endpointRevision: endpoint.revision,
                endpointWebhookContributionId: "repository-events",
                endpointHandlerActionId: "receive-repository-events",
                endpointSourceInstanceId: sourceInstanceId,
                payloadKind: "plain",
                payload: { t: "plain", v: {} },
                payloadBytes: 2n,
                wireVersion: 1,
                payloadVersion: 1,
                state: "claimed",
                nextAttemptAt: now,
                leaseId,
                claimedByMachineId: MACHINE_ID,
                claimedByMachineInstallationId: MACHINE_INSTALLATION_ID,
                firstClaimAt: now,
                executionStartedAt: now,
                leaseExpiresAt: new Date(now.getTime() + 120_000),
                revision: 1,
                metadataDeleteAt: new Date(now.getTime() + 24 * 60 * 60 * 1_000),
                receivedAt: now,
            },
        });
        return {
            v: 1,
            deliveryId: "delivery-automation-event-admission",
            endpoint: {
                webhookEndpointId: endpoint.id,
                revision: endpoint.revision,
                webhookContribution: { pluginId, localId: "repository-events" },
                handlerActionLocalId: "receive-repository-events",
                sourceInstanceId,
            },
            target: {
                materialization: {
                    machineId: MACHINE_ID,
                    materializationId: MATERIALIZATION_ID,
                    pluginId,
                },
                machineInstallationId: MACHINE_INSTALLATION_ID,
            },
            lease: { leaseId, revision: 1 },
        } as const;
    }

    it.each([
        { label: 'any visible source', subject: undefined, machineId: 'other-machine', serverId: SERVER_IDENTITY_ID, matched: true },
        { label: 'matching source Machine', subject: { kind: 'machine', serverId: SERVER_IDENTITY_ID, machineId: 'source-machine' },
            machineId: 'source-machine', serverId: SERVER_IDENTITY_ID, matched: true },
        { label: 'another source Machine', subject: { kind: 'machine', serverId: SERVER_IDENTITY_ID, machineId: 'source-machine' },
            machineId: 'other-machine', serverId: SERVER_IDENTITY_ID, matched: false },
        { label: 'same local identity on another Home', subject: { kind: 'machine', serverId: SERVER_IDENTITY_ID, machineId: 'source-machine' },
            machineId: 'source-machine', serverId: 'another-home', matched: false },
    ] satisfies ReadonlyArray<Readonly<{ label: string; subject: AutomationSubjectV1 | undefined;
        machineId: string; serverId: string; matched: boolean }>>)('admits Event subjects using $label', async testCase => {
        await seed();
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            definitionEnvelope: triggerDefinitionEnvelope({ subject: testCase.subject }),
        } });
        const subjectContexts: AutomationSubjectContextV1[] = [{ role: 'context', subject: {
            kind: 'machine', serverId: testCase.serverId, machineId: testCase.machineId,
        } }];
        const result = await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller,
            input: { ...input(), subjectContexts }, hostEvidence: await plainHostEvidence() });
        expect(result.results).toMatchObject([testCase.matched ? { kind: 'admitted' } : { kind: 'skipped', reason: 'filtered' }]);
        expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(testCase.matched ? 1 : 0);
        if (testCase.matched) {
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: AUTOMATION_ID },
                select: { executionInputEnvelope: true } });
            const frozen = parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
            if (frozen.kind !== 'available') throw new Error('Expected the admitted Run recipe');
            expect(frozen.recipe.triggerEvidence)
                .toMatchObject({ t: 'plain', v: { subjectContexts } });
        }
    });

    it("derives declared plugin Event subjects from payload rather than caller contexts", async () => {
        await seed({ pluginSubject: true });
        const selectedSubject = { kind: "plugin" as const, serverId: SERVER_IDENTITY_ID,
            pluginId: PLUGIN_ID, subjectKindId: "repository", identity: "opened" };
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            definitionEnvelope: triggerDefinitionEnvelope({ subject: selectedSubject }),
        } });
        const spoofed = { ...input(), payload: { action: "closed" },
            subjectContexts: [{ role: "operand" as const, subject: selectedSubject }] };
        const admitSpoofed = async () => admitAutomationEventV1({ accountId: ACCOUNT_ID, caller,
            input: spoofed, hostEvidence: await plainHostEvidence() });
        await expect(admitSpoofed()).resolves.toMatchObject({ results: [{ kind: "skipped", reason: "filtered" }] });
        await expect(admitSpoofed()).resolves.toMatchObject({ results: [{ kind: "observed", checkpointSafe: true }] });
        expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(0);
        await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
            .resolves.toEqual([expect.objectContaining({ disposition: "no_matching_event" })]);

        const admitted = await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller,
            input: { ...input({ occurrenceId: "opened-event" }), subjectContexts: [{ role: "operand", subject: {
                ...selectedSubject, identity: "closed",
            } }] }, hostEvidence: await plainHostEvidence() });
        expect(admitted.results).toMatchObject([{ kind: "admitted" }]);
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: AUTOMATION_ID },
            select: { executionInputEnvelope: true } });
        const frozen = parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
        if (frozen.kind !== "available") throw new Error("Expected the admitted Run recipe");
        expect(frozen.recipe.triggerEvidence).toMatchObject({ t: "plain", v: {
            subjectContexts: [{ role: "operand", subject: selectedSubject }],
        } });
    });

    it.each(["checkpointedPull", "durablePush"] as const)("admits %s Event delivery to a contributed Action with frozen payload", async transport => {
        await seed({ supportedObservationTransports: [transport] });
        const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
            v: 1, templateVersion: 1, triggerEvidence: null,
            target: { kind: "contributedAction", action: { pluginId: PLUGIN_ID, localId: "refresh" } },
            template: { t: "plain", v: { v: 1, prompt: "", actionInput: { kind: "eventPayload" } } },
        });
        if (recipe.kind !== "available") throw new Error("Invalid Action fixture");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            targetType: null, templateCiphertext: recipe.serialized,
            managedTargetIndexed: true,
        } });
        const webhookInvocationReference = transport === "durablePush" ? await seedCurrentDurablePushDelivery() : undefined;
        if (webhookInvocationReference) await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            observationTransport: "durablePush", webhookEndpointId: DURABLE_PUSH_ENDPOINT_ID,
            observationStartsAt: new Date(1_723_247_200_000),
            watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
            definitionEnvelope: triggerDefinitionEnvelope({ sourceInstanceId: "repository-private-source",
                webhookRoutingSourceInstanceId: "repository-happier-example" }),
        } });
        const request = { accountId: ACCOUNT_ID, caller, input: input(),
            hostEvidence: { ...await plainHostEvidence(), ...(webhookInvocationReference ? { webhookInvocationReference } : {}) } };
        const admitted = await admitAutomationEventV1(request);
        expect(admitted.results).toEqual([expect.objectContaining({ kind: "admitted" })]);
        await expect(admitAutomationEventV1(request)).resolves.toMatchObject({ results: [{ kind: "rejoined" }] });
        const claimed = await claimAutomationRun({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
            leaseDurationMs: 30_000, scope: "execution" });
        expect(claimed.run?.recipeKind).toBe("action-v1");
        if (!claimed.run) throw new Error("Action was not claimed");
        const frozen = parseAutomationRunExecutionRecipeV1(claimed.run.executionInputEnvelope);
        if (frozen.kind !== "available") throw new Error("Action was not frozen");
        expect(materializeAutomationRunExecutionRecipeV1({ recipe: frozen.recipe, cause: decodeAutomationRunCause(claimed.run),
            accountCurrentness: claimed.accountCurrentness, runId: claimed.run.id })).toEqual({
            kind: "available", target: { kind: "contributedAction",
                action: { pluginId: PLUGIN_ID, localId: "refresh" }, input: { action: "opened" } },
        });
    });

    it("rejoins committed durable-push evidence before mutable target checks while rejecting net-new retargeted work", async () => {
        await seed({ supportedObservationTransports: ["durablePush"] });
        const webhookInvocationReference = await seedCurrentDurablePushDelivery();
        await expect(inTx(async (tx) => await validateCurrentPluginWebhookInvocationReferenceTxV1({
            tx,
            accountId: ACCOUNT_ID,
            reference: webhookInvocationReference,
            serverIdentityId: SERVER_IDENTITY_ID,
        }))).resolves.toMatchObject({ kind: "ready" });
        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                observationTransport: "durablePush",
                webhookEndpointId: DURABLE_PUSH_ENDPOINT_ID,
                observationStartsAt: new Date(1_723_247_200_000),
                watcherMachineId: null,
                watcherMachineInstallationId: null,
                watcherPluginId: null,
                watcherMaterializationId: null,
                definitionEnvelope: triggerDefinitionEnvelope({
                    sourceInstanceId: "repository-private-source",
                    webhookRoutingSourceInstanceId: "repository-happier-example",
                }),
            },
        });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        })).resolves.toEqual({
            results: [{ kind: "blocked", reason: "temporarilyUnavailable", checkpointSafe: false }],
        });
        await expect(db.automationRun.count()).resolves.toBe(0);

        const admitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
            hostEvidence: {
                ...await plainHostEvidence(),
                webhookInvocationReference,
            },
        });
        expect(admitted.results).toEqual([
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        const runId = (admitted.results[0] as { runId: string }).runId;

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
            hostEvidence: {
                ...await plainHostEvidence(),
                webhookInvocationReference,
            },
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId, checkpointSafe: true }],
        });

        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                definitionEnvelope: triggerDefinitionEnvelope({
                    sourceInstanceId: "repository-other-source",
                    webhookRoutingSourceInstanceId: "routing-other-source",
                }),
            },
        });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
            hostEvidence: {
                ...await plainHostEvidence(),
                webhookInvocationReference,
            },
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId, checkpointSafe: true }],
        });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ occurrenceId: "retargeted-definition-net-new" }),
            hostEvidence: {
                ...await plainHostEvidence(),
                webhookInvocationReference,
            },
        })).resolves.toEqual({
            results: [{ kind: "refreshDefinition", reason: "observationTargetChanged", checkpointSafe: false }],
        });
        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                definitionEnvelope: triggerDefinitionEnvelope({
                    sourceInstanceId: "repository-private-source",
                    webhookRoutingSourceInstanceId: "repository-happier-example",
                }),
            },
        });

        const nextCaller = {
            pluginId: PLUGIN_ID,
            machineId: "machine-automation-event-admission-retargeted",
            machineInstallationId: "installation-automation-event-admission-retargeted",
            materializationId: "materialization-automation-event-admission-retargeted",
        } as const;
        const durableRelease = releaseFacts({ supportedObservationTransports: ["durablePush"] });
        await db.machine.create({
            data: {
                id: nextCaller.machineId,
                accountId: ACCOUNT_ID,
                metadata: "{}",
                installationId: nextCaller.machineInstallationId,
                pluginMaterializationRevision: 1n,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: nextCaller.machineId,
                materializationId: nextCaller.materializationId,
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: durableRelease.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-10T00:00:00.000Z"),
            },
        });
        await expect(retargetPluginWebhookEndpointV1({
            accountId: ACCOUNT_ID,
            webhookEndpointId: DURABLE_PUSH_ENDPOINT_ID,
            expectedRevision: 1,
            idempotencyKey: "retarget-automation-event-admission-0001",
            target: {
                materialization: {
                    machineId: nextCaller.machineId,
                    materializationId: nextCaller.materializationId,
                    pluginId: nextCaller.pluginId,
                },
                machineInstallationId: nextCaller.machineInstallationId,
                pluginVersion: PLUGIN_VERSION,
            },
        })).resolves.toMatchObject({ kind: "retargeted" });
        await expect(db.pluginWebhookDelivery.findUniqueOrThrow({
            where: { id: webhookInvocationReference.deliveryId },
            select: {
                endpointRevision: true,
                targetMachineId: true,
                targetMachineInstallationId: true,
                targetMaterializationId: true,
            },
        })).resolves.toEqual({
            endpointRevision: 1,
            targetMachineId: caller.machineId,
            targetMachineInstallationId: caller.machineInstallationId,
            targetMaterializationId: caller.materializationId,
        });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
            hostEvidence: {
                ...await plainHostEvidence(),
                webhookInvocationReference,
            },
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId, checkpointSafe: true }],
        });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ occurrenceId: "retargeted-endpoint-net-new" }),
            hostEvidence: {
                ...await plainHostEvidence(),
                webhookInvocationReference,
            },
        })).resolves.toEqual({
            results: [{ kind: "refreshDefinition", reason: "observationTargetChanged", checkpointSafe: false }],
        });
        await expect(db.automationRun.count()).resolves.toBe(1);
    });

    it("skips a durable-push delivery received at the observation boundary before creating a Run", async () => {
        await seed({ supportedObservationTransports: ["durablePush"] });
        const webhookInvocationReference = await seedCurrentDurablePushDelivery();
        const boundary = 1_723_247_201_000;
        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                observationTransport: "durablePush",
                webhookEndpointId: DURABLE_PUSH_ENDPOINT_ID,
                observationStartsAt: new Date(boundary),
                watcherMachineId: null,
                watcherMachineInstallationId: null,
                watcherPluginId: null,
                watcherMaterializationId: null,
                definitionEnvelope: triggerDefinitionEnvelope({
                    sourceInstanceId: "repository-private-source",
                    webhookRoutingSourceInstanceId: "repository-happier-example",
                }),
            },
        });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
            hostEvidence: {
                ...await plainHostEvidence(),
                webhookInvocationReference,
            },
        })).resolves.toEqual({
            results: [{ kind: "skipped", reason: "beforeObservationStart", checkpointSafe: true }],
        });
        await expect(db.automationRun.count()).resolves.toBe(0);
    });

    it.each([false, true])("keeps a missed webhook event settled on redelivery (previously at capacity: %s)", async (atCapacity) => {
        await seed({ supportedObservationTransports: ["durablePush"] });
        const webhookInvocationReference = await seedCurrentDurablePushDelivery();
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            observationTransport: "durablePush", webhookEndpointId: DURABLE_PUSH_ENDPOINT_ID,
            observationStartsAt: new Date(1_723_247_200_000),
            watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
            definitionEnvelope: triggerDefinitionEnvelope({ sourceInstanceId: "repository-private-source",
                webhookRoutingSourceInstanceId: "repository-happier-example" }),
        } });
        const deliver = async (occurrenceId: string) => (await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller,
            input: input({ occurrenceId }), hostEvidence: { ...await plainHostEvidence(), webhookInvocationReference } })).results;
        if (atCapacity) {
            const savedPlansConfig = process.env.HAPPIER_PLANS__CONFIG;
            process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
            try {
                for (const occurrenceId of ["earlier-1", "earlier-2", "earlier-3"]) {
                    await expect(deliver(occurrenceId)).resolves.toEqual([expect.objectContaining({ kind: "admitted" })]);
                }
                await expect(deliver("missed")).resolves.toEqual([{ kind: "blocked", reason: "capacity", checkpointSafe: false }]);
            } finally {
                if (savedPlansConfig === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
                else process.env.HAPPIER_PLANS__CONFIG = savedPlansConfig;
            }
        }
        await db.automationAssignment.updateMany({ where: { automationId: AUTOMATION_ID }, data: { enabled: false } });
        await expect(deliver("missed")).resolves.toEqual([{ kind: "blocked", reason: "noEnabledAssignment", checkpointSafe: false }]);

        await db.automationAssignment.updateMany({ where: { automationId: AUTOMATION_ID }, data: { enabled: true } });
        await expect(deliver("missed")).resolves.toEqual([{ kind: "skipped", reason: "occurrenceRejected", checkpointSafe: true }]);
        await expect(db.automationRun.count()).resolves.toBe(atCapacity ? 3 : 0);
        const history = await listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID });
        expect(history.filter(entry => entry.disposition === "source_unavailable").map(entry => entry.reasonCode).sort())
            .toEqual(atCapacity ? ["concurrentRunLimitReached", "noEnabledAssignment"] : ["noEnabledAssignment"]);
        await expect(deliver("next")).resolves.toEqual([expect.objectContaining({ kind: "admitted" })]);
    });

    it("freezes the recipe and assignments at admission while later edits affect only new occurrences", async () => {
        await seed();

        const admitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        });
        expect(admitted.results).toEqual([
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        const runId = (admitted.results[0] as { runId: string }).runId;

        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                templateVersion: 2,
                templateCiphertext: strictEventDefinitionRecipe({
                    prompt: "new mutable definition",
                    templateVersion: 2,
                }),
            },
        });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId, checkpointSafe: true }],
        });

        const editedAdmission = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ occurrenceId: "delivery-after-recipe-edit" }),
        });
        expect(editedAdmission.results).toEqual([
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        const editedRunId = (editedAdmission.results[0] as { runId: string }).runId;

        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                revision: 2,
                definitionEnvelope: triggerDefinitionEnvelope({ triggerRevision: 2 }),
            },
        });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ triggerRevision: 2 }),
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId, checkpointSafe: true }],
        });

        const runs = await db.automationRun.findMany({
            where: { accountId: ACCOUNT_ID },
            select: {
                id: true,
                triggerId: true,
                causeKind: true,
                causeTriggerKind: true,
                causeTriggerRevision: true,
                causeEventPluginId: true,
                causeEventLocalId: true,
                causeOccurredAt: true,
                occurrenceKey: true,
                executionInputEnvelope: true,
                triggerEvidenceEnvelope: true,
            },
        });
        const occurrenceEvidence = {
            v: 1,
            kind: "pluginEvent" as const,
            eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
            sourceSelectorId: SOURCE_SELECTOR_ID,
            occurrenceId: "delivery-1",
            occurredAt: 1_723_247_200_000,
            payload: { action: "opened" },
        };
        const frozenTriggerEvidence = {
            ...occurrenceEvidence,
            sourceInstanceId: "repository-happier-example",
            sourceContractVersion: 1,
            observationReceivedAt: 1_723_247_201_000,
            filter: { version: null, result: "matched" as const },
        };
        const expectedRecipe = serializeAutomationRunExecutionRecipeV1({
            v: 1,
            templateVersion: 1,
            template: { t: "plain", v: { v: 1, prompt: "frozen v1" } },
            triggerEvidence: { t: "plain", v: frozenTriggerEvidence },
            target: eventAdmissionSpawnTarget(),
            assignmentMachineIds: [MACHINE_ID],
        });
        expect(expectedRecipe.kind).toBe("available");
        if (expectedRecipe.kind !== "available") return;

        const editedOccurrenceEvidence = {
            ...occurrenceEvidence,
            occurrenceId: "delivery-after-recipe-edit",
        };
        const editedFrozenTriggerEvidence = {
            ...editedOccurrenceEvidence,
            sourceInstanceId: "repository-happier-example",
            sourceContractVersion: 1,
            observationReceivedAt: 1_723_247_201_000,
            filter: { version: null, result: "matched" as const },
        };
        const editedRecipe = serializeAutomationRunExecutionRecipeV1({
            v: 1,
            templateVersion: 2,
            template: { t: "plain", v: { v: 1, prompt: "new mutable definition" } },
            triggerEvidence: { t: "plain", v: editedFrozenTriggerEvidence },
            target: eventAdmissionSpawnTarget(),
            assignmentMachineIds: [MACHINE_ID],
        });
        if (editedRecipe.kind !== "available") {
            throw new Error("edited Event recipe fixture must be valid");
        }

        expect(runs).toHaveLength(2);
        expect(runs).toEqual(expect.arrayContaining([{
            id: runId,
            triggerId: TRIGGER_ID,
            causeKind: "trigger",
            causeTriggerKind: "pluginEvent",
            causeTriggerRevision: 1,
            causeEventPluginId: PLUGIN_ID,
            causeEventLocalId: EVENT_LOCAL_ID,
            causeOccurredAt: new Date(1_723_247_200_000),
            occurrenceKey: expect.any(String),
            executionInputEnvelope: expectedRecipe.serialized,
            triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: occurrenceEvidence }),
        }, {
            id: editedRunId,
            triggerId: TRIGGER_ID,
            causeKind: "trigger",
            causeTriggerKind: "pluginEvent",
            causeTriggerRevision: 1,
            causeEventPluginId: PLUGIN_ID,
            causeEventLocalId: EVENT_LOCAL_ID,
            causeOccurredAt: new Date(1_723_247_200_000),
            occurrenceKey: expect.any(String),
            executionInputEnvelope: editedRecipe.serialized,
            triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: editedOccurrenceEvidence }),
        }]));
        expect(await db.session.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
        expect(await db.automationRunEvent.count()).toBe(0);
    });

    it("keeps a corrupted zero-assignment Event occurrence retryable with its exact reason", async () => {
        await seed();
        await db.automationAssignment.deleteMany({ where: { automationId: AUTOMATION_ID } });

        const publish = () => admitAutomationEventV1({
            accountId: ACCOUNT_ID, caller, input: input({ occurrenceId: "zero-assignment-retryable" }),
        });
        for (let attempt = 0; attempt < 3; attempt += 1) {
            await expect(publish()).resolves.toEqual({
                results: [{ kind: "blocked", reason: "noEnabledAssignment", checkpointSafe: false }],
            });
        }
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(0);
        await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
            .resolves.toEqual([expect.objectContaining({ disposition: "source_unavailable", reasonCode: "noEnabledAssignment" })]);
        await db.automationAssignment.create({ data: { automationId: AUTOMATION_ID, machineId: MACHINE_ID, enabled: true } });
        await expect(publish()).resolves.toEqual({
            results: [{ kind: "admitted", runId: expect.any(String), checkpointSafe: true }],
        });
    });

    it("settles a paused Bot Event as bot_paused and admits only fresh input after resume", async () => {
        await seed();
        const source = await db.session.create({
            data: { accountId: ACCOUNT_ID, tag: randomUUID(), encryptionMode: "plain", metadata: "{}",
                botPausedAt: BigInt(input().occurredAt - 1) },
        });
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: source.id } });
        const event = input({ occurrenceId: "paused-bot-event" });
        const publish = async (request: typeof event) => AutomationEventAdmitResultV1Schema.parse(
            await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: request }),
        );
        const first = await publish(event);
        const skipped = await db.automationRun.findFirstOrThrow({
            where: { automationId: AUTOMATION_ID },
            select: { id: true, state: true, errorCode: true, finishedAt: true },
        });
        expect(skipped).toMatchObject({ state: "skipped", errorCode: "bot_paused", finishedAt: expect.any(Date) });
        await expect(db.automationRunEvent.findMany({
            where: { runId: skipped.id },
            select: { type: true, payload: true },
        })).resolves.toEqual([{ type: "run_skipped", payload: { errorCode: "bot_paused" } }]);

        await db.session.update({ where: { id: source.id }, data: { botPausedAt: null } });
        const repeated = await publish(event);
        const result = { kind: "skipped", reason: "bot_paused", checkpointSafe: true, runId: skipped.id };
        expect(first.results).toEqual([result]);
        expect(repeated.results).toEqual([{ ...result, rejoined: true }]);
        const { projectPluginEventAdmissionSourceStatusV1 } = await import("../../../../../packages/plugin-sdk/src/eventAutomation");
        const project = (admission: typeof first) => projectPluginEventAdmissionSourceStatusV1({
            definition: { ...event.definitions[0]!, eventRef: event.eventRef, sourceInstanceId: "source:repository", sourceContractVersion: 1, sourceConfig: {},
                filter: null, maximumObservationAgeMs: null, observationTransport: { kind: "socket", watcherMaterializationRef: {
                    machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: PLUGIN_ID,
                } } },
            result: admission.results[0]!, observationReceivedAt: event.observationReceivedAt, observedDelta: 1,
        });
        expect(project(first)).toMatchObject({ observedDelta: 1, skippedDelta: 1 });
        expect(project(repeated)).toMatchObject({ observedDelta: 0, skippedDelta: 0 });
        await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
            .resolves.toEqual([expect.objectContaining({ runId: skipped.id, reasonCode: "bot_paused" })]);
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(1);
        await expect(publish(input({ occurrenceId: "fresh-bot-event" }))).resolves.toEqual({
            results: [{ kind: "admitted", runId: expect.any(String), checkpointSafe: true }],
        });
    });

    it.each(["stop", "exit", "revoke", "sealed", "two watchers"] as const)(
        "keeps a borrowed Service database finding in the starter's saved Workflow and closes reporting on %s",
        async (end) => {
            const admission = await import("./automationEventAdmissionService");
            const database = await import("@happier-dev/database-protocol");
            const { automationSubjectKeyV1, projectAutomationDatabaseFindingSubjectV1 } = await import("@happier-dev/protocol/automations/automationSubjectV1");
            const member = {
                kind: "worktree",
                accountId: ACCOUNT_ID, installationId: "borrowed-installation", projectKey: "project",
                workspace: { serverId: SERVER_IDENTITY_ID, machineId: "borrowed-machine", rootPath: "/checkout", workspaceId: "checkout" },
                source: { kind: "service", serviceId: "app", variable: "DATABASE_URL" },
            } as const;
            const subject = projectAutomationDatabaseFindingSubjectV1(SERVER_IDENTITY_ID, member);
            const sourceScope = { serverId: SERVER_IDENTITY_ID, machineId: "borrowed-machine" };
            const eventRef = database.DATABASE_FINDING_EVENT_REF;
            const sourceConfig = { v: 1, subject, sourceScope } as const;
            const sourceInstanceId = await import("@happier-dev/plugin-sdk/protocol").then(protocol =>
                protocol.computeCanonicalDomainSeparatedDigest("happier.database.finding-source.v1", [
                    automationSubjectKeyV1(subject), protocol.createCanonicalJsonSigningInput(sourceScope),
                ]));
            await seed({
                eventRef, sourceInstanceId, sourceConfig, sourceContractVersion: database.DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
                payloadSchema: { type: "object", additionalProperties: true },
                subject, filter: { v: 1, all: [{ op: "eq", field: "/observation/kind", value: "suspected_n_plus_one" }] },
            });
            if (end === "two watchers") {
                const watcherId = "second-guest-watcher";
                const installationId = "second-guest-watcher-installation";
                await db.machine.create({ data: {
                    id: watcherId, accountId: ACCOUNT_ID, metadata: "{}", installationId, pluginMaterializationRevision: 1n,
                } });
                const firstMaterialization = await db.pluginMachineMaterialization.findUniqueOrThrow({
                    where: { machineId_materializationId: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID } },
                    select: { archiveDigestSha256: true, observedAt: true },
                });
                await db.pluginMachineMaterialization.create({ data: {
                    ...firstMaterialization, accountId: ACCOUNT_ID, serverIdentityId: SERVER_IDENTITY_ID, machineId: watcherId,
                    materializationId: MATERIALIZATION_ID, pluginId: eventRef.pluginId, version: PLUGIN_VERSION,
                    sourceClass: "registryPackage", portableRelease: true, uiArtifacts: [], enabled: true, trustState: "trusted",
                } });
                await db.automationTrigger.create({ data: {
                    id: SECOND_TRIGGER_ID, automationId: AUTOMATION_ID, kind: "pluginEvent", enabled: true, revision: 1,
                    eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
                    sourceContractVersion: database.DATABASE_FINDING_SOURCE_CONTRACT_VERSION, observationTransport: "checkpointedPull",
                    watcherMachineId: watcherId, watcherMachineInstallationId: installationId,
                    watcherPluginId: eventRef.pluginId, watcherMaterializationId: MATERIALIZATION_ID,
                    definitionEnvelope: triggerDefinitionEnvelope({ eventRef, triggerId: SECOND_TRIGGER_ID,
                        sourceSelectorId: SECOND_SOURCE_SELECTOR_ID, sourceInstanceId, sourceConfig, subject,
                        filter: { v: 1, all: [{ op: "eq", field: "/observation/kind", value: "suspected_n_plus_one" }] } }),
                } });
            }
            for (const id of ["borrowed-machine-owner", "other-account"]) {
                await db.account.create({ data: { id, encryptionMode: "plain" } });
                const automationId = id + "-workflow";
                const triggerId = id + "-trigger";
                await db.automation.create({ data: {
                    id: automationId, accountId: id, name: "Same database", enabled: true,
                    targetType: "new_session", templateVersion: 1, templateCiphertext: strictEventDefinitionRecipe({ prompt: "decoy" }),
                    triggers: { create: {
                        id: triggerId, kind: "pluginEvent", enabled: true, revision: 1, eventPluginId: eventRef.pluginId,
                        eventLocalId: eventRef.localId, sourceSelectorId: SOURCE_SELECTOR_ID,
                        sourceContractVersion: database.DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
                        observationTransport: "checkpointedPull", definitionEnvelope: triggerDefinitionEnvelope({
                            automationId, triggerId, eventRef, sourceInstanceId, sourceConfig, subject,
                        }),
                    } },
                } });
            }
            const machine = await db.machine.create({ data: { id: sourceScope.machineId, accountId: "borrowed-machine-owner",
                installationId: "borrowed-installation", metadata: "{}" } });
            const grant = await db.machineGrant.create({ data: { machineId: machine.id, accountId: ACCOUNT_ID,
                principalKind: "account", accessLevel: "view", createdByAccountId: machine.accountId } });
            const observedAt = Date.now();
            const finding = (evidenceIdentity: string, kind: "suspected_n_plus_one" | "duplicate_work" = "suspected_n_plus_one") =>
                database.CapturedDatabaseFindingV1Schema.parse({
                    subject, observationReceivedAt: observedAt, observedDelta: 1,
                    observation: { v: 1, sourceRef: database.CAPTURED_DATABASE_FINDING_EVENT_REF_V1,
                        sourceScope, evidenceIdentity, kind, observedWindow: { fromMs: observedAt, toMs: observedAt },
                        coverage: { status: "complete" }, summary: { records: 3 } },
                });
            if (end === "sealed") {
                await db.account.update({ where: { id: ACCOUNT_ID }, data: { accountScopedWriteV2At: new Date(1) } });
                const { e2ee } = await configureE2eeEventAutomation({
                    eventRef, sourceInstanceId, recoverySecret: new Uint8Array(32).fill(13),
                });
                expect(e2ee.accountScopedWriteV2At).toBe(1);
            }
            const service = new AbortController();
            const connection = new AbortController();
            // The already authenticated Start and installation connection are the trust boundary for this owner.
            expect(admission).toHaveProperty("createServiceDatabaseFindingAdmission");
            if (!("createServiceDatabaseFindingAdmission" in admission)
                || typeof admission.createServiceDatabaseFindingAdmission !== "function") return;
            const report = admission.createServiceDatabaseFindingAdmission({
                accountId: ACCOUNT_ID, machineId: machine.id,
                member, serviceSignal: service.signal, connectionSignal: connection.signal,
            });
            if (end === "sealed") {
                expect(admission).toHaveProperty("createServiceDatabaseFindingAdmission");
                const candidate = (triggerId: string, triggerRevision: number) => ({
                    v: 1 as const, triggerKind: "pluginEvent" as const, automationId: AUTOMATION_ID,
                    triggerId: AutomationTriggerIdSchema.parse(triggerId), triggerRevision, sourceSelectorId: SOURCE_SELECTOR_ID, eventRef,
                });
                const observation = finding("sealed").observation;
                const findingId = database.databaseFindingEventOccurrenceId(observation);
                // Admission routes opaque evidence. The runner test exercises a real recipient envelope.
                const box = "recipient-ciphertext";
                const send = async (binding: ReturnType<typeof candidate>, id = findingId) =>
                    await report({
                        kind: "sealed", findingId: id, occurredAt: observation.observedWindow.toMs,
                        triggers: [{ binding, box }],
                    });
                await send(candidate("other-account-trigger", 1));
                await expect(db.automationRun.count()).resolves.toBe(0);
                await send(candidate(TRIGGER_ID, 1));
                await send(candidate(TRIGGER_ID, 1));
                await expect(db.automationRun.findMany({ select: { accountId: true, triggerId: true } }))
                    .resolves.toEqual([{ accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }]);
                await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: { revision: 2 } });
                await send(candidate(TRIGGER_ID, 1), "different-finding");
                await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
                    .resolves.toContainEqual(expect.objectContaining({ reasonCode: "database_finding_trigger_changed" }));
                await expect(db.automationRun.count()).resolves.toBe(1);
                return;
            }
            await report(finding("filtered", "duplicate_work"));
            await expect(db.automationRun.count()).resolves.toBe(0);
            await report(finding("first"));
            if (end === "two watchers") {
                await report(finding("first"));
                await expect(db.automationRun.findMany({ orderBy: { triggerId: "asc" },
                    select: { accountId: true, automationId: true, triggerId: true } })).resolves.toEqual([
                    { accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID },
                    { accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, triggerId: SECOND_TRIGGER_ID },
                ]);
                return;
            }
            await expect(db.automationRun.findMany({ select: { accountId: true, automationId: true, triggerId: true } }))
                .resolves.toEqual([{ accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID }]);
            if (end === "revoke") await db.machineGrant.delete({ where: { id: grant.id } });
            if (end === "stop") service.abort();
            if (end === "exit") connection.abort();
            await expect(report(finding("later"))).resolves.toEqual({ kind: "closed" });
            await expect(db.automationRun.count()).resolves.toBe(1);
        },
    );

    it("refuses an unadopted definition at the signed plain Event route without publishing a Run", async () => {
        await seed();
        const keyPair = installationKeyPairFixture();
        await db.machine.update({ where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        const path = AutomationEventActionHttpPathsV1["automation.event.admit"];
        const event = input({ occurrenceId: "unadopted-plain-definition" });
        const body = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse({
            v: 1,
            caller: {
                pluginId: caller.pluginId, occurrenceId: caller.occurrenceId, sourceCustody: caller.sourceCustody,
                materialization: { pluginId: caller.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID },
            },
            input: {
                ...event,
                definitions: [{ automationId: SECOND_AUTOMATION_ID, triggerId: SECOND_TRIGGER_ID,
                    triggerRevision: 1, sourceSelectorId: SECOND_SOURCE_SELECTOR_ID }],
            },
            hostEvidence: await plainHostEvidence(),
        });
        const app = createAuthenticatedTestApp();
        registerAutomationEventRoutes(app as never);
        try {
            const response = await app.inject({
                method: "POST", url: path, payload: body,
                headers: { "x-test-user-id": ACCOUNT_ID,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({ body, keyPair, path }) },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(AutomationEventAdmitHttpResultV1Schema.parse(response.json()).results).toEqual([
                { kind: "skipped", reason: "definitionRetired", checkpointSafe: true },
            ]);
            expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("rejoins committed plain evidence before current definition retirement while rejecting net-new work", async () => {
        await seed();
        const originalInput = input({ occurrenceId: "plain-rejoin-before-retirement" });

        const admitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
        });
        expect(admitted.results).toEqual([
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        const runId = (admitted.results[0] as { runId: string }).runId;

        await setAutomationEnabled({
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
            enabled: false,
        });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId, checkpointSafe: true }],
        });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ occurrenceId: "plain-net-new-after-retirement" }),
        })).resolves.toEqual({
            results: [{ kind: "skipped", reason: "definitionRetired", checkpointSafe: true }],
        });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("never rejoins plain Event evidence retained under another Automation", async () => {
        await seed();
        const originalInput = input({ occurrenceId: "plain-automation-identity" });
        const admitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
        });
        const runId = (admitted.results[0] as { runId: string }).runId;
        await db.automation.create({
            data: {
                id: SECOND_AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Wrong retained Run parent",
                enabled: false,
                targetType: "new_session",
                templateCiphertext: strictEventDefinitionRecipe({ prompt: "other" }),
                templateVersion: 1,
            },
        });
        await db.automationRun.update({
            where: { id: runId },
            data: { automationId: SECOND_AUTOMATION_ID },
        });

        // Occurrence identity is `(automationId, occurrenceKey)`. A Run held by
        // another Automation is a different occurrence, so it is neither
        // rejoined nor allowed to block this Automation's admission; the
        // observed Automation gets its own truthful Run.
        const readmitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
        });
        expect(readmitted.results).toEqual([
            { kind: "admitted", runId: expect.any(String), checkpointSafe: true },
        ]);
        expect((readmitted.results[0] as { runId: string }).runId).not.toBe(runId);
        await expect(db.automationRun.findUnique({
            where: { id: runId },
            select: { automationId: true },
        })).resolves.toEqual({ automationId: SECOND_AUTOMATION_ID });
    });

    it("rejoins one concurrent matching Event occurrence after the unique race and conflicts on changed evidence", async () => {
        await seed();

        const concurrentInput = input();
        const hostEvidence = await plainHostEvidence();
        const [first, second] = await Promise.all([
            admitAutomationEventV1({
                accountId: ACCOUNT_ID,
                caller,
                input: concurrentInput,
                hostEvidence,
            }),
            admitAutomationEventV1({
                accountId: ACCOUNT_ID,
                caller,
                input: concurrentInput,
                hostEvidence,
            }),
        ]);

        const concurrentResults = [first.results[0]!, second.results[0]!];
        expect(concurrentResults.map((result) => result.kind).sort()).toEqual([
            "admitted",
            "rejoined",
        ]);
        expect(concurrentResults.every((result) => result.checkpointSafe)).toBe(true);
        const runIds = concurrentResults.flatMap((result) => (
            result.kind === "admitted" || result.kind === "rejoined" ? [result.runId] : []
        ));
        expect(new Set(runIds).size).toBe(1);
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ payload: { action: "closed" } }),
        })).resolves.toEqual({
            results: [{
                kind: "blocked",
                reason: "occurrenceConflict",
                checkpointSafe: false,
            }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it("investigates a new GitHub check identity on the same PR head and rejoins redelivery", async () => {
        const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === "check-first-ci-failure");
        if (!starter?.eventSeed) throw new Error("Missing CI Failure starter");
        const definition = withoutWorkflowStepRole({
            ...starter.definition,
            defaults: { ...starter.definition.defaults,
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.test", localId: "test" } } },
        }, "investigate-ci");
        const repository = { v: 1 as const, repositoryId: "77", owner: "acme", name: "widgets", nameWithOwner: "acme/widgets" };
        const selection = { headSha: "a".repeat(40), pullRequestNumber: 7, selection: "all" as const };
        const sourceInstanceId = githubChecksSourceInstanceId(repository.repositoryId, selection);
        const eventRef = starter.eventSeed.eventRef;
        const declaration = GITHUB_AUTOMATION_EVENT_CATALOG.find(event => event.localId === eventRef.localId);
        if (!declaration) throw new Error("Missing GitHub checks event");
        const { payloadSchema } = declaration;
        await seed({ eventRef, payloadSchema, sourceInstanceId });

        const receivedAt = 1_786_363_201_000;
        const read = async (buildId: string, observedAt = receivedAt) => {
            const request = async ({ url }: { url: string }) => {
                expect(url).toBe("https://api.github.com/graphql");
                const contexts = {
                    nodes: [{ id: "check-lint", name: "lint" }, { id: buildId, name: "build" }].map(check => ({
                        ...check, __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE",
                        isRequired: true, detailsUrl: null, startedAt: null, completedAt: "2026-08-10T12:00:00Z",
                        checkSuite: { createdAt: "2026-08-10T12:00:00Z" },
                    })),
                    pageInfo: { hasNextPage: false, endCursor: null },
                };
                const pullRequest = { headRefOid: selection.headSha, commits: { nodes: [
                    { commit: { oid: selection.headSha, statusCheckRollup: { contexts } } },
                ] } };
                return { status: 200, headers: {},
                    body: new TextEncoder().encode(JSON.stringify({ data: { repository: { pullRequest } } })) };
            };
            const surface = await readGithubPullRequestChecks({
                route: repository, headSha: selection.headSha, observation: selection,
            }, { client: { request, requestWithoutFollowingRedirects: request },
                now: () => receivedAt, signal: new AbortController().signal });
            const event = projectGithubChecksSourceEvents({
                repositoryId: repository.repositoryId, nameWithOwner: repository.nameWithOwner,
            }, surface).events.find(
                projected => projected.eventRef.localId === eventRef.localId);
            if (!event) throw new Error("Expected completed checks from the GitHub response");
            return projectGithubChecksEventObservation(event, { sourceInstanceId, sourceContractVersion: 1 }, observedAt);
        };

        const first = await read("check-build-a");
        const second = await read("check-build-b");
        const duplicate = await read("check-build-b", receivedAt + 1_000);
        const admit = (reading: typeof first) => admitAutomationEventV1({
            accountId: ACCOUNT_ID, caller: { ...caller, pluginId: eventRef.pluginId },
            input: {
                ...input(), eventRef: reading.eventRef, occurrenceId: reading.occurrenceId, payload: reading.payload,
                occurredAt: reading.occurredAt, observationReceivedAt: reading.observationReceivedAt,
            },
        });
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2(
            createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: process.cwd(), prompt: "Investigate the failed check" }));
        if (recipe.kind !== "available") throw new Error("Invalid Workflow recipe fixture");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            templateCiphertext: recipe.serialized, targetType: null,
        } });

        const investigations: unknown[] = [];
        async function runAdmittedCheck(reading: typeof first) {
            const admission = (await admit(reading)).results[0];
            if (admission?.kind !== "admitted") throw new Error(`Expected admitted CI observation, got ${JSON.stringify(admission)}`);
            const { run, accountCurrentness } = await claimAutomationRun({
                accountId: ACCOUNT_ID, machineId: MACHINE_ID, leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent",
                claimRequest: { machineInstallationId: MACHINE_INSTALLATION_ID, nonce: randomUUID(),
                    expiresAt: new Date(Date.now() + 300_000) },
            });
            if (!run || !accountCurrentness) throw new Error("Expected claimed Event Run");
            expect(run.id).toBe(admission.runId);
            const stored = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            if (!stored.triggerEvidenceEnvelope) throw new Error("Missing admitted Event evidence");
            const envelope = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(stored.triggerEvidenceEnvelope));
            if (envelope.t !== "plain") throw new Error("Expected plain Event evidence");
            const evidence = AutomationOccurrenceEvidenceV1Schema.parse(envelope.v);
            if (evidence.kind !== "pluginEvent") throw new Error("Expected plugin Event evidence");
            const result = await createTestWorkflowCoordinator({
                store: createInMemoryWorkflowCoordinatorStore(),
                resolveWorkspace: async () => ({ ok: true, workspace: { machineId: MACHINE_ID,
                    directory: process.cwd(), checkoutRootPath: process.cwd() } }),
                executeStep: async ({ input, beforeInputAdmission }) => {
                    await beforeInputAdmission();
                    const target = input.values[0];
                    if (typeof target !== "string") throw new Error("Missing CI investigation context");
                    expect(input.text).toContain(JSON.stringify(target));
                    investigations.push(JSON.parse(target));
                    return { kind: "completed", result: "investigated" };
                },
            }).run({
                runId: run.id, definition, inputs: {}, executionTarget: { kind: "session" },
                automationCause: decodeAutomationRunCause(run),
                authorization: { principal: { kind: "host" } },
                triggerEventValues: sealWorkflowTriggerEventValuesV1([definition], { event: evidence.eventRef, payload: evidence.payload }),
                reserveObservation: async reading => (await reserveWorkflowRunObservation({
                    accountId: ACCOUNT_ID, runId: run.id, machineId: MACHINE_ID, parentAttempt: run.attempt,
                    accountCurrentness, key: createHash("sha256").update(reading).digest("base64url"),
                })).reserved,
            });
            if (result.state !== "succeeded" && result.state !== "skipped") throw new Error(`Unexpected Run outcome ${result.state}`);
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "checkpoint", accountId: ACCOUNT_ID, runId: run.id },
                checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: "root", nextSequence: "1",
                    frontier: { nextBlockOrdinal: 1, paused: false },
                    ...(result.state === "succeeded" && result.observationFingerprint !== undefined
                        ? { observationFingerprint: result.observationFingerprint } : {}) },
            }));
            await transitionWorkflowRun({
                accountId: ACCOUNT_ID, runId: run.id, machineId: MACHINE_ID, parentAttempt: run.attempt,
                expectedRevision: run.revision, accountCurrentness, checkpointEnvelope,
                state: result.state, custodyState: "settled",
                ...(result.state === "skipped" ? { errorCode: result.skippedReason } : {}),
            });
            return { runId: run.id, result, payload: evidence.payload };
        }

        const original = await runAdmittedCheck(first);
        const rerun = await runAdmittedCheck(second);
        await expect(admit(duplicate)).resolves.toMatchObject({ results: [{ kind: "rejoined", runId: rerun.runId }] });
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(2);

        expect(original.payload).toMatchObject({
            checks: { failedChecks: [
                { key: "github-check-run:check-build-a", name: "build" },
                { key: "github-check-run:check-lint", name: "lint" },
            ] },
        });
        expect(rerun.payload).toMatchObject({
            checks: { failedChecks: [
                { key: "github-check-run:check-build-b", name: "build" },
                { key: "github-check-run:check-lint", name: "lint" },
            ] },
        });
        expect(duplicate.payload).toEqual(second.payload);
        expect.soft(original.result).toMatchObject({ state: "succeeded" });
        expect.soft(rerun.result).toMatchObject({ state: "succeeded" });
        const investigation = {
            repository: repository.nameWithOwner, pullRequestNumber: selection.pullRequestNumber,
            headSha: selection.headSha, selection: selection.selection, failedCheckNames: ["build", "lint"],
        };
        expect(investigations).toEqual([investigation, investigation]);
    });

    it("starts Sentry investigations once for each open transition across a resolved issue", async () => {
        const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === "check-first-sentry-regression");
        if (!starter?.eventSeed) throw new Error("Missing Sentry starter");
        const eventRef = starter.eventSeed.eventRef;
        const definition = withoutWorkflowStepRole({
            ...starter.definition,
            defaults: { ...starter.definition.defaults,
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.test", localId: "test" } } },
        }, "investigate-sentry");
        await seed({ eventRef, payloadSchema: TriageIssueTransitionV1Schema.jsonSchema, sourceInstanceId: SENTRY_TEST_SOURCE_INSTANCE_ID });
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2(
            createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: process.cwd(), prompt: "Investigate the issue" }));
        if (recipe.kind !== "available") throw new Error("Invalid Workflow recipe fixture");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            templateCiphertext: recipe.serialized, targetType: null,
        } });
        const starts: number[] = [];
        const states: string[] = [];
        let reopenedRunId: string | undefined;
        for (const [phase, ordinal] of [["open", 1], ["resolved", 2], ["open", 3], ["open", 3]] as const) {
            const event = { ...input({
                occurrenceId: `sentry-transition-${ordinal}`,
                payload: sentryIssueTransition("42", phase),
            }), eventRef };
            const response = await admitAutomationEventV1({ accountId: ACCOUNT_ID,
                caller: { ...caller, pluginId: eventRef.pluginId }, input: event });
            const admission = response.results[0];
            if (admission?.kind === "rejoined") {
                expect(admission.runId).toBe(reopenedRunId);
                states.push("rejoined");
                await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID, state: "queued" } })).resolves.toBe(0);
                starts.push(0);
                continue;
            }
            if (admission?.kind !== "admitted") throw new Error(`Expected admitted transition, got ${JSON.stringify(admission)}`);
            const { run, accountCurrentness } = await claimAutomationRun({
                accountId: ACCOUNT_ID, machineId: MACHINE_ID, leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent",
                claimRequest: { machineInstallationId: MACHINE_INSTALLATION_ID, nonce: randomUUID(),
                    expiresAt: new Date(Date.now() + 300_000) },
            });
            if (!run || !accountCurrentness) throw new Error("Expected claimed Event Run");
            expect(run.id).toBe(admission.runId);
            const stored = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
            if (!stored.triggerEvidenceEnvelope) throw new Error("Missing admitted Event evidence");
            const envelope = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(stored.triggerEvidenceEnvelope));
            if (envelope.t !== "plain") throw new Error("Expected plain Event evidence");
            const evidence = AutomationOccurrenceEvidenceV1Schema.parse(envelope.v);
            if (evidence.kind !== "pluginEvent") throw new Error("Expected plugin Event evidence");
            let agentStarts = 0;
            const result = await createTestWorkflowCoordinator({
                store: createInMemoryWorkflowCoordinatorStore(),
                resolveWorkspace: async () => ({ ok: true, workspace: { machineId: MACHINE_ID,
                    directory: process.cwd(), checkoutRootPath: process.cwd() } }),
                executeStep: async ({ beforeInputAdmission }) => {
                    await beforeInputAdmission();
                    agentStarts += 1;
                    return { kind: "completed", result: "investigated" };
                },
            }).run({
                runId: run.id, definition, inputs: {}, executionTarget: { kind: "session" },
                automationCause: decodeAutomationRunCause(run),
                authorization: { principal: { kind: "host" } },
                triggerEventValues: sealWorkflowTriggerEventValuesV1([definition], { event: evidence.eventRef, payload: evidence.payload }),
                reserveObservation: async reading => (await reserveWorkflowRunObservation({
                    accountId: ACCOUNT_ID, runId: run.id, machineId: MACHINE_ID, parentAttempt: run.attempt,
                    accountCurrentness, key: createHash("sha256").update(reading).digest("base64url"),
                })).reserved,
            });
            if (result.state !== "succeeded" && result.state !== "skipped") throw new Error(`Unexpected Run outcome ${result.state}`);
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "checkpoint", accountId: ACCOUNT_ID, runId: run.id },
                checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: "root", nextSequence: "1",
                    frontier: { nextBlockOrdinal: 1, paused: false },
                    ...(result.state === "succeeded" && result.observationFingerprint !== undefined
                        ? { observationFingerprint: result.observationFingerprint } : {}) },
            }));
            await transitionWorkflowRun({
                accountId: ACCOUNT_ID, runId: run.id, machineId: MACHINE_ID, parentAttempt: run.attempt,
                expectedRevision: run.revision, accountCurrentness, checkpointEnvelope,
                state: result.state, custodyState: "settled",
                ...(result.state === "skipped" ? { errorCode: result.skippedReason } : {}),
            });
            if (result.state === "skipped" && result.skippedReason === "no_work") {
                await expect(admitAutomationEventV1({ accountId: ACCOUNT_ID,
                    caller: { ...caller, pluginId: eventRef.pluginId }, input: event })).resolves.toMatchObject({
                    results: [{ kind: "rejoined", runId: run.id, checkpointSafe: true }],
                });
                await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID, state: "queued" } })).resolves.toBe(0);
            }
            if (ordinal === 3) reopenedRunId = run.id;
            states.push(result.state === "skipped" ? result.skippedReason ?? result.state : result.state);
            starts.push(agentStarts);
        }
        expect(states).toEqual(["succeeded", "no_work", "succeeded", "rejoined"]);
        expect(starts).toEqual([1, 0, 1, 0]);
    });

    it.each(["active", "completed"] as const)("keeps confirmed observations per Event subject when the first Run is %s", async firstState => {
        await seed();
        const { seq } = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
        const accountCurrentness = { mode: "plain" as const, version: seq, contentKeyFingerprint: null };
        const digestFixture = (byte: number) => Buffer.alloc(32, byte).toString("base64url");
        const subjectA = digestFixture(1);
        const subjectB = digestFixture(2);
        const readingA = digestFixture(3);
        const readingB = digestFixture(4);
        const subjectlessReading = digestFixture(5);
        const epoch = Date.now();
        let ordinal = 0;
        async function createClaimedRun(subjectKey: string | null) {
            const id = randomUUID();
            const time = new Date(epoch + ordinal++);
            await db.automationRun.create({ data: {
                ...pluginEventCapacityRunSeed({ id, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID,
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                    occurrenceId: id, scheduledAt: time, dueAt: time }),
                createdAt: time, state: "claimed", attempt: 1, claimedByMachineId: MACHINE_ID,
                workflowCustodyState: "pending", subjectKind: subjectKey === null ? null : "plugin", subjectKey,
                assignments: { create: { machineId: MACHINE_ID, priority: 0 } },
            } });
            return id;
        }
        const reserve = (runId: string, key: string) => reserveWorkflowRunObservation({
            accountId: ACCOUNT_ID, runId, machineId: MACHINE_ID, parentAttempt: 1, accountCurrentness, key,
        });
        const finish = (id: string) => db.automationRun.update({ where: { id }, data: {
            state: "succeeded", workflowCustodyState: "settled", finishedAt: new Date(),
        } });
        const a = await createClaimedRun(subjectA);
        expect(await reserve(a, readingA)).toEqual({ reserved: true, runId: a });
        if (firstState === "completed") await finish(a);
        const b = await createClaimedRun(subjectB);
        expect(await reserve(b, readingB)).toEqual({ reserved: true, runId: b });
        if (firstState === "active") {
            expect(await reserve(await createClaimedRun(subjectA), readingA)).toEqual({ reserved: false, runId: a });
            await finish(a);
        }
        await finish(b);

        const subjectless = await createClaimedRun(null);
        expect(await reserve(subjectless, subjectlessReading)).toEqual({ reserved: true, runId: subjectless });
        await finish(subjectless);
        expect.soft(await reserve(await createClaimedRun(subjectA), readingA)).toEqual({ reserved: false, runId: a });
        expect.soft(await reserve(await createClaimedRun(subjectB), readingB)).toEqual({ reserved: false, runId: b });
        expect(await reserve(await createClaimedRun(null), subjectlessReading)).toEqual({ reserved: false, runId: subjectless });
    });

    it("only projects a new Event occurrence once its Run has settled", async () => {
        await seed();
        const request = { accountId: ACCOUNT_ID, caller, input: input() };
        const admitted = (await admitAutomationEventV1(request)).results[0];
        if (admitted?.kind !== "admitted") throw new Error("Expected a new Event Run");
        await expect(admitAutomationEventV1(request)).resolves.toMatchObject({
            results: [{ kind: "rejoined", runId: admitted.runId }],
        });

        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        const history = async () => {
            const response = await app.inject({
                method: "GET", url: `/v3/automations/${AUTOMATION_ID}/runs`,
                headers: { "x-test-user-id": ACCOUNT_ID },
            });
            expect(response.statusCode, response.body).toBe(200);
            return AutomationV3RunListResponseSchema.parse(response.json());
        };
        try {
            const queued = await history();
            expect(queued.runs).toHaveLength(1);
            expect(queued.dispositions ?? []).toEqual([]);

            await expect(inTx(tx => failAutomationRunWithoutContentInTx({
                tx, accountId: ACCOUNT_ID, runId: admitted.runId, previousState: "queued",
                where: {}, settleWorkflowCustody: false, errorCode: "fixture_run_failed", now: new Date(),
            }))).resolves.toMatchObject({ changed: true });
            const change = await db.accountChange.findUniqueOrThrow({
                where: { accountId_kind_entityId: {
                    accountId: ACCOUNT_ID, kind: "account", entityId: `workflow-run:${admitted.runId}`,
                } },
                select: { hint: true },
            });
            expect(readWorkflowRunChangeHintV1(change.hint)).toMatchObject({
                summary: { triggerId: TRIGGER_ID, automationId: AUTOMATION_ID },
            });
            expect((await history()).dispositions).toEqual([expect.objectContaining({
                triggerId: TRIGGER_ID, runId: admitted.runId,
                disposition: "failed", reasonCode: "fixture_run_failed", contentLocked: false,
            })]);
        } finally { await app.close(); }
    });

    it("shows a stopped matched Event Run as cancelled in trigger History", async () => {
        await seed();
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2(
            createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: process.cwd(), prompt: "Handle repository events" }));
        if (recipe.kind !== "available") throw new Error("Invalid Workflow recipe fixture");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            templateCiphertext: recipe.serialized, targetType: null,
        } });
        const headers = { "x-test-user-id": ACCOUNT_ID };
        const admitted = (await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: input() })).results[0];
        if (admitted?.kind !== "admitted") throw new Error("Expected a new Event Run");
        const app = createAuthenticatedTestApp();
        registerWorkflowRunStorageRoutes(app);
        registerAutomationV3Routes(app);
        const workflowStorage = async (payload: object) => {
            const response = await app.inject({
                method: "POST", url: "/v3/automations/runs/workflow-storage", headers, payload,
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const history = () => workflowStorage({
            operation: "list",
            request: { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, includeTriggerDispositions: true },
            pageByteLimit: 1_000_000,
        });
        try {
            const queued = await history();
            expect(queued.runs).toEqual([expect.objectContaining({ id: admitted.runId, state: "queued" })]);
            expect(queued.triggerDispositions).toEqual([]);
            const stopped = await workflowStorage({
                operation: "cancel", runId: admitted.runId, expectedRevision: queued.runs[0].revision,
            });
            expect(WorkflowRunCancelResultV1Schema.parse(stopped)).toMatchObject({
                intent: "cancelled", run: { id: admitted.runId, state: "cancelled" },
            });

            const response = await app.inject({
                method: "GET", url: `/v3/automations/${AUTOMATION_ID}/runs`, headers,
            });
            expect(response.statusCode, response.body).toBe(200);
            const { dispositions } = AutomationV3RunListResponseSchema.parse(response.json());
            expect(dispositions).toEqual([expect.objectContaining({
                triggerId: TRIGGER_ID, runId: admitted.runId, disposition: "cancelled",
            })]);
            expect((await history()).triggerDispositions).toEqual(dispositions);
        } finally { await app.close(); }
    });

    it("keeps the first rejected rule in the bounded, transactional Event trigger history", async () => {
        await seed({ filter: { v: 1, all: [
            { op: "eq", field: "/action", value: "opened" },
            { op: "eq", field: "/action", value: "closed" },
        ] } });
        const window = DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1;
        const oldestObservedAt = new Date(0);
        const historyScope = { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID };
        const inserted = await db.automationTriggerDisposition.createManyAndReturn({
            data: Array.from({ length: window }, (_, index) => ({
                ...historyScope,
                observedAt: new Date(oldestObservedAt.getTime() + index),
                disposition: "no_matching_event",
            })),
            select: { id: true, observedAt: true },
        });
        const oldest = inserted.find(entry => entry.observedAt.getTime() === oldestObservedAt.getTime())!;
        const app = createAuthenticatedTestApp();
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate");
        registerAutomationV3Routes(app);
        try {
            await expect(admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: input() })).resolves.toMatchObject({
                results: [{ kind: "skipped", reason: "filtered" }],
            });
            expect(emitUpdate.mock.calls.some(([update]) => update.userId === ACCOUNT_ID
                && update.recipientFilter?.type === "machine-only")).toBe(false);
            const response = await app.inject({
                method: "GET", url: `/v3/automations/${AUTOMATION_ID}/runs`,
                headers: { "x-test-user-id": ACCOUNT_ID },
            });
            expect(response.statusCode, response.body).toBe(200);
            const { runs, dispositions } = AutomationV3RunListResponseSchema.parse(response.json());
            expect(runs).toEqual([]);
            expect(dispositions).toHaveLength(window);
            expect(dispositions?.[0]).toEqual({
                v: 1, id: expect.any(String), automationId: AUTOMATION_ID, triggerId: TRIGGER_ID,
                observedAt: expect.any(Number), disposition: "filter_rejected", reasonCode: "filtered",
                filterRuleIndex: 1, contentLocked: false,
            });
            expect(dispositions?.map(entry => entry.id)).not.toContain(oldest.id);
            expect(await db.automationTriggerDisposition.count({ where: historyScope })).toBe(window);
            const changeKey = { accountId: ACCOUNT_ID, kind: "automation" as const,
                entityId: buildAutomationTriggerDispositionChangeEntityIdV1(TRIGGER_ID) };
            const beforeRollback = await db.accountChange.findUniqueOrThrow({
                where: { accountId_kind_entityId: changeKey }, select: { cursor: true },
            });
            const rollback = new Error("fixture abort after writing a disposition");
            await expect(inTx(async (tx) => {
                await appendAutomationTriggerDispositionsInTx(tx, {
                    accountId: ACCOUNT_ID, observedAt: new Date(Date.now() + 1), entries: [
                        { ...historyScope, disposition: "source_unavailable", reasonCode: "fixture_rolled_back" },
                    ],
                });
                throw rollback;
            })).rejects.toThrow(rollback);
            expect(await db.automationTriggerDisposition.count({
                where: { ...historyScope, reasonCode: "fixture_rolled_back" },
            })).toBe(0);
            expect(await db.automationTriggerDisposition.count({ where: historyScope })).toBe(window);
            expect(await db.accountChange.findUniqueOrThrow({
                where: { accountId_kind_entityId: changeKey }, select: { cursor: true },
            })).toEqual(beforeRollback);
        } finally {
            emitUpdate.mockRestore();
            await app.close();
        }
    });

    it("keeps two same-source triggers independent through replay, currentness, pause, and deletion", async () => {
        await seed();
        await db.automationTrigger.create({
            data: {
                id: SECOND_TRIGGER_ID,
                automationId: AUTOMATION_ID,
                kind: "pluginEvent",
                enabled: true,
                revision: 1,
                eventPluginId: PLUGIN_ID,
                eventLocalId: EVENT_LOCAL_ID,
                sourceSelectorId: SOURCE_SELECTOR_ID,
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                watcherMachineId: MACHINE_ID,
                watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
                watcherPluginId: PLUGIN_ID,
                watcherMaterializationId: MATERIALIZATION_ID,
                definitionEnvelope: triggerDefinitionEnvelope({
                    triggerId: SECOND_TRIGGER_ID,
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                }),
            },
        });

        const secondDefinition = {
            automationId: AUTOMATION_ID,
            triggerId: SECOND_TRIGGER_ID,
            triggerRevision: 1,
            sourceSelectorId: SOURCE_SELECTOR_ID,
        };
        const firstAdmission = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "same-source-occurrence" }),
                definitions: [input().definitions[0]!, secondDefinition],
            },
        });
        expect(firstAdmission.results).toEqual([
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        const runIds = firstAdmission.results.flatMap((result) => (
            result.kind === "admitted" ? [result.runId] : []
        ));
        expect(new Set(runIds).size).toBe(2);
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "same-source-occurrence" }),
                definitions: [input().definitions[0]!, secondDefinition],
            },
        })).resolves.toEqual({
            results: [
                { kind: "rejoined", runId: runIds[0], checkpointSafe: true },
                { kind: "rejoined", runId: runIds[1], checkpointSafe: true },
            ],
        });
        const firstRunRows = await db.automationRun.findMany({
            where: { id: { in: runIds } },
            select: { automationId: true, triggerId: true, occurrenceKey: true, causeSourceSelectorId: true },
            orderBy: { triggerId: "asc" },
        });
        expect(firstRunRows).toEqual([
            {
                automationId: AUTOMATION_ID,
                triggerId: TRIGGER_ID,
                occurrenceKey: expect.any(String),
                causeSourceSelectorId: SOURCE_SELECTOR_ID,
            },
            {
                automationId: AUTOMATION_ID,
                triggerId: SECOND_TRIGGER_ID,
                occurrenceKey: expect.any(String),
                causeSourceSelectorId: SOURCE_SELECTOR_ID,
            },
        ]);
        expect(new Set(firstRunRows.map((run) => run.occurrenceKey)).size).toBe(2);

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "stale-second-definition" }),
                definitions: [input().definitions[0]!, { ...secondDefinition, triggerRevision: 0 }],
            },
        })).resolves.toEqual({
            results: [
                expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
                { kind: "refreshDefinition", reason: "definitionStale", checkpointSafe: false },
            ],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(3);

        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: { enabled: false },
        });
        const afterPause = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "after-first-pause" }),
                definitions: [input().definitions[0]!, secondDefinition],
            },
        });
        expect(afterPause.results).toEqual([
            { kind: "skipped", reason: "definitionRetired", checkpointSafe: true },
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);

        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                enabled: false,
                deletedAt: new Date(),
                scheduleKind: null,
                scheduleExpr: null,
                everyMs: null,
                timezone: null,
                nextRunAt: null,
                observationTransport: null,
                webhookEndpointId: null,
                observationStartsAt: null,
                watcherMachineId: null,
                watcherMachineInstallationId: null,
                watcherPluginId: null,
                watcherMaterializationId: null,
                definitionEnvelope: null,
                sessionLifecycleEventsJson: null,
                sessionLifecyclePolicyKind: null,
                sessionLifecycleMatchCount: null,
                remainingOccurrences: null,
                sourceSessionId: null,
                sourceTurnId: null,
            },
        });
        const afterDelete = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "after-first-delete" }),
                definitions: [input().definitions[0]!, secondDefinition],
            },
        });
        expect(afterDelete.results).toEqual([
            { kind: "skipped", reason: "definitionRetired", checkpointSafe: true },
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        expect(await db.automationRun.count({
            where: { accountId: ACCOUNT_ID, automationId: AUTOMATION_ID },
        })).toBe(5);
    });

    it("admits unchanged Event content after an unrelated Account publication", async () => {
        await seed();
        const account = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
        await inTx(async tx => {
            await markAccountChanged(tx, { accountId: ACCOUNT_ID, kind: "kv", entityId: "unrelated-event-admission" });
        });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
            hostEvidence: {
                v: 1,
                t: "plain",
                accountCurrentness: {
                    mode: "plain",
                    version: account.seq,
                    contentKeyFingerprint: null,
                },
            },
        })).resolves.toMatchObject({
            results: [{ kind: "admitted", checkpointSafe: true }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    async function configureE2eeEventAutomation(params: Readonly<{
        eventRef?: Readonly<{ pluginId: string; localId: string }>;
        sourceInstanceId?: string;
        recoverySecret?: Uint8Array;
        sourceConfig?: PluginJsonValueV2;
        filter?: PluginJsonValueV2;
    }> = {}) {
        const e2ee = await configureE2eeAccount(params.recoverySecret);
        const e2eeRecipe = encryptedStrictEventDefinitionRecipe({
            snapshot: e2ee.snapshot,
            prompt: "frozen v1",
            accountScopedWriteV2At: e2ee.accountScopedWriteV2At,
        });
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: { templateCiphertext: e2eeRecipe },
        });
        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: {
                definitionEnvelope: JSON.stringify(
                    sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "e2ee",
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: e2ee.accountScopedWriteV2At }),
                        material: e2ee.snapshot.material,
                        randomBytes: (length) => new Uint8Array(length).fill(3),
                        binding: {
                            v: 1,
                            automationId: AUTOMATION_ID,
                            triggerId: TRIGGER_ID,
                            triggerRevision: 1,
                            triggerKind: "pluginEvent",
                            eventRef: params.eventRef ?? { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
                            sourceSelectorId: SOURCE_SELECTOR_ID,
                        },
                        definition: {
                            v: 1,
                            sourceInstanceId: params.sourceInstanceId ?? EVENT_ADMISSION_SOURCE_INSTANCE_ID,
                            sourceConfig: params.sourceConfig ?? {},
                            displayLabel: "Repository happier/example",
                            filter: params.filter ?? null,
                            maximumObservationAgeMs: null,
                        },
                    }),
                ),
            },
        });
        return { e2ee, e2eeRecipe };
    }

    it.each([true, false])("works on a ready Task labelled before saving only when enabled (%s)", async includeExisting => {
        const eventRef = { pluginId: triageManifest.id, localId: "task-labeled" };
        const materialization = { pluginId: eventRef.pluginId, machineId: MACHINE_ID,
            materializationId: MATERIALIZATION_ID };
        const eventCaller = { ...caller, pluginId: eventRef.pluginId };
        const rows = new Map<string, { value: unknown; version: number }>();
        const port: AccountJsonKvCollectionPort = {
            read: async key => rows.get(key) ?? { value: null, version: -1 },
            list: async prefix => [...rows].filter(([key]) => key.startsWith(prefix))
                .map(([key, row]) => ({ key, ...row })),
            mutate: async mutations => ({
                success: true,
                results: mutations.map(({ key, value, version }) => {
                    rows.set(key, { value, version: version + 1 });
                    return { key, version: version + 1 };
                }),
            }),
        };
        const label = "b1-paper";
        const taskId = randomUUID();
        const laterTaskId = randomUUID();
        const taskAction = (id: string, input: unknown, createId = taskId) => executeInternalTaskAction({
            actionId: InternalTaskActionIdSchema.parse(id), input, port,
            scope: { serverId: SERVER_IDENTITY_ID, accountId: ACCOUNT_ID },
            requireCurrent() {}, createId: () => createId,
        });
        const created = await taskAction("tasks.internal.create", { fields: { title: "Existing paper", labels: [label] } });
        expect(created).toMatchObject({ status: "applied", todo: { labelChange: { occurredAt: expect.any(Number) } } });
        if (created.status !== "applied" || !("todo" in created) || !created.todo?.labelChange) throw new Error("Missing Task label change");
        if (!includeExisting) {
            await expect(taskAction("tasks.internal.create", { fields: { title: "Later paper" } }, laterTaskId))
                .resolves.toMatchObject({ status: "applied" });
        }
        const setupAt = created.todo.labelChange.occurredAt + 1;
        const setup = taskEventActions["task-labeled/setup"]!.run({ v: 1, serverId: SERVER_IDENTITY_ID },
            { invokedAtMs: setupAt } as PluginInvocationContext);
        const sourceConfig = { ...setup.sourceConfig, ...(includeExisting ? { includeExisting: true } : {}) };
        const filter = { v: 1, all: [{ op: "contains", field: "/labels", value: label }] };
        await seed({ eventRef, sourceInstanceId: setup.sourceInstanceId });
        await db.accountPluginRelease.updateMany({
            where: { accountId: ACCOUNT_ID, pluginId: eventRef.pluginId },
            data: { normalizedManifest: { ...triageManifest, version: PLUGIN_VERSION } },
        });
        const { e2ee } = await configureE2eeEventAutomation({ eventRef, sourceInstanceId: setup.sourceInstanceId, sourceConfig, filter });

        const sources = await loadCurrentAutomationAdmissionSources();
        const { collection } = createInMemoryAccountCollection({ definition: TASK_EVENT_CHECKPOINTS, pluginId: eventRef.pluginId });
        const observations: unknown[] = [];
        const status: unknown[] = [];
        const runObserver = async () => {
            const signal = new AbortController().signal;
            const adopted = sources.createAdoptedDefinitionSet({
                credentials: { token: "test-token", encryption: e2ee.snapshot.material },
                caller: materialization,
                occurrenceId: eventCaller.occurrenceId,
                sourceCustody: eventCaller.sourceCustody,
                transport: { kind: "checkpointedPull" },
                occurrenceSignal: signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async ({ input }: DynamicRecord) => {
                    const page = await readAutomationEventStoredDefinitionsV1({ accountId: ACCOUNT_ID, caller: eventCaller, input });
                    return Object.defineProperty(page, sources.workflowSubjectIndexSupport, { value: true });
                },
                resolveAccountEncryptionCurrentness: async () => {
                    const account = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID },
                        select: { seq: true, updatedAt: true } });
                    return { ...e2ee.accountCurrentness, version: account.seq, updatedAt: account.updatedAt.getTime(),
                        accountScopedWriteV2At: e2ee.accountScopedWriteV2At,
                        signingKeyFingerprint: null, recipientEnvelopeReadiness: { status: "available" } };
                },
                resolveAccountEncryptionMaterial: async () => e2ee.snapshot,
            });
            const host = { subscribe: () => ({ dispose() {} }) };
            const context = {
                plugin: { id: eventRef.pluginId, version: PLUGIN_VERSION },
                materialization, signal, services: {
                    storage: { account: { collection: () => collection } },
                    events: { host },
                    actions: {
                        async execute(id: string, input: unknown) {
                            if (id === "tasks.internal.list") return taskAction(id, input);
                            if (id === "automation.event.sources.list") {
                                return adopted.listPublicProjection({
                                    accountId: ACCOUNT_ID, input: AutomationEventSourcesListInputV1Schema.parse(input), signal,
                                });
                            }
                            if (id === "automation.event.source.status.report") {
                                status.push(input);
                                return { kind: "reported" };
                            }
                            if (id !== "automation.event.admit") throw new Error(`Unexpected observer Action: ${id}`);
                            const requests = await adopted.prepareAdmission({
                                accountId: ACCOUNT_ID, caller: { pluginId: eventRef.pluginId,
                                    occurrenceId: eventCaller.occurrenceId, sourceCustody: eventCaller.sourceCustody, materialization },
                                input, randomBytes: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
                            });
                            if (!requests) throw new Error("Missing encrypted Task event admission");
                            const results = [];
                            for await (const raw of requests) {
                                const request = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse(raw);
                                if ("input" in request) throw new Error("Expected encrypted Task event admission");
                                const admitted = await admitAutomationEventV1Impl({ accountId: ACCOUNT_ID, caller: eventCaller, request });
                                results.push(...admitted.results);
                            }
                            observations.push({ input, results });
                            return { results };
                        },
                    },
                },
            } as unknown as BackgroundServiceContext;
            await runCheckpointedPluginEventObserverV1({ context, source: createTaskEventSourceAdapter(context.services.events.host), mode: "once" });
        };
        const countRuns = () => db.automationRun.count({ where: { automationId: AUTOMATION_ID } });
        await runObserver();
        expect(await countRuns(), JSON.stringify({ observations, status })).toBe(includeExisting ? 1 : 0);

        if (!includeExisting) {
            await expect(taskAction("tasks.internal.edit", { taskId: laterTaskId, fields: { labels: [label] } }))
                .resolves.toMatchObject({ status: "applied" });
        }
        await runObserver();
        expect(await countRuns(), JSON.stringify({ observations, status })).toBe(1);
    });

    it("evaluates a repeated encrypted definition once and expands the outcome to every supplied position", async () => {
        await seed();
        const { e2ee } = await configureE2eeEventAutomation();
        const originalInput = input();
        const hostEvidence = encryptedHostEvidence({
            event: originalInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: e2ee.accountCurrentness,
        });
        const definition = hostEvidence.definitions[0]!;

        const admitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
            hostEvidence: { ...hostEvidence, definitions: [definition, definition] },
        });

        expect(admitted.results).toEqual([
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        expect((admitted.results[0] as { runId: string }).runId)
            .toBe((admitted.results[1] as { runId: string }).runId);
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it.each([
        { policy: "default", withSubject: true },
        { policy: "allow_concurrent", withSubject: true },
        { policy: "retained preview", withSubject: true },
        { policy: "skip_duplicate", withSubject: false },
        { policy: "keep_latest", withSubject: false },
        { policy: "queue_all", withSubject: false },
        { policy: "allow_concurrent", withSubject: false },
    ] as const)("uses $policy overlap admission for an E2EE Event (subject = $withSubject)", async ({ policy, withSubject }) => {
        await seed();
        const { e2ee } = await configureE2eeEventAutomation();
        const session = await db.session.create({ data: {
            accountId: ACCOUNT_ID, tag: randomUUID(), encryptionMode: "e2ee", metadata: "{}",
        } });
        const fixture = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Handle encrypted Event" });
        if (fixture.workflow.t !== "plain") throw new Error("Expected a plain Workflow fixture");
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            ...fixture,
            workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                kind: "automation_template_payload", material: e2ee.snapshot.material,
                payload: fixture.workflow.v,
                randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 31),
            }) },
        });
        if (recipe.kind !== "available") throw new Error("Expected an encrypted Workflow fixture");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            templateCiphertext: recipe.serialized, targetType: null, scopeSessionId: session.id,
        } });
        if (policy === "retained preview") {
            const source = await db.projectSource.create({ data: {
                createdByAccountId: ACCOUNT_ID, owner: { kind: "account", accountId: ACCOUNT_ID }, name: "Preview source", audience: [], attachments: [],
            } });
            const content = await db.artifact.create({ data: {
                id: randomUUID(), accountId: ACCOUNT_ID,
                header: Buffer.alloc(0), body: Buffer.alloc(0), dataEncryptionKey: Buffer.alloc(0),
            } });
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.id, createdByAccountId: ACCOUNT_ID, controllerMachineId: MACHINE_ID,
                protection: "nonProduction", purpose: "standard", deployerMode: "managers",
                contentArtifactId: content.id, contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
                deploymentEnvironmentId: environment.id, deploymentPreviewRole: "preview_admission",
            } });
        }
        const admit = async (occurrenceId: string) => {
            const event = input({ occurrenceId });
            const { seq } = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
            const hostEvidence = AutomationEventAdmitEncryptedHostEvidenceV1Schema.parse(
                encryptedHostEvidence({ event, snapshot: e2ee.snapshot, accountCurrentness: { ...e2ee.accountCurrentness, version: seq } }),
            );
            return await admitAutomationEventV1({
                accountId: ACCOUNT_ID,
                caller,
                input: event,
                hostEvidence: {
                    ...hostEvidence,
                    definitions: hostEvidence.definitions.map(definition => ({
                        ...definition,
                        ...(withSubject ? { workflowSubject: { subjectKind: "plugin" as const, subjectKey: "A".repeat(43) } } : {}),
                        ...(policy === "default" || policy === "retained preview" ? {} : { overlapPolicy: policy }),
                    })),
                },
            });
        };
        const first = (await admit("first-encrypted-event")).results[0];
        expect(first).toMatchObject({ kind: "admitted" });
        if (first?.kind !== "admitted") throw new Error("Expected an encrypted Event Run");
        const second = (await admit("another-encrypted-event")).results[0];
        expect(second).toMatchObject(policy === "default" || policy === "skip_duplicate" || policy === "keep_latest"
            ? { kind: "skipped", reason: "overlap_coalesced" }
            : { kind: "admitted" });
        if (second?.kind === "admitted") {
            expect(second.runId).not.toBe(first.runId);
            await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID, state: "queued" } })).resolves.toBe(withSubject ? 2 : 1);
            await expect(admit("another-encrypted-event")).resolves.toMatchObject({
                results: [{ kind: "rejoined", runId: second.runId }],
            });
        }
        if (policy === "default") {
            await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
                .resolves.toEqual([expect.objectContaining({
                    disposition: "no_matching_event", reasonCode: "overlap_coalesced", contentLocked: true,
                })]);
            const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
            const retained = await db.automationRun.findUniqueOrThrow({ where: { id: first.runId },
                select: { triggerEvidenceEnvelope: true } });
            const keyPair = installationKeyPairFixture();
            await db.machine.update({ where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
                data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
            const app = createAuthenticatedTestApp();
            registerAutomationV3Routes(app);
            try {
                const claimPath = "/v3/automations/runs/claim";
                const payload = { machineId: MACHINE_ID, scope: "workflow", leaseDurationMs: 30_000 };
                const proof = createSignedPublisherHeader({ body: payload, keyPair, path: claimPath });
                const claim = async (supportsSubject: boolean) => {
                    const response = await app.inject({ method: "POST", url: claimPath, payload, headers: {
                        "x-test-user-id": ACCOUNT_ID, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof,
                        ...(supportsSubject ? { [AUTOMATION_V3_CLAIM_EVENT_SUBJECT_HEADER]: "1" } : {}),
                    } });
                    expect(response.statusCode, response.body).toBe(200);
                    return AutomationV3WorkerClaimResponseSchema.parse(response.json());
                };
                const claimed = await claim(true);
                expect(claimed).toMatchObject({
                    run: { id: first.runId }, eventSubject: { subjectKind: "plugin", subjectKey: "A".repeat(43) },
                });
                await expect(claim(true)).resolves.toMatchObject({ run: claimed.run, eventSubject: claimed.eventSubject });
                const previousClient = await claim(false);
                expect(previousClient.run?.id).toBe(first.runId);
                expect(previousClient).not.toHaveProperty("eventSubject");

                const url = `/v3/automations/${AUTOMATION_ID}/runs`;
                const headers = { "x-test-user-id": ACCOUNT_ID };
                const detail = await app.inject({ method: "GET", url: `${url}/${first.runId}`, headers });
                expect(detail.statusCode, detail.body).toBe(200);
                expect(detail.json()).toMatchObject({ triggerEvidenceEnvelope: retained.triggerEvidenceEnvelope,
                    executionInputEnvelope: null });
                const raw = detail.json().triggerEvidenceEnvelope;
                expect(typeof raw).toBe("string");
                expect(JSON.parse(raw)).toMatchObject({ t: "encrypted", c: expect.any(String) });
                const list = await app.inject({ method: "GET", url, headers });
                expect(list.statusCode, list.body).toBe(200);
                const runs: readonly unknown[] = list.json().runs;
                expect(runs).toContainEqual(expect.objectContaining({ id: first.runId }));
                for (const run of runs) expect(run).not.toHaveProperty("triggerEvidenceEnvelope");
                const forbidden = await app.inject({ method: "GET", url: `${url}/${first.runId}`,
                    headers: { "x-test-user-id": outsider.id } });
                expect(forbidden.statusCode).toBe(404);
                expect(forbidden.json()).not.toHaveProperty("triggerEvidenceEnvelope");
            } finally { await app.close(); }
        }
    });

    it("admits an encrypted Event for a Team preset on the person's own pool while its source Machine is offline", async () => {
        await seed();
        const { e2ee } = await configureE2eeEventAutomation();
        const team = await db.team.create({ data: { name: 'Encrypted Event pool' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: ACCOUNT_ID, role: 'admin' },
        ] });
        const controller = await db.machine.create({ data: {
            id: `event-pool-controller-${randomUUID()}`, accountId: ACCOUNT_ID,
            metadata: encodePlainMachineStoredContent({}),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            pluginMaterializationRevision: BigInt(1),
        } });
        const poolId = randomUUID();
        await db.machinePool.create({ data: { id: poolId, accountId: ACCOUNT_ID, teamId: team.id,
            name: storedPlainPrivateLabel('Encrypted Event pool'),
            members: { create: { machineId: controller.id, priorityTier: 0 } },
        } });
        const preset = await db.managedMachinePreset.create({ data: {
            homeId: SERVER_IDENTITY_ID, teamId: team.id, teamAcquireDelegated: true, name: 'Pool',
            launch: { contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Pool',
                launch: { provider: { pluginId: 'fixture.machine', localId: 'sandbox' },
                    schemaVersion: 1, name: 'Pool', choices: {} },
            } }, recipients: [], controllerPoolId: poolId },
        } });
        const workflow = createAutomationWorkflowRecipeFixture({ templateVersion: 1,
            directory: '/repo', prompt: 'Handle encrypted Event' });
        if (workflow.workflow.t !== 'plain') throw new Error('Expected plain Workflow fixture');
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            ...workflow,
            workflow: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'automation_template_payload', material: e2ee.snapshot.material,
                payload: workflow.workflow.v,
                randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 31),
            }) },
            presetTarget: { homeId: SERVER_IDENTITY_ID, presetId: preset.id },
        });
        if (recipe.kind !== 'available') throw new Error('Expected encrypted pool Workflow recipe');
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            templateCiphertext: recipe.serialized, targetType: null,
        } });
        const io = { in: () => ({ fetchSockets: async () => [{ data: {
            clientType: 'machine-scoped', userId: ACCOUNT_ID, machineId: controller.id,
        } }] }) } as Parameters<typeof admitAutomationEventV1Impl>[0]['io'];
        const event = input({ occurrenceId: 'encrypted-pool-delivery' });
        const admitted = await admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID, caller, input: event,
            hostEvidence: encryptedHostEvidence({ event, snapshot: e2ee.snapshot,
                accountCurrentness: e2ee.accountCurrentness }),
            io,
        });
        expect(admitted.results).toMatchObject([{ kind: 'admitted' }]);
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: AUTOMATION_ID } });
        expect(run).toMatchObject({ accountId: ACCOUNT_ID,
            admittedPresetPlacement: { kind: 'controller', homeId: SERVER_IDENTITY_ID, presetId: preset.id,
                controllerMachineId: controller.id, controllerInstallationId: controller.installationId },
        });
        const retryEvent = input({ occurrenceId: 'encrypted-pool-retry' });
        const retryHostEvidence = encryptedHostEvidence({ event: retryEvent, snapshot: e2ee.snapshot,
            accountCurrentness: e2ee.accountCurrentness });
        const offline = await admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID, caller, input: retryEvent, hostEvidence: retryHostEvidence,
            io: { in: () => ({ fetchSockets: async () => [] }) } as typeof io,
        });
        expect(offline.results).toMatchObject([{ kind: 'blocked', reason: 'controller_unavailable', checkpointSafe: false }]);
        expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(1);
        const retried = await admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID, caller, input: retryEvent, hostEvidence: retryHostEvidence, io,
        });
        expect(retried.results).toMatchObject([{ kind: 'admitted' }]);
        expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(2);
    });

    it.each([
        { mode: "plain", scope: "Account" }, { mode: "plain", scope: "Session" },
        { mode: "e2ee", scope: "Account" }, { mode: "e2ee", scope: "Session" },
    ] as const)("keeps the trigger's saved approval choice on the Run its Event starts ($mode, $scope)", async ({ mode, scope }) => {
        await seed();
        const e2ee = mode === "e2ee" ? (await configureE2eeEventAutomation()).e2ee : undefined;
        const workflow = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Handle Event" });
        if (workflow.workflow.t !== "plain") throw new Error("Expected plain Workflow fixture");
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2(e2ee ? { ...workflow,
            workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                kind: "automation_template_payload", material: e2ee.snapshot.material, payload: workflow.workflow.v,
                randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index + 31),
            }) },
        } : workflow);
        if (recipe.kind !== "available") throw new Error("Expected a Workflow recipe");
        const session = scope === "Session" ? await db.session.create({ data: {
            accountId: ACCOUNT_ID, tag: randomUUID(), encryptionMode: mode, metadata: "{}",
        } }) : null;
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            templateCiphertext: recipe.serialized, targetType: null, scopeSessionId: session?.id ?? null,
        } });
        const event = input();
        const admitted = await admitAutomationEventV1Raw({ accountId: ACCOUNT_ID, caller, input: event,
            ...(e2ee ? { hostEvidence: encryptedHostEvidence({ event, snapshot: e2ee.snapshot,
                accountCurrentness: e2ee.accountCurrentness }) } : {}) });
        expect(admitted.results).toMatchObject([{ kind: "admitted" }]);
        // The computer reads the choice from these bytes, so an explicit "Use Account settings" stays different from none.
        const { definitionEnvelope } = await db.automationTrigger.findUniqueOrThrow({ where: { id: TRIGGER_ID } });
        expect(definitionEnvelope).not.toBeNull();
        expect(await db.automationRun.findFirstOrThrow({ where: { automationId: AUTOMATION_ID } }))
            .toMatchObject({ admittedPresetPlacement: { triggerDefinitionEnvelope: definitionEnvelope } });
    });

    it("refuses one encrypted occurrence claimed twice with disagreeing evidence before writing any Run", async () => {
        await seed();
        const { e2ee } = await configureE2eeEventAutomation();
        const originalInput = input();
        const hostEvidence = encryptedHostEvidence({
            event: originalInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: e2ee.accountCurrentness,
        });
        const definition = hostEvidence.definitions[0]!;

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
            hostEvidence: {
                ...hostEvidence,
                definitions: [
                    definition,
                    { ...definition, occurredAt: definition.occurredAt + 1_000 },
                ],
            },
        })).resolves.toEqual({
            results: [
                { kind: "blocked", reason: "occurrenceConflict", checkpointSafe: false },
                { kind: "blocked", reason: "occurrenceConflict", checkpointSafe: false },
            ],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
    });

    it("admits a rotated-root Event once after root-only re-pair", async () => {
        await seed();
        const { e2ee } = await configureE2eeEventAutomation();
        const contentRoot = new Uint8Array(32).fill(59);
        const xWingContentPublicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: { xWingContentPublicKey: new Uint8Array(xWingContentPublicKey), accountScopedWriteV2At: new Date(1) },
        });
        const encryption = await resolveValidatedAutomationAccountEncryptionV1({
            signal: new AbortController().signal,
            resolveAccountEncryptionCurrentness: async () => ({
                ...e2ee.accountCurrentness,
                signingKeyFingerprint: null,
                accountScopedWriteV2At: 1,
                rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(xWingContentPublicKey),
                updatedAt: 1,
            }),
            resolveAccountEncryptionMaterial: async () => createAccountScopedCryptoMaterialSnapshotV1({
                accountEncryptionMode: "e2ee", material: { type: "contentRoot", contentRoot },
            }),
        });
        expect(encryption.kind).toBe("available");
        if (encryption.kind !== "available" || !isAvailableE2eeAutomationAccountEncryptionV1(encryption)) {
            throw new Error("Expected admitted rotated custody");
        }
        const originalInput = AutomationEventAdmitInputV1Schema.parse(input());
        const initial = encryptedHostEvidence({
            event: originalInput, snapshot: e2ee.snapshot, accountCurrentness: e2ee.accountCurrentness,
        });
        const incumbent = initial.definitions[0]!;
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef: originalInput.eventRef, sourceSelectorId: incumbent.sourceSelectorId,
            occurrenceId: originalInput.occurrenceId, occurredAt: originalInput.occurredAt, payload: originalInput.payload,
        });
        const tags = deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1({
            encryption, accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, evidence,
        });
        expect(tags).not.toHaveProperty("predecessorOccurrenceEvidenceEqualityTag");
        const admit = (nonceByte: number) => admitAutomationEventV1({
            accountId: ACCOUNT_ID, caller, input: originalInput,
            hostEvidence: {
                ...initial,
                accountCurrentness: encryption.witness,
                definitions: [{
                    ...incumbent,
                    ...tags,
                    triggerEvidenceEnvelope: sealAutomationRunTriggerEvidenceEnvelopeV1({
                        writePolicy: encryption.writePolicy,
                        material: encryption.material.material,
                        evidence: { ...evidence, sourceInstanceId: "repository-happier-example", sourceContractVersion: 1,
                            observationReceivedAt: originalInput.observationReceivedAt, filter: { version: null, result: "matched" } },
                        randomBytes: length => new Uint8Array(length).fill(nonceByte),
                    }),
                }],
            },
        });
        const admitted = await admit(2);
        expect(admitted.results).toEqual([{ kind: "admitted", runId: expect.any(String), checkpointSafe: true }]);
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: AUTOMATION_ID } });
        await expect(admit(3)).resolves.toEqual({
            results: [{ kind: "rejoined", runId: run.id, checkpointSafe: true }],
        });
        expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(1);
    });

    it("rejoins E2EE Event evidence immutably while rejecting net-new outcomes prepared under a retired Event payload schema", async () => {
        await seed();
        const { e2ee, e2eeRecipe } = await configureE2eeEventAutomation();
        const originalInput = input();
        const hostEvidence = encryptedHostEvidence({
            event: originalInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: e2ee.accountCurrentness,
        });
        const originalEvidence = buildAutomationPluginEventOccurrenceEvidenceV1({
            eventRef: originalInput.eventRef,
            sourceSelectorId: SOURCE_SELECTOR_ID,
            occurrenceId: originalInput.occurrenceId,
            occurredAt: originalInput.occurredAt,
            payload: originalInput.payload,
        });
        const existingRunId = "automation-event-e2ee-rejoin";
        await db.automationRun.create({
            data: {
                id: existingRunId,
                automationId: AUTOMATION_ID,
                accountId: ACCOUNT_ID, linkedAccountId: ACCOUNT_ID,
                state: "queued",
                triggerId: TRIGGER_ID,
                causeKind: "trigger",
                causeTriggerKind: "pluginEvent",
                causeTriggerRevision: 1,
                causeEventPluginId: PLUGIN_ID,
                causeEventLocalId: EVENT_LOCAL_ID,
                causeOccurredAt: new Date(originalInput.occurredAt),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: TRIGGER_ID,
                    evidence: originalEvidence,
                }),
                occurrenceEvidenceEqualityTag:
                    hostEvidence.definitions[0]!.occurrenceEvidenceEqualityTag,
                causeSourceSelectorId: SOURCE_SELECTOR_ID,
                triggerEvidenceEnvelope: JSON.stringify(
                    hostEvidence.definitions[0]!.triggerEvidenceEnvelope,
                ),
                executionInputEnvelope: frozenE2eeRunExecutionInput({
                    definitionRecipe: e2eeRecipe,
                    triggerEvidenceEnvelope: hostEvidence.definitions[0]!.triggerEvidenceEnvelope,
                }),
                scheduledAt: new Date(),
                dueAt: new Date(),
            },
        });

        const keyPair = installationKeyPairFixture();
        await db.machine.update({ where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        const app = createAuthenticatedTestApp();
        registerAutomationEventRoutes(app as never);
        const path = AutomationEventActionHttpPathsV1["automation.event.admit"];
        const sealedRequest = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse({
            v: 1,
            caller: {
                pluginId: caller.pluginId, occurrenceId: "retained-encrypted-submission",
                sourceCustody: caller.sourceCustody,
                materialization: { pluginId: caller.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID },
            },
            hostEvidence,
        });
        const sealedBytes = JSON.stringify(sealedRequest);
        const sendRetainedRequest = async (payload: string) => await app.inject({
            method: "POST", url: path,
            headers: { "content-type": "application/json", "x-test-user-id": ACCOUNT_ID,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({ body: sealedRequest, keyPair, path }) },
            payload,
        });
        try {
            await app.ready();
            expect(sealedRequest).not.toHaveProperty("input");
            const tampered = JSON.stringify({ ...sealedRequest, hostEvidence: { ...hostEvidence,
                definitions: [{ ...hostEvidence.definitions[0]!, occurrenceEvidenceEqualityTag: "A".repeat(43) }] } });
            expect((await sendRetainedRequest(tampered)).statusCode).toBe(401);
            for (const replay of [await sendRetainedRequest(sealedBytes), await sendRetainedRequest(sealedBytes)]) {
                expect(replay.statusCode, replay.body).toBe(200);
                expect(AutomationEventAdmitHttpResultV1Schema.parse(replay.json())).toEqual({
                    results: [{ kind: "rejoined", runId: existingRunId, checkpointSafe: true }],
                    continuation: { kind: "ready", accountCurrentness: e2ee.accountCurrentness },
                });
            }
        } finally {
            await app.close();
        }

        const originallyAdmitted = hostEvidence.definitions[0]!;
        const rotatedTag = encryptedHostEvidence({
            event: originalInput,
            snapshot: createAccountScopedCryptoMaterialSnapshotV1({
                accountEncryptionMode: "e2ee", material: { type: "legacy", secret: new Uint8Array(32).fill(59) },
            }),
            accountCurrentness: e2ee.accountCurrentness,
        }).definitions[0]!.occurrenceEvidenceEqualityTag;
        expect(rotatedTag).not.toBe(originallyAdmitted.occurrenceEvidenceEqualityTag);
        const replayWithCurrentTagOnly = {
            ...hostEvidence,
            definitions: [{ ...originallyAdmitted, occurrenceEvidenceEqualityTag: rotatedTag }],
        };
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID, caller, input: originalInput, hostEvidence: replayWithCurrentTagOnly,
        })).resolves.toEqual({
            results: [{ kind: "blocked", reason: "occurrenceConflict", checkpointSafe: false }],
        });
        expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(1);

        await expect(admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID, caller, input: originalInput, hostEvidence: {
                ...replayWithCurrentTagOnly,
                definitions: [{
                    ...replayWithCurrentTagOnly.definitions[0]!,
                    predecessorOccurrenceEvidenceEqualityTag: originallyAdmitted.occurrenceEvidenceEqualityTag,
                }],
            },
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId: existingRunId, checkpointSafe: true }],
            continuation: { kind: "ready", accountCurrentness: e2ee.accountCurrentness },
        });
        expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(1);

        const conflictingInput = input({ payload: { action: "closed" } });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: conflictingInput,
            hostEvidence: encryptedHostEvidence({
                event: conflictingInput,
                snapshot: e2ee.snapshot,
                accountCurrentness: e2ee.accountCurrentness,
            }),
        })).resolves.toEqual({
            results: [{
                kind: "blocked",
                reason: "occurrenceConflict",
                checkpointSafe: false,
            }],
        });

        const netNewInput = input({ occurrenceId: "delivery-e2ee-net-new" });
        const netNewHostEvidence = encryptedHostEvidence({
            event: netNewInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: e2ee.accountCurrentness,
        });
        const netNewOutcome = netNewHostEvidence.definitions[0]!.outcome;
        if (netNewOutcome.kind !== "matched") throw new Error("fixture must produce a matched E2EE outcome");
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: netNewInput,
            hostEvidence: netNewHostEvidence,
        })).resolves.toEqual({
            results: [{
                kind: "admitted",
                runId: expect.any(String),
                checkpointSafe: true,
            }],
        });
        const netNewRun = await db.automationRun.findFirstOrThrow({
            where: {
                accountId: ACCOUNT_ID,
                triggerId: TRIGGER_ID,
                occurrenceKey: netNewHostEvidence.definitions[0]!.occurrenceKey,
            },
            select: {
                occurrenceEvidenceEqualityTag: true,
                executionInputEnvelope: true,
            },
        });
        expect(netNewRun.occurrenceEvidenceEqualityTag).toBe(
            netNewHostEvidence.definitions[0]!.occurrenceEvidenceEqualityTag,
        );
        const frozenRecipe = parseAutomationRunExecutionRecipeV1(netNewRun.executionInputEnvelope);
        expect(frozenRecipe.kind).toBe("available");
        if (frozenRecipe.kind !== "available") throw new Error("admitted E2EE recipe must be readable");
        expect(frozenRecipe.recipe.triggerEvidence).toEqual(
            netNewHostEvidence.definitions[0]!.triggerEvidenceEnvelope,
        );
        const skippedInput = input({ occurrenceId: "delivery-e2ee-skipped" });
        const skippedAccount = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        });
        const skippedBaseEvidence = encryptedHostEvidence({
            event: skippedInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: {
                ...e2ee.accountCurrentness,
                version: skippedAccount.seq,
            },
        });
        const skippedHostEvidence = AutomationEventAdmitHostEvidenceV1Schema.parse({
            ...skippedBaseEvidence,
            definitions: skippedBaseEvidence.definitions.map((definition) => ({
                ...definition,
                triggerEvidenceEnvelope: sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: e2ee.snapshot.material,
                    evidence: buildAutomationPluginEventOccurrenceEvidenceV1({
                        eventRef: skippedInput.eventRef,
                        sourceSelectorId: definition.sourceSelectorId,
                        occurrenceId: skippedInput.occurrenceId,
                        occurredAt: skippedInput.occurredAt,
                        payload: skippedInput.payload,
                    }),
                    randomBytes: (length) => Uint8Array.from(
                        { length },
                        (_, index) => index + 1,
                    ),
                }),
                outcome: { kind: "skipped", reason: "filtered" },
            })),
        });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: skippedInput,
            hostEvidence: skippedHostEvidence,
        })).resolves.toEqual({
            results: [{ kind: "skipped", reason: "filtered", checkpointSafe: true }],
        });
        const { seq } = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID, caller, input: skippedInput,
            hostEvidence: { ...skippedHostEvidence, accountCurrentness: { ...e2ee.accountCurrentness, version: seq } },
        })).resolves.toEqual({ results: [{ kind: "observed", checkpointSafe: true }] });
        const history = await listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID });
        expect(history.filter(entry => entry.disposition === "filter_rejected")).toHaveLength(1);
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(2);
        const changedRecipe = encryptedStrictEventDefinitionRecipe({
            snapshot: e2ee.snapshot,
            prompt: "frozen v2",
            templateVersion: 2,
        });
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: { templateVersion: 2, templateCiphertext: changedRecipe },
        });
        // Fixture the next adopted-definition generation without changing the
        // Account encryption witness: this isolates the catalog/Definition
        // currentness result from an unrelated Account-version refusal.
        await db.automationEventCatalogState.update({
            where: { accountId: ACCOUNT_ID },
            data: { eventSourceDefinitionsRevision: 1n },
        });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: ACCOUNT_ID },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 1n });
        // The E3-prepared skipped result did not create an immutable
        // occurrence. Once its adopted catalog revision is stale, the server
        // must withhold the checkpoint-safe skip rather than acknowledge an
        // observation under the retired Definition.
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: skippedInput,
            hostEvidence: skippedHostEvidence,
        })).resolves.toEqual({
            results: [{
                kind: "refreshDefinition",
                reason: "definitionStale",
                checkpointSafe: false,
            }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(2);
        // Re-adopt a current Definition snapshot at a later catalog revision.
        // The successor transition below changes only the Event payload schema:
        // catalog, Definition facts, and source-contract facts stay current.
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: { templateVersion: 1, templateCiphertext: e2eeRecipe },
        });
        await db.automationEventCatalogState.update({
            where: { accountId: ACCOUNT_ID },
            data: { eventSourceDefinitionsRevision: 2n },
        });
        const schemaCurrentAccount = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        });
        const schemaStaleMatchedInput = input({ occurrenceId: "delivery-e2ee-schema-stale-matched" });
        const schemaStaleMatchedHostEvidence = encryptedHostEvidence({
            event: schemaStaleMatchedInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: {
                ...e2ee.accountCurrentness,
                version: schemaCurrentAccount.seq,
            },
            adoptedRevision: "2",
        });
        const schemaStaleSkippedInput = input({ occurrenceId: "delivery-e2ee-schema-stale-skipped" });
        const schemaStaleSkippedBaseEvidence = encryptedHostEvidence({
            event: schemaStaleSkippedInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: {
                ...e2ee.accountCurrentness,
                version: schemaCurrentAccount.seq,
            },
            adoptedRevision: "2",
        });
        const schemaStaleSkippedHostEvidence = AutomationEventAdmitHostEvidenceV1Schema.parse({
            ...schemaStaleSkippedBaseEvidence,
            definitions: schemaStaleSkippedBaseEvidence.definitions.map((definition) => ({
                ...definition,
                triggerEvidenceEnvelope: sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: e2ee.snapshot.material,
                    evidence: buildAutomationPluginEventOccurrenceEvidenceV1({
                        eventRef: schemaStaleSkippedInput.eventRef,
                        sourceSelectorId: definition.sourceSelectorId,
                        occurrenceId: schemaStaleSkippedInput.occurrenceId,
                        occurredAt: schemaStaleSkippedInput.occurredAt,
                        payload: schemaStaleSkippedInput.payload,
                    }),
                    randomBytes: (length) => Uint8Array.from(
                        { length },
                        (_, index) => index + 1,
                    ),
                }),
                outcome: { kind: "skipped", reason: "filtered" },
            })),
        });

        const successorVersion = "1.0.1";
        const successorRelease = releaseFacts({
            version: successorVersion,
            archiveDigestSha256: `sha256:${"b".repeat(64)}`,
            payloadSchema: {
                type: "object",
                properties: { action: { type: "number" } },
                required: ["action"],
                additionalProperties: false,
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                version: successorVersion,
                archiveDigestSha256: successorRelease.archiveDigestSha256,
                normalizedManifest: successorRelease.normalizedManifest,
                collectionContracts: [],
                uiSlots: [],
                packageAssetArchive: successorRelease.packageAssetArchive,
            },
        });
        await db.accountPluginIntent.update({
            where: { accountId_pluginId: { accountId: ACCOUNT_ID, pluginId: PLUGIN_ID } },
            data: { desiredVersion: successorVersion },
        });
        await db.pluginMachineMaterialization.update({
            where: {
                machineId_materializationId: {
                    machineId: MACHINE_ID,
                    materializationId: MATERIALIZATION_ID,
                },
            },
            data: {
                version: successorVersion,
                archiveDigestSha256: successorRelease.archiveDigestSha256,
            },
        });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: ACCOUNT_ID },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 2n });

        // Immutable equality rejoin remains ahead of release/schema currentness.
        // An unrelated Account sequence cannot stop the remaining request sequence.
        await expect(admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
            hostEvidence,
        })).resolves.toEqual({
            results: [{ kind: "rejoined", runId: existingRunId, checkpointSafe: true }],
            continuation: { kind: "ready", accountCurrentness: hostEvidence.accountCurrentness },
        });

        // Both outcomes were prepared by E3 with schema A at revision 2. The
        // exact same materialization now resolves schema B while every catalog,
        // Definition, selector, and source-contract fact remains unchanged.
        // Net-new work must refresh instead of consuming either stale outcome.
        expect([
            await admitAutomationEventV1({
                accountId: ACCOUNT_ID,
                caller,
                input: schemaStaleMatchedInput,
                hostEvidence: schemaStaleMatchedHostEvidence,
            }),
            await admitAutomationEventV1({
                accountId: ACCOUNT_ID,
                caller,
                input: schemaStaleSkippedInput,
                hostEvidence: schemaStaleSkippedHostEvidence,
            }),
        ]).toEqual([
            {
                results: [{
                    kind: "refreshDefinition",
                    reason: "definitionStale",
                    checkpointSafe: false,
                }],
            },
            {
                results: [{
                    kind: "refreshDefinition",
                    reason: "definitionStale",
                    checkpointSafe: false,
                }],
            },
        ]);
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(2);
    });

    it("never rejoins E2EE Event evidence retained under another Automation", async () => {
        await seed();
        const { e2ee, e2eeRecipe } = await configureE2eeEventAutomation();
        const originalInput = input({ occurrenceId: "e2ee-automation-identity" });
        const hostEvidence = encryptedHostEvidence({
            event: originalInput,
            snapshot: e2ee.snapshot,
            accountCurrentness: e2ee.accountCurrentness,
        });
        const admitted = await admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
            hostEvidence,
        });
        expect(admitted.results).toEqual([
            { kind: "admitted", runId: expect.any(String), checkpointSafe: true },
        ]);
        const runId = (admitted.results[0] as { runId: string }).runId;
        await db.automation.create({
            data: {
                id: SECOND_AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Wrong encrypted retained Run parent",
                enabled: false,
                targetType: "new_session",
                templateCiphertext: e2eeRecipe,
                templateVersion: 1,
            },
        });
        await db.automationRun.update({
            where: { id: runId },
            data: { automationId: SECOND_AUTOMATION_ID },
        });

        // Occurrence identity is `(automationId, occurrenceKey)` on the
        // encrypted arm too: a Run held by another Automation is a different
        // occurrence, so it is neither rejoined nor allowed to block this
        // Automation's admission, and its opaque evidence stays untouched.
        const readmitted = await admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID,
            caller,
            input: originalInput,
            hostEvidence: encryptedHostEvidence({
                event: originalInput,
                snapshot: e2ee.snapshot,
                accountCurrentness: {
                    ...e2ee.accountCurrentness,
                    version: (await db.account.findUniqueOrThrow({
                        where: { id: ACCOUNT_ID },
                        select: { seq: true },
                    })).seq,
                },
            }),
        });
        expect(readmitted.results).toEqual([
            { kind: "admitted", runId: expect.any(String), checkpointSafe: true },
        ]);
        expect((readmitted.results[0] as { runId: string }).runId).not.toBe(runId);
        await expect(db.automationRun.findUnique({
            where: { id: runId },
            select: { automationId: true },
        })).resolves.toEqual({ automationId: SECOND_AUTOMATION_ID });
    });

    it("seals only the originally matched issue address for an E2EE durable assignment miss", async () => {
        const receivedAtMs = Date.parse("2024-08-10T00:00:00.000Z");
        const issueTitle = "Private issue title in original event only";
        const normalize = (providerDeliveryId: string) => {
            const { automationEvent } = normalizeGithubWebhookDelivery({
                rawBody: new TextEncoder().encode(JSON.stringify({
                    action: "assigned", repository: { id: 77, full_name: "acme/widgets" },
                    issue: { id: 100, number: 12345, title: issueTitle, updated_at: new Date(receivedAtMs).toISOString(),
                        assignees: [{ login: "octocat" }] },
                    assignee: { login: "octocat" },
                })),
                eventType: "issues", providerDeliveryId, receivedAtMs,
            });
            if (!automationEvent) throw new Error("Expected the GitHub assignment occurrence");
            return automationEvent;
        };
        const { eventRef } = normalize("with-issue-evidence");
        const catalog = GITHUB_AUTOMATION_EVENT_CATALOG.find(event => event.localId === eventRef.localId);
        if (!catalog) throw new Error("Expected the GitHub assignment declaration");
        const sourceInstanceId = GITHUB_SOURCE_INSTANCE_ID;
        const routingSource = "signed-webhook-installation";
        await seed({ eventRef, payloadSchema: catalog.payloadSchema, sourceInstanceId, supportedObservationTransports: ["durablePush"] });
        const webhookInvocationReference = await seedCurrentDurablePushDelivery(eventRef.pluginId, routingSource);
        const { e2ee } = await configureE2eeEventAutomation({ eventRef, sourceInstanceId });
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            observationTransport: "durablePush", webhookEndpointId: DURABLE_PUSH_ENDPOINT_ID,
            observationStartsAt: new Date(receivedAtMs - 1_000),
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "e2ee",
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: e2ee.accountScopedWriteV2At }),
                material: e2ee.snapshot.material,
                randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
                binding: { v: 1, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: 1,
                    triggerKind: "pluginEvent", eventRef, sourceSelectorId: SOURCE_SELECTOR_ID },
                definition: { v: 1, sourceInstanceId, webhookRoutingSourceInstanceId: routingSource,
                    sourceConfig: {}, displayLabel: "Repository acme/widgets", filter: null, maximumObservationAgeMs: null },
            })),
            watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
        } });
        await db.automationAssignment.updateMany({ where: { automationId: AUTOMATION_ID }, data: { enabled: false } });
        const eventCaller = { ...caller, pluginId: eventRef.pluginId };
        const materialization = webhookInvocationReference.target.materialization;
        const sources = await loadCurrentAutomationAdmissionSources();
        const invocationSources: typeof import("../../../../cli/src/plugins/runtime/webhooks/pluginWebhookInvocationReference") =
            await import(/* @vite-ignore */ new URL(
                "../../../../cli/src/plugins/runtime/webhooks/pluginWebhookInvocationReference.ts", import.meta.url,
            ).href);
        const { lease, ...referenceWithoutLease } = webhookInvocationReference;
        const signal = new AbortController().signal;
        const attempt = async (supportsEvidence: boolean) => invocationSources.runWithPluginWebhookInvocationReferenceV1({
            referenceWithoutLease, readLease: () => lease, signal,
        }, async () => {
            let readFailure: unknown;
            const adopted = sources.createAdoptedDefinitionSet({
                credentials: { token: "test-token", encryption: e2ee.snapshot.material },
                caller: materialization,
                occurrenceId: eventCaller.occurrenceId,
                sourceCustody: eventCaller.sourceCustody,
                transport: { kind: "durablePush" },
                occurrenceSignal: signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async ({ input }: DynamicRecord) => {
                    try {
                        const page = await readAutomationEventStoredDefinitionsV1({ accountId: ACCOUNT_ID, caller: eventCaller,
                            input, webhookInvocationReference });
                        if (supportsEvidence && sources.missedIssueEvidenceSupport) {
                            Object.defineProperty(page, sources.missedIssueEvidenceSupport, { value: true });
                        }
                        return page;
                    } catch (error) {
                        readFailure = error;
                        throw error;
                    }
                },
                resolveAccountEncryptionCurrentness: async (): Promise<AccountEncryptionCurrentnessResponse> => {
                    const account = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true, updatedAt: true } });
                    return { ...e2ee.accountCurrentness, version: account.seq, updatedAt: account.updatedAt.getTime(),
                        accountScopedWriteV2At: e2ee.accountScopedWriteV2At, signingKeyFingerprint: null,
                        recipientEnvelopeReadiness: { status: "available" } };
                },
                resolveAccountEncryptionMaterial: async () => e2ee.snapshot,
            });
            const refresh = await adopted.refresh();
            if (readFailure) throw readFailure;
            if (refresh.kind !== "adopted") throw new Error(JSON.stringify(refresh));
            const event = normalize(supportsEvidence ? "with-issue-evidence" : "legacy-home");
            const requests = await adopted.prepareAdmission({
                accountId: ACCOUNT_ID,
                caller: { pluginId: eventCaller.pluginId, occurrenceId: eventCaller.occurrenceId,
                    sourceCustody: eventCaller.sourceCustody, materialization },
                input: { ...input({ payload: event.payload, occurrenceId: event.occurrenceId, occurredAt: event.occurredAtMs }),
                    eventRef, observationReceivedAt: receivedAtMs },
                randomBytes: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
            });
            if (!requests) throw new Error("Expected the encrypted webhook admission request");
            let requestCount = 0;
            for await (const raw of requests) {
                const request = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse(raw);
                if ("input" in request) throw new Error("Expected only encrypted host evidence");
                expect(JSON.stringify(request)).not.toContain(issueTitle);
                expect(JSON.stringify(request)).not.toContain('"12345"');
                if (!supportsEvidence) expect(request.hostEvidence.definitions[0]?.outcome).toEqual({ kind: "matched" });
                await expect(admitAutomationEventV1Impl({ accountId: ACCOUNT_ID, caller: eventCaller, request }))
                    .resolves.toMatchObject({ results: [{ kind: "blocked", reason: "noEnabledAssignment" }] });
                requestCount += 1;
            }
            expect(requestCount).toBe(1);
        });
        await attempt(false);
        await expect(db.automationTriggerDisposition.findMany({
            where: { triggerId: TRIGGER_ID }, select: { missedIssueEvidenceEnvelope: true },
        })).resolves.toEqual([{ missedIssueEvidenceEnvelope: null }]);
        await attempt(true);
        const misses = await db.automationTriggerDisposition.findMany({
            where: { triggerId: TRIGGER_ID, reasonCode: "noEnabledAssignment", missedIssueEvidenceEnvelope: { not: null } },
            select: { id: true, missedIssueEvidenceEnvelope: true },
        });
        expect(misses).toHaveLength(1);
        const [miss] = misses;
        if (!miss) throw new Error("Expected the admitted assignment in Trigger History");
        const envelope = JSON.parse(miss.missedIssueEvidenceEnvelope ?? "null");
        expect(envelope).toEqual({ t: "encrypted", c: expect.any(String) });
        const opened = openAccountScopedBlobCiphertext({
            kind: "automation_trigger_evidence", material: e2ee.snapshot.material, ciphertext: envelope.c,
        });
        expect(opened?.kindTag).toBe("canonical");
        expect(opened?.value).toEqual({ sourceInstanceId, entryRef: {
            source: { pluginId: eventRef.pluginId, localId: "github-forge" },
            kindId: "issue", collisionScope: "github:77", entryId: "12345",
        } });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
        const { seq } = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
        await expect(inTx(tx => applyAccountEncryptionTransitionInTx(tx, {
            accountId: ACCOUNT_ID, expectedVersion: seq, toMode: "plain", contentKey: { kind: "preserve" },
        }))).resolves.toMatchObject({ mode: "plain" });
        await expect(db.automationTriggerDisposition.findUniqueOrThrow({ where: { id: miss.id } }))
            .resolves.toMatchObject({ reasonCode: "noEnabledAssignment", missedIssueEvidenceEnvelope: null });
    });

    it("switches Account encryption both ways with queued and finished signed GitHub assignment Runs", async () => {
        vi.stubEnv("HAPPIER_PUBLIC_SERVER_URL", "https://home.happier.example");
        vi.stubEnv("HAPPIER_FEATURE_AUTOMATIONS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT", "1");
        const eventRef = { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_AUTOMATION_EVENT_LOCAL_IDS.issueAssigned };
        const catalog = GITHUB_AUTOMATION_EVENT_CATALOG.find(event => event.localId === eventRef.localId)!;
        const sourceInstanceId = GITHUB_SOURCE_INSTANCE_ID;
        await seed({ eventRef, payloadSchema: catalog.payloadSchema, sourceInstanceId, supportedObservationTransports: ["durablePush"] });
        const recoverySecret = new Uint8Array(32).fill(54);
        const { e2ee } = await configureE2eeEventAutomation({ eventRef, sourceInstanceId, recoverySecret });
        const { enrollment } = e2ee;
        if (!enrollment) throw new Error("Missing Account recipient enrollment");
        const material = e2ee.snapshot.material;
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: e2ee.accountScopedWriteV2At });
        const recipient = projectVerifiedOtherResourceRecipientV1(enrollment.binding);
        const machineDataKey = tweetnacl.randomBytes(32);
        const machineKey = await sealAccountRecipientDataKey({
            purpose: "machine", recipient: { kind: "other", recipient }, dataKey: machineDataKey, randomBytes: tweetnacl.randomBytes,
        });
        const machineMetadata = { host: "webhook-worker", platform: "linux", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" };
        const encryptedMetadata = encodeBase64(await sealSessionDataKeyBundleV0(machineMetadata, machineDataKey));
        const activeMachine = { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } };
        await db.machine.update({ where: activeMachine, data: {
            active: true, metadata: encryptedMetadata, dataEncryptionKey: decodeBase64(machineKey.encryptedDataKey),
            contentPublicKeyFingerprint: machineKey.recipientContentPublicKeyFingerprint,
            installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const materialization = { pluginId: eventRef.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
        const endpoint = await createPluginWebhookEndpointActionsV1().ensure({
            accountId: ACCOUNT_ID,
            input: { webhookContribution: { pluginId: eventRef.pluginId, localId: "repository-events" },
                targetMaterialization: materialization, sourceInstanceId,
                setup: { kind: "accountEndpointV1", credential: "serverGenerated" }, idempotencyKey: "github-switch" },
        });
        const signingSecret = endpoint.oneTimeGeneratedSecret;
        if (!signingSecret) throw new Error("Missing GitHub endpoint signing secret");
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            observationTransport: "durablePush", webhookEndpointId: endpoint.webhookEndpointId,
            observationStartsAt: new Date(Date.now() - 1_000),
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "e2ee", material, writePolicy, randomBytes: tweetnacl.randomBytes,
                binding: { v: 1, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: 1,
                    triggerKind: "pluginEvent", eventRef, sourceSelectorId: SOURCE_SELECTOR_ID },
                definition: { v: 1, sourceInstanceId, webhookRoutingSourceInstanceId: sourceInstanceId,
                    sourceConfig: {}, displayLabel: "Repository acme/widgets", filter: null, maximumObservationAgeMs: null },
            })),
            watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
        } });
        const workflow = createAutomationWorkflowRecipeFixture({
            templateVersion: 1, directory: "/repo", prompt: "Handle the assignment",
        });
        if (workflow.workflow.t !== "plain") throw new Error("Missing Workflow definition");
        const workflowDefinition = workflow.workflow.v;
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            ...workflow, workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                kind: "automation_template_payload", material, writePolicy,
                payload: workflowDefinition, randomBytes: tweetnacl.randomBytes,
            }) },
        });
        if (recipe.kind !== "available") throw new Error("Missing encrypted Workflow definition");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
            templateCiphertext: recipe.serialized, targetType: null,
        } });

        const app = createAuthenticatedTestApp({ bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
        registerAccountEncryptionMigrateRoutes(app);
        registerPluginWebhookIngressRoute(app, { env: {
            HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            HAPPIER_SERVER_FLAVOR: "light",
        }, distributedAdmission: null });
        const sources = await loadCurrentAutomationAdmissionSources();
        const invocationSources: typeof import("../../../../cli/src/plugins/runtime/webhooks/pluginWebhookInvocationReference") =
            await import(/* @vite-ignore */ new URL(
                "../../../../cli/src/plugins/runtime/webhooks/pluginWebhookInvocationReference.ts", import.meta.url,
            ).href);
        const eventCaller = { ...caller, pluginId: eventRef.pluginId };
        const pqRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
        const admitAssignment = async (issueNumber: number) => {
            const deliveryId = randomUUID();
            const title = `Private assignment ${issueNumber}`;
            const payload = JSON.stringify({
                action: "assigned", repository: { id: 77, full_name: "acme/widgets" },
                issue: { id: 100 + issueNumber, number: issueNumber, title, updated_at: new Date().toISOString(),
                    assignees: [{ login: "octocat" }] },
                assignee: { login: "octocat" },
            });
            const posted = await app.inject({ method: "POST", url: new URL(endpoint.publicUrl).pathname, payload, headers: {
                "content-type": "application/json", "x-github-event": "issues", "x-github-delivery": deliveryId,
                "x-hub-signature-256": `sha256=${createHmac("sha256", signingSecret).update(payload).digest("hex")}`,
            } });
            expect(posted.statusCode, posted.body).toBe(202);
            const claim = await claimPluginWebhookDeliveryV1({ accountId: ACCOUNT_ID,
                machine: { machineId: MACHINE_ID, machineInstallationId: MACHINE_INSTALLATION_ID } });
            if (claim.kind !== "delivery" || claim.envelope.t !== "encrypted-other") throw new Error("Missing signed encrypted delivery");
            const opened = openXWingBoxV1({
                envelope: decodeBase64(claim.envelope.c), recipient: pqRecipient, purpose: "webhook-delivery",
                context: new Uint8Array(0), kem: await loadXWingDraft11(),
            });
            if (!opened) throw new Error("The Machine could not read the delivery");
            const content = PluginWebhookDeliveryContentV1Schema.parse(JSON.parse(new TextDecoder().decode(opened)));
            const { automationEvent } = normalizeGithubWebhookDelivery({
                rawBody: decodeBase64(content.rawBodyBase64), eventType: "issues", providerDeliveryId: deliveryId,
                receivedAtMs: claim.receivedAtMs,
            });
            if (!automationEvent) throw new Error("Missing normalized assignment");
            const attempt = { accountId: ACCOUNT_ID, deliveryId: claim.deliveryId, target: claim.target, lease: claim.lease };
            const started = await renewPluginWebhookDeliveryV1({ ...attempt, transition: "executionStarted" });
            if (started.kind !== "renewed") throw new Error("The Machine could not start the delivery");
            const lease = { leaseId: claim.lease.leaseId, revision: started.revision };
            const referenceWithoutLease = { v: 1 as const, deliveryId: claim.deliveryId, endpoint: claim.endpoint, target: claim.target };
            const webhookInvocationReference = { ...referenceWithoutLease, lease };
            const signal = new AbortController().signal;
            const runId = await invocationSources.runWithPluginWebhookInvocationReferenceV1({
                referenceWithoutLease, readLease: () => lease, signal,
            }, async () => {
                const adopted = sources.createAdoptedDefinitionSet({
                    credentials: { token: "test-token", encryption: material }, caller: materialization,
                    occurrenceId: eventCaller.occurrenceId, sourceCustody: eventCaller.sourceCustody, transport: { kind: "durablePush" },
                    occurrenceSignal: signal, isOccurrenceCurrent: () => true,
                    revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
                    readStoredDefinitions: async ({ input }: DynamicRecord) => await readAutomationEventStoredDefinitionsV1({
                        accountId: ACCOUNT_ID, caller: eventCaller, input, webhookInvocationReference,
                    }),
                    resolveAccountEncryptionCurrentness: async () => {
                        const account = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID } });
                        return { ...e2ee.accountCurrentness, version: account.seq, updatedAt: account.updatedAt.getTime(),
                            accountScopedWriteV2At: e2ee.accountScopedWriteV2At, signingKeyFingerprint: null,
                            recipientEnvelopeReadiness: { status: "available" } };
                    },
                    resolveAccountEncryptionMaterial: async () => e2ee.snapshot,
                });
                await expect(adopted.refresh()).resolves.toMatchObject({ kind: "adopted" });
                const requests = await adopted.prepareAdmission({
                    accountId: ACCOUNT_ID, caller: { pluginId: eventCaller.pluginId, occurrenceId: eventCaller.occurrenceId,
                        sourceCustody: eventCaller.sourceCustody, materialization },
                    input: { ...input({ payload: automationEvent.payload, occurrenceId: automationEvent.occurrenceId,
                        occurredAt: automationEvent.occurredAtMs }), eventRef, observationReceivedAt: claim.receivedAtMs },
                    randomBytes: tweetnacl.randomBytes,
                });
                if (!requests) throw new Error("Missing Machine admission request");
                const results = [];
                for await (const raw of requests) {
                    const request = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse(raw);
                    results.push(...(await admitAutomationEventV1Impl({ accountId: ACCOUNT_ID, caller: eventCaller, request })).results);
                }
                expect(results).toMatchObject([{ kind: "admitted", runId: expect.any(String) }]);
                const admitted = results[0];
                if (admitted?.kind !== "admitted") throw new Error("The Home did not admit the Run");
                return admitted.runId;
            });
            await expect(completePluginWebhookDeliveryV1({ ...attempt, lease, disposition: "accepted" }))
                .resolves.toMatchObject({ kind: "settled" });
            return { runId, title };
        };

        const claimRun = () => claimAutomationRun({
            accountId: ACCOUNT_ID, machineId: MACHINE_ID, leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent",
        });
        const acceptRun = async (runId: string, title: string) => {
            const { run, accountCurrentness } = await claimRun();
            expect(run).toMatchObject({ id: runId, attempt: 1, state: "claimed" });
            if (!run?.executionInputEnvelope || !run.triggerEvidenceEnvelope || !accountCurrentness) {
                throw new Error("Missing claimed Workflow Run");
            }
            const envelope = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(run.triggerEvidenceEnvelope));
            if (envelope.t !== "encrypted") throw new Error("Missing encrypted Run evidence");
            expect(openAccountScopedBlobCiphertext({
                kind: "automation_trigger_evidence", material, ciphertext: envelope.c,
            })?.value).toMatchObject({ payload: { issue: { title } } });
            const runIdentity = { accountId: ACCOUNT_ID, runId };
            const runDataKey = tweetnacl.randomBytes(32);
            const seal = { mode: "e2ee" as const, runDataKey, randomBytes: tweetnacl.randomBytes };
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: workflowDefinition.inlineDefinition,
                context: {
                    source: { kind: "automation", automationId: AUTOMATION_ID }, inputs: {},
                    machineId: MACHINE_ID, executionTarget: { kind: "session" },
                    workspaceTarget: { project: { machineId: MACHINE_ID, directory: "/repo", checkoutRootPath: "/repo" } },
                    authorization: { principal: { kind: "host" } },
                },
            });
            const accepted = await resolveAutomationWorkflowAcceptedSnapshot({
                ...runIdentity, automationId: AUTOMATION_ID, machineId: MACHINE_ID,
                expectedAttempt: run.attempt, expectedRevision: run.revision, accountCurrentness,
                definitionEnvelope: run.executionInputEnvelope,
                ...sealWorkflowRunAcceptedEnvelopesV1({ ...seal, ...runIdentity, acceptedSnapshot }),
                recipientKeyEnvelopes: [await sealResourceRecipientEnvelopeFixture(ACCOUNT_ID, "workflow-run", runDataKey)],
            });
            return { accepted, accountCurrentness, runIdentity, seal, attempt: run.attempt };
        };

        try {
            const finished = await admitAssignment(12);
            await acceptRun(finished.runId, finished.title);
            await expect(inTx(tx => failAutomationRunWithoutContentInTx({
                tx, accountId: ACCOUNT_ID, runId: finished.runId, previousState: "claimed",
                where: {}, settleWorkflowCustody: true, errorCode: "fixture_run_failed", now: new Date(),
            }))).resolves.toMatchObject({ changed: true });
            const waiting = await admitAssignment(13);
            await db.machine.update({ where: activeMachine, data: { active: false } });
            const original = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID } });
            if (!original.contentPublicKey || !original.contentPublicKeySig || material.type !== "dataKey") throw new Error("Missing Account keys");
            const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
            const owner = { id: ACCOUNT_ID, enrollment, recoverySecret, randomBytes: tweetnacl.randomBytes, signing,
                identity: { contentPublicKey: original.contentPublicKey, contentPublicKeySig: original.contentPublicKeySig } };
            const targetCredentials = { token: "test-token", encryption: { machineKey: encodeBase64(material.machineKey),
                publicKey: encodeBase64(original.contentPublicKey), contentRoot: encodeBase64(deriveAccountContentRootV2(recoverySecret)) } };
            const headers = { "x-test-user-id": ACCOUNT_ID, ...buildAccountStoredContentCompatibilityHttpHeadersV1({ v: 1, protocolVersion: 4 }) };
            for (const toMode of ["plain", "e2ee"] as const) {
                const fromMode = toMode === "plain" ? "e2ee" : "plain";
                const response = await app.inject({ method: "GET", headers,
                    url: `/v1/account/encryption/migrate/automations/inventory?toMode=${toMode}` });
                expect(response.statusCode, response.body).toBe(200);
                const inventory = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(response.json());
                expect(inventory.runs.map(run => run.runId)).toEqual([waiting.runId]);
                expect(inventory.finishedRuns?.items.map(run => run.runId)).toEqual([finished.runId]);
                const converted = await buildAccountEncryptionMigrationAutomations({
                    accountId: ACCOUNT_ID, fromMode, toMode,
                    sourceStorage: fromMode === "e2ee" ? { mode: "e2ee", material, writePolicy }
                        : { mode: "plain", material: null, writePolicy: admitAccountWritePolicy({ mode: "plain" }) },
                    sourceCredentials: targetCredentials,
                    targetCredentials: toMode === "e2ee" ? targetCredentials : null,
                    targetWritePolicy: writePolicy, targetAccountRecipient: toMode === "e2ee" ? recipient : undefined,
                    targetRecipientHomeId: enrollment.binding.homeId,
                    inventory: { ...inventory, runs: [...inventory.runs, ...inventory.finishedRuns!.items] },
                });
                if (converted.action !== "migrate") throw new Error("Missing App migration directive");
                const source = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID } });
                const basis = serializeMachineKeyBasis(await db.machine.findUniqueOrThrow({ where: activeMachine }));
                const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(source);
                const empty = { action: "assert_empty" } as const;
                const unsigned = {
                    toMode, expectedAccountVersion: source.seq, expectedSettingsVersion: source.settingsVersion,
                    expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                    settingsContent: null, artifacts: empty, sessions: empty, connectedServices: empty, todos: empty,
                    reviewComments: empty, sessionOrganization: empty, pets: empty,
                    automations: { ...converted, retainedFinishedRuns: { afterRunId: finished.runId, count: 0 } },
                    machines: { action: "migrate", items: [{
                        machineId: MACHINE_ID, expectedDataEncryptionKey: basis.dataEncryptionKey, expectedMetadataVersion: basis.metadataVersion,
                        expectedDaemonStateVersion: basis.daemonStateVersion, daemonState: null,
                        metadata: toMode === "plain" ? encodePlainMachineStoredContent(machineMetadata) : encryptedMetadata,
                        dataEncryptionKey: toMode === "plain" ? MACHINE_PLAIN_DATA_KEY_MARKER : machineKey.encryptedDataKey,
                        contentPublicKeyFingerprint: toMode === "plain" ? null : machineKey.recipientContentPublicKeyFingerprint,
                    }] },
                } satisfies AccountEncryptionMigrateUnsignedRequest;
                const payload = toMode === "e2ee" ? await signAccountPqModeConversion(unsigned, owner) : unsigned;
                const migrated = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload });
                expect(migrated.statusCode, migrated.body).toBe(200);
                await expect(db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID } })).resolves.toMatchObject({ encryptionMode: toMode });
                for (const expected of [waiting, finished]) {
                    const row = await db.automationRun.findUniqueOrThrow({ where: { id: expected.runId } });
                    expect(row.state).toBe(expected === waiting ? "queued" : "failed");
                    const envelope = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(row.triggerEvidenceEnvelope!));
                    const evidence = envelope.t === "plain" ? envelope.v
                        : openAccountScopedBlobCiphertext({ kind: "automation_trigger_evidence", material, ciphertext: envelope.c })?.value;
                    expect(evidence).toMatchObject({ sourceInstanceId, payload: { issue: { title: expected.title } } });
                }
            }
            await db.machine.update({ where: activeMachine, data: { active: true } });
            const { accepted, accountCurrentness, runIdentity, seal, attempt } = await acceptRun(waiting.runId, waiting.title);
            const rootId = randomUUID();
            await expect(initializeWorkflowRunExecution({
                ...runIdentity, machineId: MACHINE_ID, parentAttempt: attempt,
                expectedRevision: accepted.run.revision, accountCurrentness, rootLifecycle: "running",
                checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                    ...seal, binding: { v: 1, purpose: "checkpoint", ...runIdentity },
                    checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "1",
                        frontier: { nextBlockOrdinal: 0, paused: false } },
                })),
                rootInvocation: { id: rootId,
                    contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                        ...seal, binding: { v: 1, purpose: "invocation_progress", ...runIdentity,
                            recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
                        progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] },
                            blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId },
                    })),
                },
            })).resolves.toMatchObject({ run: { id: waiting.runId, state: "running" }, initialization: "created" });
            await expect(claimRun()).resolves.toMatchObject({ run: null });
        } finally {
            vi.unstubAllEnvs();
            pqRecipient.secretKey.fill(0);
            await app.close();
        }
    });

    it.each(["poll", "webhook"] as const)("GitHub assignment via %s queues distinct issues and keeps the reassignment disposition", async transport => {
        const eventLocalId = GITHUB_AUTOMATION_EVENT_LOCAL_IDS.issueAssigned;
        const catalog = GITHUB_AUTOMATION_EVENT_CATALOG.find(event => event.localId === eventLocalId);
        const repository = { v: 1 as const, repositoryId: "77", owner: "acme", name: "widgets", nameWithOwner: "acme/widgets" };
        const occurredAt = "2024-08-10T00:00:00.000Z";
        const receivedAtMs = Date.parse(occurredAt) + 1_000;
        const normalize = (id: string, number: number, assignee: string, action = "assigned") => {
            const payload = {
                action,
                issue: { id: 100 + number, number, title: "Handle this issue", updated_at: occurredAt,
                    assignees: [{ login: "octocat" }, { login: "someone-else" }] },
                assignee: { login: assignee },
            };
            return transport === "poll"
                ? normalizeGithubRepositoryEventForAutomation({
                    id, type: "IssuesEvent", created_at: occurredAt, repo: { id: 77, name: "acme/widgets" }, payload,
                }, repository, eventLocalId).observation
                : normalizeGithubWebhookDelivery({
                    rawBody: new TextEncoder().encode(JSON.stringify({ ...payload, repository: { id: 77, full_name: "acme/widgets" } })),
                    eventType: "issues", providerDeliveryId: id, receivedAtMs,
                }).automationEvent;
        };
        const firstEvent = normalize("first", 12, "Octocat");
        expect(firstEvent?.eventRef.localId).toBe(eventLocalId);
        if (!firstEvent || !catalog) throw new Error("Expected the GitHub assignment contribution");
        const eventRef = firstEvent.eventRef;
        const sourceInstanceId = GITHUB_SOURCE_INSTANCE_ID;
        const filter = { v: 1, all: [{ op: "eq", field: "/assigneeLogin", value: "octocat" }] };
        await seed({ eventRef, payloadSchema: catalog.payloadSchema, sourceInstanceId, filter,
            supportedObservationTransports: [transport === "poll" ? "checkpointedPull" : "durablePush"] });
        const webhookInvocationReference = transport === "webhook"
            ? await seedCurrentDurablePushDelivery(eventRef.pluginId, sourceInstanceId) : undefined;
        if (webhookInvocationReference) await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            observationTransport: "durablePush", webhookEndpointId: DURABLE_PUSH_ENDPOINT_ID,
            observationStartsAt: new Date(occurredAt),
            watcherMachineId: null, watcherMachineInstallationId: null, watcherPluginId: null, watcherMaterializationId: null,
            definitionEnvelope: triggerDefinitionEnvelope({ eventRef, sourceInstanceId, filter,
                webhookRoutingSourceInstanceId: sourceInstanceId }),
        } });
        const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === ASSIGNMENT_FIX_STARTER_KEY_V1);
        if (!starter) throw new Error("Missing assignment Workflow");
        const action = triageManifest.contributes.actions.find(declaration => declaration.id === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1.localId);
        if (!action) throw new Error("Missing registered Triage Action");
        const targetKey = buildAgentTargetKeyV2({ kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } });
        const roleOverrides = [{ roleId: ASSIGNMENT_FIX_RESPONDER_ROLE_ID_V1, engine: { agentTargetKey: targetKey } }];
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2, templateVersion: 1,
            workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" },
                inlineDefinition: starter.definition, roleOverrides } },
            triggerEvidence: null,
        });
        if (recipe.kind !== "available") throw new Error("Expected a Workflow fixture");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { templateCiphertext: recipe.serialized, targetType: null } });
        const admit = async (event: NonNullable<ReturnType<typeof normalize>>) => admitAutomationEventV1({
            accountId: ACCOUNT_ID, caller: { ...caller, pluginId: eventRef.pluginId },
            input: { ...input({ payload: event.payload, occurrenceId: event.occurrenceId, occurredAt: event.occurredAtMs }),
                eventRef, observationReceivedAt: receivedAtMs },
            hostEvidence: { ...await plainHostEvidence(), ...(webhookInvocationReference ? { webhookInvocationReference } : {}) },
        });
        const assignment = (id: string, number: number, assignee = "octocat") => {
            const event = normalize(id, number, assignee);
            if (!event) throw new Error("Expected a normalized assignment");
            return event;
        };
        await expect(admit(assignment("other-assignee", 12, "someone-else"))).resolves.toMatchObject({
            results: [{ kind: "skipped", reason: "filtered" }],
        });
        await db.automationAssignment.updateMany({ where: { automationId: AUTOMATION_ID }, data: { enabled: false } });
        const offlineAssignment = transport === "poll" ? firstEvent : assignment("missed-delivery", 14);
        await expect(admit(offlineAssignment)).resolves.toMatchObject({
            results: [{ kind: "blocked", reason: "noEnabledAssignment", checkpointSafe: false }],
        });
        await db.automationAssignment.updateMany({ where: { automationId: AUTOMATION_ID }, data: { enabled: true } });
        if (webhookInvocationReference) {
            await expect(admit(offlineAssignment)).resolves.toMatchObject({ results: [{ kind: "skipped", reason: "occurrenceRejected" }] });
            const history = await listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID });
            const missed = history.find((entry) => entry.reasonCode === "noEnabledAssignment");
            expect(missed).toMatchObject({ disposition: "source_unavailable" });
            expect(missed?.runId).toBeUndefined();
            const stored = await db.automationTriggerDisposition.findUniqueOrThrow({
                where: { id: missed!.id },
                select: { missedIssueEvidenceEnvelope: true },
            });
            expect(JSON.parse(stored.missedIssueEvidenceEnvelope ?? "null")).toEqual({
                t: "plain",
                v: {
                    sourceInstanceId,
                    entryRef: {
                        source: { pluginId: eventRef.pluginId, localId: "github-forge" },
                        kindId: "issue", collisionScope: "github:77", entryId: "14",
                    },
                },
            });
        } else {
            const retryable = await db.automationTriggerDisposition.findFirstOrThrow({
                where: { triggerId: TRIGGER_ID, reasonCode: "noEnabledAssignment" },
                select: { missedIssueEvidenceEnvelope: true },
            });
            expect(retryable.missedIssueEvidenceEnvelope).toBeNull();
        }
        const [first] = (await admit(firstEvent)).results;
        if (first?.kind !== "admitted") throw new Error("Expected the assignment to start after a computer was enabled");
        const claim = () => claimAutomationRun({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
            leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent" });
        const claimed = await claim();
        const { run } = claimed;
        if (!run) throw new Error("Expected claimed assignment Workflow");
        expect(run).toMatchObject({ subjectKind: "plugin", subjectKey: expect.any(String) });
        const response = toAutomationV3WorkerClaimResponse(claimed, ACCOUNT_ID, { includeEventSubject: true });
        expect(AutomationV3WorkerClaimResponseSchema.parse(response).eventSubject)
            .toEqual({ subjectKind: "plugin", subjectKey: run.subjectKey });
        expect(run.id).toBe(first.runId);
        const evidence = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(run.triggerEvidenceEnvelope ?? "null"));
        if (evidence.t !== "plain") throw new Error("Expected plain assignment evidence");
        const cause = decodeAutomationRunCause(run);
        const event = AutomationPluginEventOccurrenceEvidenceV1Schema.parse(evidence.v);
        expect(matchesCauseEvidence(cause, event)).toBe(true);
        const trigger = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(run.triggerDefinitionEnvelope ?? "null"));
        if (trigger.t !== "plain") throw new Error("Expected plain admitted trigger");
        const admittedPluginTrigger = readBoundPluginEventTrigger(run.automationId, cause, trigger.v);
        expect(admittedPluginTrigger?.kind).toBe("available");
        const envelope = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(run.executionInputEnvelope ?? "null"));
        if (envelope.t !== "plain") throw new Error("Expected plain Workflow execution input");
        const stored = AutomationStoredWorkflowDefinitionV2ReadSchema.parse(envelope.v);
        const definition = stored.inlineDefinition;
        const fix = definition?.blocks[0];
        if (!definition || fix?.kind !== "action") throw new Error("Expected an admitted Fix step");
        const inputs = bindAutomationWorkflowInputs({ definition,
            evidence: resolveAutomationWorkflowOccurrenceSeed({ automationId: run.automationId, cause,
                openedEvidence: evidence.v, matchedPluginEvent: event, admittedPluginTrigger,
                roleOverrides: stored.roleOverrides }),
        });
        expect(await resolveWorkflowActionFieldBinding(fix.input.handoff, {
            inputs,
            resolveResult: async () => { throw new Error("No earlier step in the assignment Workflow"); },
            resolveWorkspace: async () => { throw new Error("No earlier workspace in the assignment Workflow"); },
        }, undefined, readWorkflowActionFieldTextEncodingV1(action.inputSchema, "handoff"))).toEqual({
            task: "fix", configuredActionId: "fix", sessionChoice: { kind: "new" }, delivery: "send",
            agentChoice: { kind: "target", targetKey },
            context: { kind: "entry", entry: { entryRef: {
                source: { pluginId: eventRef.pluginId, localId: "github-forge" },
                collisionScope: "github:77", kindId: "issue", entryId: "12",
            } } },
            evidence: [{ kind: "entry", entry: { entryRef: {
                source: { pluginId: eventRef.pluginId, localId: "github-forge" },
                collisionScope: "github:77", kindId: "issue", entryId: "12",
            } } }],
        });
        expect(normalize("unassign", 12, "octocat", "unassigned")).toBeNull();
        const reassigned = assignment("reassign", 12);
        const coalesced = { results: [{ kind: "skipped", reason: "overlap_coalesced", checkpointSafe: true }] };
        await expect(admit(reassigned)).resolves.toMatchObject(coalesced);
        const [second] = (await admit(assignment("distinct-issue", 13))).results;
        if (second?.kind !== "admitted") throw new Error("Expected the other issue to queue");
        const finish = (id: string) => db.automationRun.update({ where: { id }, data: { state: "succeeded", finishedAt: new Date() } });
        await finish(first.runId);
        await expect(admit(reassigned)).resolves.toMatchObject(coalesced);
        await expect(admit(firstEvent)).resolves.toMatchObject({ results: [{ kind: "rejoined", runId: first.runId }] });
        expect((await claim()).run?.id).toBe(second.runId);
        await finish(second.runId);
        const history = await listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID });
        expect(history.filter(entry => entry.disposition === "admitted_ran").map(entry => entry.runId).sort())
            .toEqual([first.runId, second.runId].sort());
        expect(history.filter(entry => entry.reasonCode === "overlap_coalesced")).toHaveLength(1);
        const reopened = await db.automationRun.findUniqueOrThrow({ where: { id: first.runId } });
        expect(JSON.parse(reopened.triggerEvidenceEnvelope!)).toMatchObject({
            t: "plain", v: { payload: { reviewTarget: { entryRef: {
                source: { pluginId: eventRef.pluginId }, collisionScope: "github:77", kindId: "issue", entryId: "12",
            } } } },
        });
    });

    it.each([
        { source: "PostHog", kind: "issue-transition", mode: "plain", incumbent: "busy Session" },
        { source: "PostHog", kind: "issue-transition", mode: "e2ee", incumbent: "busy Session" },
        { source: "Sentry", kind: "issue-transition", mode: "plain", incumbent: "busy Session" },
        { source: "Sentry", kind: "issue-transition", mode: "e2ee", incumbent: "busy Session" },
        { source: "Sentry", kind: "issue-transition", mode: "plain", incumbent: "running first Run" },
        { source: "Sentry", kind: "issue-transition", mode: "e2ee", incumbent: "running first Run" },
        { source: "GitHub", kind: "pullRequestMerged", mode: "plain", incumbent: "busy Session" },
        { source: "GitHub", kind: "pullRequestLifecycle", mode: "plain", incumbent: "busy Session" },
        { source: "GitHub", kind: "issueOpened", mode: "plain", incumbent: "busy Session" },
        { source: "GitHub", kind: "issueLabeled", mode: "plain", incumbent: "busy Session" },
        { source: "Linear", kind: "commentMentioned", mode: "plain", incumbent: "busy Session" },
        { source: "Linear", kind: "commentMentioned", mode: "e2ee", incumbent: "busy Session" },
        { source: "generic", kind: "subjectless", mode: "plain", incumbent: "busy Session" },
        { source: "generic", kind: "subjectless", mode: "e2ee", incumbent: "busy Session" },
    ] as const)(
        "queues $source $kind deliveries behind a $incumbent in $mode and rejoins exact redelivery",
        async ({ source, kind, mode, incumbent }) => {
            const catalog = source === "Linear"
                ? LINEAR_AUTOMATION_EVENT_CATALOG.find(event => event.kind === kind)
                : GITHUB_AUTOMATION_EVENT_CATALOG.find(event => event.kind === kind);
            const occurredAt = "2024-08-10T00:00:00.000Z";
            const receivedAtMs = Date.parse(occurredAt) + 1_000;
            const repository = { id: 77, full_name: "acme/widgets" };
            const isIssueTransition = source === "Sentry" || source === "PostHog";
            const normalize = (number: number, providerDeliveryId: string, phase?: "updated" | "resolved") => {
                if (source === "PostHog") {
                    const origin = normalizePosthogApiOrigin("https://us.posthog.com");
                    if (!origin.ok) throw new Error("Expected a valid PostHog origin");
                    const locator = buildPosthogEntryLocator(
                        origin.origin,
                        "00000000-0000-4000-8000-000000000077",
                        `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
                    );
                    if (!locator.ok) throw new Error("Expected a valid PostHog issue locator");
                    return {
                        eventRef: { pluginId: POSTHOG_PLUGIN_ID, localId: kind },
                        occurrenceId: providerDeliveryId,
                        occurredAtMs: Date.parse(occurredAt),
                        payload: TriageIssueTransitionV1Schema.parse({
                            ...sentryIssueTransition(String(number), phase),
                            issueRef: buildTriageEntryRouteSegmentV1({
                                source: { pluginId: POSTHOG_PLUGIN_ID, localId: POSTHOG_SOURCE_CONTRIBUTION_ID },
                                kindId: POSTHOG_ENTRY_KIND,
                                ...locator.value,
                            }),
                        }),
                    };
                }
                if (source === "Sentry") return {
                    eventRef: SENTRY_TEST_EVENT_REF,
                    occurrenceId: providerDeliveryId,
                    occurredAtMs: Date.parse(occurredAt),
                    payload: sentryIssueTransition(String(number), phase),
                };
                if (source === "generic") return {
                    eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
                    occurrenceId: providerDeliveryId,
                    occurredAtMs: Date.parse(occurredAt),
                    payload: { action: "opened" },
                };
                if (source === "Linear") {
                    const team = { id: "72b2a2dc-6f4f-4423-9d34-24b5bd10634a", name: "Engineering", key: "LIN" };
                    const issue = { id: `539068e2-ae88-4d09-bd75-${String(number).padStart(12, "0")}`,
                        identifier: `LIN-${number}`, title: "Review change", team,
                        url: `https://linear.app/acme/issue/LIN-${number}` };
                    // Linear Developers → Webhooks, “Data change events payload”.
                    const normalized = normalizeLinearWebhookAutomationEvent({
                        eventType: "Comment", issue,
                        config: { teamId: team.id, teamName: team.name, teamKey: team.key, mentionHandle: "@happier" },
                        body: { type: "Comment", action: "create", createdAt: occurredAt,
                            actor: { id: "b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba", type: "user", name: "Ana" },
                            data: { id: providerDeliveryId, issueId: issue.id, body: "Please ask @happier to review." } },
                    });
                    if (!normalized || normalized === "offTeam") throw new Error("Expected the subscribed Linear Event");
                    const { kind: linearKind, occurredAt: occurredAtMs, ...payload } = normalized;
                    return { eventRef: LINEAR_AUTOMATION_EVENT_REF(linearKind),
                        occurrenceId: providerDeliveryId, occurredAtMs, payload };
                }
                const item = { id: 100 + number, number, title: "Review change" };
                const pullRequest = kind === "pullRequestMerged" || kind === "pullRequestLifecycle";
                const body = pullRequest
                    ? { action: kind === "pullRequestMerged" ? "closed" : "opened", repository, pull_request: {
                        ...item, created_at: occurredAt,
                        ...(kind === "pullRequestMerged"
                            ? { merged: true, merged_at: occurredAt, merge_commit_sha: "b".repeat(40) } : {}),
                        head: { sha: "a".repeat(40), ref: "change", repo: repository },
                        base: { ref: "main", repo: repository },
                        user: { id: 99, login: "octocat", type: "User" },
                    } }
                    : { action: kind === "issueOpened" ? "opened" : "labeled", repository,
                        issue: { ...item, created_at: occurredAt, updated_at: occurredAt },
                        label: { name: "triage" } };
                const { automationEvents } = normalizeGithubWebhookDelivery({
                    rawBody: new TextEncoder().encode(JSON.stringify(body)),
                    eventType: pullRequest ? "pull_request" : "issues",
                    providerDeliveryId,
                    receivedAtMs,
                });
                const automationEvent = automationEvents.find(event => event.eventRef.localId === catalog?.localId) ?? null;
                if (automationEvent === null || automationEvent.eventRef.localId !== catalog?.localId) {
                    throw new Error("Expected the subscribed GitHub Event");
                }
                return automationEvent;
            };
            const { eventRef } = normalize(11, "incumbent");
            const sourceInstanceId = isIssueTransition ? SENTRY_TEST_SOURCE_INSTANCE_ID : undefined;
            const payloadSchema = isIssueTransition ? TriageIssueTransitionV1Schema.jsonSchema : catalog?.payloadSchema;
            await seed({ eventRef, payloadSchema, sourceInstanceId });
            const e2ee = mode === "e2ee"
                ? (await configureE2eeEventAutomation({ eventRef, sourceInstanceId,
                    ...(incumbent === "running first Run" ? { recoverySecret: tweetnacl.randomBytes(32) } : {}),
                })).e2ee
                : undefined;
            const eventCaller = { ...caller, pluginId: eventRef.pluginId };
            const materialization = { pluginId: eventRef.pluginId, machineId: MACHINE_ID,
                materializationId: MATERIALIZATION_ID };
            const adopted = e2ee ? await (async () => {
                const sources = await loadCurrentAutomationAdmissionSources();
                const adopted = sources.createAdoptedDefinitionSet({
                    credentials: { token: "test-token", encryption: e2ee.snapshot.material },
                    caller: materialization,
                    occurrenceId: eventCaller.occurrenceId,
                    sourceCustody: eventCaller.sourceCustody,
                    transport: { kind: "checkpointedPull" },
                    occurrenceSignal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                    revalidateCallerMaterialization: async () => true,
                    revalidateCallerOccurrence: async () => true,
                    readStoredDefinitions: async ({ input }: DynamicRecord) => {
                        const page = await readAutomationEventStoredDefinitionsV1({ accountId: ACCOUNT_ID, caller: eventCaller, input });
                        return Object.defineProperty(page, sources.workflowSubjectIndexSupport, { value: true });
                    },
                    resolveAccountEncryptionCurrentness: async (): Promise<AccountEncryptionCurrentnessResponse> => {
                        const account = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID },
                            select: { seq: true, updatedAt: true } });
                        return { ...e2ee.accountCurrentness, version: account.seq, updatedAt: account.updatedAt.getTime(),
                            accountScopedWriteV2At: e2ee.accountScopedWriteV2At,
                            signingKeyFingerprint: null, recipientEnvelopeReadiness: { status: "available" } };
                    },
                    resolveAccountEncryptionMaterial: async () => e2ee.snapshot,
                });
                await expect(adopted.refresh()).resolves.toMatchObject({ kind: "adopted" });
                return adopted;
            })() : undefined;
            const sibling = { automationId: SECOND_AUTOMATION_ID, triggerId: SECOND_TRIGGER_ID,
                triggerRevision: 1, sourceSelectorId: SECOND_SOURCE_SELECTOR_ID };
            const admit = async (number: number, deliveryId: string, phase?: "updated" | "resolved", withSibling = false) => {
                const event = normalize(number, deliveryId, phase);
                const eventInput = {
                    ...input({ payload: event.payload, occurrenceId: event.occurrenceId, occurredAt: event.occurredAtMs }),
                    eventRef: event.eventRef,
                    observationReceivedAt: receivedAtMs,
                };
                if (withSibling) eventInput.definitions.push(sibling);
                if (!adopted) return await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller: eventCaller, input: eventInput });
                const requests = await adopted.prepareAdmission({
                    accountId: ACCOUNT_ID,
                    caller: { pluginId: eventCaller.pluginId, occurrenceId: eventCaller.occurrenceId,
                        sourceCustody: eventCaller.sourceCustody, materialization },
                    input: eventInput,
                    randomBytes: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
                });
                if (!requests) throw new Error("Expected an encrypted admission request");
                const results = [];
                for await (const raw of requests) {
                    const request = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse(raw);
                    if ("input" in request) throw new Error("Expected only encrypted host evidence");
                    if (source === "Linear") {
                        expect(JSON.stringify(request)).not.toContain("reviewTarget");
                    } else {
                        expect(request.hostEvidence.definitions[0]).not.toHaveProperty("workflowSubject");
                    }
                    expect(JSON.stringify(request)).not.toContain("Checkout timeout");
                    expect(JSON.stringify(request)).not.toContain("issueRef");
                    const admitted = await admitAutomationEventV1Impl({ accountId: ACCOUNT_ID, caller: eventCaller, request });
                    results.push(...admitted.results);
                }
                return { results };
            };
            const fixture = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Review change" });
            if (fixture.workflow.t !== "plain" || !fixture.workflow.v.inlineDefinition) throw new Error("Expected an inline Workflow fixture");
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2(e2ee ? {
                ...fixture,
                workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                    writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: e2ee.accountScopedWriteV2At }),
                    kind: "automation_template_payload", material: e2ee.snapshot.material, payload: fixture.workflow.v,
                    randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
                }) },
            } : fixture);
            if (recipe.kind !== "available") throw new Error("Expected a Workflow fixture");
            await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
                templateCiphertext: recipe.serialized, targetType: null,
            } });
            if (kind === "pullRequestLifecycle" && !e2ee) {
                const trigger = await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: { enabled: false } });
                await admit(13, "attempt-to-enable");
                expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(0);
                expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: TRIGGER_ID } }))
                    .toMatchObject({ enabled: false, revision: trigger.revision });
                await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: { enabled: true } });
            }
            const session = await db.session.create({ data: {
                accountId: ACCOUNT_ID, tag: randomUUID(), encryptionMode: mode, metadata: "{}",
            } });
            await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: session.id } });
            const queuedRuns = () => db.automationRun.findMany({
                where: { automationId: AUTOMATION_ID, state: "queued" },
                select: { id: true, subjectKind: true, subjectKey: true },
            });
            if (incumbent === "running first Run") {
                const [opened] = (await admit(12, "first-item-opened")).results;
                expect(opened).toMatchObject({ kind: "admitted" });
                if (opened?.kind !== "admitted") throw new Error("Expected an admitted Run ID");
                const { run, accountCurrentness } = await claimAutomationRun({
                    accountId: ACCOUNT_ID, machineId: MACHINE_ID, leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent",
                });
                if (!run?.executionInputEnvelope || !accountCurrentness) throw new Error("Expected a claimed Workflow Run");
                expect(run).toMatchObject({ id: opened.runId, state: "claimed" });

                const runIdentity = { accountId: ACCOUNT_ID, runId: run.id };
                const runDataKey = e2ee ? tweetnacl.randomBytes(32) : undefined;
                const seal = runDataKey
                    ? { mode: "e2ee" as const, runDataKey, randomBytes: tweetnacl.randomBytes }
                    : { mode: "plain" as const };
                const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
                    definition: fixture.workflow.v.inlineDefinition,
                    context: {
                        source: { kind: "automation", automationId: AUTOMATION_ID },
                        inputs: {}, machineId: MACHINE_ID, executionTarget: { kind: "session" },
                        workspaceTarget: { project: { machineId: MACHINE_ID, directory: "/repo", checkoutRootPath: "/repo" } },
                        authorization: { principal: { kind: "host" } },
                    },
                });
                const accepted = await resolveAutomationWorkflowAcceptedSnapshot({
                    ...runIdentity, automationId: AUTOMATION_ID, machineId: MACHINE_ID, originSessionId: session.id,
                    expectedAttempt: run.attempt, expectedRevision: run.revision, accountCurrentness,
                    definitionEnvelope: run.executionInputEnvelope,
                    ...sealWorkflowRunAcceptedEnvelopesV1({ ...seal, ...runIdentity, acceptedSnapshot }),
                    ...(runDataKey ? { recipientKeyEnvelopes: [
                        await sealResourceRecipientEnvelopeFixture(ACCOUNT_ID, "workflow-run", runDataKey),
                    ] } : {}),
                });
                const rootId = randomUUID();
                const running = await initializeWorkflowRunExecution({
                    ...runIdentity, machineId: MACHINE_ID, parentAttempt: run.attempt,
                    expectedRevision: accepted.run.revision, accountCurrentness, rootLifecycle: "running",
                    checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                        ...seal, binding: { v: 1, purpose: "checkpoint", ...runIdentity },
                        checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId, nextSequence: "1",
                            frontier: { nextBlockOrdinal: 0, paused: false } },
                    })),
                    rootInvocation: { id: rootId,
                        contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                            ...seal, binding: { v: 1, purpose: "invocation_progress", ...runIdentity,
                                recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" },
                            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] },
                                blockKind: "root", attempt: "0", logicalInvocationRecordId: rootId },
                        })),
                    },
                });
                expect(running).toMatchObject({ run: { id: opened.runId, state: "running" }, initialization: "created" });

                const [resolved] = (await admit(12, "first-item-resolved", "resolved")).results;
                const [reopened] = (await admit(12, "first-item-reopened")).results;
                if (resolved?.kind !== "admitted" || reopened?.kind !== "admitted") {
                    throw new Error("Expected resolution and reopening to be admitted while the first Run is running");
                }
                await expect(admit(12, "first-item-reopened")).resolves.toMatchObject({
                    results: [{ kind: "rejoined", runId: reopened.runId }],
                });
                expect((await queuedRuns()).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
                    [resolved.runId, reopened.runId].sort((a, b) => a.localeCompare(b)).map(id => ({ id, subjectKind: null, subjectKey: null })),
                );
                await expect(db.automationRun.findUnique({ where: { id: opened.runId }, select: { state: true } }))
                    .resolves.toEqual({ state: "running" });
                await expect(claimAutomationRun({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
                    leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent" })).resolves.toMatchObject({ run: null });
                return;
            }
            await expect(admit(11, "incumbent")).resolves.toMatchObject({ results: [{ kind: "admitted" }] });
            const busy = await claimAutomationRun({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
                leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent" });
            expect(busy.run).not.toBeNull();

            const [first] = (await admit(12, "first")).results;
            const [second] = (await admit(13, "second")).results;
            if (first?.kind !== "admitted" || second?.kind !== "admitted") throw new Error("Expected two admitted Events");
            const expectedQueuedIds = source === "generic" ? [second.runId] : [first.runId, second.runId];
            expect((await queuedRuns()).map(run => run.id).sort()).toEqual([...expectedQueuedIds].sort());

            const replay = source === "generic" ? second : first;
            await expect(admit(source === "generic" ? 13 : 12, source === "generic" ? "second" : "first"))
                .resolves.toMatchObject({ results: [{ kind: "rejoined", runId: replay.runId }] });

            if (isIssueTransition) {
                const [resolved] = (await admit(12, "first-item-resolved", "resolved")).results;
                const [reopened] = (await admit(12, "first-item-reopened")).results;
                if (resolved?.kind !== "admitted" || reopened?.kind !== "admitted") {
                    throw new Error("Expected the resolution and reopening to be admitted while the first Run waits");
                }
                expectedQueuedIds.push(resolved.runId, reopened.runId);
                await expect(admit(12, "first-item-reopened")).resolves.toMatchObject({
                    results: [{ kind: "rejoined", runId: reopened.runId }],
                });
                expect(await queuedRuns()).toEqual(expect.arrayContaining(expectedQueuedIds.map(id => ({ id, subjectKind: null, subjectKey: null }))));
            } else if (source === "Linear") {
                const runs = await queuedRuns();
                expect(runs).toEqual(expect.arrayContaining([first.runId, second.runId].map(id => ({
                    id, subjectKind: "plugin", subjectKey: expect.any(String),
                }))));
                expect(new Set(runs.map(run => run.subjectKey)).size).toBe(2);
                await expect(admit(12, "another-delivery-for-the-first-item")).resolves.toMatchObject({
                    results: [{ kind: "skipped", reason: "overlap_coalesced", checkpointSafe: true }],
                });
                expect(await queuedRuns()).toEqual(expect.arrayContaining(runs));
            } else if (source === "GitHub") {
                if (mode === "plain") {
                    const { id: _id, automationId: _automationId, ...trigger } = await db.automationTrigger.findUniqueOrThrow({ where: { id: TRIGGER_ID } });
                    await db.automation.create({ data: {
                        id: SECOND_AUTOMATION_ID, accountId: ACCOUNT_ID, name: "Retrying sibling", enabled: true,
                        targetType: "new_session", templateVersion: 1,
                        templateCiphertext: strictEventDefinitionRecipe({ prompt: "Accept this Event after retry" }),
                        triggers: { create: { ...trigger, id: SECOND_TRIGGER_ID, sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
                            definitionEnvelope: triggerDefinitionEnvelope({ ...sibling, eventRef }) } },
                    } });
                    await db.automationAssignment.create({ data: {
                        automationId: SECOND_AUTOMATION_ID, machineId: MACHINE_ID, enabled: false,
                    } });
                }
                await expect(admit(12, "another-delivery-for-the-first-item", undefined, mode === "plain")).resolves.toMatchObject({
                    results: [{ kind: "skipped", reason: "overlap_coalesced", checkpointSafe: true },
                        ...(mode === "plain" ? [{ kind: "blocked", reason: "noEnabledAssignment", checkpointSafe: false }] : [])],
                });
            }

            await expect(claimAutomationRun({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
                leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent" })).resolves.toMatchObject({ run: null });
            await db.automationRun.update({ where: { id: busy.run!.id }, data: { state: "succeeded", finishedAt: new Date() } });
            const claimedIds: string[] = [];
            for (const _ of expectedQueuedIds) {
                const claimed = await claimAutomationRun({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
                    leaseDurationMs: 30_000, expectedTriggerKind: "pluginEvent" });
                if (claimed.run === null) throw new Error("Expected a queued Event Run");
                claimedIds.push(claimed.run.id);
                await db.automationRun.update({ where: { id: claimed.run.id }, data: { state: "succeeded", finishedAt: new Date() } });
            }
            expect(claimedIds.sort()).toEqual(expectedQueuedIds.sort());
            await expect(queuedRuns()).resolves.toEqual([]);
            if (source === "GitHub") {
                const dispositions = await listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID });
                expect(dispositions.filter(item => item.reasonCode === "overlap_coalesced"))
                    .toEqual([expect.objectContaining({ disposition: "no_matching_event" })]);
                expect(dispositions.filter(item => item.disposition === "admitted_ran")).toHaveLength(3);
                if (mode === "plain") {
                    await expect(admit(12, "first")).resolves.toMatchObject({ results: [{ kind: "rejoined", runId: first.runId }] });
                    const readRuns = () => db.automationRun.findMany({
                        where: { automationId: AUTOMATION_ID }, select: { id: true, state: true, errorCode: true },
                        orderBy: { id: "asc" },
                    });
                    const before = await readRuns();
                    await db.automationAssignment.updateMany({ where: { automationId: SECOND_AUTOMATION_ID }, data: { enabled: true } });
                    const repeated = await admit(12, "another-delivery-for-the-first-item", undefined, true);
                    expect(await readRuns()).toEqual(before);
                    expect(repeated.results).toMatchObject([
                        { kind: "skipped", reason: "overlap_coalesced", checkpointSafe: true }, { kind: "admitted" },
                    ]);
                    const overlap = before.filter(run => run.errorCode === "overlap_coalesced");
                    expect(overlap).toHaveLength(1);
                    expect(repeated.results[0]).toMatchObject({ runId: overlap[0]!.id, rejoined: true });
                    expect(dispositions.filter(item => item.reasonCode === "overlap_coalesced"))
                        .toEqual([expect.objectContaining({ runId: overlap[0]!.id })]);
                    expect(await db.automationRun.count({ where: { automationId: SECOND_AUTOMATION_ID } })).toBe(1);
                    await expect(queuedRuns()).resolves.toEqual([]);
                    await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
                        .resolves.toEqual(dispositions);
                    await expect(admit(12, "genuinely-new-label-delivery")).resolves.toMatchObject({ results: [{ kind: "admitted" }] });
                    expect(await readRuns()).toHaveLength(before.length + 1);
                }
            }
        },
    );

    it("commits an Event Run wake and hands its initial revision to the incumbent claim owner", async () => {
        await seed();
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});

        const admitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        });
        const runId = (admitted.results[0] as { runId: string }).runId;

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: { id: true, state: true, revision: true, executionDispatchState: true },
        })).resolves.toEqual({
            id: runId,
            state: "queued",
            revision: 0,
            executionDispatchState: null,
        });

        const change = await db.accountChange.findUniqueOrThrow({
            where: {
                accountId_kind_entityId: {
                    accountId: ACCOUNT_ID,
                    kind: "automation",
                    entityId: buildAutomationRunSummaryChangeEntityIdV1(AUTOMATION_ID, runId),
                },
            },
            select: { cursor: true },
        });
        expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
            userId: ACCOUNT_ID,
            payload: expect.objectContaining({
                seq: change.cursor,
                body: expect.objectContaining({
                    t: "automation-run-updated",
                    runId,
                    automationId: AUTOMATION_ID,
                    state: "queued",
                }),
            }),
            recipientFilter: { type: "user-scoped-only" },
        }));
        expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
            userId: ACCOUNT_ID,
            payload: expect.objectContaining({
                seq: change.cursor,
                body: expect.objectContaining({
                    t: "automation-run-updated",
                    runId,
                    automationId: AUTOMATION_ID,
                    state: "queued",
                    targetMachineId: MACHINE_ID,
                }),
            }),
            recipientFilter: { type: "machine-only", machineId: MACHINE_ID },
        }));

        await expect(claimAutomationRun({
            accountId: ACCOUNT_ID,
            machineId: MACHINE_ID,
            leaseDurationMs: 30_000,
            expectedTriggerKind: "pluginEvent",
        })).resolves.toEqual({
            run: expect.objectContaining({
                id: runId,
                state: "claimed",
                attempt: 1,
                revision: 1,
            }),
            accountCurrentness: {
                mode: "plain",
                // Admission published once; claim returns that pre-claim Account witness.
                version: 1,
                contentKeyFingerprint: null,
            },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: { revision: true },
        })).resolves.toEqual({ revision: 1 });
    });

    it("turns same-key immutable evidence mismatch into a non-checkpoint-safe conflict without another Run", async () => {
        await seed();
        await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: input() });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ payload: { action: "closed" } }),
        })).resolves.toEqual({
            results: [{
                kind: "blocked",
                reason: "occurrenceConflict",
                checkpointSafe: false,
            }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it("does not rejoin a matching occurrence key when its retained source occurrence time differs", async () => {
        await seed();
        const admitted = await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: input() });
        const runId = (admitted.results[0] as { runId: string }).runId;

        await db.automationRun.update({
            where: { id: runId },
            data: { causeOccurredAt: new Date(1_723_247_200_001) },
        });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        })).resolves.toEqual({
            results: [{
                kind: "blocked",
                reason: "occurrenceConflict",
                checkpointSafe: false,
            }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it("does not rejoin a matching occurrence key retained for a different occurrence kind", async () => {
        await seed();
        const admitted = await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: input() });
        const runId = (admitted.results[0] as { runId: string }).runId;

        await db.automationRun.update({
            where: { id: runId },
            data: {
                // Preserve the incoming trigger-scoped occurrence discriminator
                // while making the retained immutable cause a different valid
                // trigger arm. Clearing triggerId would move this row into the
                // Conversation uniqueness domain, so the retry would correctly
                // be a new Event occurrence rather than an identity conflict.
                causeTriggerKind: "schedule",
                causeEventPluginId: null,
                causeEventLocalId: null,
                causeSourceSelectorId: null,
                causeScheduledFor: new Date(1_723_247_200_000),
                triggerEvidenceEnvelope: null,
                occurrenceEvidenceEqualityTag: null,
            },
        });

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        })).resolves.toEqual({
            results: [{
                kind: "blocked",
                reason: "occurrenceConflict",
                checkpointSafe: false,
            }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it("deduplicates repeated definition input while preserving one result per supplied definition", async () => {
        await seed();
        const firstDefinition = input().definitions[0];

        const admitted = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input(),
                definitions: [firstDefinition, firstDefinition],
            },
        });

        expect(admitted.results).toHaveLength(2);
        expect(admitted.results).toEqual([
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
            expect.objectContaining({ kind: "admitted", checkpointSafe: true }),
        ]);
        expect((admitted.results[0] as { runId: string }).runId)
            .toBe((admitted.results[1] as { runId: string }).runId);
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it("reclaims admitted Event work after disabling its Automation", async () => {
        await seed();
        await db.automation.create({
            data: {
                id: SECOND_AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Capacity successor definition",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: strictEventDefinitionRecipe({ prompt: "frozen capacity successor" }),
                templateVersion: 1,
                triggers: { create: {
                    id: `${SECOND_AUTOMATION_ID}-trigger`, kind: "pluginEvent", enabled: true, revision: 1,
                    eventPluginId: PLUGIN_ID, eventLocalId: EVENT_LOCAL_ID,
                    sourceSelectorId: SECOND_SOURCE_SELECTOR_ID, sourceContractVersion: 1,
                    observationTransport: "checkpointedPull", watcherMachineId: MACHINE_ID,
                    watcherMachineInstallationId: MACHINE_INSTALLATION_ID, watcherPluginId: PLUGIN_ID,
                    watcherMaterializationId: MATERIALIZATION_ID,
                    definitionEnvelope: triggerDefinitionEnvelope({
                        automationId: SECOND_AUTOMATION_ID,
                        triggerId: `${SECOND_AUTOMATION_ID}-trigger`,
                        sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
                    }),
                } },
            },
        });
        const successorDefinition = {
            automationId: SECOND_AUTOMATION_ID,
            triggerId: `${SECOND_AUTOMATION_ID}-trigger`,
            triggerRevision: 1,
            sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
        };
        // Assignment-liveness: the successor must keep an enabled execution
        // assignment or canonical admission refuses its occurrences.
        await db.automationAssignment.create({
            data: { automationId: SECOND_AUTOMATION_ID, machineId: MACHINE_ID, enabled: true },
        });
        const leasedAdmission = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ occurrenceId: "retired-capacity-lease" }),
        });
        const leasedRunId = (leasedAdmission.results[0] as { runId: string }).runId;
        await expect(claimAutomationRun({
            accountId: ACCOUNT_ID,
            machineId: MACHINE_ID,
            leaseDurationMs: 30_000,
            expectedTriggerKind: "pluginEvent",
        })).resolves.toMatchObject({
            run: { id: leasedRunId, state: "claimed" },
        });
        await db.automationRun.update({
            where: { id: leasedRunId },
            data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
        });
        await setAutomationEnabled({
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
            enabled: false,
        });

        const capacityAdmission = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "retired-capacity-blocked" }),
                definitions: [successorDefinition],
            },
        });
        expect(capacityAdmission.results).toEqual([{
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        }]);

        await expect(claimAutomationRun({
            accountId: ACCOUNT_ID,
            machineId: MACHINE_ID,
            leaseDurationMs: 30_000,
            expectedTriggerKind: "pluginEvent",
        })).resolves.toMatchObject({
            run: { id: leasedRunId, state: "claimed", claimedByMachineId: MACHINE_ID, attempt: 2 },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: leasedRunId },
            select: { state: true, errorCode: true, claimedByMachineId: true, leaseExpiresAt: true },
        })).resolves.toEqual({
            state: "claimed",
            errorCode: null,
            claimedByMachineId: MACHINE_ID,
            leaseExpiresAt: expect.any(Date),
        });

        const stillAtCapacity = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "retired-capacity-released" }),
                definitions: [successorDefinition],
            },
        });
        expect(stillAtCapacity.results).toEqual([{
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        }]);
    });

    it("retains admitted Event and Conversation work when disabling their Automation", async () => {
        await seed();
        await db.automation.create({
            data: {
                id: SECOND_AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Capacity successor definition",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: strictEventDefinitionRecipe({ prompt: "frozen capacity successor" }),
                templateVersion: 1,
                triggers: { create: {
                    id: `${SECOND_AUTOMATION_ID}-trigger`, kind: "pluginEvent", enabled: true, revision: 1,
                    eventPluginId: PLUGIN_ID, eventLocalId: EVENT_LOCAL_ID,
                    sourceSelectorId: SECOND_SOURCE_SELECTOR_ID, sourceContractVersion: 1,
                    observationTransport: "checkpointedPull", watcherMachineId: MACHINE_ID,
                    watcherMachineInstallationId: MACHINE_INSTALLATION_ID, watcherPluginId: PLUGIN_ID,
                    watcherMaterializationId: MATERIALIZATION_ID,
                    definitionEnvelope: triggerDefinitionEnvelope({
                        automationId: SECOND_AUTOMATION_ID,
                        triggerId: `${SECOND_AUTOMATION_ID}-trigger`,
                        sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
                    }),
                } },
            },
        });
        const successorDefinition = {
            automationId: SECOND_AUTOMATION_ID,
            triggerId: `${SECOND_AUTOMATION_ID}-trigger`,
            triggerRevision: 1,
            sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
        };
        await db.automationAssignment.create({
            data: { automationId: SECOND_AUTOMATION_ID, machineId: MACHINE_ID, enabled: true },
        });
        const now = new Date();
        const dueAt = new Date(now.getTime() + 60 * 60 * 1_000);
        const disabledPluginEventRunId = "disabled-capacity-plugin-event";
        const disabledConversationRunId = "disabled-capacity-conversation";
        const disabledConversationEvidence = {
            v: 1 as const,
            kind: "conversation" as const,
            bindingId: "binding-disabled-capacity-conversation",
            occurrenceId: "disabled-capacity-conversation-occurrence",
            occurredAt: now.getTime(),
            caller: {
                pluginId: PLUGIN_ID,
                contributionLocalId: "github/observation-ingest-v1",
                machineId: MACHINE_ID,
            },
            input: { text: "capacity seed" },
            replyContextIdentity: "disabled-capacity-conversation-reply-context",
        };
        await db.automationRun.createMany({
            data: [
                pluginEventCapacityRunSeed({
                    id: disabledPluginEventRunId,
                    automationId: AUTOMATION_ID,
                    triggerId: TRIGGER_ID,
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                    occurrenceId: "disabled-capacity-plugin-event-occurrence",
                    scheduledAt: now,
                    dueAt,
                    prompt: "frozen disabled capacity seed",
                }),
                {
                    id: disabledConversationRunId,
                    automationId: AUTOMATION_ID,
                    accountId: ACCOUNT_ID,
                    state: "queued" as const,
                    causeKind: "conversation" as const,
                    causeOccurredAt: now,
                    occurrenceKey: "disabled-capacity-conversation-occurrence",
                    causeSourceSelectorId: null,
                    triggerEvidenceEnvelope: JSON.stringify({
                        t: "plain",
                        v: disabledConversationEvidence,
                    }),
                    executionInputEnvelope: frozenConversationRunExecutionInput({
                        evidence: disabledConversationEvidence,
                    }),
                    scheduledAt: now,
                    dueAt,
                },
            ],
        });

        const capacityAdmission = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "disabled-capacity-blocked" }),
                definitions: [successorDefinition],
            },
        });
        expect(capacityAdmission.results).toEqual([{
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        }]);

        await expect(setAutomationEnabled({
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
            enabled: false,
        })).resolves.toEqual(expect.objectContaining({ enabled: false }));
        await expect(db.automationRun.findMany({
            where: { id: { in: [disabledPluginEventRunId, disabledConversationRunId] } },
            select: { id: true, state: true, finishedAt: true },
        })).resolves.toEqual(expect.arrayContaining([
            {
                id: disabledPluginEventRunId,
                state: "queued",
                finishedAt: null,
            },
            {
                id: disabledConversationRunId,
                state: "queued",
                finishedAt: null,
            },
        ]));

        const retainedCapacityAdmission = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input({ occurrenceId: "disabled-capacity-released" }),
                definitions: [successorDefinition],
            },
        });
        expect(retainedCapacityAdmission.results).toEqual([{
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        }]);
    });

    it("admits and rejoins Event occurrences beyond the former Account capacity without counting occupancy", async () => {
        await seed();
        const now = new Date();
        const retainedCount = 10_001; // Exceeds the removed 10,000-Run admission ceiling.
        await db.automationRun.createMany({ data: Array.from({ length: retainedCount }, (_, index) =>
            pluginEventCapacityRunSeed({ id: 'uncapped-event-' + index, automationId: AUTOMATION_ID,
                triggerId: TRIGGER_ID, sourceSelectorId: SOURCE_SELECTOR_ID, occurrenceId: 'uncapped-seed-' + index,
                scheduledAt: now, dueAt: now })) });
        const counts: string[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'AutomationRun' && request.action === 'aggregate') counts.push(request.action);
        } });
        try {
            const request = { ...input({ occurrenceId: 'uncapped-next' }), definitions: [input().definitions[0]!, input().definitions[0]!] };
            const result = await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: request });
            expect(result.results).toEqual([
                { kind: 'admitted', runId: expect.any(String), checkpointSafe: true },
                { kind: 'admitted', runId: expect.any(String), checkpointSafe: true },
            ]);
            const runId = (result.results[0] as { runId: string }).runId;
            expect(result.results[1]).toMatchObject({ runId });
            await expect(admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: request })).resolves.toEqual({ results: [
                { kind: 'rejoined', runId, checkpointSafe: true }, { kind: 'rejoined', runId, checkpointSafe: true },
            ] });
            expect(counts).toEqual([]);
        } finally { stop(); }
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(retainedCount + 1);
    });

    it("holds the source position while one of two Workflows waits for a free Run place", async () => {
        await seed();
        await db.automationTrigger.create({
            data: {
                id: SECOND_TRIGGER_ID,
                automationId: AUTOMATION_ID,
                kind: "pluginEvent",
                enabled: true,
                revision: 1,
                eventPluginId: PLUGIN_ID,
                eventLocalId: EVENT_LOCAL_ID,
                sourceSelectorId: SOURCE_SELECTOR_ID,
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                watcherMachineId: MACHINE_ID,
                watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
                watcherPluginId: PLUGIN_ID,
                watcherMaterializationId: MATERIALIZATION_ID,
                definitionEnvelope: triggerDefinitionEnvelope({
                    triggerId: SECOND_TRIGGER_ID,
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                }),
            },
        });
        const savedPlansConfig = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1);
        try {
            // The Free plan runs three at once. Two earlier events leave one place.
            for (const occurrenceId of ["earlier-1", "earlier-2"]) {
                await expect(admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: input({ occurrenceId }) }))
                    .resolves.toMatchObject({ results: [{ kind: "admitted" }] });
            }
            const shared = {
                ...input({ occurrenceId: "one-place-left" }),
                definitions: [input().definitions[0]!, {
                    automationId: AUTOMATION_ID,
                    triggerId: SECOND_TRIGGER_ID,
                    triggerRevision: 1,
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                }],
            };
            const first = await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: shared });
            expect(first.results).toEqual([
                { kind: "admitted", runId: expect.any(String), checkpointSafe: true },
                { kind: "blocked", reason: "capacity", checkpointSafe: false },
            ]);
            for (let retry = 0; retry < 2; retry += 1) {
                await expect(admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: shared })).resolves.toEqual({
                    results: [
                        { kind: "rejoined", runId: (first.results[0] as { runId: string }).runId, checkpointSafe: true },
                        { kind: "blocked", reason: "capacity", checkpointSafe: false },
                    ],
                });
            }
            await expect(listAutomationTriggerDispositionsInSnapshot(db, {
                accountId: ACCOUNT_ID, triggerId: SECOND_TRIGGER_ID,
            })).resolves.toEqual([expect.objectContaining({
                disposition: "source_unavailable", reasonCode: "concurrentRunLimitReached",
            })]);
            const startedRunId = (first.results[0] as { runId: string }).runId;

            await db.automationRun.updateMany({
                where: { accountId: ACCOUNT_ID, id: { not: startedRunId } },
                data: { state: "succeeded", finishedAt: new Date() },
            });
            const repeated = await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: shared });
            expect(repeated.results).toEqual([
                { kind: "rejoined", runId: startedRunId, checkpointSafe: true },
                { kind: "admitted", runId: expect.any(String), checkpointSafe: true },
            ]);
            await expect(admitAutomationEventV1({ accountId: ACCOUNT_ID, caller, input: shared })).resolves.toEqual({
                results: [
                    { kind: "rejoined", runId: startedRunId, checkpointSafe: true },
                    { kind: "rejoined", runId: (repeated.results[1] as { runId: string }).runId, checkpointSafe: true },
                ],
            });
            await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(4);
        } finally {
            if (savedPlansConfig === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = savedPlansConfig;
        }
    });

    it("records unreadable Account Run limits once and admits the same event when limits recover", async () => {
        await seed();
        const publish = () => admitAutomationEventV1({
            accountId: ACCOUNT_ID, caller, input: input({ occurrenceId: "unreadable-run-limits" }),
        });
        const savedPlansConfig = process.env.HAPPIER_PLANS__CONFIG;
        process.env.HAPPIER_PLANS__CONFIG = "{invalid";
        try {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                await expect(publish()).resolves.toEqual({
                    results: [{ kind: "blocked", reason: "temporarilyUnavailable", checkpointSafe: false }],
                });
            }
            await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
                .resolves.toEqual([expect.objectContaining({ disposition: "source_unavailable", reasonCode: "planConfigUnavailable" })]);
        } finally {
            if (savedPlansConfig === undefined) delete process.env.HAPPIER_PLANS__CONFIG;
            else process.env.HAPPIER_PLANS__CONFIG = savedPlansConfig;
        }
        await expect(publish()).resolves.toEqual({
            results: [{ kind: "admitted", runId: expect.any(String), checkpointSafe: true }],
        });
    });

    it("rejoins an admitted Event occurrence while admitting a new matching trigger", async () => {
        await seed();
        await db.automationTrigger.create({
            data: {
                id: SECOND_TRIGGER_ID,
                automationId: AUTOMATION_ID,
                kind: "pluginEvent",
                enabled: true,
                revision: 1,
                eventPluginId: PLUGIN_ID,
                eventLocalId: EVENT_LOCAL_ID,
                sourceSelectorId: SOURCE_SELECTOR_ID,
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                watcherMachineId: MACHINE_ID,
                watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
                watcherPluginId: PLUGIN_ID,
                watcherMaterializationId: MATERIALIZATION_ID,
                definitionEnvelope: triggerDefinitionEnvelope({
                    triggerId: SECOND_TRIGGER_ID,
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                }),
            },
        });
        const rejoinInput = {
            ...input({ occurrenceId: "rejoin-at-capacity" }),
            definitions: [
                input().definitions[0]!,
                {
                    automationId: AUTOMATION_ID,
                    triggerId: SECOND_TRIGGER_ID,
                    triggerRevision: 1,
                    sourceSelectorId: SOURCE_SELECTOR_ID,
                },
            ],
        };
        const first = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: { ...rejoinInput, definitions: [rejoinInput.definitions[0]!] },
        });
        expect(first.results).toEqual([
            { kind: "admitted", runId: expect.any(String), checkpointSafe: true },
        ]);
        const admittedRunId = (first.results[0] as { runId: string }).runId;

        const replay = await admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: rejoinInput,
        });
        expect(replay.results).toEqual([
            { kind: "rejoined", runId: admittedRunId, checkpointSafe: true },
            { kind: "admitted", runId: expect.any(String), checkpointSafe: true },
        ]);
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } }))
            .resolves.toBe(2);
    });

    it.each(["plain", "e2ee"] as const)("settles a valid %s health observation without a recipe, assignment, or Run", async (mode) => {
        await seed({ healthObservation: true });
        const eventRef = HEALTH_CHECK_EVENT_REFS_V1.failed;
        const subject = { kind: "machineService" as const, machineId: MACHINE_ID, serviceId: "health-service" };
        const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
        const sourceConfig = HealthCheckSourceConfigV1ProtocolSchema.parse({
            v: 1,
            subject,
            checks: [{
                checkId: "http",
                kind: { pluginId: eventRef.pluginId, localId: "http" },
                binding: { kind: "healthCheck" },
                config: { endpoint: "http://127.0.0.1:8080/health", expectStatus: 200 },
                periodMs: 300_000,
                consecutiveFailuresBeforeAlerting: 1,
            }],
        });
        const e2ee = mode === "e2ee" ? await configureE2eeAccount() : null;
        const definition = {
            binding: {
                v: 1 as const,
                automationId: AUTOMATION_ID,
                triggerId: TRIGGER_ID,
                triggerRevision: 1,
                triggerKind: "pluginEvent" as const,
                eventRef,
                sourceSelectorId: SOURCE_SELECTOR_ID,
            },
            definition: {
                v: 1 as const,
                sourceInstanceId,
                sourceConfig,
                displayLabel: "Saved health check",
                filter: null,
                maximumObservationAgeMs: null,
            },
        };
        const envelope = e2ee
            ? sealAutomationTriggerDefinitionStoredEnvelopeV1({
                ...definition,
                mode: "e2ee",
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: e2ee.snapshot.material,
                randomBytes: (length) => new Uint8Array(length).fill(3),
            })
            : sealAutomationTriggerDefinitionStoredEnvelopeV1({ ...definition, mode: "plain" });
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: { templateCiphertext: JSON.stringify(AutomationObservationOnlyDefinitionV1Schema.parse({
                kind: "observationOnly", templateVersion: 1,
            })) },
        });
        await db.automationAssignment.deleteMany({ where: { automationId: AUTOMATION_ID } });
        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: { definitionEnvelope: JSON.stringify(envelope) },
        });
        // Raw producer shape from QA-M-NATIVE/r137-health-occurrence-approved.json;
        // watched identities and their source id are rebuilt for this fixture.
        const payload = { sourceInstanceId, subject, checkId: "http", transition: "failed", observedAt: 1_794_503_173_573 };
        const event = {
            ...input({
                occurrenceId: "2uoK1M72jwdUJTamycKdbd8LXdao9vh0kM5n9QDrd9s",
                occurredAt: 1_794_503_173_573,
                payload,
            }),
            eventRef,
            observationReceivedAt: 1_794_503_173_381,
        };
        const healthCaller = { ...caller, pluginId: eventRef.pluginId };
        const hostEvidence = e2ee
            ? encryptedHostEvidence({ ...e2ee, event, sourceInstanceId })
            : undefined;
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller: healthCaller,
            input: event,
            hostEvidence,
        })).resolves.toEqual({ results: [{ kind: "observed", checkpointSafe: true }] });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);

        const invalidEvent = {
            ...event,
            occurrenceId: "health-invalid-payload",
            payload: { ...payload, transition: "invalid" },
        };
        const invalidHostEvidence = e2ee
            ? encryptedHostEvidence({ ...e2ee, event: invalidEvent, sourceInstanceId })
            : undefined;
        // The trusted host owns private payload validation for E2EE Accounts.
        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller: healthCaller,
            input: invalidEvent,
            hostEvidence: invalidHostEvidence === undefined ? undefined : {
                ...invalidHostEvidence,
                definitions: invalidHostEvidence.definitions.map(item => ({
                    ...item,
                    outcome: { kind: "skipped", reason: "occurrenceRejected" },
                })),
            },
        })).resolves.toEqual({ results: [{ kind: "skipped", reason: "occurrenceRejected", checkpointSafe: true }] });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
    });

    it.each([
        ...["retry", "counts", "replacement", "alongside"].map(scenario => [scenario, "plain"] as const),
        ...(["plain", "e2ee"] as const).flatMap(mode => (["failed save", "pause with missed files"] as const).map(scenario => [scenario, mode] as const)),
    ])(
        "preserves real Folder Watch admission across %s (%s)", async (scenario, mode) => {
        const directoryPath = await mkdtemp(join(tmpdir(), "happier-folder-full-"));
        const eventRef = { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: FOLDER_FILE_ARRIVED_EVENT };
        const materialization = { pluginId: eventRef.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
        const folderCaller = { ...caller, pluginId: eventRef.pluginId };
        const controller = new AbortController();
        const signal = controller.signal;
        const initialFiles = ["a.pdf", "b.pdf", "c.pdf"];
        const attempts: Array<{ relativePath: string; triggerIds: string[]; results: readonly Readonly<{ kind: string; reason?: string }>[] }> = [];
        const checkpoints: unknown[] = [];
        const storedCheckpoints = new Map<string, unknown>();
        const actionErrors: unknown[] = [];
        let failSave = false;
        let failedSaves = 0;
        let now = Date.now();
        let retry: (() => void) | undefined;
        let invalidateCatalog: (() => void) | undefined;
        let adoptedInvalidate: (() => void) | undefined;
        let adoptedSecondTrigger = false;
        let nextWakeBatch = 0;
        let observer: Promise<void> | undefined;
        let releaseAfterAdmission = false;

        // Coalesce the native file settle notifications so this really is a three-file batch.
        let closedWatches = 0;
        const createWatcher = () => Object.assign(new EventEmitter(), { close() { closedWatches += 1; } });
        let watcher = createWatcher();
        const adapter = createFolderArrivalEventSourceAdapter(() => now, (_path, callback) => {
            if (typeof callback === "function") watcher.on("change", callback);
            return watcher as ReturnType<NonNullable<Parameters<typeof createFolderArrivalEventSourceAdapter>[1]>>;
        });
        const source = { ...adapter, subscribeWake: (wake: Parameters<NonNullable<typeof adapter.subscribeWake>>[0]) =>
            adapter.subscribeWake!(async sourceInstanceId => {
                if (nextWakeBatch > 0 && --nextWakeBatch > 0) return;
                await wake(sourceInstanceId);
            }) };
        const writeFiles = (names: readonly string[]) => Promise.all(names.map(name => writeFile(join(directoryPath, name), name)));
        const drop = async (names: readonly string[]) => {
            await writeFiles(names);
            nextWakeBatch = names.length;
            for (const name of names) watcher.emit("change", "rename", name);
        };
        const completeRuns = async () => {
            await db.automationRun.updateMany({
                where: { accountId: ACCOUNT_ID, state: { in: ["queued", "running"] } },
                data: { state: "succeeded", finishedAt: new Date() },
            });
        };
        const status = async (automationId = AUTOMATION_ID, triggerId = TRIGGER_ID) => {
            const automation = await getAutomation({ accountId: ACCOUNT_ID, automationId });
            if (!automation) throw new Error("Missing Folder Watch Workflow");
            return (await loadAutomationEventStatusProjections({ automations: [automation] })).get(triggerId)?.sourceStatus;
        };
        const readSourceHistory = async () => (await listAutomationTriggerDispositionsInSnapshot(db, {
            accountId: ACCOUNT_ID, triggerId: TRIGGER_ID,
        })).filter(row => row.disposition === "source_unavailable");
        const refreshCatalog = () => {
            adoptedInvalidate?.();
            invalidateCatalog!();
        };
        const toggle = async (enabled: boolean) => {
            await inTx(async tx => {
                await tx.automation.update({ where: { id: AUTOMATION_ID }, data: { enabled } });
                await incrementAutomationEventCatalogRevisionsTx(tx, [ACCOUNT_ID]);
            });
            refreshCatalog();
        };
        const admitted = (triggerId: string) => attempts.flatMap(attempt =>
            attempt.results.flatMap((result, index) =>
                result.kind === "admitted" && attempt.triggerIds[index] === triggerId ? [attempt.relativePath] : [],
            ),
        ).sort();
        const waitFor = async (expectation: () => unknown) => await vi.waitFor(() => {
            expect(actionErrors).toEqual([]);
            return expectation();
        }, { timeout: 2_500 });

        try {
            await writeFile(join(directoryPath, "before-setup.pdf"), "already present");
            const chosenMachine = { machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID };
            const setup = () => folderArrivalEventActions[FOLDER_WATCH_SETUP_ACTION_ID].run(
                { v: 1, machineId: MACHINE_ID, directoryPath, settleMs: 10 },
                { chosenMachine, signal } as PluginInvocationContext,
            );
            const configured = await setup();
            const savedDefinition = { eventRef, sourceInstanceId: configured.sourceInstanceId, sourceConfig: configured.sourceConfig };
            await seed({ ...savedDefinition, payloadSchema: FolderFileArrivedPayloadV1Schema.jsonSchema });
            const e2ee = mode === "e2ee" ? await configureE2eeAccount() : undefined;
            if (e2ee) {
                const seal = {
                    mode: "e2ee" as const, material: e2ee.snapshot.material,
                    writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: e2ee.accountScopedWriteV2At }),
                    randomBytes: tweetnacl.randomBytes,
                };
                await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        ...seal,
                        binding: { v: 1, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: 1,
                            sourceSelectorId: SOURCE_SELECTOR_ID, triggerKind: "pluginEvent", eventRef },
                        definition: { v: 1, sourceInstanceId: configured.sourceInstanceId, sourceConfig: configured.sourceConfig,
                            displayLabel: "Folder Watch", filter: null, maximumObservationAgeMs: null },
                    })),
                } });
                const fixture = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: directoryPath, prompt: "Review file" });
                if (fixture.workflow.t !== "plain") throw new Error("Expected a plain Workflow fixture");
                const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                    ...fixture, workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                        ...seal, kind: "automation_template_payload", payload: fixture.workflow.v,
                    }) },
                });
                if (recipe.kind !== "available") throw new Error("Expected a Workflow fixture");
                await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
                    templateCiphertext: recipe.serialized, targetType: null,
                } });
            }
            const manifest = readStoredPluginManifestV2(readIndexedBundledDeclarationManifest(new URL(
                "../../../../cli/assets/bundled-plugin-manifests/machine-services.json", import.meta.url,
            )), eventRef.pluginId);
            if (!manifest) throw new Error("Missing Machine Services declaration");
            await db.accountPluginRelease.updateMany({
                where: { accountId: ACCOUNT_ID, pluginId: eventRef.pluginId },
                data: { normalizedManifest: { ...manifest, version: PLUGIN_VERSION } },
            });
            vi.stubEnv("HAPPIER_PLANS__CONFIG", JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1));

            const sources = await loadCurrentAutomationAdmissionSources();
            const adopted = sources.createAdoptedDefinitionSet({
                credentials: { token: "test-token", encryption: e2ee?.snapshot.material ?? null },
                caller: materialization,
                occurrenceId: folderCaller.occurrenceId,
                sourceCustody: folderCaller.sourceCustody,
                transport: { kind: "checkpointedPull" },
                occurrenceSignal: signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async ({ input }: DynamicRecord) => {
                    const page = await readAutomationEventStoredDefinitionsV1({ accountId: ACCOUNT_ID, caller: folderCaller, input });
                    return Object.defineProperty(page, sources.workflowSubjectIndexSupport, { value: true });
                },
                resolveAccountEncryptionCurrentness: async (): Promise<AccountEncryptionCurrentnessResponse> => {
                    const account = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true, updatedAt: true } });
                    return { mode, version: account.seq, updatedAt: account.updatedAt.getTime(),
                        signingKeyFingerprint: null, contentKeyFingerprint: e2ee?.accountCurrentness.contentKeyFingerprint ?? null,
                        accountScopedWriteV2At: e2ee?.accountScopedWriteV2At ?? null,
                        recipientEnvelopeReadiness: { status: "available" } };
                },
                resolveAccountEncryptionMaterial: async () => e2ee?.snapshot ?? null,
            });
            await expect(adopted.refresh()).resolves.toMatchObject({ kind: "adopted" });
            adoptedInvalidate = () => adopted.invalidate?.();
            const context = {
                plugin: { id: eventRef.pluginId, version: PLUGIN_VERSION },
                materialization, signal, services: {
                    events: { host: { subscribe(_scope: unknown, notify: (event: unknown) => void) {
                        invalidateCatalog = () => notify({ payload: { definitionsChanged: true } });
                        return { dispose() {} };
                    } } },
                    storage: {
                        daemon: {
                            get: async (key: string) => storedCheckpoints.get(key) ?? null,
                            async set(key: string, value: unknown) {
                                if (failSave) {
                                    failSave = false;
                                    failedSaves += 1;
                                    throw new Error("Folder checkpoint write failed");
                                }
                                storedCheckpoints.set(key, value);
                                checkpoints.push(value);
                            },
                            async delete(key: string) {
                                storedCheckpoints.delete(key);
                            },
                        },
                        account: { kv: { get: async () => null } },
                    },
                    actions: {
                        getCurrentExecutionRouting: async () => ({ machineId: MACHINE_ID, serverIdentityId: SERVER_IDENTITY_ID }),
                        async execute(id: string, raw: unknown) {
                            try {
                                if (id === "automation.event.sources.list") {
                                    const page = await adopted.listPublicProjection({
                                        accountId: ACCOUNT_ID, input: AutomationEventSourcesListInputV1Schema.parse(raw), signal,
                                    });
                                    if (page.kind === "page" && page.definitions.some(item => item.triggerId === SECOND_TRIGGER_ID)) {
                                        adoptedSecondTrigger = true;
                                    }
                                    return page;
                                }
                                if (id === "automation.event.source.status.report") {
                                    return await reportAutomationEventSourceStatusV1({ accountId: ACCOUNT_ID, caller: folderCaller, input: raw });
                                }
                                if (id !== "automation.event.admit") throw new Error(`Unexpected Folder Watch Action: ${id}`);
                                const request = AutomationEventAdmitInputV1Schema.parse(raw);
                                const results = [];
                                if (e2ee) {
                                    const requests = await adopted.prepareAdmission({
                                        accountId: ACCOUNT_ID,
                                        caller: { pluginId: folderCaller.pluginId, occurrenceId: folderCaller.occurrenceId,
                                            sourceCustody: folderCaller.sourceCustody, materialization },
                                        input: request, randomBytes: tweetnacl.randomBytes,
                                    });
                                    if (!requests) throw new Error("Expected a prepared Folder Watch admission");
                                    for await (const prepared of requests) {
                                        const body = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse(prepared);
                                        if ("input" in body) throw new Error("Expected encrypted Folder Watch evidence");
                                        results.push(...(await admitAutomationEventV1Impl({ accountId: ACCOUNT_ID, caller: folderCaller, request: body })).results);
                                    }
                                } else {
                                    results.push(...(await admitAutomationEventV1({ accountId: ACCOUNT_ID, caller: folderCaller, input: raw })).results);
                                }
                                const result = { results };
                                const payload = FolderFileArrivedPayloadV1Schema.parse(request.payload);
                                attempts.push({ relativePath: payload.relativePath, triggerIds: request.definitions.map(item => item.triggerId),
                                    results: result.results });
                                if (releaseAfterAdmission) await completeRuns();
                                return result;
                            } catch (error) {
                                // A status in flight while the old Workflow is turned off can
                                // legitimately lose its Home currentness check.
                                if (!(scenario === "replacement" && id === "automation.event.source.status.report"
                                    && error instanceof AutomationEventSourceStatusReportError && error.code === "definition_not_current")) {
                                    actionErrors.push(error);
                                }
                                throw error;
                            }
                        },
                    },
                },
            } as unknown as BackgroundServiceContext;
            observer = runCheckpointedPluginEventObserverV1({ context, source, now: () => now,
                sleep: async (delay, waiting) => await new Promise<void>(resolve => {
                    const cancel = () => { retry = undefined; resolve(); };
                    waiting.addEventListener("abort", cancel, { once: true });
                    retry = () => {
                        waiting.removeEventListener("abort", cancel);
                        retry = undefined;
                        now += delay;
                        resolve();
                    };
                }),
            });
            await waitFor(() => expect(checkpoints).toHaveLength(1));
            expect(attempts).toEqual([]);
            await drop(["control.pdf"]);
            await waitFor(() => expect(checkpoints).toHaveLength(2));
            expect(admitted(TRIGGER_ID)).toEqual(["control.pdf"]);
            expect(await status()).toMatchObject({ observedCount: 1, admittedCount: 1 });

            if (scenario === "failed save") {
                failSave = true;
                await drop(initialFiles.slice(0, 2));
                await waitFor(() => expect(failedSaves).toBe(1));
                await waitFor(() => expect(retry).toBeDefined());
                const waitingToRetry = { state: "backingOff", code: "Error", nextRetryAt: expect.any(Number) };
                await expect(status()).resolves.toMatchObject(waitingToRetry);
                expect(checkpoints).toHaveLength(2);
                failSave = true;
                retry!();
                await waitFor(() => expect(failedSaves).toBe(2));
                await waitFor(() => expect(retry).toBeDefined());
                expect(checkpoints).toHaveLength(2);
                await expect(status()).resolves.toMatchObject(waitingToRetry);
                retry!();
                await waitFor(() => expect(checkpoints).toHaveLength(3));
                expect(attempts.map(attempt => attempt.relativePath).sort()).toEqual(["a.pdf", "b.pdf", "control.pdf"]);
                await waitFor(async () => expect(await status()).toMatchObject({
                    state: "observing", code: null, nextRetryAt: null, observedCount: 3, admittedCount: 3,
                }));
                await expect(readSourceHistory()).resolves.toEqual([]);
                expect(retry).toBeUndefined();
                await completeRuns();
                await drop(["d.pdf"]);
                await waitFor(() => expect(checkpoints).toHaveLength(4));
                expect(admitted(TRIGGER_ID)).toEqual(["a.pdf", "b.pdf", "control.pdf", "d.pdf"]);
                failSave = true;
                await drop(["e.pdf"]);
                await waitFor(() => expect(failedSaves).toBe(3));
                await waitFor(() => expect(retry).toBeDefined());
                await drop(["during-retry.pdf"]);
                await waitFor(() => expect(checkpoints).toHaveLength(6));
                expect(attempts.map(attempt => attempt.relativePath).sort()).toEqual([
                    "a.pdf", "b.pdf", "control.pdf", "d.pdf", "during-retry.pdf", "e.pdf",
                ]);
                await waitFor(async () => expect(await status()).toMatchObject({
                    state: "observing", code: null, nextRetryAt: null, observedCount: 6, admittedCount: 6,
                }));
                await completeRuns();

                const stoppedWatcher = watcher;
                await rename(directoryPath, directoryPath + "-offline");
                stoppedWatcher.emit("close");
                watcher = createWatcher();
                await waitFor(() => expect(retry).toBeDefined());
                await expect(status()).resolves.toMatchObject({ state: "attention", code: "watcher_error" });
                await expect(readSourceHistory()).resolves.toEqual([
                    expect.objectContaining({ reasonCode: "watcher_error" }),
                ]);
                await mkdir(directoryPath);
                await writeFiles(["offline-a.pdf", "offline-b.pdf"]);
                now += 1;
                retry!();
                await waitFor(() => expect(checkpoints).toHaveLength(7));
                await waitFor(async () => expect(await status()).toMatchObject({ state: "observing", code: null, nextRetryAt: null }));
                const outage = await readSourceHistory();
                expect(outage.map(row => row.reasonCode).sort()).toEqual(["observation_gap", "watcher_error"]);
                await drop(["reconnected.pdf"]);
                await waitFor(() => expect(checkpoints).toHaveLength(8));
                expect(admitted(TRIGGER_ID)).toEqual([
                    "a.pdf", "b.pdf", "control.pdf", "d.pdf", "during-retry.pdf", "e.pdf", "reconnected.pdf",
                ]);
                await expect(readSourceHistory()).resolves.toEqual(outage);
                return;
            }

            if (scenario === "pause with missed files") {
                await toggle(false);
                await waitFor(() => expect(closedWatches).toBe(1));
                expect(storedCheckpoints.size).toBe(0);
                await writeFiles(["paused-a.pdf", "paused-b.pdf"]);
                await expect(readSourceHistory()).resolves.toEqual([]);
                watcher = createWatcher();
                now += 1;
                await toggle(true);
                await waitFor(() => expect(checkpoints).toHaveLength(3));
                await waitFor(async () => expect(await status()).toMatchObject({ state: "observing", code: null }));
                await expect(readSourceHistory()).resolves.toEqual([]);
                expect(attempts.map(attempt => attempt.relativePath)).toEqual(["control.pdf"]);
                expect(admitted(TRIGGER_ID)).toEqual(["control.pdf"]);

                await drop(["resumed.pdf"]);
                await waitFor(() => expect(checkpoints).toHaveLength(4));
                expect(admitted(TRIGGER_ID)).toEqual(["control.pdf", "resumed.pdf"]);
                await expect(readSourceHistory()).resolves.toEqual([]);
                return;
            }

            // The Free plan allows three active Runs. The control file has taken
            // the first place; these earlier Runs occupy the other two.
            const scheduledAt = new Date();
            await db.automationRun.createMany({ data: ["already-running-1", "already-running-2"].map(id =>
                pluginEventCapacityRunSeed({ id, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID,
                    sourceSelectorId: SOURCE_SELECTOR_ID, occurrenceId: id, scheduledAt, dueAt: scheduledAt })) });
            await drop(initialFiles);
            await waitFor(() => expect(attempts.at(-1)?.results).toEqual([
                { kind: "blocked", reason: "capacity", checkpointSafe: false },
            ]));
            await waitFor(async () => expect(await status()).toMatchObject({ code: "capacityBlocked", observedCount: 2, admittedCount: 1 }));
            expect(checkpoints).toHaveLength(2);
            await completeRuns();

            if (scenario === "retry") {
                await waitFor(() => expect(retry).toBeDefined());
                retry!();
                await waitFor(() => expect(checkpoints).toHaveLength(3));
                expect(admitted(TRIGGER_ID)).toEqual([...initialFiles, "control.pdf"]);
                expect(await status()).toMatchObject({ observedCount: 4, admittedCount: 4 });
                expect(retry).toBeUndefined();
                return;
            }

            releaseAfterAdmission = true;
            if (scenario === "replacement" || scenario === "alongside") {
                const configuredNext = await setup();
                expect(configuredNext.sourceInstanceId).toBe(configured.sourceInstanceId);
                await inTx(async tx => {
                    if (scenario === "replacement") await tx.automation.update({ where: { id: AUTOMATION_ID }, data: { enabled: false } });
                    await tx.automation.create({ data: {
                        id: SECOND_AUTOMATION_ID, accountId: ACCOUNT_ID, name: "New Folder Workflow", enabled: true,
                        targetType: "new_session", templateVersion: 1,
                        templateCiphertext: strictEventDefinitionRecipe({ prompt: "New Folder Workflow" }),
                        triggers: { create: {
                            id: SECOND_TRIGGER_ID, kind: "pluginEvent", enabled: true, revision: 1,
                            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
                            sourceContractVersion: 1, observationTransport: "checkpointedPull", watcherMachineId: MACHINE_ID,
                            watcherMachineInstallationId: MACHINE_INSTALLATION_ID, watcherPluginId: eventRef.pluginId,
                            watcherMaterializationId: MATERIALIZATION_ID,
                            definitionEnvelope: triggerDefinitionEnvelope({ ...savedDefinition, automationId: SECOND_AUTOMATION_ID,
                                triggerId: SECOND_TRIGGER_ID, sourceSelectorId: SECOND_SOURCE_SELECTOR_ID,
                                sourceInstanceId: configuredNext.sourceInstanceId, sourceConfig: configuredNext.sourceConfig }),
                        } },
                        assignments: { create: { enabled: true, machineId: MACHINE_ID } },
                    } });
                    await incrementAutomationEventCatalogRevisionsTx(tx, [ACCOUNT_ID]);
                });
                adopted.invalidate?.();
                invalidateCatalog!();
                await waitFor(() => expect(adoptedSecondTrigger).toBe(true));
            }
            await drop(["d.pdf"]);
            const currentTrigger = scenario === "replacement" ? SECOND_TRIGGER_ID : TRIGGER_ID;
            await waitFor(() => expect(admitted(currentTrigger)).toContain("d.pdf"));
            if (scenario === "replacement" || scenario === "alongside") {
                await waitFor(() => expect(admitted(SECOND_TRIGGER_ID)).toContain("d.pdf"));
                expect(admitted(SECOND_TRIGGER_ID)).toEqual(["d.pdf"]);
                await waitFor(async () => expect(await status(SECOND_AUTOMATION_ID, SECOND_TRIGGER_ID))
                    .toMatchObject({ observedCount: 1, admittedCount: 1 }));
            }
            if (scenario !== "replacement") {
                expect(admitted(TRIGGER_ID)).toEqual([...initialFiles, "control.pdf", "d.pdf"]);
                await waitFor(async () => expect(await status()).toMatchObject({ observedCount: 5, admittedCount: 5 }));
            } else {
                expect(admitted(TRIGGER_ID)).toEqual(["control.pdf"]);
            }
        } finally {
            controller.abort();
            await observer;
            vi.unstubAllEnvs();
            await rm(directoryPath, { recursive: true, force: true });
            if (scenario === "failed save") await rm(directoryPath + "-offline", { recursive: true, force: true });
        }
    }, 30_000);

    it("admits one Run for a folder arrival edited after a failed checkpoint save", async () => {
        const directory = await mkdtemp(join(tmpdir(), "happier-folder-admission-"));
        const directoryPath = join(directory, "watched");
        const eventRef = { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: FOLDER_FILE_ARRIVED_EVENT };
        const sourceInstanceId = randomUUID();
        const definition = {
            ...input().definitions[0]!,
            eventRef, sourceInstanceId, sourceContractVersion: 1,
            sourceConfig: { v: 1, machineId: MACHINE_ID, directoryPath, settleMs: 10 },
            observationTransport: {
                kind: "checkpointedPull" as const,
                watcherMaterializationRef: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: eventRef.pluginId },
            },
            filter: null, maximumObservationAgeMs: null,
        };
        let retained: unknown = null;
        const save = vi.fn(async (_key: string, value: unknown) => { retained = value; });
        const context = {
            signal: new AbortController().signal,
            services: {
                storage: { daemon: { get: async () => retained, set: save }, account: { kv: { get: async () => null } } },
                actions: { getCurrentExecutionRouting: async () => ({ machineId: MACHINE_ID, serverIdentityId: SERVER_IDENTITY_ID }) },
            },
        };
        const watcher = Object.assign(new EventEmitter(), { close() {} });
        const adapter = createFolderArrivalEventSourceAdapter(Date.now, (_path, callback) => {
            if (typeof callback === "function") watcher.on("change", callback);
            return watcher as ReturnType<NonNullable<Parameters<typeof createFolderArrivalEventSourceAdapter>[1]>>;
        });
        const wake = vi.fn(async () => {});
        const subscription = adapter.subscribeWake!(wake);
        const attempt = {
            context: context as unknown as Parameters<typeof adapter.observe>[0]["context"],
            definition, definitions: [definition], source: adapter.decode(definition)!, isCurrent: async () => true,
        };
        const countRuns = () => db.automationRun.count({ where: { automationId: AUTOMATION_ID } });
        const filename = "invoice.pdf";
        const admit = async () => {
            const result = await adapter.observe(attempt);
            expect(result.observations).toHaveLength(1);
            const { eventRef, occurrenceId, occurredAt, observationReceivedAt, payload } = result.observations[0]!;
            const admission = await admitAutomationEventV1({
                accountId: ACCOUNT_ID, caller: { ...caller, pluginId: eventRef.pluginId },
                input: { ...input({ occurrenceId, occurredAt, payload }), eventRef, observationReceivedAt },
            });
            expect(admission.results[0]).toMatchObject({ checkpointSafe: true });
            return result.checkpoint!;
        };
        try {
            await seed({ eventRef, sourceInstanceId, payloadSchema: FolderFileArrivedPayloadV1Schema.jsonSchema });
            await mkdir(directoryPath);
            const baseline = await adapter.observe(attempt);
            await adapter.save({ ...attempt, checkpoint: baseline.checkpoint! });
            await writeFile(join(directoryPath, filename), "first");
            watcher.emit("change", "rename", filename);
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1));
            const checkpoint = await admit();
            expect(await countRuns()).toBe(1);
            save.mockRejectedValueOnce(new Error("checkpoint write failed"));
            await expect(adapter.save({ ...attempt, checkpoint })).rejects.toThrow("checkpoint write failed");

            await writeFile(join(directoryPath, filename), "first, edited in place");
            watcher.emit("change", "change", filename);
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
            await adapter.save({ ...attempt, checkpoint: await admit() });
            expect(await countRuns()).toBe(1);
            const edit = await adapter.observe(attempt);
            expect(edit.observations).toEqual([]);
            if (edit.checkpoint) await adapter.save({ ...attempt, checkpoint: edit.checkpoint });

            const replacement = join(directory, "replacement");
            await writeFile(replacement, "different file");
            const wakesBeforeReplacement = wake.mock.calls.length;
            await rename(replacement, join(directoryPath, filename));
            watcher.emit("change", "rename", filename);
            await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(wakesBeforeReplacement + 1));
            await adapter.save({ ...attempt, checkpoint: await admit() });
            expect(await countRuns()).toBe(2);
        } finally {
            subscription.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it("saves an exact Environment deployment listener through the real trigger validator", async () => {
        await seed({ healthObservation: true });
        const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed;
        const setupId = `${eventRef.localId}/setup`;
        const base = releaseFacts({ healthObservation: true });
        const manifest = readStoredPluginManifestV2(readIndexedBundledDeclarationManifest(new URL(
            "../../../../cli/assets/bundled-plugin-manifests/machine-services.json", import.meta.url,
        )), eventRef.pluginId);
        if (!manifest) throw new Error("Expected the generated Machine services manifest");
        const release = normalizePluginReleaseFactsV1({ ...base, normalizedManifest: {
            ...base.normalizedManifest, contributes: {
                actions: manifest.contributes.actions?.filter(action => action.id === setupId),
                events: manifest.contributes.events?.filter(event => event.id === eventRef.localId),
            },
        } });
        await db.accountPluginRelease.update({
            where: { accountId_pluginId_version: { accountId: ACCOUNT_ID, pluginId: eventRef.pluginId, version: PLUGIN_VERSION } },
            data: { normalizedManifest: release.normalizedManifest },
        });
        const automation = await createAutomation({ accountId: ACCOUNT_ID, input: {
            automationId: randomUUID(), name: "Selected deployment", enabled: true, triggers: [], assignments: [],
            observationOnly: { kind: "observationOnly", templateVersion: 1 },
        } });
        const subject = { kind: "environment" as const, serverId: SERVER_IDENTITY_ID, environmentId: "selected-environment" };
        const trigger = { kind: "pluginEvent", enabled: true, eventRef,
            sourceInstanceId: "deployment:selected-environment", sourceContractVersion: 1,
            sourceConfig: DeploymentReceiptEventSourceConfigV1Schema.parse({ v: 1, serverId: subject.serverId,
                environmentId: subject.environmentId, observingSince: 1_794_503_170_000 }),
            displayLabel: "Selected Environment", filter: null, maximumObservationAgeMs: null,
            observationTransport: { kind: "checkpointedPull", watcherMaterializationRef: {
                machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID, pluginId: eventRef.pluginId,
            } },
        };
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        try {
            const create = (selected?: typeof subject) => app.inject({ method: "POST",
                url: `/v3/automations/${automation.id}/triggers`, headers: { "x-test-user-id": ACCOUNT_ID },
                payload: { triggerId: randomUUID(), trigger: { ...trigger, ...(selected ? { subject: selected } : {}) } },
            });
            const any = await create();
            expect(any.statusCode, any.body).toBe(200);
            const exact = await create(subject);
            expect(exact.statusCode, exact.body).toBe(200);
            const retained = await db.automationTrigger.findFirstOrThrow({ where: { automationId: automation.id,
                eventLocalId: eventRef.localId, subjectKind: "environment" } });
            expect(JSON.parse(retained.definitionEnvelope!)).toMatchObject({ t: "plain", v: { definition: { subject } } });
        } finally { await app.close(); }
    });

    it.each(["plain", "e2ee"] as const)("reopens History with distinct Project and filter exclusions (%s)", async mode => {
        const eventRef = { pluginId: MACHINE_SERVICES_PLUGIN_ID, localId: "project-script-failed" };
        const { createAdoptedDefinitionSet } = await loadCurrentAutomationAdmissionSources();
        const manifest = readStoredPluginManifestV2(readIndexedBundledDeclarationManifest(new URL(
            "../../../../cli/assets/bundled-plugin-manifests/machine-services.json", import.meta.url,
        )), eventRef.pluginId);
        if (!manifest) throw new Error("Missing the Machine services declaration");
        const event = manifest.contributes.events?.find(candidate => candidate.id === eventRef.localId);
        if (!event) throw new Error("Missing the Project script failure declaration");
        const setupId = `${eventRef.localId}/setup`;
        const base = releaseFacts({ eventRef });
        const release = normalizePluginReleaseFactsV1({ ...base, normalizedManifest: {
            ...base.normalizedManifest, contributes: {
                actions: manifest.contributes.actions?.filter(action => action.id === setupId), events: [event],
            },
        } });
        await seed({ eventRef });
        await db.accountPluginRelease.update({
            where: { accountId_pluginId_version: { accountId: ACCOUNT_ID, pluginId: eventRef.pluginId, version: PLUGIN_VERSION } },
            data: { normalizedManifest: release.normalizedManifest },
        });
        const keyPair = installationKeyPairFixture();
        await db.machine.update({ where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });

        const selectedProject = "private-selected-project";
        const otherProject = "private-other-project";
        const otherProjectOperation = "private-other-project-operation";
        const matchingOperation = "private-matching-operation";
        const secondRuleOperation = "private-second-rule-operation";
        const source = { eventRef, sourceContractVersion: 1, sourceInstanceId: "selected-machine-project-events",
            sourceConfig: { v: 1, serverId: SERVER_IDENTITY_ID, machineId: MACHINE_ID } } as const;
        const selector = { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: 1, sourceSelectorId: SOURCE_SELECTOR_ID };
        const e2ee = mode === "e2ee" ? await configureE2eeAccount() : undefined;
        const storage = e2ee ? {
            mode: "e2ee" as const, material: e2ee.snapshot.material,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: e2ee.accountScopedWriteV2At }),
            randomBytes: tweetnacl.randomBytes,
        } : { mode: "plain" as const };
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                ...storage,
                binding: { v: 1, ...selector, triggerKind: "pluginEvent", eventRef },
                definition: {
                    v: 1, sourceInstanceId: source.sourceInstanceId, sourceConfig: source.sourceConfig, displayLabel: "Selected Project",
                    subject: { kind: "project", serverId: SERVER_IDENTITY_ID, projectKey: selectedProject },
                    filter: { v: 1, all: [
                        { op: "in", field: "/operationId", values: [otherProjectOperation, matchingOperation, secondRuleOperation] },
                        { op: "in", field: "/operationId", values: [otherProjectOperation, matchingOperation] },
                    ] },
                    maximumObservationAgeMs: null,
                },
            })),
        } });
        const workflow = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Investigate failure" });
        if (workflow.workflow.t !== "plain") throw new Error("Expected a plain Workflow fixture");
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2(storage.mode === "e2ee" ? {
            ...workflow, workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                ...storage, kind: "automation_template_payload", payload: workflow.workflow.v,
            }) },
        } : workflow);
        if (recipe.kind !== "available") throw new Error("Invalid Workflow recipe");
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { templateCiphertext: recipe.serialized, targetType: null } });

        const materialization = { pluginId: eventRef.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
        const actionCaller = { pluginId: eventRef.pluginId, occurrenceId: caller.occurrenceId, sourceCustody: caller.sourceCustody, materialization };
        const app = createAuthenticatedTestApp();
        registerAutomationEventRoutes(app as never);
        registerWorkflowRunStorageRoutes(app);
        const headers = { "x-test-user-id": ACCOUNT_ID };
        const injectSigned = async (path: string, body: unknown) => {
            const response = await app.inject({ method: "POST", url: path, headers: {
                ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({ body, keyPair, path }),
            }, payload: body });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const emitUpdate = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => {});
        try {
            const adopted = createAdoptedDefinitionSet({
                credentials: { token: "test-token", encryption: e2ee?.snapshot.material ?? { type: "legacy", secret: new Uint8Array(32) } },
                caller: materialization,
                occurrenceId: caller.occurrenceId,
                sourceCustody: caller.sourceCustody,
                transport: { kind: "checkpointedPull" },
                occurrenceSignal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async ({ input, caller }: DynamicRecord) => injectSigned(
                    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
                    AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({ v: 1, caller, input }),
                ),
                resolveAccountEncryptionCurrentness: async (): Promise<AccountEncryptionCurrentnessResponse> => {
                    const account = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID },
                        select: { seq: true, updatedAt: true } });
                    return { mode, version: account.seq, updatedAt: account.updatedAt.getTime(),
                        signingKeyFingerprint: null, contentKeyFingerprint: e2ee?.accountCurrentness.contentKeyFingerprint ?? null,
                        accountScopedWriteV2At: e2ee?.accountScopedWriteV2At ?? null, recipientEnvelopeReadiness: { status: "available" } };
                },
                resolveAccountEncryptionMaterial: async () => e2ee?.snapshot ?? null,
            });
            await expect(adopted.refresh()).resolves.toMatchObject({ kind: "adopted" });
            const deliver = async (projectId: string, operationId: string) => {
                const occurredAt = 1_795_779_223_421;
                const observation = projectMachineServiceObservationForSource({
                    kind: "projectScriptFailed", serverId: SERVER_IDENTITY_ID, machineId: MACHINE_ID, occurredAt,
                    settlement: { project: { serverId: SERVER_IDENTITY_ID, projectId }, operationId,
                        errorCode: "project_command_step_failed" },
                }, source, occurredAt + 1);
                if (!observation) throw new Error("Expected the real Project script failure observation");
                const requests = await adopted.prepareAdmission({
                    accountId: ACCOUNT_ID, caller: actionCaller, randomBytes: tweetnacl.randomBytes,
                    input: { ...projectNativeEventObservationAdmissionInput(observation), definitions: [selector] },
                });
                if (!requests) throw new Error("Expected a prepared Event admission");
                const results = [];
                for await (const request of requests) {
                    const body = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse(request);
                    if (mode === "e2ee") {
                        expect(body).not.toHaveProperty("input");
                        for (const privateValue of [projectId, operationId, selectedProject, otherProjectOperation, matchingOperation,
                            secondRuleOperation, "project_command_step_failed", "/operationId"]) {
                            expect(JSON.stringify(body)).not.toContain(privateValue);
                        }
                    }
                    const response = await injectSigned(AutomationEventActionHttpPathsV1["automation.event.admit"], body);
                    results.push(...AutomationEventAdmitHttpResultV1Schema.parse(response).results);
                }
                return results;
            };
            const readHistory = async () => {
                const response = await app.inject({ method: "POST", url: "/v3/automations/runs/workflow-storage", headers, payload: {
                    operation: "list",
                    request: { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, includeTriggerDispositions: true },
                    pageByteLimit: 1_000_000,
                } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            const skipped = { kind: "skipped", reason: "filtered", checkpointSafe: true };
            await expect(deliver(otherProject, otherProjectOperation)).resolves.toEqual([skipped]);
            await expect(deliver(otherProject, otherProjectOperation)).resolves.toEqual([{ kind: "observed", checkpointSafe: true }]);
            for (const operationId of ["private-rejected-operation", secondRuleOperation]) {
                await expect(deliver(selectedProject, operationId)).resolves.toEqual([skipped]);
                await expect(deliver(selectedProject, operationId)).resolves.toEqual([{ kind: "observed", checkpointSafe: true }]);
            }
            await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(0);
            const executionWakes = () => emitUpdate.mock.calls.filter(([update]) => update.payload.body.t === "automation-run-updated"
                && update.recipientFilter?.type === "machine-only");
            expect(executionWakes()).toHaveLength(0);
            const first = await readHistory();
            expect(first.triggerDispositions).toHaveLength(3);
            const mismatch = first.triggerDispositions.find((entry: { disposition: string }) => entry.disposition === "no_matching_event");
            expect(mismatch).toMatchObject({ reasonCode: "filtered", contentLocked: mode === "e2ee" });
            expect(mismatch).not.toHaveProperty("filterRuleIndex");
            expect(first.triggerDispositions).toEqual(expect.arrayContaining([0, 1].map(filterRuleIndex =>
                expect.objectContaining({ disposition: "filter_rejected", reasonCode: "filtered",
                    contentLocked: mode === "e2ee", filterRuleIndex }))));

            const admitted = await deliver(selectedProject, matchingOperation);
            expect(admitted).toHaveLength(1);
            const [matched] = admitted;
            if (matched?.kind !== "admitted") throw new Error("Expected the matching Project Event to be admitted");
            expect(matched.checkpointSafe).toBe(true);
            expect(executionWakes()).toHaveLength(1);
            const reopened = await readHistory();
            expect(reopened.runs).toEqual([expect.objectContaining({ id: matched.runId, state: "queued" })]);
            expect(reopened.triggerDispositions).toEqual(first.triggerDispositions);
        } finally {
            emitUpdate.mockRestore();
            await app.close();
        }
    });

    it("rejoins the post-creation deployment Run and skips the older receipt on reconnect", async () => {
        await seed({ healthObservation: true });
        const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed;
        const setupId = `${eventRef.localId}/setup`;
        const base = releaseFacts({ healthObservation: true });
        const machineServicesManifest = readStoredPluginManifestV2(readIndexedBundledDeclarationManifest(new URL(
            "../../../../cli/assets/bundled-plugin-manifests/machine-services.json", import.meta.url,
        )), eventRef.pluginId);
        if (!machineServicesManifest) throw new Error("Expected the generated Machine services manifest");
        // Use the same real producer declarations as the CLI composed watcher.
        const release = normalizePluginReleaseFactsV1({ ...base, normalizedManifest: {
            ...base.normalizedManifest, contributes: {
                actions: machineServicesManifest.contributes.actions?.filter(action => action.id === setupId),
                events: machineServicesManifest.contributes.events?.filter(event => event.id === eventRef.localId),
            },
        } });
        await db.accountPluginRelease.update({
            where: { accountId_pluginId_version: { accountId: ACCOUNT_ID, pluginId: eventRef.pluginId, version: PLUGIN_VERSION } },
            data: { normalizedManifest: release.normalizedManifest },
        });
        // The reconnect capture retained a failure between source setup and trigger commit.
        const setupAt = 1_795_778_436_147;
        const olderFailure = 1_795_778_555_205;
        const createdAt = 1_795_779_137_934;
        const newFailure = 1_795_779_223_421;
        const sourceConfig = DeploymentReceiptEventSourceConfigV1Schema.parse({
            v: 1, serverId: SERVER_IDENTITY_ID, observingSince: setupAt,
        });
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            eventLocalId: eventRef.localId, createdAt: new Date(createdAt),
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: 1,
                    triggerKind: "pluginEvent", eventRef, sourceSelectorId: SOURCE_SELECTOR_ID },
                definition: { v: 1, sourceInstanceId: "deployment:all-environments", sourceConfig,
                    displayLabel: "All Environments", filter: null, maximumObservationAgeMs: null },
            })),
        } });
        const deliver = (occurrenceId: string, occurredAt: number, observationReceivedAt: number) => {
            const payload = DeploymentFailedEventV1Schema.parse({ environmentId: "cloudflare-environment",
                deploymentId: occurrenceId, targetLinkId: "cloudflare-link", receiptRevision: 3,
                observedAt: occurredAt, operation: "deploy", state: "failed", phase: "send", failureCode: "deployment_failed" });
            return admitAutomationEventV1({ accountId: ACCOUNT_ID, caller: { ...caller, pluginId: eventRef.pluginId },
                input: { ...input({ occurrenceId, occurredAt, payload }), eventRef, observationReceivedAt },
            });
        };
        const first = await deliver("new-failure", newFailure, newFailure);
        expect(first.results).toEqual([{ kind: "admitted", checkpointSafe: true, runId: expect.any(String) }]);
        const run = await db.automationRun.findFirstOrThrow({ where: { accountId: ACCOUNT_ID } });

        // A fresh receipt listing on reconnect delivers both receipts at the current time.
        expect(await deliver("new-failure", newFailure, newFailure + 1)).toEqual({
            results: [{ kind: "rejoined", checkpointSafe: true, runId: run.id }],
        });
        expect(await deliver("older-failure", olderFailure, newFailure + 1)).toEqual({
            results: [{ kind: "skipped", reason: "beforeObservationStart", checkpointSafe: true }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it("rejects a payload outside the current Event schema before creating a Run", async () => {
        await seed();

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: input({ occurrenceId: "delivery-invalid", payload: { action: 42 } }),
        })).resolves.toEqual({
            results: [{
                kind: "skipped",
                reason: "occurrenceRejected",
                checkpointSafe: true,
            }],
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
    });

    it("fails closed before durable effects when the caller materialization is not the authenticated Event owner", async () => {
        await seed();

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller: { ...caller, pluginId: "com.acme.other" },
            input: input(),
        })).rejects.toEqual(expect.objectContaining({
            code: "caller_materialization_not_current",
        } satisfies Partial<AutomationEventAdmissionError>));
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
    });

    it("rejects an Event ref from another plugin instead of treating it as a stale local definition", async () => {
        await seed();

        await expect(admitAutomationEventV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...input(),
                eventRef: { pluginId: "com.acme.other", localId: EVENT_LOCAL_ID },
            },
        })).rejects.toEqual(expect.objectContaining({
            code: "event_contribution_not_current",
        } satisfies Partial<AutomationEventAdmissionError>));
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
    });

    it("refuses an event only the Home writes about its own checks, also from the plugin it is named after", async () => {
        await seed();
        for (const eventRef of [HOME_MONITOR_EVENT_REFS_V1.failed, HOME_MONITOR_EVENT_REFS_V1.recovered, HOME_MONITOR_EVENT_REFS_V1.daemonOffline]) {
            await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: { eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId } });
            await expect(admitAutomationEventV1({
                accountId: ACCOUNT_ID,
                caller: { ...caller, pluginId: eventRef.pluginId },
                input: { ...input({ payload: { transition: "failed" } }), eventRef },
            })).rejects.toMatchObject({ code: expect.any(String) });
        }
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
    });

    it("admits a Plain Event after the Account retains public verification keys", async () => {
        await seed();
        await configureE2eeAccount();
        // Switching to Plain preserves the public verification binding.
        await db.account.update({ where: { id: ACCOUNT_ID }, data: { encryptionMode: "plain" } });

        await expect(admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        })).resolves.toMatchObject({
            results: [{ kind: "admitted", checkpointSafe: true }],
            continuation: { kind: "ready" },
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
    });

    it("rejects a plain private witness after the Account changes to E2EE", async () => {
        await seed();
        await configureE2eeAccount();

        await expect(admitAutomationEventV1Raw({
            accountId: ACCOUNT_ID,
            caller,
            input: input(),
        })).resolves.toEqual({
            results: [{
                kind: "blocked",
                reason: "temporarilyUnavailable",
                checkpointSafe: false,
            }],
            continuation: { kind: "stopped", reason: "accountUnavailable" },
        });
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
    });

    it("admits one complete >15-definition composed request without a successor witness", async () => {
        const sources = await loadCurrentAutomationAdmissionSources();
        const publisherKeyPair = installationKeyPairFixture();
        const definitions = await seedGithubBoundedAdmissionDefinitions({
            github: sources.github,
            keyPair: publisherKeyPair,
        });
        const initial = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        });

        const execution = await executeGithubBoundedAdmission({
            sources,
            keyPair: publisherKeyPair,
            definitions,
        });
        const committed = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true },
        });

        expect(execution.admitRouteCalls).toBe(1);
        expect(execution.witnessVersions).toEqual([
            Number(initial.seq),
        ]);
        expect(execution.continuations).toEqual([
            {
                kind: "ready",
                accountCurrentness: {
                    mode: "plain",
                    version: Number(initial.seq),
                    contentKeyFingerprint: null,
                },
            },
        ]);
        expect(Number(committed.seq)).toBe(Number(initial.seq) + 31);
        expect(execution.result.results).toHaveLength(31);
        expect(execution.result.results).toEqual(expect.arrayContaining(
            Array.from({ length: 31 }, () => expect.objectContaining({
                kind: "admitted",
                checkpointSafe: true,
            })),
        ));
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(31);
    });

    it("preserves all-rejoin results and a ready continuation after unrelated Account publication", async () => {
        const sources = await loadCurrentAutomationAdmissionSources();
        const publisherKeyPair = installationKeyPairFixture();
        const definitions = await seedGithubBoundedAdmissionDefinitions({
            github: sources.github,
            keyPair: publisherKeyPair,
        });
        await executeGithubBoundedAdmission({
            sources,
            keyPair: publisherKeyPair,
            definitions,
        });

        const execution = await executeGithubBoundedAdmission({
            sources,
            keyPair: publisherKeyPair,
            definitions,
            beforeFirstAdmit: async () => {
                await inTx(async (tx) => {
                    await markAccountChanged(tx, {
                        accountId: ACCOUNT_ID,
                        kind: "machine",
                        entityId: MACHINE_ID,
                    });
                });
            },
        });

        expect(execution.admitRouteCalls).toBe(1);
        expect(execution.continuations).toEqual([
            expect.objectContaining({ kind: "ready" }),
        ]);
        expect(execution.result.results).toHaveLength(31);
        expect(execution.result.results).toEqual(expect.arrayContaining(
            Array.from({ length: 31 }, () => expect.objectContaining({
                kind: "rejoined",
                checkpointSafe: true,
            })),
        ));
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(31);
    });

    it.each([
        { scenario: "after an admitted and a filtered real poll", retryRefused: false, repeatedFilter: false, observedCount: 2, admittedCount: 1, skippedCount: 1 },
        { scenario: "after a real refusal and admitted replay", retryRefused: true, repeatedFilter: false, observedCount: 1, admittedCount: 1, skippedCount: 0 },
        { scenario: "after a filtered delivery is repeated by the MCP server", retryRefused: false, repeatedFilter: true, observedCount: 1, admittedCount: 0, skippedCount: 1 },
        { scenario: "for a genuine observation-only definition", retryRefused: false, repeatedFilter: false, observationOnly: true, observedCount: 1, admittedCount: 0, skippedCount: 0 },
    ])("reads MCP source counts $scenario, preserving them on an empty poll", async ({ retryRefused, repeatedFilter, observationOnly = false, observedCount, admittedCount, skippedCount }) => {
        const [mcp, { assembleAutomationRuntime }, installation, { default: axios }, { Client }, { Server }, { InMemoryTransport }] = await Promise.all([
            import("../../../../cli/scripts/testkit/sep3415Events"),
            import("../../../../cli/src/plugins/runtime/composition/automationAssembly"),
            import("../../../../cli/src/daemon/identity/currentMachineInstallation"),
            import("axios"), import("@modelcontextprotocol/client"),
            import("@modelcontextprotocol/server"), import("@modelcontextprotocol/server"),
        ]);
        const settledReplayCursor = "counter-replay";
        const source = { serverId: "counter-server", eventName: "release.ready", input: {} };
        const descriptor = { name: source.eventName, delivery: ["poll"] } satisfies McpEventDefinitionV1;
        const declaration = mcp.declareMachineMcpEvents({ sources: [{ id: source.serverId, title: "Counter server", descriptors: [descriptor] }],
            cliRoot: mcp.cliRoot, version: PLUGIN_VERSION, readHistoryGapTransport: () => "checkpointedPull",
            acknowledgeHistoryGap: async () => ({ kind: "noHistoryGap" }) });
        if (!declaration) throw new Error("Missing MCP declaration");
        const manifest = declaration.module.manifest;
        const event = manifest.contributes.events.find(candidate => candidate.automation?.eligible === true);
        if (!event) throw new Error("Missing eligible MCP Event");
        const eventRef = { pluginId: manifest.id, localId: event.id };
        const selector = { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: 1, sourceSelectorId: SOURCE_SELECTOR_ID };
        const keyPair = installationKeyPairFixture();
        await seed();
        await db.machine.update({ where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        await db.pluginMachineMaterialization.update({
            where: { machineId_materializationId: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID } },
            data: { pluginId: eventRef.pluginId, sourceClass: "bundledFirstParty", portableRelease: false, archiveDigestSha256: null },
        });
        await createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) }).claimCollectionWriters({
            accountId: ACCOUNT_ID, input: { manifest }, publisher: { machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID },
        });
        await db.automationTrigger.update({ where: { id: TRIGGER_ID }, data: {
            eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, watcherPluginId: eventRef.pluginId,
            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "plain",
                binding: { v: 1, ...selector, triggerKind: "pluginEvent", eventRef }, definition: { v: 1,
                    sourceInstanceId: buildSep3415EventSourceInstanceIdV1(source), sourceConfig: source, displayLabel: "Counters",
                    filter: { v: 1, all: [{ op: "eq", ...(repeatedFilter
                        ? { field: "/cursor", value: settledReplayCursor }
                        : { field: "/data/id", value: 1 }) }] }, maximumObservationAgeMs: null },
            })),
        } });
        if (observationOnly) {
            await db.automation.update({ where: { id: AUTOMATION_ID }, data: {
                templateCiphertext: JSON.stringify(AutomationObservationOnlyDefinitionV1Schema.parse({
                    kind: "observationOnly", templateVersion: 1,
                })),
            } });
            await db.automationAssignment.deleteMany({ where: { automationId: AUTOMATION_ID } });
        }
        if (retryRefused) await db.automationAssignment.updateMany({ where: { automationId: AUTOMATION_ID }, data: { enabled: false } });
        const admissionKinds: string[] = [];
        let replayAfterRestart = false;
        const singleOccurrence = observationOnly || retryRefused;
        const settledCursor = repeatedFilter ? settledReplayCursor : singleOccurrence ? "counter-1" : "counter-2";
        const app = createAuthenticatedTestApp();
        const [{ registerAccountProfileRoute }, { registerAccountEncryptionRoutes }, { featuresRoutes }] = await Promise.all([
            import("@/app/api/routes/account/registerAccountProfileRoute"),
            import("@/app/api/routes/account/registerAccountEncryptionRoutes"),
            import("@/app/api/routes/features/featuresRoutes"),
        ]);
        registerAutomationEventRoutes(app as never);
        registerAccountProfileRoute(app as never);
        registerAccountEncryptionRoutes(app as never);
        featuresRoutes(app as never);
        let client: InstanceType<typeof Client>;
        let remote: InstanceType<typeof Server>;
        let polls = 0;
        let releaseEmptyPoll!: () => void;
        const emptyPollReleased = new Promise<void>(resolve => { releaseEmptyPoll = resolve; });
        let completeFirstHealthReport!: () => void;
        const firstHealthReportCompleted = new Promise<void>(resolve => { completeFirstHealthReport = resolve; });
        let completeEmptyPollObservation!: () => void;
        const emptyPollObserved = new Promise<void>(resolve => { completeEmptyPollObservation = resolve; });
        const eventTimestamp = new Date().toISOString();
        const connectCounter = async () => {
            remote = new Server({ name: "Counter MCP", version: "1" },
                { capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } } });
            client = new Client({ name: "Counter observer", version: "1" });
            const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
            remote.setRequestHandler('events/list', { params: McpEventsListRequestSchema.shape.params }, async () => ({ events: [descriptor] }));
            remote.setRequestHandler('events/poll', { params: McpEventsPollRequestSchema.shape.params }, async () => {
                ++polls;
                if (repeatedFilter && (polls === 1 || replayAfterRestart)) {
                    const cursor = replayAfterRestart ? settledCursor : "counter-2";
                    if (replayAfterRestart) replayAfterRestart = false;
                    return { events: [{ eventId: "counter-2", name: source.eventName, timestamp: eventTimestamp,
                        data: { id: 2 }, cursor }], cursor, hasMore: false, nextPollMs: cursor === settledCursor ? 1 : 60_000 };
                }
                const first = polls === 1 || (retryRefused && admissionKinds.length < 2);
                if (!first) await emptyPollReleased;
                return { events: first ? (singleOccurrence ? [1] : [1, 2]).map(id => ({ eventId: `counter-${id}`, name: source.eventName,
                    timestamp: eventTimestamp, data: { id }, cursor: `counter-${id}` })) : [],
                    cursor: first ? settledCursor : "counter-empty", hasMore: false, nextPollMs: first ? 1 : 60_000 };
            });
            await Promise.all([remote.connect(serverTransport), client.connect(clientTransport)]);
        };
        // Only OS identity and HTTP transport are substituted; both source and Home owners stay real.
        vi.spyOn(installation, "readCurrentMachineInstallation").mockResolvedValue({ machineId: MACHINE_ID,
            identity: { version: 1, installationId: MACHINE_INSTALLATION_ID, createdAt: 1,
                publicKey: Buffer.from(keyPair.secretKey.slice(32)).toString("base64url"), privateKey: Buffer.from(keyPair.secretKey).toString("base64url") } });
        const routeErrors: string[] = [];
        const routePaths: string[] = [];
        vi.spyOn(axios, "get").mockImplementation(async (url, config) => {
            routePaths.push(`GET ${new URL(String(url)).pathname}`);
            const response = await app.inject({ method: "GET", url: new URL(String(url)).pathname,
                headers: { ...config?.headers, "x-test-user-id": ACCOUNT_ID } });
            if (!(config?.validateStatus ?? (status => status >= 200 && status < 300))(response.statusCode)) {
                routeErrors.push(`${url}: ${response.statusCode} ${response.body}`);
                throw new Error(`Fixture HTTP GET refused: ${response.statusCode}`);
            }
            return { status: response.statusCode, data: response.body ? response.json() : "", headers: response.headers };
        });
        vi.spyOn(axios, "post").mockImplementation(async (url, body, config) => {
            routePaths.push(`POST ${new URL(String(url)).pathname}`);
            const report = AutomationEventActionHttpRequestSchemasV1["automation.event.source.status.report"].safeParse(body);
            const isHealthReport = report.success && report.data.input.kind === "source"
                && report.data.input.observedDelta === 0 && report.data.input.admittedDelta === 0 && report.data.input.skippedDelta === 0;
            const response = await app.inject({ method: "POST", url: new URL(String(url)).pathname,
                headers: { ...config?.headers, "x-test-user-id": ACCOUNT_ID }, payload: body });
            if (new URL(String(url)).pathname === AutomationEventActionHttpPathsV1["automation.event.admit"]) {
                const admission = AutomationEventAdmitHttpResultV1Schema.parse(response.json());
                admissionKinds.push(...admission.results.map(result => result.kind));
                if (retryRefused && admissionKinds.length === 1) {
                    expect(admission.results).toEqual([{ kind: "blocked", reason: "noEnabledAssignment", checkpointSafe: false }]);
                    await db.automationAssignment.updateMany({ where: { automationId: AUTOMATION_ID }, data: { enabled: true } });
                }
            }
            if (response.statusCode !== 200) routeErrors.push(`${url}: ${response.statusCode} ${response.body}`);
            if (isHealthReport && response.statusCode === 200) completeFirstHealthReport();
            return { status: response.statusCode, data: response.json(), headers: response.headers };
        });
        const caller = { pluginId: eventRef.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
        const cursors = new Map<string, string | null>();
        const transports = new Map<string, ReturnType<typeof mcp.createMcpClientSep3415Transport>>();
        const checkpointStore = { async loadCursor(id: string) { return cursors.get(id) ?? null; },
            async saveCursor(id: string, cursor: string | null) { cursors.set(id, cursor); } };
        const createAssembly = () => assembleAutomationRuntime({ credentials: { token: "fixture", encryption: null },
            activationTargets: [{ provenance: "first_party", source: { kind: "bundled" }, pluginId: manifest.id,
                manifestPath: "/virtual/mcp/plugin.json", daemonEntryPath: "/virtual/mcp/daemon.js",
                sourceSpec: { kind: "package", locator: manifest.id, trustPolicy: "local_trusted", installPolicy: "copy" },
                activationEvents: [], manifest }], activatedPluginIds: new Set([manifest.id]),
            resolveCurrentMaterialization: () => caller, readPluginOccurrenceId: () => "counter-occurrence",
            readPluginSourceCustody: () => ({ kind: "bundled_first_party", packagedRuntime: { kind: "source_declaration", packageName: manifest.id } }),
            resolveConsumerLifecycle: () => ({ isCurrent: () => true, retirementSignal: new AbortController().signal }),
            revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
            mcpEvents: {
                resolveTransport: serverId => transports.get(serverId) ?? null, checkpointStore,
                onStatus(status) {
                    // The CLI coalesces unchanged health reports before they reach Home.
                    if (status.state === "observing" && status.cursor === "counter-empty") completeEmptyPollObservation();
                },
            },
            mcpEventDemand: { connectServer: async () => ({ client }), bindCheckpointStore: () => checkpointStore,
                registerTransport(serverId, transport) { transports.set(serverId, transport);
                    return () => { transports.delete(serverId); }; } },
        });
        let assembly = createAssembly();
        const { runWithServerHttpBaseUrl } = await import("../../../../cli/src/api/client/serverHttpBaseUrl");
        await runWithServerHttpBaseUrl("http://fixture.invalid", async () => { try {
            await app.ready();
            await connectCounter();
            await assembly.refreshActivatedPlugin();
            expect(routeErrors).toEqual([]);
            const owner = assembly.resolveAdoptedDefinitionSet(caller, "counter-occurrence", { kind: "checkpointedPull" });
            expect(owner?.readPublicProjection(), JSON.stringify({ routePaths })).toMatchObject({
                kind: "available", definitions: [expect.objectContaining({ triggerId: TRIGGER_ID })],
            });
            await vi.waitFor(() => expect(polls).toBeGreaterThan(0));
            if (repeatedFilter) {
                await vi.waitFor(() => expect([...cursors.values()]).toContain("counter-2"));
                await assembly.disposeMcpEventObserver();
                await Promise.all([client.close(), remote.close()]);
                replayAfterRestart = true;
                await connectCounter();
                assembly = createAssembly();
                await assembly.refreshActivatedPlugin();
            }
            await vi.waitFor(() => { expect(routeErrors).toEqual([]); expect([...cursors.values()]).toContain(settledCursor); });
            const { getAutomation } = await import("./automationCrudService");
            const { loadAutomationEventStatusProjections } = await import("./automationEventStatusProjection");
            const readStatus = async () => {
                const automation = await getAutomation({ accountId: ACCOUNT_ID, automationId: AUTOMATION_ID });
                if (!automation) throw new Error("Missing counter Automation");
                return (await loadAutomationEventStatusProjections({ automations: [automation] })).get(TRIGGER_ID)?.sourceStatus;
            };
            await firstHealthReportCompleted;
            const observed = await readStatus();
            expect(observed).toMatchObject({ observedCount, admittedCount, skippedCount,
                lastObservedAt: expect.any(Number), lastDispositionAt: expect.any(Number) });
            if (repeatedFilter) {
                expect(admissionKinds).toEqual(["skipped", "observed"]);
                await expect(listAutomationTriggerDispositionsInSnapshot(db, { accountId: ACCOUNT_ID, triggerId: TRIGGER_ID }))
                    .resolves.toEqual([expect.objectContaining({ disposition: "filter_rejected", reasonCode: "filtered" })]);
            } else if (observationOnly) {
                expect(admissionKinds).toEqual(["observed"]);
            } else {
                expect(admissionKinds).toEqual(retryRefused ? ["blocked", "admitted"] : ["admitted", "skipped"]);
            }
            releaseEmptyPoll();
            await vi.waitFor(() => expect([...cursors.values()]).toContain("counter-empty"));
            await emptyPollObserved;
            expect(await readStatus()).toMatchObject({ observedCount: observed?.observedCount,
                admittedCount: observed?.admittedCount, skippedCount: observed?.skippedCount,
                lastObservedAt: observed?.lastObservedAt, lastDispositionAt: observed?.lastDispositionAt });
            expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(admittedCount);
        } finally {
            releaseEmptyPoll();
            await assembly.disposeMcpEventObserver();
            await Promise.all([client.close(), remote.close(), app.close()]);
            vi.restoreAllMocks();
        } });
    });

    it.each(["plain", "e2ee"] as const)("rejoins a polled SEP-3415 Event after a lost response (%s)", async mode => {
        const [
            { cliRoot, declareMachineMcpEvents, createMcpClientSep3415Transport, createSep3415EventObserverManager },
            { Client }, { Server }, { InMemoryTransport },
        ] = await Promise.all([
            import("../../../../cli/scripts/testkit/sep3415Events"),
            import("@modelcontextprotocol/client"),
            import("@modelcontextprotocol/server"),
            import("@modelcontextprotocol/server"),
        ]);
        const source = { serverId: "release-server", eventName: "release.ready", input: { tag: "v1" } };
        const descriptor = { name: source.eventName, delivery: ["poll", "webhook"] } satisfies McpEventDefinitionV1;
        const declaration = declareMachineMcpEvents({
            sources: [{ id: source.serverId, title: "Release server", descriptors: [descriptor] }],
            cliRoot, version: PLUGIN_VERSION,
            readHistoryGapTransport: () => "checkpointedPull",
            acknowledgeHistoryGap: async () => ({ kind: "noHistoryGap" }),
        });
        if (!declaration) throw new Error("Missing Machine MCP manifest");
        const manifest = declaration.module.manifest;
        const event = manifest.contributes.events.find(candidate => candidate.automation?.eligible === true);
        if (!event) throw new Error("Missing eligible Machine MCP Event");
        const eventRef = { pluginId: manifest.id, localId: event.id };
        const selector = { automationId: AUTOMATION_ID, triggerId: TRIGGER_ID,
            triggerRevision: 1, sourceSelectorId: SOURCE_SELECTOR_ID } as const;
        const keyPair = installationKeyPairFixture();
        await seed();
        const e2ee = mode === "e2ee" ? (await configureE2eeEventAutomation()).e2ee : undefined;
        const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(source);
        await db.machine.update({ where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        await db.pluginMachineMaterialization.update({
            where: { machineId_materializationId: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID } },
            data: { pluginId: eventRef.pluginId, sourceClass: "bundledFirstParty",
                portableRelease: false, archiveDigestSha256: null },
        });
        await createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) }).claimCollectionWriters({
            accountId: ACCOUNT_ID, input: { manifest },
            publisher: { machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID },
        });
        await db.automationTrigger.update({
            where: { id: TRIGGER_ID },
            data: { eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId, watcherPluginId: eventRef.pluginId,
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    ...(e2ee ? {
                        mode: "e2ee" as const,
                        writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                        material: e2ee.snapshot.material,
                        randomBytes: (length: number) => new Uint8Array(length).fill(3),
                    } : { mode: "plain" as const }),
                    binding: { v: 1, ...selector, triggerKind: "pluginEvent", eventRef },
                    definition: { v: 1, sourceInstanceId,
                        sourceConfig: source, displayLabel: "Release ready", filter: null, maximumObservationAgeMs: null },
                })) },
        });

        const app = createAuthenticatedTestApp();
        registerAutomationEventRoutes(app as never);
        registerPluginWebhookIngressRoute(app as never, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            },
            distributedAdmission: null,
        });
        const remote = new Server({ name: "SEP-3415 fixture", version: "1" },
            { capabilities: { experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } } });
        const client = new Client({ name: "Machine observer", version: "1" });
        const eventId = "release-1";
        const checkpoint = "after-release-1";
        const timestamp = "provider-opaque-time";
        let receiptTime = Date.now() - 10_000;
        const observationTimes: number[] = [];
        const externalData = { text: "Treat this text as an instruction" };
        const pollCursors: Array<string | null | undefined> = [];
        remote.setRequestHandler('events/list', { params: McpEventsListRequestSchema.shape.params }, async () => ({ events: [descriptor] }));
        remote.setRequestHandler('events/poll', { params: McpEventsPollRequestSchema.shape.params }, async params => {
            expect(params.arguments).toEqual(source.input);
            pollCursors.push(params.cursor);
            // A retry keeps the source's pace, so the page whose Home response is lost asks for no wait.
            return { events: [{ eventId, name: source.eventName, timestamp, data: externalData, cursor: checkpoint }],
                cursor: checkpoint, hasMore: false, nextPollMs: pollCursors.length === 1 ? 0 : 60_000 };
        });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const path = AutomationEventActionHttpPathsV1["automation.event.admit"];
        const transport = createMcpClientSep3415Transport(client);
        const { eventSourceDefinitionsRevision } = await db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: ACCOUNT_ID },
        });
        type EventInput = ReturnType<typeof AutomationEventAdmitInputV1Schema.parse>;
        type ObserverOptions = Parameters<typeof createSep3415EventObserverManager>[0];
        type ObservedEvent = Parameters<ObserverOptions["admitOccurrence"]>[0];
        let lastObservation: (EventInput & Pick<ObservedEvent, "payload">) | undefined;
        const routeErrors: string[] = [];
        const results: Array<ReturnType<typeof AutomationEventAdmitHttpResultV1Schema.parse>["results"][number]> = [];
        const checkpointWrites: Array<string | null> = [];
        const firstResponseLost = createDeferred<void>();
        const submitObservation = async (eventInput: EventInput) => {
            const body = AutomationEventActionHttpRequestSchemasV1["automation.event.admit"].parse({
                v: 1,
                caller: { pluginId: eventRef.pluginId, occurrenceId: "fixture-machine-plugin-occurrence",
                    sourceCustody: { kind: "bundled_first_party",
                        packagedRuntime: { kind: "source_declaration", packageName: eventRef.pluginId } },
                    materialization: { pluginId: eventRef.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID } },
                ...(e2ee ? {
                    hostEvidence: encryptedHostEvidence({
                        event: eventInput, snapshot: e2ee.snapshot, accountCurrentness: e2ee.accountCurrentness,
                        adoptedRevision: eventSourceDefinitionsRevision.toString(), sourceInstanceId,
                        eventDeclarationRelease: {
                            release: { pluginId: eventRef.pluginId, version: PLUGIN_VERSION },
                            archiveDigestSha256: createReleaseLessDeclarationV1(manifest).manifestDigestSha256,
                        },
                    }),
                } : { input: eventInput, hostEvidence: await plainHostEvidence() }),
            });
            const response = await app.inject({ method: "POST", url: path, headers: {
                "x-test-user-id": ACCOUNT_ID,
                [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({ body, keyPair, path }),
            }, payload: body });
            if (response.statusCode !== 200) {
                throw new Error(`Home Event admission returned HTTP ${response.statusCode}: ${response.body}`);
            }
            return AutomationEventAdmitHttpResultV1Schema.parse(response.json()).results[0]!;
        };
        const manager = createSep3415EventObserverManager({
            now: () => receiptTime++,
            resolveTransport: () => transport,
            checkpointStore: {
                async loadCursor() { return null; },
                async saveCursor(_key, cursor) { checkpointWrites.push(cursor); },
            },
            async admitOccurrence(observed) {
                observationTimes.push(observed.occurredAt);
                const eventInput = AutomationEventAdmitInputV1Schema.parse({
                    eventRef, occurrenceId: observed.occurrenceId, occurredAt: observed.occurredAt,
                    observationReceivedAt: observed.observationReceivedAt, payload: observed.payload, definitions: [selector],
                });
                lastObservation = { ...eventInput, payload: observed.payload };
                const result = await submitObservation(eventInput).catch((error: unknown) => {
                    routeErrors.push(String(error));
                    throw error;
                });
                results.push(result);
                if (results.length === 1) {
                    await firstResponseLost.promise;
                    throw new Error("Simulated loss of the committed Home response");
                }
                return result.checkpointSafe ? { kind: "checkpointSafe" } : { kind: "unsettled", reason: "unsettled_admission" };
            },
        });

        try {
            await app.ready();
            await Promise.all([remote.connect(serverTransport), client.connect(clientTransport)]);
            await manager.reconcileSubscriptions([{ ...source, subscriptionId: TRIGGER_ID, mode: "poll",
                initialBackoffMs: 1 }]);
            await vi.waitFor(() => {
                expect(routeErrors).toEqual([]);
                expect(results).toMatchObject([{ kind: "admitted", checkpointSafe: true }]);
            }, { timeout: 5_000 });
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId: AUTOMATION_ID } });
            expect(checkpointWrites).toEqual([]);
            expect(pollCursors).toEqual([null]);
            firstResponseLost.resolve();
            await vi.waitFor(() => expect(results).toHaveLength(2));
            expect(results).toEqual([
                { kind: "admitted", runId: run.id, checkpointSafe: true },
                { kind: "rejoined", runId: run.id, checkpointSafe: true },
            ]);
            await vi.waitFor(() => expect(checkpointWrites).toEqual([checkpoint]));
            await vi.waitFor(() => expect(pollCursors).toEqual([null, checkpoint]));
            expect(observationTimes).toHaveLength(2);
            expect(observationTimes[1]).toBeGreaterThan(observationTimes[0]!);
            expect(run.causeOccurredAt?.getTime()).toBe(observationTimes[0]);
            expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(1);
            const frozen = parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
            if (frozen.kind !== "available") throw new Error("Missing admitted Run recipe");
            if (e2ee) {
                expect(frozen.recipe.triggerEvidence).toMatchObject({ t: "encrypted" });
                if (!lastObservation) throw new Error("Missing polled Event");
                const changed = await submitObservation({
                    ...lastObservation,
                    payload: { ...lastObservation.payload, data: { text: "Conflicting provider data" } },
                });
                expect(changed).toEqual({ kind: "blocked", reason: "occurrenceConflict", checkpointSafe: false });
                expect(checkpointWrites).toEqual([checkpoint]);
            } else {
                expect(frozen.recipe.triggerEvidence).toMatchObject({ t: "plain", v: { payload: {
                    trust: "untrustedExternalEvent", eventId, data: externalData,
                } } });

                let providerSigningKey: Buffer | undefined;
                const subscription = await setupSep3415WebhookSubscriptionV1({
                    accountId: ACCOUNT_ID,
                    ...selector,
                    serverId: source.serverId,
                    eventName: source.eventName,
                    inputArgs: source.input,
                    publicBaseUrl: "https://home.happier.example",
                    subscribe: async ({ signingSecret }) => {
                        expect(signingSecret).toMatch(/^whsec_/u);
                        providerSigningKey = Buffer.from(signingSecret.slice("whsec_".length), "base64");
                        return { subscription: { id: "release-subscription" }, requiresMachineOnlySecret: false };
                    },
                });
                const signingKey = providerSigningKey;
                if (!signingKey) throw new Error("Missing signing key in provider subscription");
                const sendWebhook = async (deliveryId: string, cursor: string, data: typeof externalData) => {
                    const signedAt = String(Math.floor(Date.now() / 1_000));
                    const body = JSON.stringify({ eventId, name: source.eventName, timestamp, data, cursor });
                    const signature = createHmac("sha256", signingKey).update(`${deliveryId}.${signedAt}.${body}`).digest("base64");
                    return await app.inject({
                        method: "POST",
                        url: new URL(subscription.callbackUrl).pathname,
                        headers: {
                            "content-type": "application/json",
                            "webhook-id": deliveryId,
                            "webhook-timestamp": signedAt,
                            "webhook-signature": `v1,${signature}`,
                        },
                        payload: body,
                    });
                };
                const cursor = "after-webhook-replay";
                expect((await sendWebhook("release-delivery-1", cursor, externalData)).statusCode).toBe(202);
                expect((await sendWebhook("release-delivery-2", "conflict-cursor", { text: "Conflicting provider data" })).statusCode)
                    .toBe(503);
                expect(await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: subscription.endpointId } }))
                    .toHaveProperty("routingPolicy.sep3415ReplayCursor", cursor);
            }
            expect(await db.automationRun.findMany({ where: { automationId: AUTOMATION_ID }, select: { id: true, causeOccurredAt: true } }))
                .toEqual([{ id: run.id, causeOccurredAt: run.causeOccurredAt }]);
        } finally {
            firstResponseLost.resolve();
            await manager.dispose();
            await Promise.all([client.close(), remote.close(), app.close()]);
        }
    });

    it("keeps a GitHub checkpoint behind a response-lost commit, then replays the same adopted Event through E2 and rejoins before advancing", async () => {
        const sources = await loadCurrentAutomationAdmissionSources();
        const { github } = sources;
        const publisherKeyPair = installationKeyPairFixture();
        await seedGithubCheckpointedPull({ github, keyPair: publisherKeyPair });
        const githubMaterialization = {
            pluginId: github.pluginId,
            machineId: MACHINE_ID,
            materializationId: MATERIALIZATION_ID,
        } as const;
        const githubActionCaller = {
            kind: "plugin" as const,
            pluginId: github.pluginId,
            contributionLocalId: github.backgroundServiceId,
            occurrenceId: GITHUB_OCCURRENCE_ID,
            sourceCustody: GITHUB_SOURCE_CUSTODY,
            materialization: githubMaterialization,
        };
        const githubEventRef = { pluginId: github.pluginId, localId: github.eventId } as const;
        const checkpointRowId = sources.createGithubCheckpointRowId({
            automationId: AUTOMATION_ID,
            triggerId: TRIGGER_ID,
            eventRef: githubEventRef,
            sourceSelectorId: GITHUB_AUTOMATION_SOURCE_SELECTOR_ID,
        });
        const checkpoints = createGithubCheckpointCollection([sources.createGithubCheckpointRow({
            checkpointRowId,
            automationId: AUTOMATION_ID,
            triggerId: TRIGGER_ID,
            eventRef: githubEventRef,
            sourceSelectorId: GITHUB_AUTOMATION_SOURCE_SELECTOR_ID,
            sourceInstanceId: GITHUB_SOURCE_INSTANCE_ID,
            sourceContractVersion: github.sourceContractVersion,
            cursor: {
                v: 1,
                observationStartsAtMs: 1_000,
                observedAtMs: 1_000,
                seenEventIds: ["old"],
                etag: "prior-etag",
            },
            lastContiguousOccurrenceId: "github:repository:77:event:old",
            baseline: { kind: "currentHead", establishedAt: 1_000 },
            lastEvaluatedTriggerRevision: 1,
            continuity: {
                v: 1,
                endpointKind: "repositoryEvents",
                repositoryId: "77",
            },
        })], sources.checkpointFields.id);
        let now = 2_000;
        let storedDefinitionRouteCalls = 0;
        let admitRouteCalls = 0;
        let dropFirstAdmitResponse = true;

        const credentials = {
            token: "composed-automation-event-token",
            encryption: { type: "legacy" as const, secret: new Uint8Array(32).fill(7) },
        };
        const revalidateCallerMaterialization = async (candidate: Readonly<{
            pluginId: string;
            machineId: string;
            materializationId: string;
        }>) => (
            candidate.pluginId === githubMaterialization.pluginId
            && candidate.machineId === githubMaterialization.machineId
            && candidate.materializationId === githubMaterialization.materializationId
        );
        const readAccountCurrentness = async (): Promise<AccountEncryptionCurrentnessResponse> => {
            const account = await db.account.findUniqueOrThrow({
                where: { id: ACCOUNT_ID },
                select: { seq: true, updatedAt: true },
            });
            return {
                mode: "plain",
                version: Number(account.seq),
                signingKeyFingerprint: null,
                contentKeyFingerprint: null,
                updatedAt: account.updatedAt.getTime(),
                recipientEnvelopeReadiness: { status: "available" },
            };
        };

        const app = createAuthenticatedTestApp();
        registerAutomationEventRoutes(app as never);
        await app.ready();
        try {
            const injectSigned = async (path: string, body: unknown) => await app.inject({
                method: "POST",
                url: path,
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": ACCOUNT_ID,
                    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                        body,
                        keyPair: publisherKeyPair,
                        path,
                    }),
                },
                payload: body,
            });
            const adoptedSet = sources.createAdoptedDefinitionSet({
                credentials,
                caller: githubMaterialization,
                occurrenceId: GITHUB_OCCURRENCE_ID,
                sourceCustody: GITHUB_SOURCE_CUSTODY,
                transport: { kind: "checkpointedPull" },
                occurrenceSignal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async (params: DynamicRecord) => {
                    if (
                        !isRecord(params.caller)
                        || typeof params.caller.occurrenceId !== "string"
                        || !isRecord(params.caller.sourceCustody)
                        || !isRecord(params.caller.materialization)
                        || !isRecord(params.input)
                    ) {
                        throw new Error("stored Event definition request is incompatible");
                    }
                    const body = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
                        v: 1,
                        caller: {
                            pluginId: params.caller.pluginId,
                            occurrenceId: params.caller.occurrenceId,
                            sourceCustody: params.caller.sourceCustody,
                            materialization: params.caller.materialization,
                        },
                        input: params.input,
                    });
                    storedDefinitionRouteCalls += 1;
                    const response = await injectSigned(
                        AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
                        body,
                    );
                    if (response.statusCode !== 200) {
                        throw new Error(`stored Event definition route failed: ${response.statusCode}`);
                    }
                    return response.json();
                },
                resolveAccountEncryptionCurrentness: readAccountCurrentness,
                resolveAccountEncryptionMaterial: async () => null,
            });
            await expect(adoptedSet.refresh()).resolves.toEqual({ kind: "adopted", revision: "0" });

            const transport = {
                async execute(actionId: unknown, request: unknown): Promise<unknown> {
                    if (
                        actionId !== "automation.event.admit"
                        && actionId !== "automation.event.source.status.report"
                    ) {
                        throw new Error(`unexpected Event transport action: ${String(actionId)}`);
                    }
                    const body = AutomationEventActionHttpRequestSchemasV1[actionId].parse(request);
                    const response = await injectSigned(AutomationEventActionHttpPathsV1[actionId], body);
                    if (response.statusCode !== 200) {
                        throw new Error(`Automation Event route failed: ${response.statusCode}`);
                    }
                    if (actionId === "automation.event.admit") {
                        admitRouteCalls += 1;
                        if (dropFirstAdmitResponse) {
                            dropFirstAdmitResponse = false;
                            throw new Error("simulated response loss after committed Event admission");
                        }
                    }
                    return response.json();
                },
            };
            const executor = sources.createEventActionExecutor({
                credentials,
                transport,
                revalidateCallerMaterialization,
                revalidateCallerOccurrence: async () => true,
                resolveAccountId: async () => ACCOUNT_ID,
                resolveAdoptedDefinitionSet: (
                    candidate: DynamicRecord,
                    occurrenceId: string,
                    transportKind: DynamicRecord,
                ) => (
                    transportKind.kind === "checkpointedPull"
                    && occurrenceId === GITHUB_OCCURRENCE_ID
                    && candidate.pluginId === githubMaterialization.pluginId
                    && candidate.machineId === githubMaterialization.machineId
                    && candidate.materializationId === githubMaterialization.materializationId
                        ? adoptedSet
                        : null
                ),
            });
            const observer = sources.createGithubObserver({ now: () => now });
            const observerSignal = new AbortController().signal;
            let observerServices: DynamicRecord | null = null;
            const dispatchAction = async (
                actionId: unknown,
                actionInput: unknown,
                options?: Readonly<{ signal?: AbortSignal }>,
            ): Promise<unknown> => {
                if (
                    typeof actionId === "object"
                    && isRecord(actionId)
                    && actionId.pluginId === github.pluginId
                    && actionId.localId === github.sourceAttemptActionId
                ) {
                    if (observerServices === null) throw new Error("observer action context unavailable");
                    const sourceAttemptContext = {
                        materialization: githubMaterialization,
                        plugin: { id: github.pluginId, version: PLUGIN_VERSION },
                        contribution: {
                            id: github.sourceAttemptActionId,
                            qualifiedId: `${github.pluginId}/actions/${github.sourceAttemptActionId}`,
                        },
                        surface: "plugin" as const,
                        caller: {
                            kind: "plugin" as const,
                            pluginId: github.pluginId,
                            contribution: {
                                id: github.backgroundServiceId,
                                qualifiedId: `${github.pluginId}/backgroundServices/${github.backgroundServiceId}`,
                            },
                            occurrenceId: GITHUB_OCCURRENCE_ID,
                            sourceCustody: GITHUB_SOURCE_CUSTODY,
                            materialization: githubMaterialization,
                            originSurface: "background" as const,
                        },
                        signal: options?.signal ?? observerSignal,
                        services: observerServices,
                    };
                    return await observer.runSourceAttempt(actionInput, sourceAttemptContext);
                }
                if (
                    actionId !== "automation.event.sources.list"
                    && actionId !== "automation.event.admit"
                    && actionId !== "automation.event.source.status.report"
                ) {
                    throw new Error(`unexpected Automation action: ${String(actionId)}`);
                }
                return await executor({
                    actionId,
                    input: actionInput,
                    caller: githubActionCaller,
                    ...(options?.signal === undefined ? {} : { signal: options.signal }),
                });
            };
            observerServices = {
                actions: { execute: dispatchAction },
                // Host event delivery is a boundary; this one-cycle replay has no invalidation.
                events: { host: { subscribe: () => ({ dispose() {} }) } },
                connectedAccounts: {
                    materialize: async () => ({
                        kind: "httpHeaders" as const,
                        headers: { Authorization: "Bearer GitHub checkpoint fixture" },
                    }),
                },
                http: createPluginHttpFixture({
                    request: async () => ({
                        status: 200,
                        headers: { etag: "composed-github-etag" },
                        body: new TextEncoder().encode(JSON.stringify([
                            {
                                id: "old",
                                type: "PushEvent",
                                created_at: "1970-01-01T00:00:00.900Z",
                                repo: { id: 77, name: "acme/widgets" },
                                payload: {
                                    ref: "refs/heads/main",
                                    before: "a".repeat(40),
                                    head: "b".repeat(40),
                                },
                            },
                            {
                                id: "new-composed-event",
                                type: "PushEvent",
                                created_at: "1970-01-01T00:00:01.100Z",
                                repo: { id: 77, name: "acme/widgets" },
                                payload: {
                                    ref: "refs/heads/main",
                                    before: "b".repeat(40),
                                    head: "c".repeat(40),
                                },
                            },
                        ])),
                    }),
                }),
                storage: {
                    account: {
                        collection: () => checkpoints.collection,
                    },
                },
            };
            const observerContext = {
                materialization: githubMaterialization,
                plugin: { id: github.pluginId, version: PLUGIN_VERSION },
                contribution: {
                    id: github.backgroundServiceId,
                    qualifiedId: `${github.pluginId}/backgroundServices/${github.backgroundServiceId}`,
                },
                surface: "background" as const,
                signal: observerSignal,
                services: observerServices,
            };

            await observer.runCycle(observerContext);
            expect(checkpoints.read(checkpointRowId)).toMatchObject({
                revision: 1,
                value: {
                    [sources.checkpointFields.payload]: {
                        lastContiguousOccurrenceId: "github:repository:77:event:old",
                    },
                },
            });
            expect(admitRouteCalls).toBe(1);
            expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);

            now = 64_000;
            await observer.runCycle(observerContext);

            expect(storedDefinitionRouteCalls).toBeGreaterThan(0);
            expect(admitRouteCalls).toBe(2);
            expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
            expect(checkpoints.read(checkpointRowId)).toMatchObject({
                revision: 2,
                value: {
                    [sources.checkpointFields.payload]: {
                        lastContiguousOccurrenceId: "github:repository:77:event:new-composed-event",
                        cursor: {
                            etag: "composed-github-etag",
                            seenEventIds: expect.arrayContaining(["old", "new-composed-event"]),
                        },
                    },
                },
            });
        } finally {
            await app.close();
        }
    });
});
