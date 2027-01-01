import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createManagedPolicyProofV1 } from '@happier-dev/protocol/machines/managed/managedPolicySignature';
import { createDeferred } from '@/testkit/createDeferred';
import { createActionExecuteFailureError, isActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import { AutomationV3RunListResponseSchema } from "@happier-dev/protocol/automations/automationApiV3";
import { createFetchPluginHttpRuntime } from "@happier-dev/cli-common/plugins/http";
import type { PluginAccountApi, PluginInvocationContext } from "@happier-dev/plugin-sdk";
import type { BackgroundServiceContext } from "@happier-dev/plugin-sdk/background-services";
import type { PluginAccountActionContext, PluginAccountActionHandler } from "@happier-dev/plugin-sdk/actions";
import { MachineProvisionerPowerResultV1Schema } from "@happier-dev/plugin-sdk/machine-provisioners";
import {
    CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1,
    ConversationProviderConnectionReadInputV1Schema,
    ConversationProviderObservationIngestInputV1Schema,
    conversationBindingPolicyForOmittedFieldsV1,
    conversationConnectionWebhookSourceInstanceIdV1,
} from "../../../../../packages/channels-protocol/src/v1/index";
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 } from "@happier-dev/protocol/automations/automationEventTriggerEvidence";
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1, signAccountContentKeyBindingV1 } from "@happier-dev/protocol";
import {
    PLUGIN_WEBHOOK_AUTOMATION_REPLY_RECEIPT_PATH_V1, PluginWebhookClaimResultV1Schema,
    PluginWebhookRenewResultV1Schema, PluginWebhookSettleResultV1Schema,
} from "@happier-dev/protocol/plugins/webhooks/deliveryV1";
import { PluginWebhookActionHttpPathsV1, PluginWebhookEndpointEnsureResultV1Schema } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import { PluginWebhookDeliveryWakeReadResultV1Schema } from "@happier-dev/protocol/plugins/webhooks/statusV1";
import type { ManagedControllerIntentReportV1 } from "@happier-dev/protocol/machines/managed/actionsV1";
import { ProviderObservationV1Schema } from "@happier-dev/protocol/machines/managed/providerFactsV1";
import {
    encodeManagedPolicyProofV1, MANAGED_POLICY_PROOF_HEADER,
} from "@happier-dev/protocol/machines/managed/managedPolicyV1";
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { registerPluginWebhookDaemonRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookDaemonRoutes";
import { registerPluginWebhookEndpointRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes";
import { slackProviderInstallationIdV1 } from "@/app/plugins/webhooks/routingKind";
import { createInitialPluginWebhookCredentialV1 } from "@/app/plugins/webhooks/credentialStore";
import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import { readManagedWakeTargets } from "@/app/machines/managed/managedWake";
import { projectManagedMachine, storeOpaquePresetLaunch } from "@/app/machines/managed/managedMachineProjection";
import { startHostedPresetWorker } from "@/app/workers/hostedPresetWorker";
import { emitHostedPresetWake } from "@/app/automations/automationScheduleWake";
import { ManagedMachineNativeRefusal } from "@happier-dev/cli-common/machines/managed/controllerErrors";
import { registerManagedMachineRoutes } from "@/app/machines/managed/managedRoutes";
import { createCurrentConversationConnectionFixture } from "../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture";
import { listConversationProviderConnectionsForInvocation, readConversationProviderConnectionForInvocation } from "../../../../../packages/plugins/channels/src/reconciliation";
import {
    createConversationProviderObservationIngestHandler,
    runConversationIngressDueWorkForInvocation,
} from "../../../../../packages/plugins/channels/src/ingress";
import { createConversationPairingManager } from "../../../../../packages/plugins/channels/src/pairing";
import { deliverConversationAutomationResultForInvocation } from "../../../../../packages/plugins/channels/src/automationResultDelivery";
import { CHANNEL_DELIVERIES_COLLECTION, CHANNEL_STATE_INDEX_ID } from "../../../../../packages/plugins/channels/src/collections";
import { runConversationOutwardDeliveryCycle } from "../../../../../packages/plugins/channels/src/outwardDeliverySupervisor";
import { deliverTelegramMessage, readTelegramWebhookObservation } from "../../../../../packages/plugins/channel-telegram/src/channelActions";
import { TELEGRAM_CHANNEL_ACTION_IDS, TELEGRAM_UPDATES_WEBHOOK_ID } from "../../../../../packages/plugins/channel-telegram/src/constants";
import { buildTelegramChatEventSourceSetupResult } from "../../../../../packages/plugins/channel-telegram/src/automationEvents";
import { readTelegramUpdate } from "../../../../../packages/plugins/channel-telegram/src/telegramBotApi";
import { receiveTelegramWebhook } from "../../../../../packages/plugins/channel-telegram/src/telegramWebhook";
import { activateAccount as activateHetznerAccount, HETZNER_PLUGIN_ID, HETZNER_PROVISIONER_ID } from "../../../../../packages/plugins/machine-hetzner/src/index";
import { createAutomationReplyHandoffDaemonDispatcher } from "@/app/api/socket/automationReplyHandoffDispatcher";
import { readWorkflowRunRecipientCensusInTx } from "@/app/workflows/workflowRunAccess";
import { inTx } from "@/storage/inTx";
import { sealWorkflowFinalResultStoredEnvelopeV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Server, type Socket } from "socket.io";
import { io as connect } from "socket.io-client";
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from "@happier-dev/protocol/socketRpc";
import { buildRpcMethodRoom } from "@/app/api/socket/rpc/rpcMethodRoom";
import { registerSocketRoomDiscovery } from "@/app/api/socket/socketRoomDiscovery";
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from "@/app/api/socket/machineSocketInstallationProof";

import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import tweetnacl from "tweetnacl";
import { PluginMachineExecutionRoutingV1Schema } from "@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1";

import {
    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
    AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1,
    AutomationStoredDefinitionExecutionRecipeV1Schema,
    AutomationConversationActionHttpPathsV1,
    AutomationConversationActionHttpRequestSchemasV1,
    AutomationConversationAdmitResultV1Schema,
    AutomationEventActionHttpPathsV1,
    AutomationEventActionHttpRequestSchemasV1,
    AutomationEventStoredDefinitionsReadHttpRequestV1Schema,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    buildAutomationConversationOccurrenceEvidenceV1,
    createPluginInstallationManifestPublisherSigningInputV1,
    deriveAutomationOccurrenceKeyV1,
    normalizePluginReleaseFactsV1,
    parseAutomationRunExecutionRecipeV1,
    PluginJsonValueV2Schema,
    readDeclaredPackageAssetsV1,
    sealAutomationConversationReplyContextStoredEnvelopeV1,
    sealAutomationRunResultStoredEnvelopeV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    stringifyPluginInstallationManifestCanonicalJsonV1,
    type AccountEncryptionCurrentnessResponse,
    type AutomationReplyHandoffDispatchResultV1,
    type PluginJsonValueV2,
} from "@happier-dev/protocol";

import { registerAutomationConversationRoutes } from "@/app/api/routes/automations/registerAutomationConversationRoutes";
import { registerAutomationEventRoutes } from "@/app/api/routes/automations/registerAutomationEventRoutes";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { claimAutomationRun } from "@/app/automations/automationClaimService";
import {
    createAutomation,
    runAutomationNow,
    updateAutomation,
} from "@/app/automations/automationCrudService";
import {
    startAutomationRun,
    succeedAutomationRun,
} from "@/app/automations/automationRunService";
import { runAutomationReplyHandoffWorkerPass } from "@/app/automations/automationReplyHandoffWorker";
import { runAutomationScheduleWorkerPass } from "@/app/automations/automationScheduleWorker";
import { db } from "@/storage/db";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { createIngressNoticeFixture } from "../../../../../packages/plugins/channels/src/testkit/ingressNoticeFixture";

const ACCOUNT_ID = "account-channels-provider-composed";
const MACHINE_ID = "machine-channels-provider-composed";
const MACHINE_INSTALLATION_ID = "installation-channels-provider-composed";
const MATERIALIZATION_ID = "materialization-channels-provider-composed";
const SERVER_IDENTITY_ID = "srv_channelsProviderComposed01";
const AUTOMATION_ID = "automation-channels-provider-composed";
const TRIGGER_ID = AutomationTriggerIdSchema.parse("trigger-channels-provider-composed");
const COMPOSED_SCHEDULE_TRIGGER_A_ID = "trigger-composed-schedule-a";
const COMPOSED_SCHEDULE_TRIGGER_B_ID = "trigger-composed-schedule-b";
const COMPOSED_ZERO_TRIGGER_AUTOMATION_ID = "automation-composed-zero-trigger";
const COMPOSED_CONNECTION_ID = "connection-telegram";
const COMPOSED_BINDING_ID = "binding-composed-1";
const COMPOSED_CONVERSATION_OCCURRENCE_ID = "conversation:composed:custody:1";
const COMPOSED_SESSION_ID = "session-channels-provider-composed";
const CHANNELS_MATERIALIZATION_ID = "channels-materialization";
const CHANNELS_RESULT_DELIVERY_ACTION_LOCAL_ID = "automation/result-deliver-v1";
const CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID = "provider/observation-ingest-v1";
const SOURCE_SELECTOR_ID = AutomationSourceSelectorIdV1Schema.parse(
    "bd37e041-8d5c-4f9b-985d-101f43d32a41",
);
const VERSION = "0.0.0";
const CHANNELS_PLUGIN_ID = "happier.channels";
const CHANNELS_EXECUTION_ROUTING = PluginMachineExecutionRoutingV1Schema.parse({
    serverIdentityId: SERVER_IDENTITY_ID,
    machineId: MACHINE_ID,
    pluginId: CHANNELS_PLUGIN_ID,
});
const CHANNELS_GENERATION = "channels-provider-composed-generation";
const PROVIDER_GENERATION = "provider-channels-composed-generation";
const CHANNELS_OCCURRENCE_ID = "channels-provider-composed-occurrence";
const PROVIDER_OCCURRENCE_ID = "provider-channels-composed-occurrence";
const CHANNELS_SOURCE_CUSTODY = {
    kind: "bundled_first_party" as const,
    packagedRuntime: { kind: "cli_version_root" as const, versionRootId: "channels-provider-composed-cli-root" },
};
const PROVIDER_SOURCE_CUSTODY = {
    kind: "managed" as const,
    immutableGenerationId: PROVIDER_GENERATION,
    installSource: "archive" as const,
};

type JsonRecord = Readonly<Record<string, unknown>>;
type StoredRow = Readonly<{
    rowId: string;
    revision: number;
    value: JsonRecord;
    deleted?: boolean;
}>;
type DynamicExecutor = (args: JsonRecord) => Promise<unknown>;

function isRecord(value: unknown): value is JsonRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, name: string): string {
    if (typeof value !== "string" || value.length === 0) throw new Error(`missing ${name}`);
    return value;
}

async function acquireComposedChannelsRuntimeLease() {
    const resolveCurrentPluginMaterializationRef = (pluginId: string) => (
        pluginId === CHANNELS_PLUGIN_ID
            ? { pluginId, machineId: MACHINE_ID, materializationId: CHANNELS_MATERIALIZATION_ID }
            : null
    );
    return {
        registry: {
            // The fixture invokes the already-loaded Channels Action handler.
            activateContributionsOnDemand: async () => [],
            resolveCurrentPluginMaterializationRef,
        },
        resolveCurrentPluginMaterializationRef,
        release: async () => {},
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
    };
    const signature = signMachineInstallationMessage(
        createPluginInstallationManifestPublisherSigningInputV1({ proof }),
        params.keyPair.secretKey,
    );
    return Buffer.from(JSON.stringify({
        proof: {
            ...proof,
            signatureBase64Url: Buffer.from(signature).toString("base64url"),
        },
    }), "utf8").toString("base64url");
}

function stateRow(value: JsonRecord, revision = 1, deleted = false): StoredRow {
    const rowId = requiredString(value.id, "Channels row id");
    return { rowId, revision, value, ...(deleted ? { deleted: true } : {}) };
}

function createChannelsCollection(...initialRows: JsonRecord[]) {
    const rows = new Map<string, StoredRow>();
    for (const initialRow of initialRows) {
        const initialRowId = requiredString(initialRow.id, "Channels row id");
        rows.set(initialRowId, stateRow(initialRow));
    }
    const collection = {
        async get(rowId: string) {
            const row = rows.get(rowId);
            return row?.deleted === true ? null : row ?? null;
        },
        async put(value: JsonRecord, options: Readonly<{ expectedRevision: number | "absent" }>) {
            const rowId = requiredString(value.id, "Channels row id");
            const current = rows.get(rowId);
            const matches = options.expectedRevision === "absent"
                ? current === undefined
                : current?.revision === options.expectedRevision;
            if (!matches) throw new Error(`Channels Collection CAS conflict for ${rowId}`);
            const next = stateRow(value, (current?.revision ?? 0) + 1);
            rows.set(rowId, next);
            return next;
        },
        async query(request: Readonly<{
            index: string;
            prefix?: readonly unknown[];
            prefixes?: readonly (readonly unknown[])[];
            range?: Readonly<{ upper?: number }>;
            order?: "asc" | "desc";
            cursor?: string;
            limit: number;
        }>) {
            const prefixes = request.prefixes ?? [request.prefix ?? []];
            const ordered = [...rows.values()].filter((row) => {
                if (row.deleted === true) return false;
                return prefixes.some(prefix => {
                    if (request.index === "by-kind") return row.value["record-kind"] === prefix[0];
                    if (request.index === CHANNEL_STATE_INDEX_ID.byConnectionKindV1) {
                        return row.value["connection-id"] === prefix[0] && row.value["record-kind"] === prefix[1];
                    }
                    if (request.index === "by-connection") return row.value["connection-id"] === prefix[0];
                    if (request.index === "by-binding") return row.value["binding-id"] === prefix[0];
                    if (request.index === "by-retry-due") return row.value.terminal === prefix[0];
                    if (request.index === "by-connection-binding-v2") {
                        return row.value["connection-id"] === prefix[0]
                            && (row.value["binding-id"] ?? null) === prefix[1]
                            && row.value["record-kind"] === prefix[2]
                            && row.value.attention === prefix[3];
                    }
                    if (request.index === "by-ingress-due") {
                        const dueAt = row.value["due-at"];
                        return row.value["record-kind"] === prefix[0]
                            && typeof dueAt === "number"
                            && (request.range?.upper === undefined || dueAt <= request.range.upper);
                    }
                    return false;
                });
            }).sort((left, right) => left.rowId.localeCompare(right.rowId));
            const afterCursor = request.cursor === undefined
                ? ordered
                : ordered.filter((row) => row.rowId > request.cursor!);
            const page = afterCursor.slice(0, request.limit);
            return {
                rows: page,
                changeCursor: 1,
                ...(afterCursor.length > page.length && page.length > 0
                    ? { nextCursor: page.at(-1)!.rowId }
                    : {}),
            };
        },
        async limits() {
            return {
                maxRowEncodedBytes: 512 * 1024,
                maxBatchBytes: 16 * 1024 * 1024,
                maxBatchRows: 100,
                maxAccountRows: 10_000,
                maxAccountBytes: 256 * 1024 * 1024,
                basis: "deployment" as const,
            };
        },
        async measureBatch(operations: readonly unknown[]) {
            return {
                overheadEncodedBytes: 512,
                operationEncodedBytes: operations.map((operation) => (
                    new TextEncoder().encode(JSON.stringify(operation)).byteLength + 1
                )),
            };
        },
        async batch(operations: readonly JsonRecord[]) {
            const snapshot = new Map(rows);
            const results: Array<Readonly<{ rowId: string; revision: number; deleted: boolean }>> = [];
            for (const operation of operations) {
                if (operation.kind === "assert") {
                    const rowId = requiredString(operation.rowId, "assert row id");
                    const current = snapshot.get(rowId);
                    if (
                        current === undefined
                        || current.revision !== operation.expectedRevision
                        || current.deleted === true
                    ) {
                        return { status: "conflict" as const, conflicts: [{ rowId }] };
                    }
                    continue;
                }
                if (operation.kind === "put") {
                    if (!isRecord(operation.value)) throw new Error("invalid Collection put");
                    const rowId = requiredString(operation.value.id, "put row id");
                    const current = snapshot.get(rowId);
                    const expected = operation.expectedRevision;
                    const matches = expected === "absent"
                        ? current === undefined
                        : current?.revision === expected;
                    if (!matches) return { status: "conflict" as const, conflicts: [{ rowId }] };
                    const next = stateRow(operation.value, (current?.revision ?? 0) + 1);
                    snapshot.set(rowId, next);
                    results.push({ rowId, revision: next.revision, deleted: false });
                    continue;
                }
                if (operation.kind === "delete") {
                    const rowId = requiredString(operation.rowId, "delete row id");
                    const current = snapshot.get(rowId);
                    if (
                        current === undefined
                        || current.revision !== operation.expectedRevision
                        || current.deleted === true
                    ) {
                        return { status: "conflict" as const, conflicts: [{ rowId }] };
                    }
                    snapshot.set(rowId, stateRow(current.value, current.revision + 1, true));
                    results.push({ rowId, revision: current.revision + 1, deleted: true });
                    continue;
                }
                throw new Error("unsupported Collection operation");
            }
            rows.clear();
            for (const [rowId, row] of snapshot) rows.set(rowId, row);
            return { status: "updated" as const, results, changeCursor: 1 };
        },
    };
    return { collection, rows };
}

function strictRecipe(): string {
    const result = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: "plain", v: { v: 1, prompt: "Handle the observed provider message" } },
        triggerEvidence: null,
        // This boundary exercises Event/Conversation admission and result
        // custody, not Session-spawn acknowledgement. An existing-Session
        // target lets the canonical Run owner settle without fabricating the
        // Session-owned creation tag required by a strict new-Session recipe.
        target: { kind: "existingSession", sessionId: COMPOSED_SESSION_ID },
    });
    if (result.kind !== "available") throw new Error("composed Event recipe must be valid");
    return result.serialized;
}

type ProviderScenario = Readonly<{
    pluginId: string;
    manifest: JsonRecord;
    eventLocalId: string;
    admitActionLocalId: string;
    contributionId: string;
    sourceInstanceId: string;
    sourceConfig: PluginJsonValueV2;
    eventPayload: PluginJsonValueV2;
    occurrenceId: string;
    occurredAt: number;
    observation: JsonRecord;
    connectionTransport: Readonly<{ kind: "checkpointedPull" }> | Readonly<{ kind: "socket" }>;
    replayContinuity: "checkpointed" | "sessionBound";
    providerConfig: PluginJsonValueV2;
    credentialRef: JsonRecord;
    providerConnectionKey: string;
    integrationPrincipal: JsonRecord;
    endpoint: JsonRecord;
    activate: (api: unknown) => unknown;
    admit(input: unknown, context: unknown): Promise<unknown>;
}>;

async function loadScenario(
    kind: "telegram" | "discord",
    opts: Readonly<{ discordSelfEcho?: boolean }> = {},
): Promise<ProviderScenario> {
    if (kind === "telegram") {
        const [plugin, actions, events, constants] = await Promise.all([
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channel-telegram/src/plugin.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channel-telegram/src/channelActions.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channel-telegram/src/automationEvents.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channel-telegram/src/constants.ts",
                import.meta.url,
            ).href),
        ]);
        const occurredAt = Date.now() - 1_000;
        const pollContext = {
            plugin: { id: "happier.channel.telegram", version: VERSION },
            contribution: { id: "channels/poll", qualifiedId: "happier.channel.telegram/actions/channels/poll" },
            surface: "plugin",
            caller: {
                kind: "plugin",
                pluginId: CHANNELS_PLUGIN_ID,
                contribution: { id: "ingress-supervisor", qualifiedId: "happier.channels/backgroundServices/ingress-supervisor" },
                materialization: {
                    pluginId: CHANNELS_PLUGIN_ID,
                    machineId: MACHINE_ID,
                    materializationId: "channels-materialization",
                },
            },
            signal: new AbortController().signal,
            services: {
                connectedAccounts: {
                    materialize: async () => ({
                        kind: "environment" as const,
                        env: { TELEGRAM_BOT_TOKEN: "123:token" },
                    }),
                },
                http: {
                    request: async (request: Readonly<{ url: string }>) => ({
                        status: 200,
                        finalUrl: request.url,
                        headers: { "content-type": "application/json" },
                        body: new TextEncoder().encode(JSON.stringify(
                            request.url.endsWith("/getMe")
                                ? {
                                    ok: true,
                                    result: {
                                        id: 123,
                                        is_bot: true,
                                        first_name: "Happier",
                                        username: "HappierBot",
                                    },
                                }
                                : {
                                    ok: true,
                                    result: [{
                                        update_id: 51,
                                        message: {
                                            message_id: 9,
                                            date: Math.floor(occurredAt / 1_000),
                                            chat: { id: -100456, type: "supergroup", title: "Deploys" },
                                            from: { id: 789, is_bot: false, first_name: "Ada" },
                                            text: "deploy the site",
                                        },
                                    }],
                                },
                        )),
                    }),
                },
            },
        };
        const poll = await actions.pollTelegramObservations({
            v: 1,
            connectionId: "connection-telegram",
            providerConnectionKey: "telegram-bot:123",
            providerConfigVersion: 1,
            providerConfig: { botUsername: "HappierBot", canReadAllGroupMessages: true },
            credentialRef: {
                service: { pluginId: "happier.channel.telegram", localId: "telegram-bot" },
                accountId: "telegram-bot-account",
            },
            checkpoint: { v: 1, offset: "51", caughtUpAtMs: occurredAt - 1_000 },
            waitMs: 0,
            limit: 10,
        }, pollContext);
        if (poll.kind !== "batch" || poll.observations.length !== 1) {
            throw new Error("Telegram composed fixture did not produce one observation");
        }
        const entry = poll.observations[0]!;
        if (entry.eventCandidate === null || entry.observation.kind !== "fullText") {
            throw new Error("Telegram composed fixture did not produce an Event candidate");
        }
        return {
            pluginId: "happier.channel.telegram",
            manifest: plugin.PLUGIN_MANIFEST,
            eventLocalId: constants.TELEGRAM_AUTOMATION_MESSAGE_EVENT_ID,
            admitActionLocalId: constants.TELEGRAM_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
            contributionId: "telegram-provider",
            sourceInstanceId: requiredString(entry.eventCandidate.sourceInstanceId, "Telegram source instance"),
            sourceConfig: { v: 1, botId: "123", chatId: "-100456" },
            eventPayload: entry.eventCandidate.payload,
            occurrenceId: entry.observation.observation.occurrenceId,
            occurredAt: entry.observation.observation.occurredAt,
            observation: entry,
            connectionTransport: { kind: "checkpointedPull" },
            replayContinuity: "checkpointed",
            providerConfig: { botUsername: "HappierBot", canReadAllGroupMessages: true },
            credentialRef: {
                service: { pluginId: "happier.channel.telegram", localId: "telegram-bot" },
                accountId: "telegram-bot-account",
            },
            providerConnectionKey: "telegram-bot:123",
            integrationPrincipal: { id: "telegram:bot:123", label: "HappierBot" },
            endpoint: entry.observation.observation.endpoint,
            activate: plugin.activate,
            admit: events.admitTelegramAutomationEvent,
        };
    }

    const [plugin, admission, event, message, observation] = await Promise.all([
        import(/* @vite-ignore */ new URL(
            "../../../../../packages/plugins/channel-discord/src/plugin.ts",
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            "../../../../../packages/plugins/channel-discord/src/discordAutomationEventAdmission.ts",
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            "../../../../../packages/plugins/channel-discord/src/discordAutomationEvent.ts",
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            "../../../../../packages/plugins/channel-discord/src/discordMessage.ts",
            import.meta.url,
        ).href),
        import(/* @vite-ignore */ new URL(
            "../../../../../packages/plugins/channel-discord/src/discordObservation.ts",
            import.meta.url,
        ).href),
    ]);
    const selfEcho = opts.discordSelfEcho === true;
    const parsed = message.parseDiscordMessageDispatch({
        event: "MESSAGE_CREATE",
        payload: {
            id: selfEcho ? "9002" : "9001",
            channel_id: "4242",
            guild_id: "7777",
            timestamp: new Date(Date.now() - 1_000).toISOString(),
            type: 0,
            // The real Gateway delivers the integration's own result deliveries
            // with the bot itself as author; the projection must classify that
            // actor as integration-self so the census can drop the Event arm.
            content: selfEcho ? "Automation result delivered into the watched channel" : "ship it",
            author: selfEcho
                ? { id: "bot-1", bot: true, username: "Happier" }
                : { id: "77", bot: false, username: "Ada" },
            mentions: selfEcho ? [] : [{ id: "bot-1" }],
            attachments: [],
            embeds: [],
        },
        channel: { channelId: "4242", kind: "shared" },
        context: {
            botUserId: "bot-1",
            applicationId: "123",
            botRoleIds: [],
            messageContentIntentEnabled: true,
        },
    });
    const normalized = observation.mapDiscordMessageToSocketIngress({ parsed });
    if (normalized === null || normalized.kind !== "fullText") {
        throw new Error("Discord composed fixture did not produce one full-text observation");
    }
    const candidate = event.createDiscordAutomationEventCandidate({
        applicationId: "123",
        observation: normalized,
    });
    if (selfEcho) {
        if (candidate !== null) {
            throw new Error("Discord integration-self echo must not produce an Event candidate");
        }
    } else if (candidate === null) {
        throw new Error("Discord composed fixture did not produce an Event candidate");
    }
    const fallbackSourceConfig = { v: 1, applicationId: "123", channelId: "4242" } as const;
    const projectedEventPayload = candidate === null
        ? event.createDiscordAutomationMessagePayload({ observation: normalized.observation })
        : candidate.payload;
    if (projectedEventPayload === null) {
        throw new Error("Discord self-echo payload projection failed");
    }
    return {
        pluginId: "happier.channel.discord",
        manifest: plugin.PLUGIN_MANIFEST,
        eventLocalId: event.DISCORD_AUTOMATION_MESSAGE_EVENT_ID,
        admitActionLocalId: event.DISCORD_AUTOMATION_MESSAGE_ADMIT_ACTION_ID,
        contributionId: "discord-provider",
        sourceInstanceId: candidate === null
            ? event.createDiscordAutomationMessageSourceInstanceId(fallbackSourceConfig)
            : candidate.sourceInstanceId,
        sourceConfig: fallbackSourceConfig,
        eventPayload: projectedEventPayload,
        occurrenceId: normalized.observation.occurrenceId,
        occurredAt: normalized.observation.occurredAt,
        observation: { observation: normalized, eventCandidate: candidate },
        connectionTransport: { kind: "socket" },
        replayContinuity: "sessionBound",
        providerConfig: { applicationId: "123", botUserId: "bot-1" },
        credentialRef: {
            service: { pluginId: "happier.channel.discord", localId: "discord-bot" },
            accountId: "discord-bot-account",
        },
        providerConnectionKey: "discord-application:123",
        integrationPrincipal: { id: "discord:bot:bot-1", label: "Happier" },
        endpoint: normalized.observation.endpoint,
        activate: plugin.activate,
        admit: admission.admitDiscordAutomationEvent,
    };
}

function providerContributionProjection(scenario: Pick<ProviderScenario, "manifest" | "pluginId" | "contributionId">) {
    const declarations = isRecord(scenario.manifest.contributes)
        ? scenario.manifest.contributes.targetedPluginContributions
        : null;
    if (!Array.isArray(declarations)) throw new Error("provider manifest has no targeted contribution");
    const declaration = declarations.find((value) => (
        isRecord(value) && value.id === scenario.contributionId
    ));
    if (!isRecord(declaration) || !isRecord(declaration.protocol) || !isRecord(declaration.operations)) {
        throw new Error("provider manifest contribution is incomplete");
    }
    const operations = Object.fromEntries(Object.entries(declaration.operations).map(([role, localId]) => [
        role,
        {
            identity: {
                target: { pluginId: CHANNELS_PLUGIN_ID },
                point: {
                    pointId: "providers",
                    protocol: declaration.protocol,
                },
                contributor: {
                    pluginId: scenario.pluginId,
                    contributionId: scenario.contributionId,
                    immutableGenerationId: PROVIDER_GENERATION,
                },
                role,
            },
            localId,
        },
    ]));
    return {
        contributor: {
            pluginId: scenario.pluginId,
            contributionId: scenario.contributionId,
            immutableGenerationId: PROVIDER_GENERATION,
        },
        protocol: declaration.protocol,
        operations,
    };
}

function pluginReleaseFacts(scenario: Pick<ProviderScenario, "manifest" | "pluginId">) {
    const declaredAssets = readDeclaredPackageAssetsV1(scenario.manifest);
    if (declaredAssets === null) throw new Error("provider manifest package assets are invalid");
    return normalizePluginReleaseFactsV1({
        ref: { pluginId: scenario.pluginId, version: VERSION },
        archiveDigestSha256: `sha256:${"c".repeat(64)}`,
        normalizedManifest: scenario.manifest as never,
        collectionContracts: [],
        uiSlots: [],
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"d".repeat(64)}`,
            resources: declaredAssets.map((asset) => ({
                ...asset,
                byteSize: 0,
                digestSha256: `sha256:${"0".repeat(64)}`,
            })),
        },
    });
}

async function requireAdoptedDefinitionSet(
    adoptedSet: Readonly<{ refresh(): Promise<unknown> }>,
): Promise<void> {
    const result = await adoptedSet.refresh();
    if (!isRecord(result) || result.kind !== "adopted") {
        throw new Error(`Automation Event definition adoption failed: ${JSON.stringify(result)}`);
    }
}

function triggerEnvelope(scenario: ProviderScenario): string {
    return JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: "plain",
        binding: {
            v: 1,
            automationId: AUTOMATION_ID,
            triggerId: TRIGGER_ID,
            triggerRevision: 1,
            triggerKind: "pluginEvent",
            eventRef: { pluginId: scenario.pluginId, localId: scenario.eventLocalId },
            sourceSelectorId: SOURCE_SELECTOR_ID,
        },
        definition: {
            v: 1,
            sourceInstanceId: scenario.sourceInstanceId,
            sourceConfig: scenario.sourceConfig,
            displayLabel: `${scenario.pluginId} source`,
            filter: null,
            maximumObservationAgeMs: null,
        },
    }));
}

describe("Channels first-party provider Automation Event composition", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-channels-provider-composed-",
            initAuth: false,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID, HANDY_MASTER_SECRET: "channels-provider-composed-master-secret" },
        });
    }, 120_000);

    afterAll(async () => await harness?.close());

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpointOperation.deleteMany(),
            () => db.pluginWebhookCredential.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.sessionTurn.deleteMany(),
            () => db.session.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    for (const provider of ["telegram", "discord"] as const) {
        it(`persists one ${provider} observation through Channels custody and rejoins a lost signed response`, async () => {
            const scenario = await loadScenario(provider);
            const release = pluginReleaseFacts(scenario);
            const keyPair = installationKeyPairFixture();
            await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
            await db.session.create({
                data: { id: COMPOSED_SESSION_ID, accountId: ACCOUNT_ID, tag: "channels-provider-composed", metadata: "{}" },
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
                    installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
                    pluginMaterializationRevision: 1n,
                },
            });
            await db.accountPluginIntent.create({
                data: {
                    accountId: ACCOUNT_ID,
                    pluginId: scenario.pluginId,
                    desiredVersion: VERSION,
                    enabled: true,
                    writableCollections: [],
                },
            });
            await db.accountPluginRelease.create({
                data: {
                    accountId: ACCOUNT_ID,
                    pluginId: scenario.pluginId,
                    version: VERSION,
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
                    pluginId: scenario.pluginId,
                    version: VERSION,
                    sourceClass: "registryPackage",
                    portableRelease: true,
                    archiveDigestSha256: release.archiveDigestSha256,
                    uiArtifacts: [],
                    enabled: true,
                    trustState: "trusted",
                    observedAt: new Date(),
                },
            });
            await db.automation.create({
                data: {
                    id: AUTOMATION_ID,
                    accountId: ACCOUNT_ID,
                    name: `${provider} composed Event`,
                    enabled: true,
                    targetType: "existing_session",
                    templateCiphertext: strictRecipe(),
                    templateVersion: 1,
                    assignments: { create: { machineId: MACHINE_ID, enabled: true } },
                    triggers: { create: {
                        id: TRIGGER_ID,
                        kind: "pluginEvent",
                        enabled: true,
                        revision: 1,
                        eventPluginId: scenario.pluginId,
                        eventLocalId: scenario.eventLocalId,
                        sourceSelectorId: SOURCE_SELECTOR_ID,
                        sourceContractVersion: 1,
                        observationTransport: scenario.connectionTransport.kind,
                        watcherMachineId: MACHINE_ID,
                        watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
                        watcherPluginId: scenario.pluginId,
                        watcherMaterializationId: MATERIALIZATION_ID,
                        definitionEnvelope: triggerEnvelope(scenario),
                    } },
                },
            });

            const cliModules = await Promise.all([
                import(/* @vite-ignore */ new URL(
                    "../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor.ts",
                    import.meta.url,
                ).href),
                import(/* @vite-ignore */ new URL(
                    "../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost.ts",
                    import.meta.url,
                ).href),
            ]);
            const createExecutor = cliModules[0].createAutomationEventActionExecutor as (
                input: JsonRecord,
            ) => DynamicExecutor;
            const createAdoptedSet = cliModules[1].createAutomationEventAdoptedDefinitionSetHostV1 as (
                input: JsonRecord,
            ) => JsonRecord & Readonly<{ refresh(): Promise<unknown> }>;
            const materialization = {
                pluginId: scenario.pluginId,
                machineId: MACHINE_ID,
                materializationId: MATERIALIZATION_ID,
            };
            const credentials = {
                token: "channels-provider-composed-token",
                encryption: { type: "legacy" as const, secret: new Uint8Array(32).fill(9) },
            };
            const readCurrentness = async (): Promise<AccountEncryptionCurrentnessResponse> => {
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
                            keyPair,
                            path,
                        }),
                    },
                    payload: body,
                });
                const adoptedSet = createAdoptedSet({
                    credentials,
                    caller: materialization,
                    occurrenceId: PROVIDER_OCCURRENCE_ID,
                    sourceCustody: PROVIDER_SOURCE_CUSTODY,
                    transport: scenario.connectionTransport,
                    occurrenceSignal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                    revalidateCallerMaterialization: async () => true,
                    revalidateCallerOccurrence: async () => true,
                    readStoredDefinitions: async (params: JsonRecord) => {
                        if (!isRecord(params.caller) || !isRecord(params.input)) {
                            throw new Error("stored definition request is invalid");
                        }
                        const body = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
                            v: 1,
                            caller: params.caller,
                            input: params.input,
                        });
                        const response = await injectSigned(
                            AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
                            body,
                        );
                        expect(response.statusCode).toBe(200);
                        return response.json();
                    },
                    resolveAccountEncryptionCurrentness: readCurrentness,
                    resolveAccountEncryptionMaterial: async () => null,
                });
                await requireAdoptedDefinitionSet(adoptedSet);

                let loseFirstAdmissionResponse = true;
                let admissionRouteCalls = 0;
                const executor = createExecutor({
                    credentials,
                    revalidateCallerMaterialization: async () => true,
                    revalidateCallerOccurrence: async () => true,
                    resolveAccountId: async () => ACCOUNT_ID,
                    resolveAdoptedDefinitionSet: (
                        _caller: unknown,
                        _occurrenceId: string,
                        transport: Readonly<{ kind: string }>,
                    ) => transport.kind === scenario.connectionTransport.kind ? adoptedSet : null,
                    transport: {
                        execute: async (actionId: string, request: unknown) => {
                            if (!(actionId in AutomationEventActionHttpRequestSchemasV1)) {
                                throw new Error(`unexpected Automation action ${actionId}`);
                            }
                            const body = AutomationEventActionHttpRequestSchemasV1[
                                actionId as keyof typeof AutomationEventActionHttpRequestSchemasV1
                            ].parse(request);
                            const path = AutomationEventActionHttpPathsV1[
                                actionId as keyof typeof AutomationEventActionHttpPathsV1
                            ];
                            const response = await injectSigned(path, body);
                            expect(response.statusCode).toBe(200);
                            if (actionId === "automation.event.admit") {
                                admissionRouteCalls += 1;
                                if (loseFirstAdmissionResponse) {
                                    loseFirstAdmissionResponse = false;
                                    throw new Error("simulated response loss after persisted admission");
                                }
                            }
                            return response.json();
                        },
                    },
                });

                const contribution = providerContributionProjection(scenario);
                const currentConnectionFixture = await import(/* @vite-ignore */ new URL(
                    "../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture.ts",
                    import.meta.url,
                ).href);
                const authorityEpoch = 4;
                const connection = currentConnectionFixture.createCurrentConversationConnectionFixture({
                    connectionId: `connection-${provider}`,
                    authority: {
                        providerPluginId: scenario.pluginId,
                        providerContributionSelection: {
                            contributionId: scenario.contributionId,
                            immutableGenerationId: PROVIDER_GENERATION,
                        },
                        providerSetupInput: { source: "composed-test" },
                        credentialRef: scenario.credentialRef,
                        transportOrigin: {
                            serverIdentityId: SERVER_IDENTITY_ID,
                            materializationRef: materialization,
                        },
                        providerConnectionKey: scenario.providerConnectionKey,
                        providerConfig: scenario.providerConfig,
                        routingIdentityKey: "r".repeat(43),
                        integrationPrincipal: scenario.integrationPrincipal,
                        authorityEpoch,
                    },
                    transport: scenario.connectionTransport,
                    overlapSafety: provider === "telegram" ? "providerExclusive" : "safe",
                    replayContinuity: scenario.replayContinuity,
                    outboundTextLimit: { maximum: 4_096, unit: "utf8Bytes" },
                });
                const channels = createChannelsCollection(connection);
                const providerActionContext = {
                    plugin: { id: scenario.pluginId, version: VERSION },
                    contribution: {
                        id: scenario.admitActionLocalId,
                        qualifiedId: `${scenario.pluginId}/actions/${scenario.admitActionLocalId}`,
                    },
                    surface: "plugin",
                    caller: {
                        kind: "plugin",
                        pluginId: CHANNELS_PLUGIN_ID,
                        contribution: {
                            id: "provider/observation-ingest-v1",
                            qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/provider/observation-ingest-v1`,
                        },
                        materialization: {
                            pluginId: CHANNELS_PLUGIN_ID,
                            machineId: MACHINE_ID,
                            materializationId: "channels-materialization",
                        },
                    },
                    signal: new AbortController().signal,
                    services: {
                        actions: {
                            execute: async (actionId: string, actionInput: unknown) => await executor({
                                actionId,
                                input: actionInput,
                                caller: {
                                    kind: "plugin",
                                    pluginId: scenario.pluginId,
                                    contributionLocalId: scenario.admitActionLocalId,
                                    occurrenceId: PROVIDER_OCCURRENCE_ID,
                                    sourceCustody: PROVIDER_SOURCE_CUSTODY,
                                    materialization,
                                },
                            }),
                        },
                        logger: { debug() {}, info() {}, warn() {}, error() {} },
                    },
                };
                let pollCalls = 0;
                const channelsContext = {
                    invokedAtMs: Date.now(),
                    plugin: { id: CHANNELS_PLUGIN_ID, version: VERSION },
                    contribution: {
                        id: "provider/observation-ingest-v1",
                        qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/provider/observation-ingest-v1`,
                    },
                    surface: "plugin",
                    caller: {
                        kind: "plugin",
                        pluginId: scenario.pluginId,
                        contribution: {
                            id: provider === "telegram" ? "poll" : "gateway",
                            qualifiedId: `${scenario.pluginId}/backgroundServices/provider-observer`,
                        },
                        materialization,
                        executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: materialization },
                    },
                    signal: new AbortController().signal,
                    services: {
                        ...createIngressNoticeFixture(),
                        storage: { account: { collection: () => channels.collection } },
                        sessions: { get: async () => null },
                        targetedContributions: {
                            observeForSelf: () => ({
                                dispose() {},
                                readCurrent: async () => ({
                                    generation: CHANNELS_GENERATION,
                                    contributions: [contribution],
                                }),
                            }),
                        },
                        actions: {
                            execute: async () => {
                                throw new Error("unexpected generic Channels action");
                            },
                            getCurrentExecutionRouting: async () => CHANNELS_EXECUTION_ROUTING,
                            executeAdmittedTargetedOperationWithExecutionOrigin: async (
                                operation: JsonRecord,
                                actionInput: unknown,
                            ) => {
                                if (!isRecord(operation.identity)) {
                                    throw new Error("unexpected provider operation");
                                }
                                if (operation.identity.role === "observationsPoll") {
                                    pollCalls += 1;
                                    return {
                                        result: pollCalls === 1
                                            ? {
                                                kind: "checkpointOnly",
                                                checkpointAfterBatch: { cursor: "baseline" },
                                            }
                                            : {
                                                kind: "batch",
                                                observations: [scenario.observation],
                                                checkpointAfterBatch: { cursor: "after-observation" },
                                            },
                                        executionOrigin: {
                                            serverIdentityId: SERVER_IDENTITY_ID,
                                            materializationRef: materialization,
                                        },
                                    };
                                }
                                if (operation.identity.role !== "automationEventAdmit") {
                                    throw new Error("unexpected provider operation");
                                }
                                return {
                                    result: await scenario.admit(actionInput, providerActionContext),
                                    executionOrigin: {
                                        serverIdentityId: SERVER_IDENTITY_ID,
                                        materializationRef: materialization,
                                    },
                                };
                            },
                        },
                    },
                };
                const ingressModule = await import(/* @vite-ignore */ new URL(
                    "../../../../../packages/plugins/channels/src/ingress.ts",
                    import.meta.url,
                ).href);
                const input = {
                    connectionId: `connection-${provider}`,
                    ...(scenario.connectionTransport.kind === "socket" ? { authorityEpoch } : {}),
                    entry: scenario.observation,
                };

                if (provider === "telegram") {
                    await expect(ingressModule.runConversationCheckpointedPollForInvocation(
                        { connectionId: input.connectionId, waitMs: 0 },
                        { ...channelsContext, services: { ...channelsContext.services, actions: {
                            ...channelsContext.services.actions,
                            getCurrentExecutionRouting: async () => ({ ...CHANNELS_EXECUTION_ROUTING, machineId: "other-machine" }),
                        } } },
                    )).resolves.toMatchObject({ kind: "ineligible" });
                    expect(pollCalls).toBe(0);
                    await expect(ingressModule.runConversationCheckpointedPollForInvocation(
                        { connectionId: input.connectionId, waitMs: 0 },
                        channelsContext,
                    )).resolves.toMatchObject({ kind: "committed" });
                    await expect(ingressModule.runConversationCheckpointedPollForInvocation(
                        { connectionId: input.connectionId, waitMs: 0 },
                        channelsContext,
                    )).resolves.toMatchObject({ kind: "retry" });
                } else if (scenario.connectionTransport.kind === "socket") {
                    await expect(ingressModule.ingestConversationProviderObservationForInvocation(
                        input,
                        { ...channelsContext, caller: { ...channelsContext.caller, executionOrigin: {
                            ...channelsContext.caller.executionOrigin, serverIdentityId: "srv_otherChannelsComposed01",
                        } } },
                    )).rejects.toMatchObject({ code: "channels_ingress_stale_authority" });
                    expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
                    // The exact same-census retryDue record is durable socket
                    // custody, so acknowledgment need not wait for admission retry.
                    await expect(ingressModule.ingestConversationProviderObservationForInvocation(
                        input,
                        channelsContext,
                    )).resolves.toBeUndefined();
                } else {
                    await expect(ingressModule.ingestConversationProviderObservationForInvocation(
                        input,
                        channelsContext,
                    )).rejects.toMatchObject({ code: "channels_ingress_admission_unsettled" });
                }
                expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
                expect([...channels.rows.values()].some((row) => (
                    row.deleted !== true
                    && row.value["record-kind"] === "ingress-obligation"
                    && isRecord(row.value.payload)
                    && isRecord(row.value.payload.lifecycle)
                    && row.value.payload.lifecycle.phase === "retryDue"
                ))).toBe(true);

                const retryNow = Date.now() + 60_000;
                const nowSpy = vi.spyOn(Date, "now").mockReturnValue(retryNow);
                let dueWork: number;
                try {
                    dueWork = await ingressModule.runConversationIngressDueWorkForInvocation(
                        { now: retryNow, limit: 10 },
                        channelsContext,
                    );
                } finally {
                    nowSpy.mockRestore();
                }
                expect(dueWork).toBe(1);
                expect(admissionRouteCalls).toBe(2);
                expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
                expect([...channels.rows.values()].some((row) => (
                    row.deleted !== true
                    && row.value["record-kind"] === "ingress-obligation"
                    && row.value.terminal === true
                ))).toBe(true);
                if (provider === "telegram") {
                    await expect(ingressModule.runConversationCheckpointedPollForInvocation(
                        { connectionId: input.connectionId, waitMs: 0 },
                        channelsContext,
                    )).resolves.toMatchObject({ kind: "committed" });
                    expect(pollCalls).toBe(3);
                    expect(admissionRouteCalls).toBe(2);
                }
            } finally {
                await app.close();
            }
        }, 120_000);
    }

    // ---------------------------------------------------------------------
    // Composed trigger-set and custody lanes (AUTOMATION-TRIGGERS r1.0 §10.1
    // and Channels c0.58/c0.59 custody seam). These lanes reuse the exact
    // first-party provider modules, signed HTTP admission routes, canonical
    // CRUD/schedule/claim/settlement owners, reply-handoff worker, daemon RPC
    // receiver, and Channels ingress/custody owners above; only the plugin
    // runtime process lease and the generic Data Collection storage host are
    // boundary fixtures, matching the existing lanes in this file.
    // ---------------------------------------------------------------------

    function historicalDefinitionRecipeVersioned(templateVersion: number) {
        return AutomationStoredDefinitionExecutionRecipeV1Schema.parse({
            v: 1,
            templateVersion,
            template: {
                t: "plain",
                v: { v: 1, prompt: `Handle the observed provider message (v${templateVersion})` },
            },
            triggerEvidence: null,
            target: {
                kind: "newSession",
                spawn: {
                    executionTarget: { serverId: "server-channels-provider-composed", machineId: MACHINE_ID },
                    directory: { kind: "path", path: "/tmp/channels-provider-composed" },
                    agentTarget: {
                        kind: "agent",
                        identity: { pluginId: "happier.agent.codex", localId: "codex" },
                    },
                },
            },
        });
    }

    function definitionRecipeVersioned(templateVersion: number) {
        return createAutomationWorkflowRecipeFixture({ templateVersion,
            directory: "/tmp/channels-provider-composed", prompt: `Handle the observed provider message (v${templateVersion})` });
    }

    function strictRecipeVersioned(templateVersion: number): string {
        const result = serializeAutomationStoredDefinitionExecutionRecipeV1(
            historicalDefinitionRecipeVersioned(templateVersion),
        );
        if (result.kind !== "available") throw new Error("composed Event recipe must be valid");
        return result.serialized;
    }

    function frozenRecipeTemplateVersion(executionInputEnvelope: string): number {
        const parsed = parseAutomationRunExecutionRecipeV1(executionInputEnvelope);
        if (parsed.kind !== "available") throw new Error("frozen Run recipe must parse");
        return parsed.recipe.templateVersion;
    }

    function pluginEventTriggerRow(scenario: ProviderScenario) {
        return {
            id: TRIGGER_ID,
            kind: "pluginEvent" as const,
            enabled: true,
            revision: 1,
            eventPluginId: scenario.pluginId,
            eventLocalId: scenario.eventLocalId,
            sourceSelectorId: SOURCE_SELECTOR_ID,
            sourceContractVersion: 1,
            observationTransport: scenario.connectionTransport.kind,
            watcherMachineId: MACHINE_ID,
            watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
            watcherPluginId: scenario.pluginId,
            watcherMaterializationId: MATERIALIZATION_ID,
            definitionEnvelope: triggerEnvelope(scenario),
        };
    }

    async function readComposedAccountCurrentness(): Promise<AccountEncryptionCurrentnessResponse> {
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
    }

    async function seedComposedProviderFixture(
        scenario: Pick<ProviderScenario, "manifest" | "pluginId">,
    ): Promise<tweetnacl.SignKeyPair> {
        const release = pluginReleaseFacts(scenario);
        const keyPair = installationKeyPairFixture();
        await db.account.create({ data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" } });
        await db.session.create({
            data: { id: COMPOSED_SESSION_ID, accountId: ACCOUNT_ID, tag: "channels-provider-composed", metadata: "{}" },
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
                installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey),
                pluginMaterializationRevision: 1n,
            },
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: scenario.pluginId,
                desiredVersion: VERSION,
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: scenario.pluginId,
                version: VERSION,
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
                pluginId: scenario.pluginId,
                version: VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: release.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(),
            },
        });
        return keyPair;
    }

    async function seedChannelsCoreReleaseFixture(): Promise<void> {
        const manifestModule = await import(/* @vite-ignore */ new URL(
            "../../../../../packages/plugins/channels/src/manifest.ts",
            import.meta.url,
        ).href) as { PLUGIN_MANIFEST: JsonRecord };
        const release = pluginReleaseFacts({
            pluginId: CHANNELS_PLUGIN_ID,
            manifest: manifestModule.PLUGIN_MANIFEST,
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: CHANNELS_PLUGIN_ID,
                desiredVersion: VERSION,
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: CHANNELS_PLUGIN_ID,
                version: VERSION,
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
                materializationId: CHANNELS_MATERIALIZATION_ID,
                pluginId: CHANNELS_PLUGIN_ID,
                version: VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: release.archiveDigestSha256,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date(),
            },
        });
    }

    type ComposedInjectResponse = Readonly<{ statusCode: number; json(): unknown }>;
    type ComposedSignedTransport = Readonly<{
        injectSigned(path: string, body: unknown): Promise<ComposedInjectResponse>;
    }>;

    /**
     * Drives one real Telegram provider occurrence through the composed lane:
     * provider poll runtime -> Channels ingress census/custody -> signed
     * `automation.event.admit` HTTP admission -> trigger-scoped Run. The app
     * stays open for the optional continuation so callers can compose further
     * real-route seams (conversation target verify/admit) onto the same wire.
     */
    async function admitOneTelegramEventOccurrence(params: Readonly<{
        scenario: ProviderScenario;
        keyPair: tweetnacl.SignKeyPair;
        initialChannelsRows?: readonly JsonRecord[];
        whileAppOpen?: (transport: ComposedSignedTransport) => Promise<void>;
    }>): Promise<Readonly<{
        channels: ReturnType<typeof createChannelsCollection>;
        pollCalls: number;
        admissionRouteCalls: number;
    }>> {
        const scenario = params.scenario;
        const materialization = {
            pluginId: scenario.pluginId,
            machineId: MACHINE_ID,
            materializationId: MATERIALIZATION_ID,
        };
        const credentials = {
            token: "channels-provider-composed-token",
            encryption: { type: "legacy" as const, secret: new Uint8Array(32).fill(9) },
        };
        let pollCalls = 0;
        let admissionRouteCalls = 0;
        const app = createAuthenticatedTestApp();
        registerAutomationEventRoutes(app as never);
        registerAutomationConversationRoutes(app as never);
        await app.ready();
        try {
            const injectSigned = async (path: string, body: unknown): Promise<ComposedInjectResponse> => await app.inject({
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
                payload: body,
            });
            const cliModules = await Promise.all([
                import(/* @vite-ignore */ new URL(
                    "../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor.ts",
                    import.meta.url,
                ).href),
                import(/* @vite-ignore */ new URL(
                    "../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost.ts",
                    import.meta.url,
                ).href),
            ]);
            const createExecutor = cliModules[0].createAutomationEventActionExecutor as (
                input: JsonRecord,
            ) => DynamicExecutor;
            const createAdoptedSet = cliModules[1].createAutomationEventAdoptedDefinitionSetHostV1 as (
                input: JsonRecord,
            ) => JsonRecord & Readonly<{ refresh(): Promise<unknown> }>;
            const adoptedSet = createAdoptedSet({
                credentials,
                caller: materialization,
                occurrenceId: PROVIDER_OCCURRENCE_ID,
                sourceCustody: PROVIDER_SOURCE_CUSTODY,
                transport: { kind: "checkpointedPull" },
                occurrenceSignal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async (storedParams: JsonRecord) => {
                    if (!isRecord(storedParams.caller) || !isRecord(storedParams.input)) {
                        throw new Error("stored definition request is invalid");
                    }
                    const body = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
                        v: 1,
                        caller: storedParams.caller,
                        input: storedParams.input,
                    });
                    const response = await injectSigned(
                        AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
                        body,
                    );
                    expect(response.statusCode).toBe(200);
                    return response.json();
                },
                resolveAccountEncryptionCurrentness: readComposedAccountCurrentness,
                resolveAccountEncryptionMaterial: async () => null,
            });
            await requireAdoptedDefinitionSet(adoptedSet);

            const executor = createExecutor({
                credentials,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                resolveAccountId: async () => ACCOUNT_ID,
                resolveAdoptedDefinitionSet: (
                    _caller: unknown,
                    _generation: string,
                    transport: Readonly<{ kind: string }>,
                ) => transport.kind === "checkpointedPull" ? adoptedSet : null,
                transport: {
                    execute: async (actionId: string, request: unknown) => {
                        if (!(actionId in AutomationEventActionHttpRequestSchemasV1)) {
                            throw new Error(`unexpected Automation action ${actionId}`);
                        }
                        const body = AutomationEventActionHttpRequestSchemasV1[
                            actionId as keyof typeof AutomationEventActionHttpRequestSchemasV1
                        ].parse(request);
                        const path = AutomationEventActionHttpPathsV1[
                            actionId as keyof typeof AutomationEventActionHttpPathsV1
                        ];
                        const response = await injectSigned(path, body);
                        expect(response.statusCode).toBe(200);
                        if (actionId === "automation.event.admit") {
                            admissionRouteCalls += 1;
                        }
                        return response.json();
                    },
                },
            });

            const contribution = providerContributionProjection(scenario);
            const fixtureModule = await import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture.ts",
                import.meta.url,
            ).href) as {
                createCurrentConversationConnectionFixture: (input: JsonRecord) => JsonRecord;
            };
            const connection = fixtureModule.createCurrentConversationConnectionFixture({
                connectionId: COMPOSED_CONNECTION_ID,
                authority: {
                    providerPluginId: scenario.pluginId,
                    providerContributionSelection: {
                        contributionId: scenario.contributionId,
                        immutableGenerationId: PROVIDER_GENERATION,
                    },
                    providerSetupInput: { source: "composed-test" },
                    credentialRef: scenario.credentialRef,
                    transportOrigin: {
                        serverIdentityId: SERVER_IDENTITY_ID,
                        materializationRef: materialization,
                    },
                    providerConnectionKey: scenario.providerConnectionKey,
                    providerConfig: scenario.providerConfig,
                    routingIdentityKey: "r".repeat(43),
                    integrationPrincipal: scenario.integrationPrincipal,
                    authorityEpoch: 4,
                },
                transport: { kind: "checkpointedPull" },
                overlapSafety: "providerExclusive",
                replayContinuity: "checkpointed",
                outboundTextLimit: { maximum: 4_096, unit: "utf8Bytes" },
            });
            const channels = createChannelsCollection(connection, ...(params.initialChannelsRows ?? []));
            const channelsContext = {
                invokedAtMs: Date.now(),
                plugin: { id: CHANNELS_PLUGIN_ID, version: VERSION },
                contribution: {
                    id: "provider/observation-ingest-v1",
                    qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/provider/observation-ingest-v1`,
                },
                surface: "plugin",
                caller: {
                    kind: "plugin",
                    pluginId: scenario.pluginId,
                    contribution: {
                        id: "poll",
                        qualifiedId: `${scenario.pluginId}/backgroundServices/provider-observer`,
                    },
                    materialization,
                    executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: materialization },
                },
                signal: new AbortController().signal,
                services: {
                    ...createIngressNoticeFixture(),
                    storage: { account: { collection: () => channels.collection } },
                    sessions: { get: async () => null },
                    targetedContributions: {
                        observeForSelf: () => ({
                            dispose() {},
                            readCurrent: async () => ({
                                generation: CHANNELS_GENERATION,
                                contributions: [contribution],
                            }),
                        }),
                    },
                    actions: {
                        execute: async () => {
                            throw new Error("unexpected generic Channels action");
                        },
                        getCurrentExecutionRouting: async () => CHANNELS_EXECUTION_ROUTING,
                        executeAdmittedTargetedOperationWithExecutionOrigin: async (
                            operation: JsonRecord,
                            actionInput: unknown,
                        ) => {
                            if (!isRecord(operation.identity)) {
                                throw new Error("unexpected provider operation");
                            }
                            if (operation.identity.role === "observationsPoll") {
                                pollCalls += 1;
                                return {
                                    result: pollCalls === 1
                                        ? {
                                            kind: "checkpointOnly",
                                            checkpointAfterBatch: { cursor: "baseline" },
                                        }
                                        : {
                                            kind: "batch",
                                            observations: [scenario.observation],
                                            checkpointAfterBatch: { cursor: "after-observation" },
                                        },
                                    executionOrigin: {
                                        serverIdentityId: SERVER_IDENTITY_ID,
                                        materializationRef: materialization,
                                    },
                                };
                            }
                            if (operation.identity.role !== "automationEventAdmit") {
                                throw new Error("unexpected provider operation");
                            }
                            return {
                                result: await scenario.admit(actionInput, {
                                    plugin: { id: scenario.pluginId, version: VERSION },
                                    contribution: {
                                        id: scenario.admitActionLocalId,
                                        qualifiedId: `${scenario.pluginId}/actions/${scenario.admitActionLocalId}`,
                                    },
                                    surface: "plugin",
                                    caller: {
                                        kind: "plugin",
                                        pluginId: CHANNELS_PLUGIN_ID,
                                        contribution: {
                                            id: "provider/observation-ingest-v1",
                                            qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/provider/observation-ingest-v1`,
                                        },
                                        materialization: {
                                            pluginId: CHANNELS_PLUGIN_ID,
                                            machineId: MACHINE_ID,
                                            materializationId: CHANNELS_MATERIALIZATION_ID,
                                        },
                                    },
                                    signal: new AbortController().signal,
                                    services: {
                                        actions: {
                                            execute: async (actionId: string, actionInput: unknown) => await executor({
                                                actionId,
                                                input: actionInput,
                                                caller: {
                                                    kind: "plugin",
                                                    pluginId: scenario.pluginId,
                                                    contributionLocalId: scenario.admitActionLocalId,
                                                    occurrenceId: PROVIDER_OCCURRENCE_ID,
                                                    sourceCustody: PROVIDER_SOURCE_CUSTODY,
                                                    materialization,
                                                },
                                            }),
                                        },
                                        logger: { debug() {}, info() {}, warn() {}, error() {} },
                                    },
                                }),
                                executionOrigin: {
                                    serverIdentityId: SERVER_IDENTITY_ID,
                                    materializationRef: materialization,
                                },
                            };
                        },
                    },
                },
            };
            const ingressModule = await import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channels/src/ingress.ts",
                import.meta.url,
            ).href);
            await expect(ingressModule.runConversationCheckpointedPollForInvocation(
                { connectionId: COMPOSED_CONNECTION_ID, waitMs: 0 },
                channelsContext,
            )).resolves.toMatchObject({ kind: "committed" });
            await expect(ingressModule.runConversationCheckpointedPollForInvocation(
                { connectionId: COMPOSED_CONNECTION_ID, waitMs: 0 },
                channelsContext,
            )).resolves.toMatchObject({ kind: "committed" });
            expect(pollCalls).toBe(2);
            expect(admissionRouteCalls).toBe(1);
            await expect(db.automationRun.count({
                where: { accountId: ACCOUNT_ID, causeKind: "trigger", causeTriggerKind: "pluginEvent" },
            })).resolves.toBe(1);

            if (params.whileAppOpen) {
                await params.whileAppOpen({ injectSigned });
            }
            return { channels, pollCalls, admissionRouteCalls };
        } finally {
            await app.close();
        }
    }

    it("composes schedule and plugin Event triggers, manual Run Now, and per-admission recipe freezing on one Automation", async () => {
        const scenario = await loadScenario("telegram");
        const keyPair = await seedComposedProviderFixture(scenario);
        const dueAt = new Date(Date.now() - 60_000);
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Composed trigger set",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: strictRecipeVersioned(1),
                templateVersion: 1,
                assignments: { create: { machineId: MACHINE_ID, enabled: true } },
                triggers: { create: [
                    {
                        id: COMPOSED_SCHEDULE_TRIGGER_A_ID,
                        kind: "schedule",
                        enabled: true,
                        revision: 1,
                        scheduleKind: "interval",
                        everyMs: 60_000,
                        nextRunAt: dueAt,
                    },
                    {
                        id: COMPOSED_SCHEDULE_TRIGGER_B_ID,
                        kind: "schedule",
                        enabled: true,
                        revision: 1,
                        scheduleKind: "interval",
                        everyMs: 120_000,
                        nextRunAt: dueAt,
                    },
                    pluginEventTriggerRow(scenario),
                ] },
            },
        });

        // Each enabled schedule trigger admits its own independent occurrence.
        await runAutomationScheduleWorkerPass({ now: dueAt });
        const scheduleRuns = await db.automationRun.findMany({
            where: { accountId: ACCOUNT_ID, causeTriggerKind: "schedule" },
            orderBy: { triggerId: "asc" },
        });
        expect(scheduleRuns.map((run) => [run.triggerId, run.causeKind, run.causeTriggerRevision, run.state]))
            .toEqual([
                [COMPOSED_SCHEDULE_TRIGGER_A_ID, "trigger", 1, "queued"],
                [COMPOSED_SCHEDULE_TRIGGER_B_ID, "trigger", 1, "queued"],
            ]);
        for (const run of scheduleRuns) {
            expect(run.occurrenceKey).not.toBeNull();
            expect(frozenRecipeTemplateVersion(run.executionInputEnvelope!)).toBe(1);
        }
        expect(new Set(scheduleRuns.map((run) => run.occurrenceKey)).size).toBe(scheduleRuns.length);

        // A definition edit before the next occurrence affects only future Runs:
        // trigger identity, revisions, schedule cursors, and admitted bytes stay.
        const readTriggers = () => db.automationTrigger.findMany({
            where: { automationId: AUTOMATION_ID },
            orderBy: { id: "asc" },
            select: { id: true, kind: true, enabled: true, revision: true, everyMs: true, nextRunAt: true },
        });
        const triggersBeforeEdit = await readTriggers();
        await expect(updateAutomation({
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
            expectedTemplateVersion: 1,
            input: { executionRecipe: definitionRecipeVersioned(2) },
        })).resolves.toMatchObject({ templateVersion: 2 });
        expect(await readTriggers()).toEqual(triggersBeforeEdit);
        for (const run of scheduleRuns) {
            const refetched = await db.automationRun.findUniqueOrThrow({
                where: { id: run.id },
                select: { executionInputEnvelope: true },
            });
            expect(refetched.executionInputEnvelope).toBe(run.executionInputEnvelope);
        }

        // The real provider occurrence admits through the signed Event route and
        // freezes the CURRENT (v2) recipe at admission; trigger-scoped cause and
        // source selector remain exact.
        const composed = await admitOneTelegramEventOccurrence({ scenario, keyPair });
        const eventRun = await db.automationRun.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, causeTriggerKind: "pluginEvent" },
        });
        expect(eventRun).toMatchObject({
            triggerId: TRIGGER_ID,
            causeKind: "trigger",
            causeTriggerRevision: 1,
            causeSourceSelectorId: SOURCE_SELECTOR_ID,
            state: "queued",
        });
        expect(JSON.parse(eventRun.executionInputEnvelope!)).toEqual(definitionRecipeVersioned(2).workflow);
        const occurrenceKeys = [
            ...scheduleRuns.map((run) => run.occurrenceKey),
            eventRun.occurrenceKey,
        ];
        expect(new Set(occurrenceKeys).size).toBe(occurrenceKeys.length);
        expect([...composed.channels.rows.values()].some((row) => (
            row.deleted !== true
            && row.value["record-kind"] === "ingress-obligation"
            && row.value.terminal === true
        ))).toBe(true);

        // Run Now is an invocation cause, not a trigger: no trigger row is
        // invented or disturbed and the current recipe is frozen.
        await expect(runAutomationNow({
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
        })).resolves.toMatchObject({ triggerId: null, causeKind: "manual", causeTriggerKind: null });
        const manualRun = await db.automationRun.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, causeKind: "manual", automationId: AUTOMATION_ID },
        });
        expect(manualRun.triggerId).toBeNull();
        expect(JSON.parse(manualRun.executionInputEnvelope!)).toEqual(definitionRecipeVersioned(2).workflow);
        expect(await readTriggers()).toEqual(triggersBeforeEdit);

        // A zero-trigger Automation runs directly through the same manual cause.
        const zeroTrigger = await createAutomation({
            accountId: ACCOUNT_ID,
            input: {
                automationId: COMPOSED_ZERO_TRIGGER_AUTOMATION_ID,
                name: "Composed zero trigger",
                enabled: true,
                executionRecipe: definitionRecipeVersioned(1),
                assignments: [{ machineId: MACHINE_ID, enabled: true, priority: 0 }],
                triggers: [],
            },
        });
        expect(zeroTrigger.triggers).toEqual([]);
        await expect(runAutomationNow({
            accountId: ACCOUNT_ID,
            automationId: zeroTrigger.id,
        })).resolves.toMatchObject({ triggerId: null, causeKind: "manual", causeTriggerKind: null });
        await expect(db.automationRun.count({
            where: { accountId: ACCOUNT_ID, automationId: zeroTrigger.id, causeKind: "manual", triggerId: null },
        })).resolves.toBe(1);

        expect(composed.admissionRouteCalls).toBe(1);
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(5);
    }, 120_000);

    it("starts one saved Slack webhook Workflow for a signed message and its redelivery", async () => {
        const [slack, automation, webhook, ids, worker, event, definitions] = await Promise.all([
            import("../../../../../packages/plugins/channel-slack/src/manifest"),
            import("../../../../../packages/plugins/channel-slack/src/automationEvents"),
            import("../../../../../packages/plugins/channel-slack/src/slackWebhook"),
            import("../../../../../packages/plugins/channel-slack/src/slackPluginConstants"),
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost")>,
        ]);
        const pluginId = ids.SLACK_PLUGIN_ID;
        const publisher = await seedComposedProviderFixture({ pluginId, manifest: slack.PLUGIN_MANIFEST });
        await seedChannelsCoreReleaseFixture();
        await db.machine.update({ where: { id: MACHINE_ID }, data: {
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const app = createAuthenticatedTestApp();
        onTestFinished(async () => { await app.close(); });
        const features = { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" };
        registerPluginWebhookIngressRoute(app, {
            env: features, distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        registerPluginWebhookDaemonRoutes(app, undefined, features);
        registerAutomationEventRoutes(app as never);
        registerAutomationV3Routes(app);
        const headers = { "x-test-user-id": ACCOUNT_ID };
        const post = async (path: string, payload: unknown) => {
            const response = await app.inject({ method: "POST", url: path, payload, headers: {
                ...headers, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                    body: payload, keyPair: publisher, path,
                }),
            } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const signal = new AbortController().signal;
        const materialization = { pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
        const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: materialization };
        const webhookContribution = { pluginId, localId: ids.SLACK_EVENTS_WEBHOOK_ID };
        const webhookAction = ids.SLACK_EVENTS_WEBHOOK_ACTION_ID;
        const connectionId = "connection-slack";
        const sourceInstanceId = conversationConnectionWebhookSourceInstanceIdV1(connectionId);
        const identity = { teamId: "T1", appId: "A1", botUserId: "UBOT", botId: "B1", label: "Happier" };
        const channelId = "C1";
        const allowedUserId = "UADA";
        const credentialRef = { service: { pluginId, localId: ids.SLACK_CONNECTED_ACCOUNT_ID }, accountId: "slack-bot" };
        const providerConnectionKey = ids.createSlackConnectionKey(identity);
        // The shared Home app has already been installed by this Account.
        const route = await db.pluginWebhookRoute.create({ data: {
            id: "route-composed-slack", opaqueRouteId: "wh_route_composed_slack",
            routingKind: "providerInstallation", verifierKind: ids.SLACK_EVENTS_WEBHOOK_VERIFIER,
            operatorPluginId: pluginId, operatorWebhookContributionId: webhookContribution.localId,
        } });
        const signingSecret = "composed-slack-signing-secret";
        await createInitialPluginWebhookCredentialV1({
            routeId: route.id, credentialVersionId: "composed-slack-secret", secret: signingSecret,
        });
        const endpoint = await db.pluginWebhookEndpoint.create({ data: {
            id: "wh_ep_AAECAwQFBgcICQoLDA0ODw", accountId: ACCOUNT_ID, pluginId, routeId: route.id,
            webhookContributionId: webhookContribution.localId, handlerActionId: webhookAction, sourceInstanceId,
            routingKind: "providerInstallation", setupKind: "slackSharedInstallationV1",
            providerInstallationId: slackProviderInstallationIdV1(identity.teamId, identity.appId),
            routingPolicy: { kind: "slackSenderAllowListV1", allowedSenderIds: [allowedUserId] },
            ensureIdempotencyKey: "composed-slack-connection", ensureRequestFingerprint: "a".repeat(64),
            targetMachineId: MACHINE_ID, targetMachineInstallationId: MACHINE_INSTALLATION_ID,
            targetMaterializationId: MATERIALIZATION_ID, targetPluginVersion: VERSION,
        } });
        const connection = createCurrentConversationConnectionFixture({
            connectionId,
            authority: {
                providerPluginId: pluginId,
                providerContributionSelection: { contributionId: ids.SLACK_CHANNEL_PROVIDER_CONTRIBUTION_ID, immutableGenerationId: PROVIDER_GENERATION },
                providerSetupInput: {}, credentialRef, transportOrigin: executionOrigin,
                providerConnectionKey, providerConfig: identity, routingIdentityKey: "r".repeat(43),
                integrationPrincipal: { id: ids.createSlackPrincipalId(identity.teamId, identity.botUserId), label: identity.label },
                authorityEpoch: 1,
            },
            transport: { kind: "durablePush", webhookContributionRef: webhookContribution,
                webhookEndpointId: endpoint.id, webhookSourceInstanceId: sourceInstanceId },
            overlapSafety: "safe", replayContinuity: "none", outboundTextLimit: { maximum: 4096, unit: "utf8Bytes" },
        });
        const state = createChannelsCollection(connection);
        const deliveries = createChannelsCollection();
        const pairing = createConversationPairingManager({ generationId: CHANNELS_GENERATION, now: Date.now, randomBytes, createId: randomUUID });
        const ingestObservation = createConversationProviderObservationIngestHandler(pairing);
        const logger = { info() {}, warn() {}, error() {}, debug() {} };
        const channelServices = {
            ...createIngressNoticeFixture(), logger, sessions: { get: async () => null },
            targetedContributions: { observeForSelf: () => ({ dispose() {}, readCurrent: async () => ({
                generation: CHANNELS_GENERATION, contributions: [providerContributionProjection({
                    pluginId, manifest: slack.PLUGIN_MANIFEST, contributionId: ids.SLACK_CHANNEL_PROVIDER_CONTRIBUTION_ID,
                })],
            }) }) },
            storage: { account: { collection: (definition: { id: string }) =>
                definition.id === CHANNEL_DELIVERIES_COLLECTION.id ? deliveries.collection : state.collection } },
        };
        const http = createFetchPluginHttpRuntime(async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input);
            expect(url.host).toBe("slack.com");
            if (url.pathname === "/api/auth.test") return Response.json({ ok: true, team_id: identity.teamId, user_id: identity.botUserId, bot_id: identity.botId });
            if (url.pathname === "/api/bots.info") return Response.json({ ok: true, bot: { id: identity.botId, user_id: identity.botUserId, app_id: identity.appId } });
            expect(url.pathname).toBe("/api/conversations.info");
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer xoxb-composed");
            expect(url.searchParams.get("channel")).toBe(channelId);
            return Response.json({ ok: true, channel: { id: channelId, name: "deploys", is_im: false, is_mpim: false, is_private: false, is_archived: false } });
        });
        const connectedAccounts = { materialize: async () => ({ kind: "environment", env: { SLACK_BOT_TOKEN: "xoxb-composed" } }) };
        const channelContext = (localId: string, callerId: string, actions?: unknown) => ({
            invokedAtMs: Date.now(), plugin: { id: CHANNELS_PLUGIN_ID, version: VERSION }, surface: "plugin", signal,
            contribution: { id: localId, qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/${localId}` },
            caller: { kind: "plugin", pluginId, materialization, executionOrigin,
                contribution: { id: callerId, qualifiedId: `${pluginId}/actions/${callerId}` } },
            services: { ...channelServices, actions },
        } as unknown as PluginInvocationContext);
        const source = await automation.setupSlackAutomationMessageSource({ credentialRef, channelId }, {
            plugin: { id: pluginId, version: VERSION }, signal, services: {
                connectedAccounts, http, actions: { execute: async ({ localId }: { localId: string }) => {
                    expect(localId).toBe(CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionsList);
                    return await listConversationProviderConnectionsForInvocation({}, channelContext(
                        localId, ids.SLACK_AUTOMATION_MESSAGE_SETUP_ACTION_ID,
                        { executeAdmittedTargetedOperationWithExecutionOrigin: async () => ({ result: { providerConnectionKeys: [] }, executionOrigin }) },
                    ), pairing);
                } },
            },
        } as unknown as PluginInvocationContext);
        expect(source).toMatchObject({ webhookDelivery: "required", webhookEndpoint: { webhookEndpointId: endpoint.id } });
        const eventRef = { pluginId, localId: ids.SLACK_AUTOMATION_MESSAGE_EVENT_ID };
        await db.automation.create({ data: {
            id: AUTOMATION_ID, accountId: ACCOUNT_ID, name: "Watch Slack #deploys",
            enabled: true, targetType: "existing_session", templateVersion: 1, templateCiphertext: strictRecipe(),
            assignments: { create: { machineId: MACHINE_ID, enabled: true } },
            triggers: { create: {
                id: TRIGGER_ID, kind: "pluginEvent", enabled: true, revision: 1,
                eventPluginId: pluginId, eventLocalId: eventRef.localId, sourceSelectorId: SOURCE_SELECTOR_ID,
                sourceContractVersion: source.sourceContractVersion, observationTransport: "durablePush",
                webhookEndpointId: endpoint.id, observationStartsAt: new Date(),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "plain", writePolicy: admitAccountWritePolicy({ mode: "plain", accountScopedWriteV2At: null }),
                    material: null, randomBytes,
                    binding: { v: 1, automationId: AUTOMATION_ID, triggerId: TRIGGER_ID, triggerRevision: 1,
                        triggerKind: "pluginEvent", eventRef, sourceSelectorId: SOURCE_SELECTOR_ID },
                    definition: { v: 1, sourceInstanceId: source.sourceInstanceId, sourceConfig: source.sourceConfig,
                        displayLabel: source.displayLabel, webhookRoutingSourceInstanceId: sourceInstanceId,
                        filter: null, maximumObservationAgeMs: null },
                })),
            } },
        } });
        const timestamp = Math.floor(Date.now() / 1000);
        const payload = JSON.stringify({ type: "event_callback", event_id: "EVSLACKWORKFLOW",
            team_id: identity.teamId, api_app_id: identity.appId, event_time: timestamp,
            event: { type: "message", channel: channelId, ts: `${timestamp + 1}.000001`, user: allowedUserId, text: "Deploy the website" },
        });
        const deliver = () => app.inject({ method: "POST", url: `/v1/plugins/webhooks/${route.opaqueRouteId}`, payload, headers: {
            "content-type": "application/json", "x-slack-request-timestamp": String(timestamp),
            "x-slack-signature": `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${payload}`).digest("hex")}`,
        } });
        expect((await deliver()).statusCode).toBe(202);
        const claim = PluginWebhookClaimResultV1Schema.parse(await post("/v1/daemon/plugins/webhooks/claim", {
            v: 1, policyVersion: 1, machine: { machineId: MACHINE_ID, machineInstallationId: MACHINE_INSTALLATION_ID },
        }));
        if (claim.kind !== "delivery") throw new Error("Missing claimed Slack delivery");

        const credentials = { token: "composed-daemon", encryption: null };
        const crypto = { resolveAccountEncryptionCurrentness: readComposedAccountCurrentness, resolveAccountEncryptionMaterial: async () => null };
        const adoptedEvents = definitions.createAutomationEventAdoptedDefinitionSetHostV1({
            ...crypto, credentials, caller: materialization, occurrenceId: PROVIDER_OCCURRENCE_ID,
            sourceCustody: PROVIDER_SOURCE_CUSTODY, transport: { kind: "durablePush" }, occurrenceSignal: signal,
            isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
            readStoredDefinitions: async ({ input, caller, webhookInvocationReference }) => await post(
                AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, { v: 1, input, caller, webhookInvocationReference },
            ),
        });
        const executeEvent = event.createAutomationEventActionExecutor({
            ...crypto, credentials, resolveAccountId: async () => ACCOUNT_ID,
            revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
            resolveAdoptedDefinitionSet: (_caller, _occurrence, transport) => transport.kind === "durablePush" ? adoptedEvents : null,
            transport: { execute: async (actionId, request) => await post(AutomationEventActionHttpPathsV1[actionId], request) },
        });
        const handlerErrors: unknown[] = [];
        const settled = await worker.processClaimedPluginWebhookDeliveryV1({ claim, credentials, transport: {
            renew: async ({ deliveryId, target, lease, transition }) => PluginWebhookRenewResultV1Schema.parse(
                await post(`/v1/daemon/plugins/webhooks/${deliveryId}/renew`, { v: 1, target, lease, transition })),
            complete: async ({ deliveryId, target, lease, result }) => PluginWebhookSettleResultV1Schema.parse(
                await post(`/v1/daemon/plugins/webhooks/${deliveryId}/complete`, { v: 1, target, lease, result })),
            fail: async ({ deliveryId, target, lease, result, automationAdmissionUnresolved }) => PluginWebhookSettleResultV1Schema.parse(
                await post(`/v1/daemon/plugins/webhooks/${deliveryId}/fail`, { v: 1, target, lease, result, automationAdmissionUnresolved })),
        }, execute: async (actionId, input, options) => {
            await options?.beforeHandlerInvocation();
            expect(actionId).toBe(`${pluginId}/${webhookAction}`);
            const execute = async (action: { localId: string } | string, value: unknown, callerId: string): Promise<unknown> => {
                if (typeof action === "string") {
                    const result = await executeEvent({ actionId: action, input: value, caller: {
                        kind: "plugin", pluginId, contributionLocalId: callerId,
                        occurrenceId: PROVIDER_OCCURRENCE_ID, sourceCustody: PROVIDER_SOURCE_CUSTODY, materialization,
                    }, ...(options?.signal ? { signal: options.signal } : {}) });
                    if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
                    return result;
                }
                const localId = action.localId;
                const context = channelContext(localId, callerId, {
                    executeAdmittedTargetedOperationWithExecutionOrigin: async (operation: { localId: string }, value: unknown) => {
                        expect(operation.localId).toBe(ids.SLACK_AUTOMATION_MESSAGE_ADMIT_ACTION_ID);
                        return { executionOrigin, result: await automation.admitSlackAutomationEvent(value, {
                            plugin: { id: pluginId, version: VERSION }, surface: "plugin", signal: options?.signal ?? signal,
                            caller: { kind: "plugin", pluginId: CHANNELS_PLUGIN_ID },
                            services: { logger, actions: {
                                execute: (next: string, body: unknown) => execute(next, body, operation.localId),
                            } },
                        } as unknown as PluginInvocationContext) };
                    },
                });
                if (localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
                    return await readConversationProviderConnectionForInvocation(ConversationProviderConnectionReadInputV1Schema.parse(value), context, pairing);
                }
                if (localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest) {
                    return await ingestObservation(ConversationProviderObservationIngestInputV1Schema.parse(value), context);
                }
                expect(localId).toBe(ids.SLACK_EVENTS_OBSERVE_ACTION_ID);
                return await webhook.observeSlackWebhook(webhook.slackWebhookObservationInput.parse(value), {
                    plugin: { id: pluginId, version: VERSION }, surface: "plugin", signal: options?.signal ?? signal,
                    caller: { kind: "plugin", pluginId, contribution: { id: webhookAction, qualifiedId: `${pluginId}/actions/${webhookAction}` } },
                    services: { logger, connectedAccounts, http, actions: {
                        execute: (next: { localId: string } | string, body: unknown) => execute(next, body, localId),
                    } },
                } as unknown as PluginInvocationContext);
            };
            return await webhook.receiveSlackWebhook(input, {
                plugin: { id: pluginId, version: VERSION }, surface: "plugin", signal: options?.signal ?? signal,
                caller: { kind: "host", domain: "ingress", originSurface: "webhook",
                    contribution: { id: webhookContribution.localId, qualifiedId: `${pluginId}/${webhookContribution.localId}` } },
                services: { actions: { execute: (action: { localId: string } | string, body: unknown) => execute(action, body, webhookAction) } },
            } as unknown as PluginInvocationContext).catch(error => {
                handlerErrors.push(error);
                throw error;
            });
        } });
        if (handlerErrors.length) throw handlerErrors[0];
        const readRuns = async () => {
            const response = await app.inject({ method: "GET", url: `/v3/automations/${AUTOMATION_ID}/runs`, headers });
            expect(response.statusCode, response.body).toBe(200);
            return AutomationV3RunListResponseSchema.parse(response.json()).runs;
        };
        const firstRuns = await readRuns();
        expect(firstRuns, JSON.stringify(settled)).toEqual([expect.objectContaining({ id: expect.any(String), triggerId: TRIGGER_ID, state: "queued" })]);
        expect(settled).toEqual({ kind: "settled", state: "succeeded" });
        expect((await deliver()).statusCode).toBe(202);
        expect(await db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.id } })).toBe(1);
        expect(await readRuns()).toEqual(firstRuns);
    }, 120_000);

    it.each([
        { outcome: "confirmed reply after worker loss" },
        { outcome: "provider timeout" },
        { outcome: "cancelled before dispatch" },
        { outcome: "cloud 503 followed by a successful retry" },
        { outcome: "cloud 503 and lost Telegram acknowledgement followed by a successful retry" },
        { outcome: "Webhook Workflow" },
        { outcome: "Webhook Workflow after an interrupted admission request" },
        { outcome: "Webhook Workflow after a lost admission response" },
        { outcome: "Home start succeeds" },
        { outcome: "Home start refused twice for the same delivery" },
    ] as const)("carries a stopped Machine's Telegram update through encrypted custody: $outcome", async ({ outcome }) => {
        const providerTimesOut = outcome === "provider timeout";
        const cloudFails = outcome.startsWith("cloud 503");
        const homeStarts = outcome.startsWith("Home start");
        const watchesWebhook = outcome.startsWith("Webhook Workflow");
        const admissionFailure = outcome === "Webhook Workflow after an interrupted admission request" ? "beforeWrite"
            : outcome === "Webhook Workflow after a lost admission response" ? "afterWrite" : null;
        let interruptedAdmission = false;
        const scenario = await loadScenario("telegram");
        const publisher = await seedComposedProviderFixture(scenario);
        await seedChannelsCoreReleaseFixture();
        const signal = new AbortController().signal;
        const key = tweetnacl.box.keyPair();
        const accountSigning = tweetnacl.sign.keyPair();
        const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: "e2ee",
            material: { type: "dataKey", machineKey: key.secretKey },
            dataKeyPublicKey: key.publicKey,
        });
        await db.account.update({ where: { id: ACCOUNT_ID }, data: {
            encryptionMode: "e2ee", publicKey: Buffer.from(accountSigning.publicKey).toString("hex"),
            contentPublicKey: new Uint8Array(key.publicKey),
            contentPublicKeySig: new Uint8Array(signAccountContentKeyBindingV1({
                accountSigningSecretKey: accountSigning.secretKey, contentPublicKey: key.publicKey,
            })),
        } });
        const resolveAccountEncryptionCurrentness = async (): Promise<AccountEncryptionCurrentnessResponse> => ({
            mode: "e2ee", version: (await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID } })).seq,
            signingKeyFingerprint: "aemk1_test_signing",
            contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint),
            updatedAt: 0, recipientEnvelopeReadiness: { status: "available" },
        });
        const crypto = { resolveAccountEncryptionCurrentness, resolveAccountEncryptionMaterial: async () => snapshot };
        const credentials = { token: "composed-daemon", encryption: {
            type: "dataKey" as const, publicKey: key.publicKey, machineKey: key.secretKey,
        } };
        const definition = serializeAutomationStoredDefinitionExecutionRecipeV1({
            v: 1, templateVersion: 1,
            template: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: "automation_template_payload", material: snapshot.material,
                payload: { v: 1, prompt: "Respond to the incoming message" }, randomBytes,
            }) },
            triggerEvidence: null, target: { kind: "existingSession", sessionId: COMPOSED_SESSION_ID },
        });
        if (definition.kind !== "available") throw new Error("Missing encrypted execution recipe");
        await db.automation.create({ data: {
            id: AUTOMATION_ID, accountId: ACCOUNT_ID, name: "2 AM Wake", enabled: true,
            targetType: "existing_session", templateVersion: 1, templateCiphertext: definition.serialized,
            assignments: { create: { machineId: MACHINE_ID, enabled: true } },
        } });
        await db.machine.update({ where: { id: MACHINE_ID }, data: {
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const controller = { machineId: "wake-controller", installationId: "wake-controller-installation" };
        const controllerKeys = installationKeyPairFixture();
        await db.machine.create({ data: {
            id: controller.machineId, installationId: controller.installationId, accountId: ACCOUNT_ID, metadata: "{}",
            installationMlDsa65PublicKey: new Uint8Array(controllerKeys.publicKey),
        } });
        const stopped = { observedAt: Date.now(), availability: "present", power: "stopped", storage: "retained" };
        const cloudResource = { serverId: 41, owned: { volumeIds: [], primaryIpIds: [] } };
        const provisioner = { pluginId: HETZNER_PLUGIN_ID, localId: HETZNER_PROVISIONER_ID };
        const resource = { contributionRef: provisioner, schemaVersion: 1, value: cloudResource };
        const launch = { provider: provisioner, schemaVersion: 1, name: "Telegram target", choices: {} };
        const managed = await db.managedMachine.create({ data: {
            custodianAccountId: ACCOUNT_ID, homeId: SERVER_IDENTITY_ID, enrolledMachineId: MACHINE_ID,
            ...(homeStarts ? {
                presetId: "telegram-home-preset", presetRevision: 1,
                bootstrapCredentialRef: { kind: "shared_resource", resourceId: "provider-key", resourceRevision: 1 },
            } : { controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId }),
            allocation: "bound", creationState: "active", admittedActionRequestId: randomUUID(), admittedInput: {},
            launch: homeStarts ? storeOpaquePresetLaunch({
                contentEncryptionMode: "plain", recipients: [],
                content: { t: "plain", v: { v: 1, name: launch.name, launch } },
            }) : launch,
            resource,
            desired: "stop", retention: { kind: "until-delete" }, wakeOnAcceptedMessage: true, observation: stopped,
        } });
        const resourceId = randomUUID();
        await db.savedSecretResource.create({ data: {
            id: resourceId, ownerAccountId: ACCOUNT_ID, displayName: "Telegram token", revision: 1,
            kind: "token", encryptionMode: "plain", storedContent: encodeSensitiveContentForAtRestStorage({
                keyPath: ["storage", "saved_secret_resource", resourceId, "v1"], contentMode: "plain",
                contentSchema: SavedSecretResourceStoredContentV1Schema,
                content: { t: "plain", v: { v: 1, name: "Telegram token", kind: "token", value: "123:token",
                    hostedWorkerConsents: [{ service: "always_on", purpose: "channel_status_notice" }],
                } },
            }),
        } });
        const nativeFetch = globalThis.fetch;
        const providerSends: unknown[] = [];
        const botAccount = { id: 123, first_name: "Happier", username: "HappierBot", is_bot: true };
        const telegramFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            if (String(url).endsWith("/getMe")) return Response.json({ ok: true, result: botAccount });
            expect(String(url)).toBe("https://api.telegram.org/bot123:token/sendMessage");
            providerSends.push(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)));
            if (providerTimesOut || (outcome === "cloud 503 and lost Telegram acknowledgement followed by a successful retry"
                && providerSends.length === 2)) throw new DOMException("Telegram response timed out after dispatch", "TimeoutError");
            return Response.json({ ok: true, result: { message_id: 100 + providerSends.length } });
        });
        onTestFinished(() => { telegramFetch.mockRestore(); });

        const app = createAuthenticatedTestApp();
        onTestFinished(async () => { await app.close(); });
        const features = { HAPPIER_FEATURE_PLUGINS__ENABLED: "1", HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1" };
        process.env.HAPPIER_PUBLIC_SERVER_URL = "https://wake.example";
        registerPluginWebhookIngressRoute(app, {
            env: features, distributedAdmission: { acquire: async () => ({ ok: true, release: async () => {} }) },
        });
        registerPluginWebhookEndpointRoutes(app, undefined, features);
        registerPluginWebhookDaemonRoutes(app, undefined, features);
        registerManagedMachineRoutes(app);
        registerAutomationConversationRoutes(app as never);
        registerAutomationEventRoutes(app as never);
        registerWorkflowRunStorageRoutes(app);
        if (watchesWebhook) registerAutomationV3Routes(app);
        const address = await app.listen({ host: "127.0.0.1", port: 0 });
        const post = async (path: string, payload: unknown, signed = true): Promise<unknown> => {
            const response = await app.inject({ method: "POST", url: path, payload, headers: {
                "content-type": "application/json", "x-test-user-id": ACCOUNT_ID,
                ...(signed ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPublisherHeader({
                    body: payload, keyPair: publisher, path,
                }) } : {}),
            } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const materialization = { pluginId: scenario.pluginId, machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID };
        const executionOrigin = { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: materialization };
        const webhookContribution = { pluginId: scenario.pluginId, localId: TELEGRAM_UPDATES_WEBHOOK_ID };
        const sourceInstanceId = conversationConnectionWebhookSourceInstanceIdV1(COMPOSED_CONNECTION_ID);
        const endpoint = PluginWebhookEndpointEnsureResultV1Schema.parse(await post(
            PluginWebhookActionHttpPathsV1["plugin.webhook.endpoint.ensure"], {
                webhookContribution, targetMaterialization: materialization, sourceInstanceId,
                idempotencyKey: "telegram-wake-composed", setup: {
                    kind: "accountEndpointV1", credential: "serverGenerated", telegramStatusNoticeBinding: { resourceId, resourceRevision: 1, botId: "123" },
                    routingPolicy: { kind: "telegramSenderAllowListV1", chatId: "789", messageThreadId: null, allowedSenderIds: ["789"] },
                },
            }, false,
        ));
        if (!endpoint.oneTimeGeneratedSecret) throw new Error("Missing Telegram verification secret");
        const webhookWorkflowId = "telegram-webhook-workflow";
        if (watchesWebhook) {
            const source = await buildTelegramChatEventSourceSetupResult({ botId: "123", chatId: "789", label: "Ada" });
            const eventRef = { pluginId: scenario.pluginId, localId: scenario.eventLocalId };
            await db.automation.create({ data: {
                id: webhookWorkflowId, accountId: ACCOUNT_ID, name: "Watch Ada's Telegram chat",
                enabled: true, targetType: "existing_session", templateVersion: 1, templateCiphertext: definition.serialized,
                assignments: { create: { machineId: MACHINE_ID, enabled: true } },
                triggers: { create: {
                    id: TRIGGER_ID, kind: "pluginEvent", enabled: true, revision: 1,
                    eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId,
                    sourceSelectorId: SOURCE_SELECTOR_ID, sourceContractVersion: source.sourceContractVersion,
                    observationTransport: "durablePush", webhookEndpointId: endpoint.webhookEndpointId,
                    observationStartsAt: new Date(),
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "e2ee", writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                        material: snapshot.material, randomBytes,
                        binding: { v: 1, automationId: webhookWorkflowId, triggerId: TRIGGER_ID, triggerRevision: 1,
                            triggerKind: "pluginEvent", eventRef, sourceSelectorId: SOURCE_SELECTOR_ID },
                        definition: { v: 1, sourceInstanceId: source.sourceInstanceId, sourceConfig: source.sourceConfig,
                            displayLabel: source.displayLabel, webhookRoutingSourceInstanceId: sourceInstanceId,
                            filter: null, maximumObservationAgeMs: null },
                    })),
                } },
            } });
        }
        const update = { update_id: 800, message: {
            message_id: 9, date: Math.floor(Date.now() / 1_000), chat: { id: 789, type: "private" },
            from: { id: 789, first_name: "Ada", is_bot: false }, text: "Wake and check the deployment",
        } };
        const deliverUpdate = async (payload = update) => await nativeFetch(address + new URL(endpoint.publicUrl).pathname, {
            method: "POST", body: JSON.stringify(payload), headers: {
                "content-type": "application/json", "x-telegram-bot-api-secret-token": endpoint.oneTimeGeneratedSecret!,
            },
        });
        const controllerWake = () => db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: ACCOUNT_ID, kind: "account", entityId: managed.id,
        } }, select: { cursor: true } });
        if (outcome === "confirmed reply after worker loss") {
            const refused = await deliverUpdate({ update_id: 799, message: {
                ...update.message, message_id: 8, chat: { id: 790, type: "private" },
                from: { id: 790, first_name: "Grace", is_bot: false },
            } });
            // Telegram repeats a call that fails, so a message from someone else is answered and dropped (ab40b35eda3).
            expect(refused.status).toBe(202);
            await expect(db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.webhookEndpointId } })).resolves.toBe(0);
            await expect(controllerWake()).resolves.toBeNull();
            expect(providerSends).toEqual([]);
        }
        expect((await deliverUpdate()).status).toBe(202);
        const delivery = await db.pluginWebhookDelivery.findFirstOrThrow({ where: { endpointId: endpoint.webhookEndpointId } });
        const read = async () => PluginWebhookDeliveryWakeReadResultV1Schema.parse(await post(
            "/v1/plugins/webhooks/delivery/wake/read", { deliveryId: delivery.id }, false,
        ));
        const statusPath = "/v1/plugins/webhooks/status/read";
        const selectedStatusPath = `${statusPath}?wakeSourceInstanceId=${encodeURIComponent(sourceInstanceId)}`;
        const connectionWakePath = "/v1/plugins/webhooks/delivery/wake/read?connectionWake=1";
        const readConnectionWake = () => post(connectionWakePath, { deliveryId: delivery.id }, false);
        expect(await post(selectedStatusPath, { deadLetterPageSize: 0 }, false)).toMatchObject({
            endpoints: [{ sourceInstanceId, latestDeliveryId: delivery.id }],
        });
        expect((await post(statusPath, { deadLetterPageSize: 0 }, false) as {
            endpoints: Array<Record<string, unknown>>;
        }).endpoints[0]).not.toHaveProperty("latestDeliveryId");
        expect(await readConnectionWake()).toMatchObject({
            connectionWake: { receivedAt: delivery.receivedAt.getTime(), agentStartedAt: null, wakeFailed: false },
        });
        const crossAccount = await app.inject({ method: "POST", url: connectionWakePath,
            payload: { deliveryId: delivery.id }, headers: { "x-test-user-id": "different-account" } });
        expect(crossAccount.statusCode).toBe(404);
        const wakeStages = providerTimesOut ? ["received", "wakingMachine"] : ["received", "statusNoteSent", "wakingMachine"];
        await vi.waitFor(async () => expect(await read()).toMatchObject({
            stages: wakeStages,
            machine: { machineId: MACHINE_ID, managedId: managed.id, power: "stopped" },
            incoming: { t: "encrypted" },
            statusNotice: providerTimesOut ? { outcome: "outcomeUnknown", sentAt: null }
                : { outcome: "delivered", sentAt: expect.any(Number) },
            automationRunId: null, reply: null,
        }));
        const beforeReplay = await controllerWake();
        expect(beforeReplay).toEqual({ cursor: expect.anything() });
        expect((await deliverUpdate()).status).toBe(202);
        expect(await db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.webhookEndpointId } })).toBe(1);
        expect(await controllerWake()).toEqual(beforeReplay);
        expect(providerSends).toMatchObject([{ chat_id: "789", text: "Waking your machine…" }]);
        if (homeStarts) {
            const refused = outcome === "Home start refused twice for the same delivery";
            let starts = 0;
            const worker = startHostedPresetWorker({ onError: () => {}, wakeStoppedMachine: async () => {
                starts++;
                if (refused) throw new ManagedMachineNativeRefusal("credential_unavailable");
            } });
            try {
                await worker.settled();
                expect(starts).toBe(1);
                if (!refused) {
                    expect(await read()).toMatchObject({ machine: { power: "running" } });
                    expect(providerSends).toHaveLength(1);
                    expect((await deliverUpdate({ update_id: 801, message: { ...update.message, message_id: 10 } })).status).toBe(202);
                    const status = await post(selectedStatusPath, { deadLetterPageSize: 0 }, false) as {
                        endpoints: Array<{ latestDeliveryId: string }>;
                    };
                    const latestDeliveryId = status.endpoints[0]!.latestDeliveryId;
                    expect(latestDeliveryId).not.toBe(delivery.id);
                    const ordinary = await app.inject({ method: "POST", url: connectionWakePath,
                        payload: { deliveryId: latestDeliveryId }, headers: { "x-test-user-id": ACCOUNT_ID } });
                    expect(ordinary.statusCode).toBe(404);
                    return;
                }
                const readMachine = async () => projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } }));
                expect(await readMachine()).toMatchObject({ startRefusal: "credential_unavailable" });
                expect(providerSends).toMatchObject([
                    { chat_id: "789", text: "Waking your machine…" },
                    { chat_id: "789", text: "Your machine could not be started. Open Happier to retry." },
                ]);
                emitHostedPresetWake({ kind: "machine", machineId: MACHINE_ID, acceptedWork: true });
                await worker.settled();
                expect(starts).toBe(2);
                expect(providerSends).toHaveLength(2);
                expect(await read()).toMatchObject({
                    statusNotice: { outcome: "delivered", text: "Your machine could not be started. Open Happier to retry." },
                });
                expect(await readConnectionWake()).toMatchObject({ connectionWake: { wakeFailed: true } });
            } finally {
                await worker.stop();
            }
            return;
        }
        const wake = await readManagedWakeTargets({ actorAccountId: ACCOUNT_ID, request: {
            homeId: SERVER_IDENTITY_ID, controller,
        } });
        expect(wake).toMatchObject({ targets: [{
            managedId: managed.id, origin: { kind: "webhook-delivery", deliveryId: delivery.id },
        }] });

        // Compute and provider HTTP are the external boundaries. The enrolled installation claims and opens the delivery.
        if (cloudFails) {
            const handlers = new Map<string, PluginAccountActionHandler>();
            await activateHetznerAccount({ actions: { register(id: string, handler: PluginAccountActionHandler) {
                handlers.set(id, handler);
                return { dispose() {} };
            } }, connectedAccounts: { register() {} } } as unknown as PluginAccountApi);
            let starts = 0;
            const cloudFetch: typeof fetch = async (url, init) => {
                expect(new Headers(init?.headers).get("authorization")).toBe("Bearer original-cloud-token");
                const path = new URL(String(url)).pathname;
                if (path === "/v1/servers/41/actions/poweron" && init?.method === "POST") {
                    if (++starts === 1) return Response.json({ error: { code: "unavailable" } }, { status: 503 });
                    return Response.json({ action: { id: 8, status: "running" } }, { status: 201 });
                }
                if (path === "/v1/servers/41/actions/8") return Response.json({ action: { id: 8, status: "success" } });
                expect(path).toBe("/v1/servers/41");
                return Response.json({ server: { id: 41, status: starts === 2 ? "running" : "off",
                    labels: {}, public_net: { ipv4: null, ipv6: null } } });
            };
            const cloudContext = () => ({ invokedAtMs: Date.now(), signal, services: {
                machineProvisioners: { waitForNativeObservation: async () => {} },
                connectedAccounts: { materialize: async () => ({ kind: "httpHeaders", headers: { authorization: "Bearer original-cloud-token" } }) },
                http: createFetchPluginHttpRuntime(cloudFetch),
            } } as unknown as PluginAccountActionContext);
            const power = async () => MachineProvisionerPowerResultV1Schema.parse(
                await handlers.get("power")!({ resource: cloudResource, intent: "start" }, cloudContext()));
            const inspect = async () => ProviderObservationV1Schema.parse(
                await handlers.get("inspect")!({ resource: cloudResource }, cloudContext()));
            const target = wake.targets[0]!;
            const effect = { homeId: SERVER_IDENTITY_ID, managedId: managed.id, controller,
                expectedIntentRevision: managed.intentRevision + 1, requestId: randomUUID() };
            const purpose = { kind: "accepted-input-start", target } as const;
            const sendControllerReport = async (
                operation: "submit-intent" | "report-intent",
                payload: typeof effect | ManagedControllerIntentReportV1,
            ) => {
                const path = `/v1/machines/managed/controller/${operation}`;
                const response = await app.inject({ method: "POST", url: path, payload, headers: {
                    "x-test-user-id": ACCOUNT_ID,
                    [MANAGED_POLICY_PROOF_HEADER]: encodeManagedPolicyProofV1(createManagedPolicyProofV1({
                        correlation: effect, purpose, custodianAccountId: ACCOUNT_ID, path, body: payload,
                        resource, privateKey: controllerKeys.secretKey,
                    })),
                } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            // Start from the controller's admitted policy, then use the real submit/report owner.
            await db.managedMachine.update({ where: { id: managed.id }, data: {
                desired: "start", desiredWhen: "now", intentRevision: effect.expectedIntentRevision,
                admittedInput: { currentAdmission: { kind: "policy", request: {
                    ...effect, expectedIntentRevision: managed.intentRevision, purpose,
                } } },
            } });
            expect(await sendControllerReport("submit-intent", effect)).toMatchObject({ submitted: true });
            const failure = { ...effect, result: await power() };
            expect(failure.result).toMatchObject({ kind: "unknown", nativeCause: { httpStatusClass: "5xx" } });
            await sendControllerReport("report-intent", failure);
            await vi.waitFor(async () => expect(await read()).toMatchObject({
                statusNotice: {
                    outcome: outcome.includes("lost Telegram") ? "outcomeUnknown" : "delivered",
                    sentAt: outcome.includes("lost Telegram") ? null : expect.any(Number),
                    text: expect.stringContaining("5xx"),
                },
            }));
            expect(providerSends).toMatchObject([
                { chat_id: "789", text: "Waking your machine…" },
                { chat_id: "789", text: expect.stringContaining("5xx") },
            ]);
            // The failed HTTP response does not resolve native custody. Retry is safe after the fresh provider read.
            expect(await sendControllerReport("submit-intent", effect)).toMatchObject({ submitted: false });
            await sendControllerReport("report-intent", { ...failure, observation: await inspect() });
            expect(await sendControllerReport("submit-intent", effect)).toMatchObject({ submitted: true });
            expect(await sendControllerReport("report-intent", { ...effect, result: await power(), observation: await inspect() }))
                .toMatchObject({ machine: { observation: { power: "running" } } });
            expect(starts).toBe(2);
            expect(providerSends).toHaveLength(2);
            await expect(db.pluginWebhookEndpoint.findUnique({ where: { id: endpoint.webhookEndpointId },
                select: { telegramStatusNoticeBinding: true } })).resolves.toEqual({
                telegramStatusNoticeBinding: { resourceId, resourceRevision: 1, botId: "123" },
            });
        } else {
            await db.managedMachine.update({ where: { id: managed.id }, data: { observation: { ...stopped, power: "running" } } });
        }
        async function claimWebhook() {
            const claim = PluginWebhookClaimResultV1Schema.parse(await post("/v1/daemon/plugins/webhooks/claim", {
                v: 1, policyVersion: 1, machine: { machineId: MACHINE_ID, machineInstallationId: MACHINE_INSTALLATION_ID },
            }));
            expect(claim).toMatchObject({ kind: "delivery", deliveryId: delivery.id, envelope: { t: "encrypted" } });
            if (claim.kind !== "delivery") throw new Error("Missing claimed Telegram delivery");
            return claim;
        }
        const claim = await claimWebhook();
        const [{ processClaimedPluginWebhookDeliveryV1 }, { createAutomationConversationActionExecutor }, handoff, event, definitions] = await Promise.all([
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/automations/automationConversationActionExecutor.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/automations/automationConversationActionExecutor")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/rpc/handlers/automationReplyHandoff.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/rpc/handlers/automationReplyHandoff")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost")>,
        ]);
        const providerEventCaller = {
            kind: "plugin" as const, pluginId: scenario.pluginId, contributionLocalId: scenario.admitActionLocalId,
            occurrenceId: PROVIDER_OCCURRENCE_ID, sourceCustody: PROVIDER_SOURCE_CUSTODY, materialization,
        };
        const webhookEventCaller = { ...providerEventCaller, contributionLocalId: TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive };
        const createAdoptedEvents = (transport: { kind: "checkpointedPull" | "durablePush" }) => definitions.createAutomationEventAdoptedDefinitionSetHostV1({
            ...crypto, credentials, caller: materialization, occurrenceId: PROVIDER_OCCURRENCE_ID,
            sourceCustody: PROVIDER_SOURCE_CUSTODY, transport, occurrenceSignal: signal,
            isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
            readStoredDefinitions: async ({ input, caller, webhookInvocationReference }) => await post(
                AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1, {
                    v: 1, input, caller,
                    ...(webhookInvocationReference === undefined ? {} : { webhookInvocationReference }),
                },
            ) as never,
        });
        const adoptedEvents = createAdoptedEvents({ kind: "checkpointedPull" });
        await requireAdoptedDefinitionSet(adoptedEvents);
        const adoptedWebhookEvents = createAdoptedEvents({ kind: "durablePush" });
        const executeEvent = event.createAutomationEventActionExecutor({
            ...crypto, credentials, resolveAccountId: async () => ACCOUNT_ID,
            revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
            resolveAdoptedDefinitionSet: (_caller, _occurrence, transport) =>
                transport.kind === "checkpointedPull" ? adoptedEvents : transport.kind === "durablePush" ? adoptedWebhookEvents : null,
            transport: { execute: async (actionId, request) => {
                const path = AutomationEventActionHttpPathsV1[actionId];
                if (path === AutomationEventActionHttpPathsV1["automation.event.admit"] && admissionFailure && !interruptedAdmission) {
                    interruptedAdmission = true;
                    if (admissionFailure === "afterWrite") await post(path, request);
                    throw new Error("Webhook admission connection interrupted");
                }
                return await post(path, request);
            } },
        });
        const executeConversation = createAutomationConversationActionExecutor({
            ...crypto, credentials, resolveAccountId: async () => ACCOUNT_ID,
            revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
            transport: { execute: async (actionId, request) => {
                expect(JSON.stringify(request)).not.toContain(update.message.text);
                return await post(AutomationConversationActionHttpPathsV1[actionId], request) as never;
            } },
        });
        const telegramConnection = { v: 1 as const, connectionId: COMPOSED_CONNECTION_ID,
            providerConnectionKey: scenario.providerConnectionKey, providerConfigVersion: 1, providerConfig: scenario.providerConfig,
            credentialRef: scenario.credentialRef as never,
        };
        const observation = readTelegramWebhookObservation(readTelegramUpdate(update)!, telegramConnection);
        if (observation?.observation.kind !== "fullText") throw new Error("Missing Telegram direct message fixture");
        const { endpoint: destination, actor } = observation.observation.observation;
        const connection = createCurrentConversationConnectionFixture({
            connectionId: COMPOSED_CONNECTION_ID,
            authority: {
                providerPluginId: scenario.pluginId,
                providerContributionSelection: { contributionId: scenario.contributionId, immutableGenerationId: PROVIDER_GENERATION },
                providerSetupInput: {}, credentialRef: telegramConnection.credentialRef, transportOrigin: executionOrigin,
                providerConnectionKey: scenario.providerConnectionKey, providerConfig: scenario.providerConfig,
                routingIdentityKey: "r".repeat(43), integrationPrincipal: scenario.integrationPrincipal, authorityEpoch: 4,
            },
            transport: { kind: "durablePush", webhookContributionRef: webhookContribution,
                webhookEndpointId: endpoint.webhookEndpointId, webhookSourceInstanceId: sourceInstanceId },
            overlapSafety: "providerExclusive", replayContinuity: "none", outboundTextLimit: { maximum: 4096, unit: "utf8Bytes" },
        });
        const state = createChannelsCollection(connection, {
            id: COMPOSED_BINDING_ID, "record-kind": "binding", v: 1, "connection-id": COMPOSED_CONNECTION_ID,
            "binding-id": COMPOSED_BINDING_ID, "created-at": 1000, "updated-at": 1000,
            payload: { ...conversationBindingPolicyForOmittedFieldsV1(destination.audience),
                endpoint: destination, target: { kind: "automation", automationId: AUTOMATION_ID,
                policy: { resultDelivery: "finalResult" } }, allowedPrincipalIds: [actor.principalId],
                authorityEpoch: 1, enabled: true, deletionState: "none" },
        });
        const deliveries = createChannelsCollection();
        const storage = { account: { collection: (definition: { id: string }) =>
            definition.id === CHANNEL_DELIVERIES_COLLECTION.id ? deliveries.collection : state.collection } };
        const logger = { info() {}, warn() {}, error() {}, debug() {} };
        const scopedActions = {
            getCurrentExecutionRouting: async () => CHANNELS_EXECUTION_ROUTING,
            execute: async (actionId: "automation.conversation.admit", input: unknown) => {
                expect(actionId).toBe("automation.conversation.admit");
                return await executeConversation({ actionId, input, caller: {
                    kind: "plugin", pluginId: CHANNELS_PLUGIN_ID, contributionLocalId: CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID,
                    materialization: { pluginId: CHANNELS_PLUGIN_ID, machineId: MACHINE_ID, materializationId: CHANNELS_MATERIALIZATION_ID },
                    occurrenceId: CHANNELS_OCCURRENCE_ID, sourceCustody: CHANNELS_SOURCE_CUSTODY,
                } });
            },
            executeAdmittedTargetedOperationWithExecutionOrigin: async (operation: JsonRecord, input: unknown) => {
                expect(operation.identity).toMatchObject({ role: "automationEventAdmit" });
                return {
                    executionOrigin, result: await scenario.admit(input, {
                        plugin: { id: scenario.pluginId, version: VERSION }, surface: "plugin", signal,
                        contribution: { id: scenario.admitActionLocalId, qualifiedId: `${scenario.pluginId}/actions/${scenario.admitActionLocalId}` },
                        caller: { kind: "plugin", pluginId: CHANNELS_PLUGIN_ID,
                            materialization: { pluginId: CHANNELS_PLUGIN_ID, machineId: MACHINE_ID, materializationId: CHANNELS_MATERIALIZATION_ID },
                            contribution: { id: CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID,
                                qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/${CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID}` },
                        },
                        services: { logger, actions: { execute: async (actionId: string, value: unknown) =>
                            await executeEvent({ actionId, input: value, caller: providerEventCaller }),
                        } },
                    }),
                };
            },
        };
        const targetedContributions = { observeForSelf: () => ({ dispose() {}, readCurrent: async () => ({
            generation: CHANNELS_GENERATION, contributions: [providerContributionProjection(scenario)],
        }) }) };
        const channelServices = { ...createIngressNoticeFixture(), storage, logger, targetedContributions,
            sessions: { get: async () => null }, actions: scopedActions };
        const providerFrame = {
            kind: "plugin", pluginId: scenario.pluginId, materialization, executionOrigin,
            contribution: { id: TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive,
                qualifiedId: `${scenario.pluginId}/actions/${TELEGRAM_CHANNEL_ACTION_IDS.webhookReceive}` },
        };
        const pairing = createConversationPairingManager({ generationId: CHANNELS_GENERATION, now: Date.now, randomBytes, createId: randomUUID });
        const ingestObservation = createConversationProviderObservationIngestHandler(pairing);
        const handlerErrors: unknown[] = [];
        const processWebhook = (currentClaim: typeof claim) => processClaimedPluginWebhookDeliveryV1({ claim: currentClaim, credentials, transport: {
            renew: async ({ deliveryId, target, lease, transition }) => PluginWebhookRenewResultV1Schema.parse(
                await post(`/v1/daemon/plugins/webhooks/${deliveryId}/renew`, { v: 1, target, lease, transition })),
            complete: async ({ deliveryId, target, lease, result }) => PluginWebhookSettleResultV1Schema.parse(
                await post(`/v1/daemon/plugins/webhooks/${deliveryId}/complete`, { v: 1, target, lease, result })),
            fail: async ({ deliveryId, target, lease, result, automationAdmissionUnresolved }) => PluginWebhookSettleResultV1Schema.parse(
                await post(`/v1/daemon/plugins/webhooks/${deliveryId}/fail`, {
                    v: 1, target, lease, result,
                    ...(automationAdmissionUnresolved ? { automationAdmissionUnresolved } : {}),
                })),
        }, execute: async (_actionId, input, options) => {
            await options?.beforeHandlerInvocation();
            return await receiveTelegramWebhook(input, {
                plugin: { id: scenario.pluginId, version: VERSION }, surface: "plugin", signal: options?.signal ?? signal,
                caller: { kind: "host", domain: "ingress", originSurface: "webhook",
                    contribution: { id: TELEGRAM_UPDATES_WEBHOOK_ID, qualifiedId: `${scenario.pluginId}/${TELEGRAM_UPDATES_WEBHOOK_ID}` } },
                services: { actions: { execute: async (action: { localId: string } | string, value: unknown) => {
                    if (typeof action === "string") {
                        const result = await executeEvent({
                            actionId: action, input: value, caller: webhookEventCaller,
                            ...(options?.signal ? { signal: options.signal } : {}),
                        });
                        if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
                        return result;
                    }
                    const { localId } = action;
                    const context = {
                        invokedAtMs: Date.now(), plugin: { id: CHANNELS_PLUGIN_ID, version: VERSION },
                        contribution: { id: localId, qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/${localId}` },
                        surface: "plugin", signal, caller: providerFrame, services: channelServices,
                    } as unknown as PluginInvocationContext;
                    if (localId === CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.connectionRead) {
                        return await readConversationProviderConnectionForInvocation(ConversationProviderConnectionReadInputV1Schema.parse(value), context, pairing);
                    }
                    expect(localId).toBe(CONVERSATION_CORE_PROVIDER_ACTION_IDS_V1.observationIngest);
                    return await ingestObservation(ConversationProviderObservationIngestInputV1Schema.parse(value), context);
                } } },
            } as unknown as PluginInvocationContext).catch(error => {
                handlerErrors.push(error);
                throw error;
            });
        } });
        const settledDelivery = await processWebhook(claim);
        if (handlerErrors.length) throw handlerErrors[0];
        if (watchesWebhook) {
            const readRuns = async () => {
                const response = await app.inject({
                    method: "GET", url: `/v3/automations/${webhookWorkflowId}/runs`, headers: { "x-test-user-id": ACCOUNT_ID },
                });
                expect(response.statusCode).toBe(200);
                return AutomationV3RunListResponseSchema.parse(response.json()).runs;
            };
            const matchingRun = expect.objectContaining({ id: expect.any(String), triggerId: TRIGGER_ID, state: "queued" });
            const firstRuns = await readRuns();
            expect(firstRuns).toEqual(admissionFailure === "beforeWrite" ? [] : [matchingRun]);
            expect((await deliverUpdate()).status).toBe(202);
            expect(await db.pluginWebhookDelivery.count({ where: { endpointId: endpoint.webhookEndpointId } })).toBe(1);
            if (admissionFailure !== null) {
                expect(interruptedAdmission).toBe(true);
                expect(settledDelivery).toEqual({ kind: "settled", state: "queued" });
                const pending = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
                vi.useFakeTimers({ toFake: ["Date"] });
                vi.setSystemTime(pending.nextAttemptAt);
                try {
                    const retry = await claimWebhook();
                    expect(retry.attempt).toBe(2);
                    await expect(processWebhook(retry)).resolves.toEqual({ kind: "settled", state: "succeeded" });
                } finally {
                    vi.useRealTimers();
                }
            } else {
                expect(settledDelivery).toEqual({ kind: "settled", state: "succeeded" });
            }
            const finalRuns = await readRuns();
            expect(finalRuns).toEqual([matchingRun]);
            if (firstRuns.length > 0) expect(finalRuns[0]?.id).toBe(firstRuns[0]?.id);
            return;
        }
        const settledRow = await db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id },
            select: { lastErrorCode: true, terminalDisposition: true },
        });
        expect(settledDelivery, JSON.stringify(settledRow)).toEqual({ kind: "settled", state: "succeeded" });
        expect(settledRow.terminalDisposition).toBe("accepted");
        const dueWorkContext = {
            plugin: { id: CHANNELS_PLUGIN_ID, version: VERSION }, surface: "background", invokedAtMs: Date.now(), signal,
            contribution: { id: "ingress-supervisor", qualifiedId: `${CHANNELS_PLUGIN_ID}/backgroundServices/ingress-supervisor` },
            services: channelServices,
        } as unknown as PluginInvocationContext;
        // Channels retains the accepted input through the configured debounce and admits it after the webhook lease closes.
        await vi.waitFor(async () => {
            await runConversationIngressDueWorkForInvocation({}, dueWorkContext);
            expect(await db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).toBe(1);
        }, { timeout: 10_000 });
        const run = await db.automationRun.findFirstOrThrow({ where: { automationId: AUTOMATION_ID } });
        expect(run).toMatchObject({ causeKind: "conversation", state: "queued" });
        expect(await read()).toMatchObject({ automationRunId: run.id, reply: null });
        if (outcome === "cancelled before dispatch") {
            expect(await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, {
                operation: "cancel", runId: run.id, expectedRevision: run.revision,
            }, false)).toMatchObject({ intent: "cancelled", run: { id: run.id, state: "cancelled" } });
            expect((await deliverUpdate()).status).toBe(202);
            await runConversationIngressDueWorkForInvocation({}, dueWorkContext);
            await expect(db.automationRun.findMany({ where: { automationId: AUTOMATION_ID }, select: { id: true, state: true } }))
                .resolves.toEqual([{ id: run.id, state: "cancelled" }]);
            await expect(claimAutomationRun({
                accountId: ACCOUNT_ID, machineId: MACHINE_ID, leaseDurationMs: 30_000,
                claimRequest: { machineInstallationId: MACHINE_INSTALLATION_ID, nonce: randomUUID(), expiresAt: new Date(Date.now() + 30_000) },
            })).resolves.toMatchObject({ run: null });
            expect(await read()).toMatchObject({ stages: wakeStages, automationRunId: run.id, repliedAt: null, reply: null });
            expect(providerSends).toMatchObject([{ chat_id: "789", text: "Waking your machine…" }]);
            return;
        }
        const runClaim = await claimAutomationRun({
            accountId: ACCOUNT_ID, machineId: MACHINE_ID, leaseDurationMs: 30_000,
            claimRequest: { machineInstallationId: MACHINE_INSTALLATION_ID, nonce: randomUUID(), expiresAt: new Date(Date.now() + 30_000) },
        });
        if (!runClaim.run || !runClaim.accountCurrentness) throw new Error("Missing enrolled daemon Run claim");
        const started = await startAutomationRun({ accountId: ACCOUNT_ID, runId: run.id, machineId: MACHINE_ID,
            attempt: runClaim.run.attempt, accountCurrentness: runClaim.accountCurrentness });
        if (!started || !run.replyHandoffId) throw new Error("Missing running Automation handoff");
        expect((await read()).stages).toEqual([...wakeStages, "agentWorking"]);
        const handoffId = run.replyHandoffId;
        const replyText = "The deployment is healthy";
        const resultEnvelope = sealAutomationRunResultStoredEnvelopeV1({
            mode: "e2ee", writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: snapshot.material, randomBytes,
            correspondence: { accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, runId: run.id, handoffId },
            result: { v: 1, kind: "text", text: replyText },
        });
        await expect(succeedAutomationRun({ accountId: ACCOUNT_ID, runId: run.id, machineId: MACHINE_ID,
            attempt: runClaim.run.attempt, accountCurrentness: started.accountCurrentness,
            resultEnvelope: JSON.stringify(resultEnvelope) })).resolves.toMatchObject({ state: "succeeded" });
        const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
        handoff.registerAutomationReplyHandoffRpcHandler({ registerHandler: (method, handler) => {
            handlers.set(method, handler);
        } }, {
            ...crypto, machineId: MACHINE_ID, resolveAccountId: async () => ACCOUNT_ID,
            resolveInstallationId: async () => MACHINE_INSTALLATION_ID,
            acquireRuntimeLease: acquireComposedChannelsRuntimeLease as never,
            executeContributedAction: async (invocation) => ({
                matched: true, result: { ok: true, result: await deliverConversationAutomationResultForInvocation(
                    invocation.input as never, { ...invocation.context, services: { storage } } as unknown as PluginInvocationContext,
                ) },
            }) as never,
        });
        const dispatch = handlers.get(AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1);
        if (!dispatch) throw new Error("Missing enrolled daemon reply handler");
        const dispatchReply = async (request: unknown) => await dispatch(request) as AutomationReplyHandoffDispatchResultV1;
        if (outcome === "confirmed reply after worker loss") {
            const daemonAccepted = createDeferred<void>();
            const releaseAcknowledgement = createDeferred<void>();
            // Hold the transport acknowledgement after the daemon has accepted custody.
            const firstPass = runAutomationReplyHandoffWorkerPass({ now: () => new Date(), dispatch: async request => {
                const result = await dispatchReply(request);
                daemonAccepted.resolve();
                await releaseAcknowledgement.promise;
                return result;
            } });
            try {
                await Promise.race([daemonAccepted.promise, firstPass.then(result => {
                    throw new Error(`Worker ended before daemon acceptance: ${JSON.stringify(result)}`);
                })]);
                const leased = await db.automationRun.findUniqueOrThrow({ where: { id: run.id },
                    select: { replyHandoffDueAt: true, replyHandoffState: true, replyHandoffAttempt: true },
                });
                expect(leased).toMatchObject({ replyHandoffState: "handingOff", replyHandoffAttempt: 1 });
                const leaseExpiresAt = leased.replyHandoffDueAt;
                if (!leaseExpiresAt) throw new Error("Missing reply handoff lease expiry");
                const custodyIds = [...deliveries.rows.keys()];
                expect(custodyIds).toHaveLength(1);
                await expect(runAutomationReplyHandoffWorkerPass({
                    now: () => new Date(leaseExpiresAt.getTime() + 1), dispatch: dispatchReply,
                })).resolves.toEqual({ claimed: true, settled: true });
                expect([...deliveries.rows.keys()]).toEqual(custodyIds);
            } finally {
                releaseAcknowledgement.resolve();
                await firstPass;
            }
            await expect(firstPass).resolves.toEqual({ claimed: true, settled: false });
            await expect(db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).resolves.toMatchObject({ replyHandoffAttempt: 2 });
        } else {
            await expect(runAutomationReplyHandoffWorkerPass({ now: () => new Date(), dispatch: dispatchReply }))
                .resolves.toEqual({ claimed: true, settled: true });
        }
        expect(await read()).toMatchObject({ repliedAt: null, reply: null });
        const runOutwardCycle = () => runConversationOutwardDeliveryCycle({ bindingIds: [], runDeleteFinalization: false, context: {
            plugin: { id: CHANNELS_PLUGIN_ID, version: VERSION }, surface: "background", invokedAtMs: Date.now(), signal,
            contribution: { id: "outward-delivery-supervisor", qualifiedId: `${CHANNELS_PLUGIN_ID}/backgroundServices/outward-delivery-supervisor` },
            services: { ...channelServices,
                actions: { ...scopedActions, executeAdmittedTargetedOperationWithExecutionOrigin: async (_operation: unknown, value: unknown) => ({
                    executionOrigin, result: await deliverTelegramMessage(value, {
                        plugin: { id: scenario.pluginId, version: VERSION }, surface: "plugin", signal,
                        caller: { kind: "plugin", pluginId: CHANNELS_PLUGIN_ID,
                            contribution: { id: "outward-delivery-supervisor", qualifiedId: `${CHANNELS_PLUGIN_ID}/backgroundServices/outward-delivery-supervisor` } },
                        services: { connectedAccounts: { materialize: async () => ({
                            kind: "environment", env: { TELEGRAM_BOT_TOKEN: "123:token" },
                        }) }, http: createFetchPluginHttpRuntime(globalThis.fetch) },
                    } as unknown as PluginInvocationContext),
                }) },
                reportAutomationReplyDelivered: async (receipt: { runId: string; handoffId: string }) => {
                    await post(PLUGIN_WEBHOOK_AUTOMATION_REPLY_RECEIPT_PATH_V1, { v: 1, ...receipt });
                },
            },
        } as unknown as BackgroundServiceContext });
        await runOutwardCycle();
        expect((await deliverUpdate()).status).toBe(202);
        await runOutwardCycle();
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(1);
        expect(providerSends).toMatchObject([
            { chat_id: "789", text: "Waking your machine…" },
            ...(cloudFails ? [{ chat_id: "789", text: expect.stringContaining("5xx") }] : []),
            { chat_id: "789", text: replyText },
        ]);
        const custody = await read();
        expect(custody).toMatchObject({
            stages: [...wakeStages, "agentWorking", ...(providerTimesOut ? [] : ["replied"])],
            machine: { machineId: MACHINE_ID, power: "running" }, automationRunId: run.id,
            incoming: null, incomingConversation: { t: "encrypted" },
            reply: providerTimesOut ? null : resultEnvelope, repliedAt: providerTimesOut ? null : expect.any(Number),
        });
        if (providerTimesOut) {
            expect([...deliveries.rows.values()].map(row => row.value)).toEqual([
                expect.objectContaining({ terminal: true, attention: true,
                    payload: expect.objectContaining({ state: "outcomeUnknown", attemptCount: 1, providerMessageIds: [] }),
                }),
            ]);
        }
        if (custody.incomingConversation?.t !== "encrypted") throw new Error("Missing encrypted conversation input");
        const openedIncoming = openAccountScopedBlobCiphertext({
            kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
            material: snapshot.material,
            ciphertext: custody.incomingConversation.c,
        });
        expect(JSON.stringify(openedIncoming)).toContain(update.message.text);
        expect(JSON.stringify(custody)).not.toContain(update.message.text);
        expect(JSON.stringify(custody)).not.toContain(replyText);
    }, 120_000);

    it("composes provider Event custody with a directly admitted Conversation result handoff", async () => {
        const scenario = await loadScenario("telegram");
        const keyPair = await seedComposedProviderFixture(scenario);
        await seedChannelsCoreReleaseFixture();
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Composed custody loop",
                enabled: true,
                targetType: "existing_session",
                templateCiphertext: strictRecipe(),
                templateVersion: 1,
                assignments: { create: { machineId: MACHINE_ID, enabled: true } },
                triggers: { create: [pluginEventTriggerRow(scenario)] },
            },
        });

        // One canonical persisted Channels binding routes the connection to this
        // Automation with verified final-result delivery.
        const routeOpaqueContext = PluginJsonValueV2Schema.parse({
            v: 1,
            kind: "conversationAutomationResultDelivery",
            connectionId: COMPOSED_CONNECTION_ID,
            bindingId: COMPOSED_BINDING_ID,
            bindingRevision: 1,
            connectionAuthorityEpoch: 4,
            bindingAuthorityEpoch: 1,
            endpoint: scenario.endpoint,
            reply: { providerMessageId: "9" },
            linkPreviewPolicy: "suppress",
        });
        const bindingRowValue = {
            id: COMPOSED_BINDING_ID,
            "record-kind": "binding",
            v: 1,
            "connection-id": COMPOSED_CONNECTION_ID,
            "binding-id": COMPOSED_BINDING_ID,
            "created-at": 1_000,
            "updated-at": 1_000,
            payload: {
                endpoint: scenario.endpoint,
                target: {
                    kind: "automation",
                    automationId: AUTOMATION_ID,
                    policy: { resultDelivery: "finalResult" },
                },
                allowedPrincipalIds: ["person-1"],
                allowBotSenders: false,
                inputMode: "allAllowedMessages",
                inboundDebounceMs: 0,
                linkPreviewPolicy: "suppress",
                senderFeedback: "off",
                authorityEpoch: 1,
                enabled: true,
                deletionState: "none",
            },
        };

        // 1. A real provider occurrence reaches Channels ingress custody and
        //    signed Event admission. While that composed transport is live, a
        //    distinct direct Conversation invocation uses the canonical signed
        //    admission route. The test deliberately does not claim the Event
        //    Run itself owns a reply handoff.
        let conversationRunId: string | null = null;
        const composed = await admitOneTelegramEventOccurrence({
            scenario,
            keyPair,
            initialChannelsRows: [bindingRowValue],
            whileAppOpen: async ({ injectSigned }) => {
                const conversationCaller = {
                    pluginId: CHANNELS_PLUGIN_ID,
                    contributionLocalId: CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID,
                    materialization: {
                        pluginId: CHANNELS_PLUGIN_ID,
                        machineId: MACHINE_ID,
                        materializationId: CHANNELS_MATERIALIZATION_ID,
                    },
                    occurrenceId: CHANNELS_OCCURRENCE_ID,
                    sourceCustody: CHANNELS_SOURCE_CUSTODY,
                };
                // CHAN-16: the direct Conversation binding target verifies
                // through the real plugin-only verifier before final-result
                // delivery is admitted.
                const verified = await injectSigned(
                    AutomationConversationActionHttpPathsV1["automation.conversation.target.verify"],
                    AutomationConversationActionHttpRequestSchemasV1["automation.conversation.target.verify"].parse({
                        v: 1,
                        caller: conversationCaller,
                        input: { automationId: AUTOMATION_ID, resultDelivery: "finalResult" },
                    }),
                );
                expect(verified.statusCode).toBe(200);
                expect(verified.json()).toEqual({ kind: "verified" });

                const occurredAt = Date.now() - 500;
                const resultDelivery = {
                    kind: "finalResult",
                    actionRef: {
                        pluginId: CHANNELS_PLUGIN_ID,
                        localId: CHANNELS_RESULT_DELIVERY_ACTION_LOCAL_ID,
                    },
                    opaqueContext: routeOpaqueContext,
                } as const;
                const occurrenceKey = deriveAutomationOccurrenceKeyV1(
                    buildAutomationConversationOccurrenceEvidenceV1({
                        accountMode: "plain",
                        bindingId: COMPOSED_BINDING_ID,
                        occurrenceId: COMPOSED_CONVERSATION_OCCURRENCE_ID,
                        occurredAt,
                        caller: {
                            pluginId: CHANNELS_PLUGIN_ID,
                            contributionLocalId: CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID,
                            machineId: MACHINE_ID,
                        },
                        sender: { id: "person-1" },
                        text: "Run the composed custody loop",
                        resultDelivery,
                    }),
                );
                const admitBody = AutomationConversationActionHttpRequestSchemasV1["automation.conversation.admit"].parse({
                    v: 1,
                    caller: conversationCaller,
                    input: {
                        automationId: AUTOMATION_ID,
                        bindingId: COMPOSED_BINDING_ID,
                        occurrenceId: COMPOSED_CONVERSATION_OCCURRENCE_ID,
                        occurredAt,
                        sender: { id: "person-1" },
                        text: "Run the composed custody loop",
                        resultDelivery,
                    },
                    replyHandoff: {
                        actionRef: {
                            pluginId: CHANNELS_PLUGIN_ID,
                            localId: CHANNELS_RESULT_DELIVERY_ACTION_LOCAL_ID,
                        },
                        replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
                            mode: "plain",
                            correspondence: { automationId: AUTOMATION_ID, occurrenceKey },
                            opaqueContext: routeOpaqueContext,
                        }),
                    },
                });
                const admitted = await injectSigned(
                    AutomationConversationActionHttpPathsV1["automation.conversation.admit"],
                    admitBody,
                );
                expect(admitted.statusCode).toBe(200);
                const admission = AutomationConversationAdmitResultV1Schema.parse(admitted.json());
                expect(admission).toMatchObject({ kind: "admitted", checkpointSafe: true });
                if (admission.kind !== "admitted") throw new Error("composed conversation admission failed");
                conversationRunId = admission.runId;

                // Conversation replay equality rejoins the same durable Run.
                const replay = await injectSigned(
                    AutomationConversationActionHttpPathsV1["automation.conversation.admit"],
                    admitBody,
                );
                expect(replay.statusCode).toBe(200);
                expect(AutomationConversationAdmitResultV1Schema.parse(replay.json())).toMatchObject({
                    kind: "rejoined",
                    runId: conversationRunId,
                });
            },
        });
        if (conversationRunId === null) throw new Error("composed conversation Run was not admitted");
        const conversationRunIdResolved: string = conversationRunId;
        const handoffId = `automation-reply-handoff:${conversationRunIdResolved}`;
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: conversationRunIdResolved },
            select: {
                causeKind: true,
                triggerId: true,
                replyHandoffState: true,
                replyHandoffId: true,
                replyHandoffActionPluginId: true,
                replyHandoffActionLocalId: true,
                replyHandoffTargetMachineId: true,
                replyHandoffTargetMachineInstallationId: true,
                replyHandoffTargetMaterializationId: true,
            },
        })).resolves.toMatchObject({
            causeKind: "conversation",
            triggerId: null,
            replyHandoffState: "awaitingResult",
            replyHandoffId: handoffId,
            replyHandoffActionPluginId: CHANNELS_PLUGIN_ID,
            replyHandoffActionLocalId: CHANNELS_RESULT_DELIVERY_ACTION_LOCAL_ID,
            replyHandoffTargetMachineId: MACHINE_ID,
            replyHandoffTargetMachineInstallationId: MACHINE_INSTALLATION_ID,
            replyHandoffTargetMaterializationId: CHANNELS_MATERIALIZATION_ID,
        });

        // 2. Daemon execution seam: canonical V3 claim -> start -> settle for
        //    every admitted Run (the Event Run and the Conversation Run).
        const settledRunIds: string[] = [];
        for (let claimIndex = 0; claimIndex < 3; claimIndex += 1) {
            const claim = await claimAutomationRun({
                accountId: ACCOUNT_ID,
                machineId: MACHINE_ID,
                leaseDurationMs: 30_000,
                claimRequest: {
                    machineInstallationId: MACHINE_INSTALLATION_ID,
                    nonce: `composed-custody-claim-${claimIndex}`,
                    expiresAt: new Date(Date.now() + 300_000),
                },
            });
            if (!claim.run || !claim.accountCurrentness) break;
            const started = await startAutomationRun({
                accountId: ACCOUNT_ID,
                runId: claim.run.id,
                machineId: MACHINE_ID,
                attempt: claim.run.attempt,
                accountCurrentness: claim.accountCurrentness,
            });
            if (started === null) throw new Error("claimed composed Run did not start");
            const resultEnvelope = claim.run.causeKind === "conversation"
                ? JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({
                    mode: "plain",
                    correspondence: {
                        accountId: ACCOUNT_ID,
                        automationId: AUTOMATION_ID,
                        runId: claim.run.id,
                        handoffId: `automation-reply-handoff:${claim.run.id}`,
                    },
                    result: { v: 1, kind: "text", text: "Composed Channels custody reply" },
                }))
                : null;
            await expect(succeedAutomationRun({
                accountId: ACCOUNT_ID,
                runId: claim.run.id,
                machineId: MACHINE_ID,
                attempt: claim.run.attempt,
                accountCurrentness: started.accountCurrentness,
                resultEnvelope,
            })).resolves.toMatchObject({ id: claim.run.id, state: "succeeded" });
            settledRunIds.push(claim.run.id);
        }
        expect(settledRunIds.sort()).toEqual([conversationRunIdResolved, (await db.automationRun.findFirstOrThrow({
            where: { accountId: ACCOUNT_ID, causeTriggerKind: "pluginEvent" },
            select: { id: true },
        })).id].sort());
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: conversationRunIdResolved },
            select: { replyHandoffState: true, replyHandoffAttempt: true },
        })).resolves.toMatchObject({ replyHandoffState: "ready", replyHandoffAttempt: 0 });

        // 3. Reply handoff: the real server worker dispatches to the real daemon
        //    RPC receiver, whose Action seam invokes the real Channels result
        //    custody writer against the same Account Collections host.
        const custodyModules = await Promise.all([
            import(/* @vite-ignore */ new URL(
                "../../../../cli/src/rpc/handlers/automationReplyHandoff.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channels/src/automationResultDelivery.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channels/src/collections.ts",
                import.meta.url,
            ).href),
        ]);
        const handlerModule = custodyModules[0] as {
            registerAutomationReplyHandoffRpcHandler: (registrar: unknown, options: Record<string, unknown>) => void;
        };
        const deliverCustody = custodyModules[1]
            .deliverConversationAutomationResultForInvocation as (
                input: unknown,
                context: Record<string, unknown>,
            ) => Promise<unknown>;
        const collectionsModule = custodyModules[2] as {
            CHANNEL_STATE_COLLECTION: unknown;
            CHANNEL_DELIVERIES_COLLECTION: unknown;
        };
        const deliveries = createChannelsCollection();
        const stateCollection = composed.channels.collection;
        const handlers = new Map<string, (
            raw: unknown,
            context?: Readonly<{ signal?: AbortSignal }>,
        ) => Promise<unknown>>();
        handlerModule.registerAutomationReplyHandoffRpcHandler(
            {
                registerHandler: (method: string, handler: (raw: unknown, context?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown>) => {
                    handlers.set(method, handler);
                },
            },
            {
                machineId: MACHINE_ID,
                resolveAccountId: async () => ACCOUNT_ID,
                resolveInstallationId: async () => MACHINE_INSTALLATION_ID,
                resolveAccountEncryptionCurrentness: readComposedAccountCurrentness,
                resolveAccountEncryptionMaterial: async () => null,
                acquireRuntimeLease: acquireComposedChannelsRuntimeLease,
                executeContributedAction: async (invocation: Readonly<{
                    input: unknown;
                    context: Record<string, unknown>;
                }>) => ({
                    matched: true,
                    result: {
                        ok: true,
                        result: await deliverCustody(invocation.input, {
                            ...invocation.context,
                            services: {
                                storage: {
                                    account: {
                                        collection: (requested: unknown) => requested === collectionsModule.CHANNEL_DELIVERIES_COLLECTION
                                            ? deliveries.collection
                                            : stateCollection,
                                    },
                                },
                            },
                        }),
                    },
                }),
            },
        );
        const dispatchHandler = handlers.get(AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1);
        if (dispatchHandler === undefined) throw new Error("composed handoff receiver was not registered");
        const worker = await runAutomationReplyHandoffWorkerPass({
            now: () => new Date(),
            dispatch: async (request: unknown) => await dispatchHandler(request, {
                signal: new AbortController().signal,
            }) as AutomationReplyHandoffDispatchResultV1,
        });
        expect(worker).toMatchObject({ claimed: true, settled: true });

        // 4. Custody truth: the Run reaches accepted from the typed settlement
        //    alone, while Channels owns the one ready outward custody
        //    obligation and every custody detail for this handoff.
        const custodySettled = await db.automationRun.findUniqueOrThrow({
            where: { id: conversationRunIdResolved },
            select: { replyHandoffState: true },
        });
        expect(custodySettled.replyHandoffState).toBe("accepted");
        const deliveryRows = [...deliveries.rows.values()].filter((row) => row.deleted !== true);
        expect(deliveryRows).toHaveLength(1);
        const deliveryPayload = deliveryRows[0]!.value.payload as JsonRecord;
        expect(deliveryPayload).toMatchObject({
            state: "ready",
            attemptCount: 0,
            deliveryKey: `automation:${handoffId}`,
            source: {
                kind: "automationResult",
                automationRunId: conversationRunIdResolved,
                resultId: handoffId,
                automationId: AUTOMATION_ID,
                resultDelivery: "finalResult",
            },
        });
        expect([...composed.channels.rows.values()].every((row) => (
            row.value["record-kind"] !== "ingress-obligation"
            || row.value.terminal === true
        ))).toBe(true);
    }, 120_000);

    it("excludes the Discord integration's own echo at the census while the adjacent human occurrence admits one Run", async () => {
        const humanScenario = await loadScenario("discord");
        const selfScenario = await loadScenario("discord", { discordSelfEcho: true });
        const keyPair = await seedComposedProviderFixture(humanScenario);
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Discord self-echo composed Event",
                enabled: true,
                targetType: "existing_session",
                templateCiphertext: strictRecipe(),
                templateVersion: 1,
                assignments: { create: { machineId: MACHINE_ID, enabled: true } },
                triggers: { create: [pluginEventTriggerRow(humanScenario)] },
            },
        });

        const cliModules = await Promise.all([
            import(/* @vite-ignore */ new URL(
                "../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost.ts",
                import.meta.url,
            ).href),
        ]);
        const createExecutor = cliModules[0].createAutomationEventActionExecutor as (
            input: JsonRecord,
        ) => DynamicExecutor;
        const createAdoptedSet = cliModules[1].createAutomationEventAdoptedDefinitionSetHostV1 as (
            input: JsonRecord,
        ) => JsonRecord & Readonly<{ refresh(): Promise<unknown> }>;
        const materialization = {
            pluginId: humanScenario.pluginId,
            machineId: MACHINE_ID,
            materializationId: MATERIALIZATION_ID,
        };
        const credentials = {
            token: "channels-provider-composed-token",
            encryption: { type: "legacy" as const, secret: new Uint8Array(32).fill(9) },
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
                        keyPair,
                        path,
                    }),
                },
                payload: body,
            });
            const adoptedSet = createAdoptedSet({
                credentials,
                caller: materialization,
                occurrenceId: PROVIDER_OCCURRENCE_ID,
                sourceCustody: PROVIDER_SOURCE_CUSTODY,
                transport: { kind: "socket" },
                occurrenceSignal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                readStoredDefinitions: async (params: JsonRecord) => {
                    if (!isRecord(params.caller) || !isRecord(params.input)) {
                        throw new Error("stored definition request is invalid");
                    }
                    const body = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse({
                        v: 1,
                        caller: params.caller,
                        input: params.input,
                    });
                    const response = await injectSigned(
                        AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
                        body,
                    );
                    expect(response.statusCode).toBe(200);
                    return response.json();
                },
                resolveAccountEncryptionCurrentness: readComposedAccountCurrentness,
                resolveAccountEncryptionMaterial: async () => null,
            });
            await requireAdoptedDefinitionSet(adoptedSet);
            const executor = createExecutor({
                credentials,
                revalidateCallerMaterialization: async () => true,
                revalidateCallerOccurrence: async () => true,
                resolveAccountId: async () => ACCOUNT_ID,
                resolveAdoptedDefinitionSet: (
                    _caller: unknown,
                    _generation: string,
                    transport: Readonly<{ kind: string }>,
                ) => transport.kind === "socket" ? adoptedSet : null,
                transport: {
                    execute: async (actionId: string, request: unknown) => {
                        if (!(actionId in AutomationEventActionHttpRequestSchemasV1)) {
                            throw new Error(`unexpected Automation action ${actionId}`);
                        }
                        const body = AutomationEventActionHttpRequestSchemasV1[
                            actionId as keyof typeof AutomationEventActionHttpRequestSchemasV1
                        ].parse(request);
                        const path = AutomationEventActionHttpPathsV1[
                            actionId as keyof typeof AutomationEventActionHttpPathsV1
                        ];
                        const response = await injectSigned(path, body);
                        expect(response.statusCode).toBe(200);
                        return response.json();
                    },
                },
            });

            const connectionId = "connection-discord";
            const authorityEpoch = 4;
            const connection = await (async () => {
                const fixtureModule = await import(/* @vite-ignore */ new URL(
                    "../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture.ts",
                    import.meta.url,
                ).href) as {
                    createCurrentConversationConnectionFixture: (input: JsonRecord) => JsonRecord;
                };
                return fixtureModule.createCurrentConversationConnectionFixture({
                    connectionId,
                    authority: {
                        providerPluginId: humanScenario.pluginId,
                        providerContributionSelection: {
                            contributionId: humanScenario.contributionId,
                            immutableGenerationId: PROVIDER_GENERATION,
                        },
                        providerSetupInput: { source: "composed-test" },
                        credentialRef: humanScenario.credentialRef,
                        transportOrigin: {
                            serverIdentityId: SERVER_IDENTITY_ID,
                            materializationRef: materialization,
                        },
                        providerConnectionKey: humanScenario.providerConnectionKey,
                        providerConfig: humanScenario.providerConfig,
                        routingIdentityKey: "r".repeat(43),
                        integrationPrincipal: humanScenario.integrationPrincipal,
                        authorityEpoch,
                    },
                    transport: humanScenario.connectionTransport,
                    overlapSafety: "safe",
                    replayContinuity: humanScenario.replayContinuity,
                    outboundTextLimit: { maximum: 4_096, unit: "utf8Bytes" },
                });
            })();
            const channels = createChannelsCollection(connection);
            let currentScenario = selfScenario;
            const noticeServices = createIngressNoticeFixture();
            const channelsContext = {
                invokedAtMs: Date.now(),
                plugin: { id: CHANNELS_PLUGIN_ID, version: VERSION },
                contribution: {
                    id: "provider/observation-ingest-v1",
                    qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/provider/observation-ingest-v1`,
                },
                surface: "plugin",
                caller: {
                    kind: "plugin",
                    pluginId: humanScenario.pluginId,
                    contribution: {
                        id: "gateway",
                        qualifiedId: `${humanScenario.pluginId}/backgroundServices/provider-observer`,
                    },
                    materialization,
                    executionOrigin: { serverIdentityId: SERVER_IDENTITY_ID, materializationRef: materialization },
                },
                signal: new AbortController().signal,
                services: {
                    ...noticeServices,
                    storage: { account: { collection: () => channels.collection } },
                    sessions: { get: async () => null },
                    targetedContributions: {
                        observeForSelf: () => ({
                            dispose() {},
                            readCurrent: async () => ({
                                generation: CHANNELS_GENERATION,
                                contributions: [providerContributionProjection(humanScenario)],
                            }),
                        }),
                    },
                    actions: {
                        execute: async () => {
                            throw new Error("unexpected generic Channels action");
                        },
                        getCurrentExecutionRouting: async () => CHANNELS_EXECUTION_ROUTING,
                        executeAdmittedTargetedOperationWithExecutionOrigin: async (
                            operation: JsonRecord,
                            actionInput: unknown,
                        ) => {
                            if (!isRecord(operation.identity)) {
                                throw new Error("unexpected provider operation");
                            }
                            if (operation.identity.role !== "automationEventAdmit") {
                                throw new Error("unexpected provider operation");
                            }
                            const scenario = currentScenario;
                            return {
                                result: await scenario.admit(actionInput, {
                                    plugin: { id: scenario.pluginId, version: VERSION },
                                    contribution: {
                                        id: scenario.admitActionLocalId,
                                        qualifiedId: `${scenario.pluginId}/actions/${scenario.admitActionLocalId}`,
                                    },
                                    surface: "plugin",
                                    caller: {
                                        kind: "plugin",
                                        pluginId: CHANNELS_PLUGIN_ID,
                                        contribution: {
                                            id: "provider/observation-ingest-v1",
                                            qualifiedId: `${CHANNELS_PLUGIN_ID}/actions/provider/observation-ingest-v1`,
                                        },
                                        materialization: {
                                            pluginId: CHANNELS_PLUGIN_ID,
                                            machineId: MACHINE_ID,
                                            materializationId: CHANNELS_MATERIALIZATION_ID,
                                        },
                                    },
                                    signal: new AbortController().signal,
                                    services: {
                                        actions: {
                                            execute: async (actionId: string, actionInputInner: unknown) => await executor({
                                                actionId,
                                                input: actionInputInner,
                                                caller: {
                                                    kind: "plugin",
                                                    pluginId: scenario.pluginId,
                                                    contributionLocalId: scenario.admitActionLocalId,
                                                    occurrenceId: PROVIDER_OCCURRENCE_ID,
                                                    sourceCustody: PROVIDER_SOURCE_CUSTODY,
                                                    materialization,
                                                },
                                            }),
                                        },
                                        logger: { debug() {}, info() {}, warn() {}, error() {} },
                                    },
                                }),
                                executionOrigin: {
                                    serverIdentityId: SERVER_IDENTITY_ID,
                                    materializationRef: materialization,
                                },
                            };
                        },
                    },
                },
            };
            const ingressModule = await import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channels/src/ingress.ts",
                import.meta.url,
            ).href) as {
                ingestConversationProviderObservationForInvocation: (
                    input: JsonRecord,
                    context: unknown,
                ) => Promise<void>;
            };

            // The integration's own Gateway echo — the same entry the real
            // worker builds with a null Event candidate — traverses the one
            // census/checkpoint owner and settles checkpoint-safe with zero
            // Event custody and zero Runs.
            await expect(ingressModule.ingestConversationProviderObservationForInvocation(
                { connectionId, authorityEpoch, entry: selfScenario.observation },
                channelsContext,
            )).resolves.toBeUndefined();
            expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(0);
            expect([...channels.rows.values()].filter((row) => (
                row.deleted !== true && row.value["record-kind"] === "ingress-obligation"
            ))).toHaveLength(0);

            // The adjacent human occurrence in the same channel admits exactly
            // one Run through the same census and the provider's admit Action.
            currentScenario = humanScenario;
            noticeServices.notifications.send.mockClear();
            await expect(ingressModule.ingestConversationProviderObservationForInvocation(
                { connectionId, authorityEpoch, entry: humanScenario.observation },
                channelsContext,
            )).resolves.toBeUndefined();
            expect(noticeServices.notifications.send).toHaveBeenCalledOnce();
            expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(1);
            const admittedRun = await db.automationRun.findFirstOrThrow({
                where: { accountId: ACCOUNT_ID },
                select: { triggerId: true, causeKind: true, causeTriggerKind: true, state: true },
            });
            expect(admittedRun).toMatchObject({
                triggerId: TRIGGER_ID,
                causeKind: "trigger",
                causeTriggerKind: "pluginEvent",
                state: "queued",
            });
            expect([...channels.rows.values()].some((row) => (
                row.deleted !== true
                && row.value["record-kind"] === "ingress-obligation"
                && row.value.terminal === true
            ))).toBe(true);
        } finally {
            await app.close();
        }
    }, 120_000);

    it.each(["legacy", "workflow-v2"] as const)("rejoins %s Conversation custody after lost responses without a second send", async (recipeKind) => {
        const scenario = await loadScenario("telegram");
        const keyPair = await seedComposedProviderFixture(scenario);
        await seedChannelsCoreReleaseFixture();
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Composed custody response-loss loop",
                enabled: true,
                targetType: "existing_session",
                templateCiphertext: strictRecipe(),
                templateVersion: 1,
                assignments: { create: { machineId: MACHINE_ID, enabled: true } },
                triggers: { create: [pluginEventTriggerRow(scenario)] },
            },
        });

        const routeOpaqueContext = PluginJsonValueV2Schema.parse({
            v: 1,
            kind: "conversationAutomationResultDelivery",
            connectionId: COMPOSED_CONNECTION_ID,
            bindingId: COMPOSED_BINDING_ID,
            bindingRevision: 1,
            connectionAuthorityEpoch: 4,
            bindingAuthorityEpoch: 1,
            endpoint: scenario.endpoint,
            reply: { providerMessageId: "9" },
            linkPreviewPolicy: "suppress",
        });
        const bindingRowValue = {
            id: COMPOSED_BINDING_ID,
            "record-kind": "binding",
            v: 1,
            "connection-id": COMPOSED_CONNECTION_ID,
            "binding-id": COMPOSED_BINDING_ID,
            "created-at": 1_000,
            "updated-at": 1_000,
            payload: {
                endpoint: scenario.endpoint,
                target: {
                    kind: "automation",
                    automationId: AUTOMATION_ID,
                    policy: { resultDelivery: "finalResult" },
                },
                allowedPrincipalIds: ["person-1"],
                allowBotSenders: false,
                inputMode: "allAllowedMessages",
                inboundDebounceMs: 750,
                linkPreviewPolicy: "suppress",
                senderFeedback: "off",
                authorityEpoch: 1,
                enabled: true,
                deletionState: "none",
            },
        };

        let conversationRunId: string | null = null;
        const composed = await admitOneTelegramEventOccurrence({
            scenario,
            keyPair,
            initialChannelsRows: [bindingRowValue],
            whileAppOpen: async ({ injectSigned }) => {
                const conversationCaller = {
                    pluginId: CHANNELS_PLUGIN_ID,
                    contributionLocalId: CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID,
                    materialization: {
                        pluginId: CHANNELS_PLUGIN_ID,
                        machineId: MACHINE_ID,
                        materializationId: CHANNELS_MATERIALIZATION_ID,
                    },
                    occurrenceId: CHANNELS_OCCURRENCE_ID,
                    sourceCustody: CHANNELS_SOURCE_CUSTODY,
                };
                const occurredAt = Date.now() - 500;
                const resultDelivery = {
                    kind: "finalResult",
                    actionRef: {
                        pluginId: CHANNELS_PLUGIN_ID,
                        localId: CHANNELS_RESULT_DELIVERY_ACTION_LOCAL_ID,
                    },
                    opaqueContext: routeOpaqueContext,
                } as const;
                const occurrenceKey = deriveAutomationOccurrenceKeyV1(
                    buildAutomationConversationOccurrenceEvidenceV1({
                        accountMode: "plain",
                        bindingId: COMPOSED_BINDING_ID,
                        occurrenceId: COMPOSED_CONVERSATION_OCCURRENCE_ID,
                        occurredAt,
                        caller: {
                            pluginId: CHANNELS_PLUGIN_ID,
                            contributionLocalId: CHANNELS_INGRESS_CONTRIBUTION_LOCAL_ID,
                            machineId: MACHINE_ID,
                        },
                        sender: { id: "person-1" },
                        text: "Run the response-loss custody loop",
                        resultDelivery,
                    }),
                );
                const admitBody = AutomationConversationActionHttpRequestSchemasV1["automation.conversation.admit"].parse({
                    v: 1,
                    caller: conversationCaller,
                    input: {
                        automationId: AUTOMATION_ID,
                        bindingId: COMPOSED_BINDING_ID,
                        occurrenceId: COMPOSED_CONVERSATION_OCCURRENCE_ID,
                        occurredAt,
                        sender: { id: "person-1" },
                        text: "Run the response-loss custody loop",
                        resultDelivery,
                    },
                    replyHandoff: {
                        actionRef: {
                            pluginId: CHANNELS_PLUGIN_ID,
                            localId: CHANNELS_RESULT_DELIVERY_ACTION_LOCAL_ID,
                        },
                        replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
                            mode: "plain",
                            correspondence: { automationId: AUTOMATION_ID, occurrenceKey },
                            opaqueContext: routeOpaqueContext,
                        }),
                    },
                });
                const admitted = await injectSigned(
                    AutomationConversationActionHttpPathsV1["automation.conversation.admit"],
                    admitBody,
                );
                expect(admitted.statusCode).toBe(200);
                const admission = AutomationConversationAdmitResultV1Schema.parse(admitted.json());
                expect(admission).toMatchObject({ kind: "admitted", checkpointSafe: true });
                if (admission.kind === "admitted") conversationRunId = admission.runId;
            },
        });
        if (conversationRunId === null) throw new Error("composed conversation Run was not admitted");
        const conversationRunIdResolved: string = conversationRunId;
        const handoffId = `automation-reply-handoff:${conversationRunIdResolved}`;

        for (let claimIndex = 0; claimIndex < 2; claimIndex += 1) {
            const claim = await claimAutomationRun({
                accountId: ACCOUNT_ID,
                machineId: MACHINE_ID,
                leaseDurationMs: 30_000,
                claimRequest: {
                    machineInstallationId: MACHINE_INSTALLATION_ID,
                    nonce: `response-loss-claim-${claimIndex}`,
                    expiresAt: new Date(Date.now() + 300_000),
                },
            });
            if (!claim.run || !claim.accountCurrentness) break;
            if (claim.run.causeKind !== "conversation") continue;
            const started = await startAutomationRun({
                accountId: ACCOUNT_ID,
                runId: claim.run.id,
                machineId: MACHINE_ID,
                attempt: claim.run.attempt,
                accountCurrentness: claim.accountCurrentness,
            });
            if (started === null) throw new Error("claimed response-loss Run did not start");
            await expect(succeedAutomationRun({
                accountId: ACCOUNT_ID,
                runId: claim.run.id,
                machineId: MACHINE_ID,
                attempt: claim.run.attempt,
                accountCurrentness: started.accountCurrentness,
                resultEnvelope: JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({
                    mode: "plain",
                    correspondence: {
                        accountId: ACCOUNT_ID,
                        automationId: AUTOMATION_ID,
                        runId: claim.run.id,
                        handoffId: `automation-reply-handoff:${claim.run.id}`,
                    },
                    result: { v: 1, kind: "text", text: "Response-loss custody reply" },
                })),
            })).resolves.toMatchObject({ id: claim.run.id, state: "succeeded" });
        }
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: conversationRunIdResolved },
            select: { replyHandoffState: true },
        })).resolves.toMatchObject({ replyHandoffState: "ready" });

        const replyText = "Response-loss custody reply";
        if (recipeKind === "workflow-v2") {
            // Use the persisted final-result shape emitted when an Action's
            // selected JSON field is a string.
            await db.automationRun.update({
                where: { id: conversationRunIdResolved },
                data: {
                    workflowCustodyState: "settled",
                    resultEnvelope: JSON.stringify(sealWorkflowFinalResultStoredEnvelopeV1({
                        mode: "plain",
                        binding: { v: 1, purpose: "final_result", accountId: ACCOUNT_ID, runId: conversationRunIdResolved },
                        finalResult: {
                            kind: "happier.workflow-final-result.v1",
                            result: { kind: "json", value: replyText },
                            producerInvocation: { recordId: "read-fixture" },
                        },
                    })),
                    resultEnvelopeBytes: null,
                },
            });
        }

        const custodyModules = await Promise.all([
            import(/* @vite-ignore */ new URL(
                "../../../../cli/src/rpc/handlers/automationReplyHandoff.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channels/src/automationResultDelivery.ts",
                import.meta.url,
            ).href),
            import(/* @vite-ignore */ new URL(
                "../../../../../packages/plugins/channels/src/collections.ts",
                import.meta.url,
            ).href),
        ]);
        const handlerModule = custodyModules[0] as {
            registerAutomationReplyHandoffRpcHandler: (registrar: unknown, options: Record<string, unknown>) => void;
        };
        const deliverCustody = custodyModules[1]
            .deliverConversationAutomationResultForInvocation as (
                input: unknown,
                context: Record<string, unknown>,
            ) => Promise<unknown>;
        const collectionsModule = custodyModules[2] as {
            CHANNEL_STATE_COLLECTION: unknown;
            CHANNEL_DELIVERIES_COLLECTION: unknown;
        };
        const deliveries = createChannelsCollection();
        const stateCollection = composed.channels.collection;
        const handlers = new Map<string, (
            raw: unknown,
            context?: Readonly<{ signal?: AbortSignal }>,
        ) => Promise<unknown>>();
        handlerModule.registerAutomationReplyHandoffRpcHandler(
            {
                registerHandler: (method: string, handler: (raw: unknown, context?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown>) => {
                    handlers.set(method, handler);
                },
            },
            {
                machineId: MACHINE_ID,
                resolveAccountId: async () => ACCOUNT_ID,
                resolveInstallationId: async () => MACHINE_INSTALLATION_ID,
                resolveAccountEncryptionCurrentness: readComposedAccountCurrentness,
                resolveAccountEncryptionMaterial: async () => null,
                workflowRunStorage: {
                    execute: async ({ runId }: { runId: string }) => inTx(tx =>
                        readWorkflowRunRecipientCensusInTx(tx, { actorAccountId: ACCOUNT_ID, runId })),
                },
                acquireRuntimeLease: acquireComposedChannelsRuntimeLease,
                executeContributedAction: async (invocation: Readonly<{
                    input: unknown;
                    context: Record<string, unknown>;
                }>) => ({
                    matched: true,
                    result: {
                        ok: true,
                        result: await deliverCustody(invocation.input, {
                            ...invocation.context,
                            services: {
                                storage: {
                                    account: {
                                        collection: (requested: unknown) => requested === collectionsModule.CHANNEL_DELIVERIES_COLLECTION
                                            ? deliveries.collection
                                            : stateCollection,
                                    },
                                },
                            },
                        }),
                    },
                }),
            },
        );
        const dispatchHandler = handlers.get(AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1);
        if (dispatchHandler === undefined) throw new Error("composed handoff receiver was not registered");

        const http = createServer();
        const io = new Server(http, { transports: ["websocket"], serveClient: false });
        registerSocketRoomDiscovery(io);
        onTestFinished(async () => { await io.close(); });
        http.listen(0, "127.0.0.1");
        await once(http, "listening");
        const address = http.address();
        if (!address || typeof address === "string") throw new Error("Missing handoff socket listener");

        const accepted = once(io, "connection");
        const daemon = connect(`http://127.0.0.1:${address.port}`, {
            transports: ["websocket"], reconnection: false, forceNew: true,
        });
        onTestFinished(() => { daemon.disconnect(); });
        await once(daemon, "connect");
        const [target] = await accepted as [Socket];
        target.data = {
            userId: ACCOUNT_ID,
            clientType: "machine-scoped",
            machineId: MACHINE_ID,
            [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: MACHINE_INSTALLATION_ID,
        };
        const method = `${MACHINE_ID}:${AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1}`;
        await target.join(buildRpcMethodRoom({ userId: ACCOUNT_ID, method }));

        let dispatchCalls = 0;
        let daemonSettlement: unknown;
        let daemonDiagnostics: unknown;
        const loseResponses = recipeKind === "legacy" ? 2 : 0;
        daemon.on(SOCKET_RPC_EVENTS.REQUEST, async (request: SocketRpcRequestPayload, ack: (response: unknown) => void) => {
            dispatchCalls += 1;
            const context = {
                signal: new AbortController().signal,
                reportOperationDiagnostics: (diagnostic: unknown) => { daemonDiagnostics = diagnostic; },
            };
            daemonSettlement = await dispatchHandler(request.params, context);
            ack(dispatchCalls <= loseResponses ? null : daemonSettlement);
        });
        const dispatch = createAutomationReplyHandoffDaemonDispatcher({ io });
        const firstPass = await runAutomationReplyHandoffWorkerPass({
            now: () => new Date(),
            dispatch,
        });
        expect(firstPass).toMatchObject({ claimed: true, settled: true });
        expect(dispatchCalls).toBe(1);
        expect(daemonSettlement, JSON.stringify(daemonDiagnostics)).toMatchObject({ kind: "settled", settlement: { kind: "accepted" } });
        // The custody row is durable even though its settlement never arrived.
        const custodyAfterLoss = [...deliveries.rows.values()].filter((row) => row.deleted !== true);
        expect(custodyAfterLoss).toHaveLength(1);
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: conversationRunIdResolved },
            select: { replyHandoffState: true, replyHandoffAttempt: true },
        })).resolves.toMatchObject({ replyHandoffState: loseResponses ? "ready" : "accepted", replyHandoffAttempt: 1 });

        const outward = await import(/* @vite-ignore */ new URL(
            "../../../../../packages/plugins/channels/src/outwardDelivery.ts",
            import.meta.url,
        ).href) as typeof import("../../../../../packages/plugins/channels/src/outwardDelivery");
        const signal = new AbortController().signal;
        // The shared Collection fixture is the external storage host; custody
        // parsing, claiming, settlement and terminality remain real.
        const storage = {
            stateCollection,
            deliveriesCollection: deliveries.collection,
            signal,
        } as unknown as Parameters<typeof outward.createConversationOutwardDeliveryCollectionStore>[0];
        const store = outward.createConversationOutwardDeliveryCollectionStore(storage);
        const scanner = outward.createConversationOutwardDeliveryCollectionScanner(storage);
        const pending = await scanner.scan({ now: Date.now(), limit: 1 });
        expect(pending.kind).toBe("ready");
        if (pending.kind !== "ready" || !pending.records[0]) throw new Error("Missing ready Channels custody");
        const original = pending.records[0];
        if (original.obligation.content === null) throw new Error("Ready custody lost its content");
        const obligation = { ...original.obligation, content: original.obligation.content };
        let providerCalls = 0;
        const providerState = recipeKind === "legacy" ? "outcomeUnknown" : "delivered";
        const deliver: Parameters<typeof outward.deliverConversationOutwardDelivery>[0]["deliver"] = async ({ obligation }) => {
            providerCalls += 1;
            expect(obligation).toMatchObject({
                endpoint: scenario.endpoint,
                content: { text: replyText },
                replyContext: { replyToMessageId: "9" },
            });
            return { kind: providerState, providerMessageIds: ["10"] } as const;
        };
        const delivery = { store, obligation, signal, deliver,
            now: Date.now,
            authority: outward.createConversationOutwardDeliveryCollectionAuthority({ stateCollection }) };
        expect(await outward.deliverConversationOutwardDelivery({ ...delivery,
            retainedRecord: original, attemptId: "provider-unknown" }))
            .toMatchObject({ kind: "settled", custody: { state: providerState } });
        expect(providerCalls).toBe(1);

        if (!loseResponses) {
            expect(await runAutomationReplyHandoffWorkerPass({
                now: () => new Date(Date.now() + 60_000), dispatch,
            })).toEqual({ claimed: false, settled: false });
            expect(dispatchCalls).toBe(1);
            return;
        }

        // The retry re-leases the SAME handoff id; the deterministic custody
        // writer rejoins the existing row instead of creating a second one.
        const retryPass = await runAutomationReplyHandoffWorkerPass({
            now: () => new Date(Date.now() + 60_000),
            dispatch,
        });
        expect(retryPass).toMatchObject({ claimed: true, settled: true });
        expect(dispatchCalls).toBe(2);
        expect([...deliveries.rows.values()].filter((row) => row.deleted !== true)).toHaveLength(1);
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: conversationRunIdResolved },
            select: { replyHandoffState: true, replyHandoffAttempt: true },
        })).resolves.toMatchObject({ replyHandoffState: "ready", replyHandoffAttempt: 2 });
        expect(await runAutomationReplyHandoffWorkerPass({
            now: () => new Date(Date.now() + 180_000), dispatch,
        })).toMatchObject({ claimed: true, settled: true });
        expect(dispatchCalls).toBe(3);
        const settledRun = await db.automationRun.findUniqueOrThrow({
            where: { id: conversationRunIdResolved },
            select: { replyHandoffState: true, replyHandoffAttempt: true },
        });
        expect(settledRun.replyHandoffState).toBe("accepted");
        expect(settledRun.replyHandoffAttempt).toBe(3);
        // Rejoin is exact at the Channels custody owner: the retry settles the
        // same durable row the lost first attempt created, keyed by the same
        // handoff id. No server-side proof blob records that fact.
        const rejoinedCustody = [...deliveries.rows.values()].filter((row) => row.deleted !== true);
        expect(rejoinedCustody).toHaveLength(1);
        expect(rejoinedCustody[0]!.rowId).toBe(custodyAfterLoss[0]!.rowId);
        expect((rejoinedCustody[0]!.value.payload as JsonRecord)).toMatchObject({
            state: providerState,
            deliveryKey: `automation:${handoffId}`,
            source: {
                kind: "automationResult",
                automationRunId: conversationRunIdResolved,
                resultId: handoffId,
            },
        });
        const retained = await store.lookup(obligation);
        expect(retained.kind).toBe("rejoined");
        if (retained.kind !== "rejoined") throw new Error("Missing retained Channels custody");
        expect(await outward.deliverConversationOutwardDelivery({ ...delivery,
            retainedRecord: retained.record, attemptId: "must-not-redeliver" }))
            .toMatchObject({ kind: "settled", custody: { state: providerState } });
        expect(providerCalls).toBe(1);
    }, 120_000);
});
