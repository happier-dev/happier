import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import Fastify, { type FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import {
    admitAccountWritePolicy,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
    signAccountContentKeyBindingV1,
    AutomationConversationAdmitInputV1Schema,
    AutomationConversationOccurrenceEvidenceV1Schema,
    AutomationStoredContentEnvelopeV1Schema,
    AutomationStoredWorkflowDefinitionV2ReadSchema,
    AutomationTriggerIdSchema,
    AutomationV3WorkerClaimResponseSchema,
    DEFAULT_ACTIONS_SETTINGS_V1,
    DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
    DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1,
    automationReplyHandoffIdForRunV1,
    buildAutomationConversationOccurrenceEvidenceV1,
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
    createAccountScopedCryptoMaterialSnapshotV1,
    deriveAutomationOccurrenceKeyV1,
    deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1,
    normalizePluginReleaseFactsV1,
    openAccountScopedBlobCiphertext,
    openAutomationConversationReplyContextStoredEnvelopeV1,
    parseAutomationRunExecutionRecipeV1,
    parseAutomationStoredDefinitionExecutionRecipeV1,
    sealAccountScopedBlobCiphertext,
    sealAutomationConversationReplyContextStoredEnvelopeV1,
    sealAutomationOccurrenceTriggerEvidenceEnvelopeV1,
    sealAutomationRunTriggerEvidenceEnvelopeV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    serializeAutomationRunExecutionRecipeV1,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
    type AccountScopedCryptoMaterial,
    type AccountScopedCryptoMaterialSnapshotV1,
    type AutomationConversationResultDeliveryV1,
    type AutomationConversationScopedTriggerEvidenceV1,
    type PluginJsonValueV2,
    type JsonValue,
} from "@happier-dev/protocol";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountContentRootV2, deriveArmedWorkflowRunKeyV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { openAutomationKeptConversationRecipientV1, sealAutomationKeptConversationEvidenceV1 } from "@happier-dev/protocol/automations/automationEventTriggerEvidence";
import { openAutomationKeptStartMaterialV1, prepareAutomationKeptStartGrantV1 } from "@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1";
import { matchesArmedWorkflowRunKeyV1 } from "@happier-dev/protocol/workflows/workflowStepSessionV1";

import { registerAccountEncryptionMigrateRoutes } from "@/app/api/routes/account/registerAccountEncryptionMigrateRoutes";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { readWorkflowRunRecipientCensusInTx } from "@/app/workflows/workflowRunAccess";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";

import { encodePlainAutomationOccurrenceEvidence } from "./automationOccurrencePersistence";
import {
    createAutomationTrigger,
    deleteAutomation,
    getAutomation,
    updateAutomation,
} from "./automationCrudService";
import { claimAutomationRun, selectPressedWorkflowClaimTarget, toAutomationV3WorkerClaimResponse } from "./automationClaimService";
import { readAutomationKeptConversationRecipientInTx } from "./automationKeptStart";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";
import { readAdmittedTriggerDefinition } from "./automationRunPresetPlacement";
import {
    authorizeAutomationReplyHandoffRedelivery,
    claimNextAutomationReplyHandoff,
    findNextAutomationReplyHandoffDueAt,
} from "./automationReplyHandoffService";
import {
    admitAutomationConversationV1 as admitPlainAutomationConversationV1,
    admitEncryptedAutomationConversationV1,
    AutomationConversationAdmissionCallerError,
} from "./automationConversationAdmissionService";
import {
    listAutomationConversationTargetsV1,
    verifyAutomationConversationTargetV1,
} from "./automationConversationTargetVerificationService";

const ACCOUNT_ID = "account-conversation-admission";
const MACHINE_ID = "machine-conversation-admission";
const MACHINE_INSTALLATION_ID = "installation-conversation-admission";
const MATERIALIZATION_ID = "materialization-conversation-admission";
const SERVER_IDENTITY_ID = "srv_conversationAdmission";
const PLUGIN_ID = "happier.channels";
const PLUGIN_VERSION = "1.0.0";
const OTHER_PLUGIN_ID = "com.example.other";
const AUTOMATION_ID = "automation-conversation-admission";
const ARCHIVE_DIGEST = `sha256:${"a".repeat(64)}`;
const CONTRIBUTION_LOCAL_ID = "provider/observation-ingest-v1";
const BINDING_ID = "binding-conversation-admission";

const caller = {
    pluginId: PLUGIN_ID,
    contributionLocalId: CONTRIBUTION_LOCAL_ID,
    machineId: MACHINE_ID,
    machineInstallationId: MACHINE_INSTALLATION_ID,
    materializationId: MATERIALIZATION_ID,
    sourceCustody: {
        kind: "bundled_first_party",
        packagedRuntime: {
            kind: "cli_version_root",
            versionRootId: "channels-test-cli-root",
        },
    },
} as const;

const releaseFacts = normalizePluginReleaseFactsV1({
    ref: { pluginId: PLUGIN_ID, version: PLUGIN_VERSION },
    archiveDigestSha256: ARCHIVE_DIGEST,
    normalizedManifest: {
        schemaVersion: 2,
        id: PLUGIN_ID,
        version: PLUGIN_VERSION,
        displayName: "Channels conversation admission fixture",
        engines: { happier: "^1.0.0" },
        runtime: { apiVersion: 1 },
        entrypoints: { daemon: "./dist/index.js" },
        contributes: { actions: [], events: [], webhooks: [] },
    },
    collectionContracts: [],
    uiSlots: [],
    packageAssetArchive: {
        archiveDigestSha256: `sha256:${"d".repeat(64)}`,
        resources: [],
    },
});

function strictConversationRunRecipe(
    target: Readonly<{ kind: "existingSession"; sessionId: string }> = {
        kind: "existingSession",
        sessionId: "session-conversation-target",
    },
    templateVersion = 3,
    prompt = "Respond to the Conversation message.",
): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion,
        template: {
            t: "plain",
            v: { v: 1, prompt },
        },
        triggerEvidence: null,
        target,
    });
    if (serialized.kind !== "available") {
        throw new Error("Failed to construct a strict Conversation Run execution recipe");
    }
    return serialized.serialized;
}

const FINAL_RESULT_DELIVERY = {
    kind: "finalResult",
    actionRef: {
        pluginId: "happier.channels",
        localId: "automation/result-deliver-v1",
    },
    opaqueContext: {
        connectionId: "connection-1",
        bindingId: BINDING_ID,
    },
} satisfies AutomationConversationResultDeliveryV1;

function conversationInput(params: Readonly<{
    resultDelivery?: AutomationConversationResultDeliveryV1;
}> = {}) {
    return {
        automationId: AUTOMATION_ID,
        bindingId: BINDING_ID,
        occurrenceId: "conversation-occurrence-admission",
        occurredAt: 1_723_247_200_000,
        sender: { id: "sender-1" },
        text: "Please summarize the latest change.",
        resultDelivery: params.resultDelivery ?? FINAL_RESULT_DELIVERY,
    };
}

/**
 * Direct service tests exercise the same host-owned precommit seal as the
 * public Action. Individual negative cases call the implementation alias when
 * they need to prove the server refuses a missing or mismatched envelope.
 */
async function admitAutomationConversationV1(
    params: Parameters<typeof admitPlainAutomationConversationV1>[0],
) {
    const input = AutomationConversationAdmitInputV1Schema.parse(params.input);
    const replyHandoff = params.replyHandoff ?? (input.resultDelivery.kind === "none"
        ? undefined
        : (() => {
            const occurrenceKey = deriveAutomationOccurrenceKeyV1(
                buildAutomationConversationOccurrenceEvidenceV1({
                    accountMode: "plain",
                    bindingId: input.bindingId,
                    occurrenceId: input.occurrenceId,
                    occurredAt: input.occurredAt,
                    caller: {
                        pluginId: params.caller.pluginId,
                        contributionLocalId: params.caller.contributionLocalId,
                        machineId: params.caller.machineId,
                    },
                    sender: input.sender,
                    text: input.text,
                    resultDelivery: input.resultDelivery,
                }),
            );
            return {
                actionRef: input.resultDelivery.actionRef,
                replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
                    mode: "plain",
                    correspondence: { automationId: input.automationId, occurrenceKey },
                    opaqueContext: input.resultDelivery.opaqueContext,
                }),
            };
        })());
    return await admitPlainAutomationConversationV1({
        ...params,
        ...(replyHandoff === undefined ? {} : { replyHandoff }),
    });
}

type E2eeAccountFixture = Readonly<{
    snapshot: Extract<AccountScopedCryptoMaterialSnapshotV1, { material: AccountScopedCryptoMaterial }>;
    accountCurrentness: Readonly<{
        mode: "e2ee";
        version: number;
        contentKeyFingerprint: string;
    }>;
}>;

/**
 * `resealAutomationTemplate: false` leaves the Automation template in its plain
 * envelope so the persisted Account mode becomes the only fact that can refuse a
 * plaintext admission. Without it the downstream recipe-mode assertion returns
 * the same blocked result, and the refusal could be deleted unnoticed.
 */
async function configureE2eeAccount(params: Readonly<{
    resealAutomationTemplate?: boolean;
    prompt?: string;
    target?: "existingSession";
}> = {}): Promise<E2eeAccountFixture> {
    const signing = tweetnacl.sign.keyPair();
    const content = tweetnacl.box.keyPair();

    await db.account.update({
        where: { id: ACCOUNT_ID },
        data: {
            encryptionMode: "e2ee",
            publicKey: Buffer.from(signing.publicKey).toString("hex"),
            contentPublicKey: new Uint8Array(content.publicKey),
            contentPublicKeySig: new Uint8Array(
                signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey,
                    contentPublicKey: content.publicKey,
                }),
            ),
        },
    });
    const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: "e2ee",
        material: { type: "dataKey", machineKey: content.secretKey },
        dataKeyPublicKey: content.publicKey,
    });
    const account = await db.account.findUniqueOrThrow({
        where: { id: ACCOUNT_ID },
        select: { seq: true },
    });
    if (params.resealAutomationTemplate !== false) {
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                targetType: "existing_session",
                templateCiphertext: encryptedConversationDefinitionRecipe(snapshot, params.prompt),
            },
        });
    }
    return {
        snapshot,
        accountCurrentness: {
            mode: "e2ee",
            version: account.seq,
            contentKeyFingerprint:
                convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    snapshot.contentPublicKeyFingerprint,
                ),
        },
    };
}

function encryptedConversationDefinitionRecipe(
    snapshot: ReturnType<typeof createAccountScopedCryptoMaterialSnapshotV1>,
    prompt = "Respond to the Conversation message.",
): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: 3,
        template: {
            t: "encrypted",
            c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: "automation_template_payload",
                material: snapshot.material,
                payload: { v: 1, prompt },
                randomBytes: (length: number) => Uint8Array.from({ length }, (_, index) => index + 31),
            }),
        },
        triggerEvidence: null,
        target: { kind: "existingSession", sessionId: "session-conversation-target" },
    });
    if (serialized.kind !== "available") {
        throw new Error("Encrypted Conversation admission fixture must use a valid strict recipe");
    }
    return serialized.serialized;
}

/**
 * Builds exactly what the authenticated admission host produces for an E2EE
 * Account: sealed occurrence evidence, sealed Run trigger evidence, and the
 * opaque equality tag. `nonceSeed` varies the randomized ciphertext so a replay
 * can only rejoin through the tag, never through matching bytes.
 */
function encryptedConversationHostEvidence(params: Readonly<{
    account: E2eeAccountFixture;
    nonceSeed: number;
    text?: string;
    occurredAt?: number;
    resultDelivery?: AutomationConversationResultDeliveryV1;
    scopedTrigger?: AutomationConversationScopedTriggerEvidenceV1;
    occurrenceId?: string;
    prUpdate?: JsonValue;
}>) {
    const resultDelivery = params.resultDelivery ?? { kind: "none" };
    const input = conversationInput({ resultDelivery });
    const evidence = buildAutomationConversationOccurrenceEvidenceV1({
        accountMode: "e2ee",
        bindingId: input.bindingId,
        occurrenceId: params.occurrenceId ?? input.occurrenceId,
        occurredAt: params.occurredAt ?? input.occurredAt,
        caller: {
            pluginId: caller.pluginId,
            contributionLocalId: caller.contributionLocalId,
            machineId: caller.machineId,
        },
        sender: params.scopedTrigger === undefined ? input.sender : { principalId: params.scopedTrigger.observationActorPrincipalId },
        text: params.text ?? input.text,
        ...(params.prUpdate === undefined ? {} : { prUpdate: params.prUpdate }),
        resultDelivery,
        hostEvidence: params.scopedTrigger,
    });
    const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
    const scopedTrigger = params.scopedTrigger === undefined ? undefined : (() => {
        const { pullRequest: _privateSelection, ...correspondence } = params.scopedTrigger;
        return correspondence;
    })();
    const replyHandoff = resultDelivery.kind === "none"
        ? undefined
        : {
            actionRef: resultDelivery.actionRef,
            replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
                mode: "e2ee",
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: params.account.snapshot.material,
                randomBytes: (length: number) => Uint8Array.from(
                    { length },
                    (_, index) => (index + params.nonceSeed + 193) % 251,
                ),
                correspondence: { automationId: input.automationId, occurrenceKey },
                opaqueContext: resultDelivery.opaqueContext,
            }),
        };
    return {
        v: 1 as const,
        t: "encrypted" as const,
        accountCurrentness: params.account.accountCurrentness,
        automationId: input.automationId,
        occurrenceKey,
        occurredAt: params.occurredAt ?? input.occurredAt,
        triggerEvidenceEnvelope: sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: params.account.snapshot.material,
            evidence,
            randomBytes: (length: number) => Uint8Array.from(
                { length },
                (_, index) => (index + params.nonceSeed) % 251,
            ),
        }),
        executionTriggerEvidenceEnvelope: sealAutomationRunTriggerEvidenceEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: params.account.snapshot.material,
            evidence: { ...evidence, observationReceivedAt: 1_723_247_200_500 },
            randomBytes: (length: number) => Uint8Array.from(
                { length },
                (_, index) => (index + params.nonceSeed + 97) % 251,
            ),
        }),
        occurrenceEvidenceEqualityTag: deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
            material: params.account.snapshot.material,
            accountId: ACCOUNT_ID,
            automationId: input.automationId,
            evidence,
        }),
        ...(replyHandoff === undefined ? {} : { replyHandoff }),
        ...(scopedTrigger === undefined ? {} : { scopedTrigger }),
    };
}

/**
 * The current Conversation definition recipe the capacity seeds freeze. It is
 * read through the canonical stored-definition owner so a queued capacity row
 * carries exactly the frozen input the plain admission writer would produce
 * for this Automation.
 */
const CONVERSATION_CAPACITY_DEFINITION_RECIPE = (() => {
    const definition = parseAutomationStoredDefinitionExecutionRecipeV1(
        strictConversationRunRecipe(),
    );
    if (definition.kind !== "available") {
        throw new Error("Capacity seed must read the current Conversation definition recipe");
    }
    return definition.recipe;
})();

/**
 * One truthful queued Conversation capacity row. Capacity occupancy satisfies
 * the same physical nonterminal frozen-input invariant as admitted Runs: the
 * seed freezes the current definition recipe together with the row's own
 * immutable occurrence evidence, its derived occurrence key, and the plain
 * stored evidence envelope, so no capacity row evades the database CHECK with
 * missing or placeholder bytes.
 */
function conversationCapacityRunSeed(params: Readonly<{
    id: string;
    index: number;
    now: Date;
}>) {
    const evidence = buildAutomationConversationOccurrenceEvidenceV1({
        accountMode: "plain",
        bindingId: BINDING_ID,
        occurrenceId: `conversation-capacity-occurrence-${params.index}`,
        occurredAt: params.now.getTime(),
        caller: {
            pluginId: caller.pluginId,
            contributionLocalId: caller.contributionLocalId,
            machineId: caller.machineId,
        },
        sender: { id: "sender-1" },
        text: "Please summarize the latest change.",
        resultDelivery: { kind: "none" },
    });
    const frozen = serializeAutomationRunExecutionRecipeV1({
        ...CONVERSATION_CAPACITY_DEFINITION_RECIPE,
        triggerEvidence: {
            t: "plain" as const,
            v: { ...evidence, observationReceivedAt: params.now.getTime() },
        },
        assignmentMachineIds: [],
    });
    if (frozen.kind !== "available") {
        throw new Error("Capacity seed must freeze a valid strict Conversation recipe");
    }
    return {
        id: params.id,
        automationId: AUTOMATION_ID,
        accountId: ACCOUNT_ID,
        state: "queued" as const,
        causeKind: "conversation" as const,
        causeOccurredAt: params.now,
        occurrenceKey: deriveAutomationOccurrenceKeyV1(evidence),
        legacyManualIdempotencyKey: null,
        triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
        executionInputEnvelope: frozen.serialized,
        executionDispatchState: null,
        scheduledAt: params.now,
        dueAt: params.now,
    };
}

describe("Automation Conversation admission database boundary", () => {
    let harness: LightSqliteHarness | undefined;

    it.each(['prComment', 'ciFailed'] as const)('refuses %s unknown, reader, and mismatched actor evidence without a Run', async (triggerKind) => {
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: 'session-scoped-pr' } });
        const hostEvidence = { bindingId: BINDING_ID, sessionId: 'session-scoped-pr', triggerId: 'trigger-scoped-pr', triggerRevision: 0,
            triggerKind, pullRequest: { repository: 'happier-dev/happier', number: 42 },
            observationActorPrincipalId: 'github:user:7', actor: { principalId: 'github:user:7', repositoryWriteAccess: null } };
        for (const [repositoryWriteAccess, reason] of [[null, 'repositoryWriteAccessUnknown'], [false, 'repositoryWriteAccessDenied']] as const) {
            const outcome = await admitPlainAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
                input: { ...conversationInput({ resultDelivery: { kind: 'none' } }), sender: { principalId: hostEvidence.observationActorPrincipalId }, hostEvidence: { ...hostEvidence,
                    actor: { ...hostEvidence.actor, repositoryWriteAccess } } } });
            expect(outcome).toEqual({ kind: 'refused', reason, checkpointSafe: true });
        }
        expect(await admitPlainAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
            input: { ...conversationInput({ resultDelivery: { kind: 'none' } }), sender: { principalId: hostEvidence.observationActorPrincipalId }, hostEvidence: { ...hostEvidence,
                actor: { principalId: 'github:user:8', repositoryWriteAccess: true } } } })).toEqual({
            kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true,
        });
        expect(await db.automationRun.count()).toBe(0);
    });

    it('fails closed on a scoped Conversation that omits its host permission evidence', async () => {
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: 'session-scoped-pr' } });
        expect(await admitPlainAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
            input: conversationInput({ resultDelivery: { kind: 'none' } }) })).toEqual({
            kind: 'refused', reason: 'repositoryWriteAccessUnknown', checkpointSafe: true,
        });
        expect(await db.automationRun.count()).toBe(0);
    });

    it.each(['prComment', 'ciFailed'] as const)('refuses %s sealed unknown, reader, and mismatched actor evidence', async (triggerKind) => {
        const account = await configureE2eeAccount();
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: 'session-scoped-pr' } });
        const scopedTrigger: AutomationConversationScopedTriggerEvidenceV1 = { bindingId: BINDING_ID,
            sessionId: 'session-scoped-pr', triggerId: AutomationTriggerIdSchema.parse('trigger-scoped-pr'), triggerRevision: 0, triggerKind,
            pullRequest: { repository: 'happier-dev/happier', number: 42 }, observationActorPrincipalId: 'github:user:7',
            actor: { principalId: 'github:user:7', repositoryWriteAccess: true } };
        for (const [repositoryWriteAccess, reason] of [[null, 'repositoryWriteAccessUnknown'], [false, 'repositoryWriteAccessDenied']] as const) {
            expect(await admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
                hostEvidence: encryptedConversationHostEvidence({ account, nonceSeed: 23, scopedTrigger: { ...scopedTrigger,
                    actor: { ...scopedTrigger.actor, repositoryWriteAccess } } }) })).toEqual({ kind: 'refused', reason, checkpointSafe: true });
        }
        expect(await admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
            hostEvidence: encryptedConversationHostEvidence({ account, nonceSeed: 23, scopedTrigger: { ...scopedTrigger,
                actor: { principalId: 'github:user:8', repositoryWriteAccess: true } } }) })).toEqual({
            kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true });
        expect(await admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
            hostEvidence: encryptedConversationHostEvidence({ account, nonceSeed: 23 }) })).toEqual({
            kind: 'refused', reason: 'repositoryWriteAccessUnknown', checkpointSafe: true });
        expect(await db.automationRun.count()).toBe(0);
    });

    it.each([
        ['prComment', 'plain'], ['ciFailed', 'plain'], ['prComment', 'e2ee'], ['ciFailed', 'e2ee'],
    ] as const)('admits %s writers in %s and retains every distinct queued occurrence per trigger', async (triggerKind, mode) => {
        const account = mode === 'e2ee' ? await configureE2eeAccount() : undefined;
        const scopedTrigger: AutomationConversationScopedTriggerEvidenceV1 = {
            bindingId: BINDING_ID, sessionId: 'session-scoped-pr', triggerId: AutomationTriggerIdSchema.parse('trigger-scoped-pr'), triggerRevision: 0, triggerKind,
            pullRequest: { repository: 'happier-dev/happier', number: 42 },
            observationActorPrincipalId: 'github:user:7', actor: { principalId: 'github:user:7', repositoryWriteAccess: true },
        };
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: scopedTrigger.sessionId } });
        const binding = { v: 1 as const, automationId: AUTOMATION_ID, triggerId: scopedTrigger.triggerId,
            triggerRevision: 0, triggerKind };
        const definition = { kind: triggerKind, pullRequest: scopedTrigger.pullRequest, defaultApprovalProfileId: "profile:private-pr" };
        const prUpdate = { v: 1, bindingId: BINDING_ID, sessionId: scopedTrigger.sessionId,
            pullRequest: scopedTrigger.pullRequest, head: { sha: 'head-42', ref: 'feature/pr-loop' },
            events: [{ kind: 'comment', id: 'comment-7', revision: '1', occurredAt: 1,
                author: { principalId: 'github:user:7', kind: 'person' }, body: 'The complete original review body' }] };
        const envelope = account ? sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee',
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: account.snapshot.material, randomBytes: (length) => new Uint8Array(length).fill(17), binding, definition })
            : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding, definition });
        await db.automationTrigger.create({ data: { id: scopedTrigger.triggerId, automationId: AUTOMATION_ID,
            kind: triggerKind, enabled: true, sourceSessionId: scopedTrigger.sessionId, definitionEnvelope: JSON.stringify(envelope) } });
        const admit = async (evidence: AutomationConversationScopedTriggerEvidenceV1, occurrenceId = 'scoped-pr-first',
            sender: unknown = { principalId: evidence.observationActorPrincipalId }, update = prUpdate) => {
            if (!account) return await admitPlainAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
                input: { ...conversationInput({ resultDelivery: { kind: 'none' } }), occurrenceId, sender, prUpdate: update, hostEvidence: evidence } });
            // The real admission host fetches currentness for each new effect;
            // admitting the previous occurrence advanced the Account sequence.
            const { seq: version } = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
            return await admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
                hostEvidence: encryptedConversationHostEvidence({ account: { ...account,
                    accountCurrentness: { ...account.accountCurrentness, version } }, nonceSeed: 19, scopedTrigger: evidence, occurrenceId, prUpdate: update }) });
        };
        for (const [repositoryWriteAccess, reason] of [[null, 'repositoryWriteAccessUnknown'], [false, 'repositoryWriteAccessDenied']] as const) {
            expect(await admit({ ...scopedTrigger, actor: { ...scopedTrigger.actor, repositoryWriteAccess } })).toEqual({
                kind: 'refused', reason, checkpointSafe: true });
        }
        expect(await admit({ ...scopedTrigger, actor: { principalId: 'github:user:8', repositoryWriteAccess: true } })).toEqual({
            kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true });
        for (const mismatch of [
            { ...scopedTrigger, sessionId: 'another-session' },
            { ...scopedTrigger, triggerId: AutomationTriggerIdSchema.parse('another-trigger') },
            { ...scopedTrigger, triggerRevision: 1 },
            { ...scopedTrigger, triggerKind: triggerKind === 'prComment' ? 'ciFailed' as const : 'prComment' as const },
            ...(account ? [] : [
                { ...scopedTrigger, bindingId: 'another-binding' },
                { ...scopedTrigger, pullRequest: { ...scopedTrigger.pullRequest, number: 43 } },
            ]),
        ]) {
            expect(await admit(mismatch)).toEqual({
                kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true,
            });
        }
        expect(await db.automationRun.count()).toBe(0);
        if (!account) {
            for (const sender of [{ principalId: 'github:user:8' }, { id: 'sender-1' }]) {
                expect(await admit(scopedTrigger, 'scoped-pr-unattributed', sender)).toEqual({
                    kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true,
                });
            }
        }
        const eventActors = [
            { occurrenceId: 'scoped-pr-first', sender: { principalId: 'github:user:7' },
                observationActorPrincipalId: 'github:user:7', actor: scopedTrigger.actor },
            { occurrenceId: 'scoped-pr-member', sender: { principalId: 'github:user:8' },
                observationActorPrincipalId: 'github:user:8', actor: { principalId: 'github:user:8', repositoryWriteAccess: true } },
        ];
        const batchedPrUpdate = { ...prUpdate, events: [...prUpdate.events, { ...prUpdate.events[0]!,
            id: 'comment-8', author: { principalId: 'github:user:8', kind: 'person' } }] };
        for (const [repositoryWriteAccess, reason] of [[null, 'repositoryWriteAccessUnknown'], [false, 'repositoryWriteAccessDenied']] as const) {
            expect(await admit({ ...scopedTrigger, eventActors: [eventActors[0]!, { ...eventActors[1]!,
                actor: { ...eventActors[1]!.actor, repositoryWriteAccess } }] }, 'scoped-pr-first', undefined, batchedPrUpdate)).toEqual({
                kind: 'refused', reason, checkpointSafe: true,
            });
        }
        for (const forgedActors of [[], [eventActors[0]!, eventActors[0]!],
            [eventActors[0]!, { ...eventActors[1]!, sender: eventActors[0]!.sender }]]) {
            expect(await admit({ ...scopedTrigger, eventActors: forgedActors }, 'scoped-pr-first', undefined, batchedPrUpdate)).toEqual({
                kind: 'refused', reason: 'scopedTriggerIdentityMismatch', checkpointSafe: true,
            });
        }
        expect(await db.automationRun.count()).toBe(0);
        const compositeEvidence = { ...scopedTrigger, eventActors };
        const first = await admit(compositeEvidence, 'scoped-pr-first', undefined, batchedPrUpdate);
        expect(first).toMatchObject({ kind: 'admitted', checkpointSafe: true });
        if (first.kind !== 'admitted') throw new Error('Expected scoped writer admission');
        expect(await db.automationRun.count()).toBe(1);
        expect(await admit(compositeEvidence, 'scoped-pr-first', undefined, batchedPrUpdate)).toEqual({ kind: 'rejoined', runId: first.runId, checkpointSafe: true });
        expect(await admit(scopedTrigger, 'scoped-pr-second')).toMatchObject({ kind: 'admitted', checkpointSafe: true });
        const runs = await db.automationRun.findMany({ where: { triggerId: scopedTrigger.triggerId } });
        expect(runs).toHaveLength(2);
        expect(runs.find((run) => run.id === first.runId)).toMatchObject({ state: 'queued', errorCode: null });
        expect(runs.filter((run) => run.state === 'queued')).toHaveLength(2);
        for (const run of runs) {
            expect(readAdmittedTriggerDefinition(run.admittedPresetPlacement)).toBe(JSON.stringify(envelope));
            const stored = AutomationStoredContentEnvelopeV1Schema.parse(JSON.parse(run.triggerEvidenceEnvelope!));
            const opened = stored.t === 'plain' ? stored.v : account === undefined ? null : openAccountScopedBlobCiphertext({
                kind: 'automation_trigger_evidence', material: account.snapshot.material, ciphertext: stored.c,
            })?.value;
            expect(AutomationConversationOccurrenceEvidenceV1Schema.parse(opened).input).toMatchObject({
                prUpdate: run.id === first.runId ? batchedPrUpdate : prUpdate,
            });
            if (account) expect(JSON.stringify(run)).not.toContain('The complete original review body');
        }

    });

    it.each(['event', 'deadline', 'race'] as const)('settles the scoped PR watch once for %s', async (arrival) => {
        const deadline = new Date(Date.now() + 60_000);
        const scopedTrigger: AutomationConversationScopedTriggerEvidenceV1 = {
            bindingId: BINDING_ID, sessionId: 'session-scoped-watch', triggerId: AutomationTriggerIdSchema.parse('trigger-scoped-watch'),
            triggerRevision: 0, triggerKind: 'ciFailed', pullRequest: { repository: 'happier-dev/happier', number: 42 },
            observationActorPrincipalId: 'github:user:7', actor: { principalId: 'github:user:7', repositoryWriteAccess: true },
        };
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: scopedTrigger.sessionId } });
        const addWatch = () => createAutomationTrigger({ accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, triggerId: scopedTrigger.triggerId,
            trigger: { kind: 'ciFailed', enabled: true, pullRequest: scopedTrigger.pullRequest,
                deadline: { kind: 'once', scheduledAt: deadline.getTime() } } });
        expect(await addWatch()).toMatchObject({ triggers: [
            { id: scopedTrigger.triggerId, watchDeadline: { scheduledAt: deadline, nextRunAt: deadline, remainingOccurrences: 1 } },
        ] });
        const event = (occurrenceId = 'watch-pr-failed-check') => admitPlainAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
            input: { ...conversationInput({ resultDelivery: { kind: 'none' } }), occurrenceId,
                occurredAt: deadline.getTime() - 1, sender: { principalId: scopedTrigger.observationActorPrincipalId },
                hostEvidence: scopedTrigger } });
        const tick = () => runAutomationScheduleWorkerPass({ now: deadline });

        let eventWon: boolean;
        if (arrival === 'event') {
            const admitted = await event();
            expect(admitted).toMatchObject({ kind: 'admitted' });
            expect(await event()).toMatchObject({ kind: 'rejoined' });
            expect(await event('another-failed-check')).toEqual({ kind: 'refused', reason: 'watchCompleted', checkpointSafe: true });
            expect(await tick()).toMatchObject({ progressed: false, nextDueAt: null });
            eventWon = true;
        } else if (arrival === 'deadline') {
            expect(await tick()).toMatchObject({ progressed: true, nextDueAt: null });
            expect(await event()).toEqual({ kind: 'refused', reason: 'watchCompleted', checkpointSafe: true });
            eventWon = false;
        } else {
            const [eventResult, scheduleResult] = await Promise.all([event(), tick()]);
            eventWon = eventResult.kind === 'admitted';
            expect(scheduleResult).toMatchObject({ progressed: !eventWon, failed: false, nextDueAt: null });
            if (!eventWon) expect(eventResult).toEqual({ kind: 'refused', reason: 'watchCompleted', checkpointSafe: true });
        }

        const runs = await db.automationRun.findMany({ where: { automationId: AUTOMATION_ID } });
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject(eventWon ? { causeKind: 'conversation' }
            : { causeKind: 'trigger', causeTriggerKind: 'schedule', causeScheduledFor: deadline });
        expect(await addWatch()).toMatchObject({ triggers: [{ sourceSessionId: scopedTrigger.sessionId,
            watchDeadline: { remainingOccurrences: 0, nextRunAt: null } }] });
        expect(await getAutomation({ accountId: ACCOUNT_ID, automationId: AUTOMATION_ID })).toMatchObject({
            triggers: [{ id: scopedTrigger.triggerId, watchDeadline: { remainingOccurrences: 0, nextRunAt: null } }] });
    });

    it('retains distinct scoped Conversation occurrences alongside unscoped work', async () => {
        const unscopedAutomationId = 'automation-unscoped-capacity';
        await db.automation.create({ data: { id: unscopedAutomationId, accountId: ACCOUNT_ID, name: 'Unscoped capacity',
            targetType: 'existing_session', templateCiphertext: strictConversationRunRecipe(), templateVersion: 3,
            assignments: { create: { machineId: MACHINE_ID, enabled: true } } } });
        const scopedTrigger: AutomationConversationScopedTriggerEvidenceV1 = {
            bindingId: BINDING_ID, sessionId: 'session-scoped-capacity', triggerId: AutomationTriggerIdSchema.parse('trigger-scoped-capacity'),
            triggerRevision: 0, triggerKind: 'prComment', pullRequest: { repository: 'happier-dev/happier', number: 42 },
            observationActorPrincipalId: 'github:user:7', actor: { principalId: 'github:user:7', repositoryWriteAccess: true },
        };
        await db.automation.update({ where: { id: AUTOMATION_ID }, data: { scopeSessionId: scopedTrigger.sessionId } });
        await db.automationTrigger.create({ data: { id: scopedTrigger.triggerId, automationId: AUTOMATION_ID,
            kind: 'prComment', sourceSessionId: scopedTrigger.sessionId, definitionEnvelope: JSON.stringify(
                sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, automationId: AUTOMATION_ID, triggerId: scopedTrigger.triggerId, triggerRevision: 0, triggerKind: 'prComment' },
                    definition: { kind: 'prComment', pullRequest: scopedTrigger.pullRequest } }),
            ) } });
        const admitScoped = (occurrenceId: string) => admitPlainAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
            input: { ...conversationInput({ resultDelivery: { kind: 'none' } }), occurrenceId,
                sender: { principalId: scopedTrigger.observationActorPrincipalId }, hostEvidence: scopedTrigger } });
        const first = await admitScoped('scoped-capacity-first');
        expect(first).toMatchObject({ kind: 'admitted' });
        if (first.kind !== 'admitted') throw new Error('Expected scoped admission');
        await expect(admitPlainAutomationConversationV1({ accountId: ACCOUNT_ID, caller,
            input: { ...conversationInput({ resultDelivery: { kind: 'none' } }), automationId: unscopedAutomationId } }))
            .resolves.toMatchObject({ kind: 'admitted' });
        await expect(admitScoped('scoped-capacity-second')).resolves.toMatchObject({ kind: 'admitted' });
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: first.runId }, select: { state: true, errorCode: true } }))
            .resolves.toEqual({ state: 'queued', errorCode: null });
        expect(await db.automationRun.count({ where: { triggerId: scopedTrigger.triggerId, state: 'queued' } })).toBe(2);
    });

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-conversation-admission-",
            initAuth: false,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
        });
    }, 120_000);

    afterAll(async () => await harness?.close());

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginIntent.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
            () => db.simpleCache.deleteMany(),
        ]);
    });

    beforeEach(async () => {
        await db.account.create({
            data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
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
                pluginId: PLUGIN_ID,
                desiredVersion: PLUGIN_VERSION,
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                archiveDigestSha256: releaseFacts.archiveDigestSha256,
                normalizedManifest: releaseFacts.normalizedManifest,
                collectionContracts: releaseFacts.collectionContracts,
                uiSlots: releaseFacts.uiSlots,
                packageAssetArchive: releaseFacts.packageAssetArchive,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: MATERIALIZATION_ID,
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: ARCHIVE_DIGEST,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-12T00:00:00.000Z"),
            },
        });
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Conversation admission",
                enabled: true,
                targetType: "existing_session",
                templateCiphertext: strictConversationRunRecipe(),
                templateVersion: 3,
            },
        });
        // Assignment-liveness: an enabled Automation must keep one enabled
        // execution assignment or canonical admission refuses every occurrence.
        await db.automationAssignment.create({
            data: { automationId: AUTOMATION_ID, machineId: MACHINE_ID, enabled: true },
        });
    });

    async function configurePlainExistingSessionTarget(): Promise<void> {
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                targetType: "existing_session",
                templateCiphertext: strictConversationRunRecipe({
                    kind: "existingSession",
                    sessionId: "session-conversation-target",
                }),
            },
        });
    }

    it("delivers a Plain message to the installed Restricted claimant and keeps reply custody with the channel host", async () => {
        const machineId = randomUUID();
        const installationId = randomUUID();
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.machine.create({ data: {
            id: machineId, accountId: custodian.id, installationId,
            metadata: encodePlainMachineStoredContent({ host: "worker", platform: "linux", happyCliVersion: "0.3.0",
                homeDir: "/home/worker", happyHomeDir: "/home/worker/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        await db.machineGrant.create({ data: { machineId, accountId: ACCOUNT_ID, principalKind: "account", accessLevel: "view",
            accessClass: "restricted", createdByAccountId: custodian.id } });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 4, directory: "/repo", prompt: "Answer the message" });
        if (recipe.workflow.t !== "plain") throw new Error("Expected a Plain Workflow fixture");
        const grant = await prepareAutomationKeptStartGrantV1({
            mode: "plain", armingGrantId: randomUUID(), keepStartContent: false,
            computer: { homeId: SERVER_IDENTITY_ID, accountId: ACCOUNT_ID, machineId, installationId },
            settings: { sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 2,
                sessionAgentStartAllowListsV1: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, actionsSettingsV1: DEFAULT_ACTIONS_SETTINGS_V1 },
            start: { automationId: AUTOMATION_ID, templateVersion: 4, content: AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.v), workflowCopy: { children: {} },
                signIns: { accounts: [], defaultsByAgentTargetKey: {} } },
        });
        await updateAutomation({ accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, expectedTemplateVersion: 3, input: {
            workflowDefinitionId: "builtin:keep-going", executionRecipe: recipe,
            assignments: [{ machineId }], restrictedArmingGrant: grant,
        } });
        expect(await db.automationTrigger.count({ where: { automationId: AUTOMATION_ID } })).toBe(0);
        const input = conversationInput();
        await expect(verifyAutomationConversationTargetV1({ accountId: ACCOUNT_ID, caller,
            input: { automationId: AUTOMATION_ID, resultDelivery: "finalResult" } })).resolves.toEqual({ kind: "verified" });
        const admitted = await admitAutomationConversationV1({ accountId: ACCOUNT_ID, caller, input });
        if (admitted.kind !== "admitted") throw new Error(`Expected Conversation admission: ${JSON.stringify(admitted)}`);
        const claimRequest = { machineInstallationId: installationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000) };
        expect(await selectPressedWorkflowClaimTarget({ machineId, custodianAccountId: custodian.id, claimRequest }))
            .toMatchObject({ accountId: ACCOUNT_ID, runId: admitted.runId });
        const claim = AutomationV3WorkerClaimResponseSchema.parse(toAutomationV3WorkerClaimResponse(await claimAutomationRun({
            accountId: ACCOUNT_ID, machineId, scope: "workflow", leaseDurationMs: 30_000, claimRequest,
            pressedRestrictedClaim: { custodianAccountId: custodian.id, runId: admitted.runId },
        })));
        expect(claim).toMatchObject({
            run: { id: admitted.runId, cause: { kind: "conversation" },
                resultDelivery: { kind: "finalResult", accountId: ACCOUNT_ID, handoffId: expect.any(String) } },
            keptStart: { actorAccountId: ACCOUNT_ID, custodianAccountId: custodian.id, keptMaterial: { mode: "plain" } },
        });
        if (!claim.run || claim.run.automationId === null) throw new Error("Expected an Automation Run claim");
        expect(JSON.stringify(claim.run.automationEvidenceEnvelope)).toContain(input.text);
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: admitted.runId }, select: {
            replyHandoffState: true, replyHandoffTargetMachineId: true, replyHandoffTargetMachineInstallationId: true,
        } })).resolves.toEqual({
            replyHandoffState: "awaitingResult", replyHandoffTargetMachineId: MACHINE_ID,
            replyHandoffTargetMachineInstallationId: MACHINE_INSTALLATION_ID,
        });
    });

    it("verifies the saved message target of an encrypted guest on a Restricted computer", async () => {
        const recoverySecret = tweetnacl.randomBytes(32);
        const accountContent = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: ACCOUNT_ID }, data: {
            encryptionMode: "e2ee",
            ...createSignedAccountContentBinding(accountContent.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)),
        } });
        await enrollE2eeFixtureAccount(ACCOUNT_ID, recoverySecret);
        const material = { type: "dataKey" as const, machineKey: accountContent.secretKey, contentRoot: deriveAccountContentRootV2(recoverySecret) };
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { accountScopedWriteV2At: true } });
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null });
        const runKeyCensus = await inTx(tx => readWorkflowRunRecipientCensusInTx(tx, { actorAccountId: ACCOUNT_ID, runId: randomUUID() }));

        const machineId = randomUUID();
        const installationId = randomUUID();
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const installationXWingSeed = tweetnacl.randomBytes(32);
        const installationRecipient = await createXWingDraft11Recipient(installationXWingSeed);
        installationRecipient.secretKey.fill(0);
        await db.machine.create({ data: {
            id: machineId, accountId: custodian.id, installationId,
            installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
            installationXWingPublicKey: new Uint8Array(installationRecipient.publicKey),
            metadata: encodePlainMachineStoredContent({ host: "worker", platform: "linux", happyCliVersion: "0.3.0",
                homeDir: "/home/worker", happyHomeDir: "/home/worker/.happier" }),
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
        } });
        const access = await db.machineGrant.create({ data: { machineId, accountId: ACCOUNT_ID, principalKind: "account", accessLevel: "view",
            accessClass: "restricted", createdByAccountId: custodian.id } });
        const source = createAutomationWorkflowRecipeFixture({ templateVersion: 4, directory: "/repo", prompt: "Answer the private message" });
        if (source.workflow.t !== "plain") throw new Error("Expected the Workflow definition before sealing");
        const grant = await prepareAutomationKeptStartGrantV1({
            mode: "e2ee", armingGrantId: randomUUID(), keepStartContent: false,
            computer: { homeId: SERVER_IDENTITY_ID, accountId: ACCOUNT_ID, machineId, installationId,
                installationXWingPublicKey: encodeBase64(installationRecipient.publicKey, "base64url") },
            contentRoot: material.contentRoot, runKeyCensus, randomBytes: tweetnacl.randomBytes,
            settings: { sessionAgentSpawnPolicyV1: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 2,
                sessionAgentStartAllowListsV1: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, actionsSettingsV1: DEFAULT_ACTIONS_SETTINGS_V1 },
            start: { automationId: AUTOMATION_ID, templateVersion: 4, content: AutomationStoredWorkflowDefinitionV2ReadSchema.parse(source.workflow.v), workflowCopy: { children: {} },
                signIns: { accounts: [], defaultsByAgentTargetKey: {} } },
        });
        await updateAutomation({ accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, expectedTemplateVersion: 3, input: {
            workflowDefinitionId: "builtin:keep-going",
            executionRecipe: { ...source, workflow: { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                kind: "automation_template_payload", material, writePolicy, payload: source.workflow.v, randomBytes: tweetnacl.randomBytes,
            }) } },
            assignments: [{ machineId }], restrictedArmingGrant: grant,
        } });
        await expect(verifyAutomationConversationTargetV1({ accountId: ACCOUNT_ID, caller,
            input: { automationId: AUTOMATION_ID, resultDelivery: "finalResult" },
        })).resolves.toEqual({ kind: "verified" });
        await expect(verifyAutomationConversationTargetV1({ accountId: ACCOUNT_ID, caller,
            input: { automationId: AUTOMATION_ID },
        })).resolves.toEqual({ kind: "verified" });

        const context = await inTx(tx => readAutomationKeptConversationRecipientInTx(tx, { accountId: ACCOUNT_ID, automationId: AUTOMATION_ID }));
        if (!context) throw new Error("Expected the recipient read from the saved Workflow");
        const recipient = openAutomationKeptConversationRecipientV1(context, material.contentRoot);
        if (!recipient) throw new Error("Expected the guest to open the saved recipient");

        const snapshot = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee", material,
            dataKeyPublicKey: accountContent.publicKey });
        const prepareMessage = async (occurrenceId: string, text: string, resultDelivery: AutomationConversationResultDeliveryV1 = FINAL_RESULT_DELIVERY) => {
            const occurredAt = Date.now();
            const input = conversationInput({ resultDelivery });
            const evidence = buildAutomationConversationOccurrenceEvidenceV1({
                accountMode: "e2ee", bindingId: input.bindingId, occurrenceId, occurredAt,
                caller: { pluginId: caller.pluginId, contributionLocalId: caller.contributionLocalId, machineId: caller.machineId },
                sender: input.sender, text, resultDelivery: input.resultDelivery,
            });
            const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
            const accountEnvelope = sealAutomationOccurrenceTriggerEvidenceEnvelopeV1({
                material, writePolicy, evidence, randomBytes: tweetnacl.randomBytes,
            });
            const envelope = await sealAutomationKeptConversationEvidenceV1({
                recipient, contentRoot: material.contentRoot, occurrenceKey, accountEnvelope,
                evidence: { ...evidence, observationReceivedAt: occurredAt }, randomBytes: tweetnacl.randomBytes,
            });
            const { seq } = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
            return {
                v: 1, t: "encrypted", automationId: AUTOMATION_ID, occurrenceKey, occurredAt,
                accountCurrentness: { mode: "e2ee", version: seq,
                    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                        snapshot.contentPublicKeyFingerprint,
                    ) },
                triggerEvidenceEnvelope: envelope,
                executionTriggerEvidenceEnvelope: envelope,
                occurrenceEvidenceEqualityTag: deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({
                    material, accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, evidence,
                }),
                ...(resultDelivery.kind === "finalResult" ? {
                    replyHandoff: {
                        actionRef: resultDelivery.actionRef,
                        replyContextEnvelope: sealAutomationConversationReplyContextStoredEnvelopeV1({
                            mode: "e2ee", material, writePolicy, randomBytes: tweetnacl.randomBytes,
                            correspondence: { automationId: AUTOMATION_ID, occurrenceKey, keptStartPlacement: { machineId } },
                            opaqueContext: resultDelivery.opaqueContext,
                        }),
                    },
                } : {}),
            };
        };

        const text = "Private message for the guest";
        const hostEvidence = await prepareMessage(randomUUID(), text);
        const ordinaryEnvelope = { t: hostEvidence.triggerEvidenceEnvelope.t, c: hostEvidence.triggerEvidenceEnvelope.c };
        await expect(admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller, hostEvidence: {
            ...hostEvidence, triggerEvidenceEnvelope: ordinaryEnvelope, executionTriggerEvidenceEnvelope: ordinaryEnvelope,
        } })).resolves.toEqual({ kind: "blocked", reason: "noEnabledAssignment", checkpointSafe: false });
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(0);
        const admitted = await admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller, hostEvidence });
        if (admitted.kind !== "admitted") throw new Error(`Expected Conversation admission: ${JSON.stringify(admitted)}`);
        const claimRequest = { machineInstallationId: installationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000) };
        expect(await selectPressedWorkflowClaimTarget({ machineId, custodianAccountId: custodian.id, claimRequest }))
            .toMatchObject({ accountId: ACCOUNT_ID, runId: admitted.runId });
        const claim = AutomationV3WorkerClaimResponseSchema.parse(toAutomationV3WorkerClaimResponse(await claimAutomationRun({
            accountId: ACCOUNT_ID, machineId, scope: "workflow", leaseDurationMs: 30_000, claimRequest,
            pressedRestrictedClaim: { custodianAccountId: custodian.id, runId: admitted.runId },
        })));
        expect(claim).toMatchObject({
            run: { id: admitted.runId, cause: { kind: "conversation", occurrenceKey: hostEvidence.occurrenceKey },
                resultDelivery: { kind: "finalResult", accountId: ACCOUNT_ID } },
            keptStart: { actorAccountId: ACCOUNT_ID, custodianAccountId: custodian.id, keptMaterial: { mode: "e2ee" } },
        });
        if (!claim.run || claim.run.automationId === null || !claim.keptStart) throw new Error("Expected the claimed encrypted kept Workflow");
        const runScope = { homeId: SERVER_IDENTITY_ID, accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, machineId, runId: claim.run.id };
        const opened = await openAutomationKeptStartMaterialV1({
            keptMaterial: claim.keptStart.keptMaterial,
            holder: { ...runScope, installationId },
            installationXWingSeed,
        });
        installationXWingSeed.fill(0);
        if (opened?.mode !== "e2ee") throw new Error("Expected the retained material to open on its installation");
        const keptSeed = decodeBase64(opened.material.runKeySeed);
        const runKey = deriveArmedWorkflowRunKeyV1(keptSeed, runScope);
        keptSeed.fill(0);
        expect(matchesArmedWorkflowRunKeyV1(material.contentRoot, runScope, runKey)).toBe(true);
        runKey.fill(0);
        const evidenceEnvelope = claim.run.automationEvidenceEnvelope;
        if (typeof evidenceEnvelope !== "string") throw new Error("Expected encrypted trigger evidence on the claimed Run");
        expect(JSON.parse(evidenceEnvelope)).toEqual(hostEvidence.triggerEvidenceEnvelope);
        expect(evidenceEnvelope).not.toContain(text);
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: admitted.runId }, select: {
            replyHandoffState: true, replyHandoffTargetMachineId: true, replyHandoffTargetMachineInstallationId: true,
        } })).resolves.toEqual({
            replyHandoffState: "awaitingResult", replyHandoffTargetMachineId: MACHINE_ID,
            replyHandoffTargetMachineInstallationId: MACHINE_INSTALLATION_ID,
        });

        const withoutReply = await prepareMessage(randomUUID(), "Another private message without a reply", { kind: "none" });
        const silentAdmission = await admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller, hostEvidence: withoutReply });
        expect(silentAdmission).toEqual({ kind: "admitted", runId: expect.any(String), checkpointSafe: true });
        if (silentAdmission.kind !== "admitted") throw new Error("Expected Conversation admission without a reply");
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: silentAdmission.runId }, select: {
            replyHandoffState: true, replyHandoffTargetMachineId: true, replyHandoffTargetMachineInstallationId: true, replyContextEnvelope: true,
        } })).resolves.toEqual({
            replyHandoffState: "none", replyHandoffTargetMachineId: null,
            replyHandoffTargetMachineInstallationId: null, replyContextEnvelope: null,
        });

        const nextMessage = await prepareMessage(randomUUID(), "Another private message after access ends");
        await db.machineGrant.delete({ where: { id: access.id } });
        await expect(admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller, hostEvidence: nextMessage }))
            .resolves.toEqual({ kind: "blocked", reason: "noEnabledAssignment", checkpointSafe: false });
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(2);
    });

    it("refuses retained webhook custody outside the exact endpoint and frozen enrollment", async () => {
        await configurePlainExistingSessionTarget();
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: "retained-telegram-route",
                verifierKind: "telegram_secret_token_v1",
                routingKind: "accountEndpoint",
            },
        });
        const endpointId = "wh_ep_AAECAwQFBgcICQoLDA0ODw";
        await db.pluginWebhookEndpoint.create({
            data: { id: endpointId, accountId: ACCOUNT_ID, routeId: route.id, routingKind: route.routingKind },
        });
        const delivery = await db.pluginWebhookDelivery.create({
            data: {
                accountId: ACCOUNT_ID,
                endpointId,
                routeId: route.id,
                deliveryIdentityDigest: "retained-telegram-delivery",
                verifierKind: route.verifierKind,
                targetMachineId: MACHINE_ID,
                targetMachineInstallationId: MACHINE_INSTALLATION_ID,
                targetMaterializationId: "retained-telegram-materialization",
                targetPluginId: "happier.channel.telegram",
                targetPluginVersion: "1.0.0",
                endpointRevision: 1,
                endpointWebhookContributionId: "telegram-updates-v1",
                endpointHandlerActionId: "telegram/receive-update",
                endpointSourceInstanceId: "retained-telegram-source",
                payloadKind: "plain",
                wireVersion: 1,
                payloadVersion: 1,
                state: "succeeded",
                terminalDisposition: "accepted",
                nextAttemptAt: new Date(),
                metadataDeleteAt: new Date(),
                receivedAt: new Date(),
            },
        });
        const admit = (claimedEndpointId: string) => admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: conversationInput(),
            durableWebhook: { deliveryId: delivery.id, endpointId: claimedEndpointId },
        });

        await expect(admit("wh_ep_AAAAAAAAAAAAAAAAAAAAAA")).rejects.toBeInstanceOf(AutomationConversationAdmissionCallerError);
        await db.pluginWebhookDelivery.update({
            where: { id: delivery.id },
            data: { targetMachineInstallationId: "replaced-installation" },
        });
        await expect(admit(endpointId)).rejects.toBeInstanceOf(AutomationConversationAdmissionCallerError);
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
        await expect(db.pluginWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } }))
            .resolves.toMatchObject({ automationRunId: null, repliedAt: null });
    });

    it("persists resultDelivery:none without handoff facts, a wake, or a claim", async () => {
        const input = conversationInput({ resultDelivery: { kind: "none" } });
        const admitted = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        });

        expect(admitted).toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        if (admitted.kind !== "admitted") throw new Error("Expected Conversation admission");
        const run = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                causeKind: true,
                causeOccurredAt: true,
                triggerId: true,
                occurrenceKey: true,
                triggerEvidenceEnvelope: true,
                executionDispatchState: true,
                replyContextEnvelope: true,
                replyHandoffActionPluginId: true,
                replyHandoffActionLocalId: true,
                replyHandoffTargetMachineId: true,
                replyHandoffTargetMachineInstallationId: true,
                replyHandoffTargetMaterializationId: true,
                replyHandoffId: true,
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
            },
        });

        expect(run).toEqual({
            causeKind: "conversation",
            causeOccurredAt: new Date(input.occurredAt),
            triggerId: null,
            occurrenceKey: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
            triggerEvidenceEnvelope: expect.any(String),
            executionDispatchState: null,
            replyContextEnvelope: null,
            replyHandoffActionPluginId: null,
            replyHandoffActionLocalId: null,
            replyHandoffTargetMachineId: null,
            replyHandoffTargetMachineInstallationId: null,
            replyHandoffTargetMaterializationId: null,
            replyHandoffId: null,
            replyHandoffState: "none",
            replyHandoffAttempt: 0,
            replyHandoffDueAt: null,
        });
        await expect(findNextAutomationReplyHandoffDueAt()).resolves.toBeNull();
        await expect(claimNextAutomationReplyHandoff({ now: new Date() })).resolves.toBeNull();
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: conversationInput(),
        })).resolves.toEqual({
            kind: "blocked",
            reason: "occurrenceConflict",
            checkpointSafe: false,
        });
    });

    it("keeps a corrupted zero-assignment Conversation occurrence retryable with its exact reason", async () => {
        await db.automationAssignment.deleteMany({ where: { automationId: AUTOMATION_ID } });

        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: conversationInput({ resultDelivery: { kind: "none" } }),
        })).resolves.toEqual({
            kind: "blocked",
            reason: "noEnabledAssignment",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(0);
    });

    it("rejects final-result delivery for executionRun before persistence and admits the same request for a Session target", async () => {
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: { targetType: "execution_run" },
        });
        const unsupportedInput = conversationInput();

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: AUTOMATION_ID,
                resultDelivery: "finalResult",
            },
        })).resolves.toEqual({
            kind: "notVerified",
            reason: "resultDeliveryUnsupported",
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: unsupportedInput,
        })).resolves.toEqual({
            kind: "blocked",
            reason: "resultDeliveryUnsupported",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({
            where: { automationId: AUTOMATION_ID },
        })).resolves.toBe(0);

        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                targetType: "existing_session",
                templateCiphertext: strictConversationRunRecipe({
                    kind: "existingSession",
                    sessionId: "session-conversation-target",
                }),
            },
        });

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: AUTOMATION_ID,
                resultDelivery: "finalResult",
            },
        })).resolves.toEqual({ kind: "verified" });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...unsupportedInput,
                occurrenceId: "conversation-occurrence-session-target",
            },
        })).resolves.toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        await expect(db.automationRun.count({
            where: { automationId: AUTOMATION_ID },
        })).resolves.toBe(1);
    });

    it("feeds one zero-trigger Automation from several conversation bindings without inventing a trigger", async () => {
        // A Discord thread and a Telegram chat can both drive the same daily
        // Automation. Each binding keeps its own occurrence identity, so both
        // admit distinct Runs against one durable target.
        const first = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...conversationInput({ resultDelivery: { kind: "none" } }),
                bindingId: "binding-discord-thread-a",
            },
        });
        const second = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                ...conversationInput({ resultDelivery: { kind: "none" } }),
                bindingId: "binding-telegram-chat-b",
            },
        });

        expect(first).toEqual({ kind: "admitted", runId: expect.any(String), checkpointSafe: true });
        expect(second).toEqual({ kind: "admitted", runId: expect.any(String), checkpointSafe: true });
        if (first.kind !== "admitted" || second.kind !== "admitted") {
            throw new Error("Expected both bindings to admit into the same Automation");
        }
        expect(first.runId).not.toBe(second.runId);
        await expect(db.automationRun.count({
            where: { accountId: ACCOUNT_ID, automationId: AUTOMATION_ID },
        })).resolves.toBe(2);
        // Direct conversation invocation is a cause, never a synthetic trigger.
        await expect(db.automation.findUniqueOrThrow({
            where: { id: AUTOMATION_ID },
            select: { triggers: { select: { id: true } } },
        })).resolves.toEqual({ triggers: [] });
    });

    it("rejoins only the same logical Channels caller across a materialization rollover", async () => {
        const input = conversationInput({ resultDelivery: { kind: "none" } });
        const admitted = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        });
        expect(admitted).toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        if (admitted.kind !== "admitted") throw new Error("Expected Conversation admission");

        await db.pluginMachineMaterialization.update({
            where: {
                machineId_materializationId: {
                    machineId: MACHINE_ID,
                    materializationId: MATERIALIZATION_ID,
                },
            },
            data: { enabled: false },
        });
        const replacementMaterializationId = "materialization-conversation-admission-v2";
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: replacementMaterializationId,
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: ARCHIVE_DIGEST,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-12T00:01:00.000Z"),
            },
        });
        const replacementCaller = {
            ...caller,
            materializationId: replacementMaterializationId,
        };
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller: replacementCaller,
            input,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });

        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller: {
                ...replacementCaller,
                contributionLocalId: "provider/other-observation-ingest-v1",
            },
            input,
        })).resolves.toEqual({
            kind: "blocked",
            reason: "occurrenceConflict",
            checkpointSafe: false,
        });

        const otherMachineId = "machine-conversation-admission-other";
        const otherMachineInstallationId = "installation-conversation-admission-other";
        const otherMachineMaterializationId = "materialization-conversation-admission-other";
        await db.machine.create({
            data: {
                id: otherMachineId,
                accountId: ACCOUNT_ID,
                metadata: "{}",
                installationId: otherMachineInstallationId,
                pluginMaterializationRevision: 1n,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: otherMachineId,
                materializationId: otherMachineMaterializationId,
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: ARCHIVE_DIGEST,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-12T00:02:00.000Z"),
            },
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller: {
                ...caller,
                machineId: otherMachineId,
                machineInstallationId: otherMachineInstallationId,
                materializationId: otherMachineMaterializationId,
            },
            input,
        })).resolves.toEqual({
            kind: "blocked",
            reason: "occurrenceConflict",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("still equality-rejoins the same occurrence after the user authorized a further delivery", async () => {
        // The handoff identity advances when a present user consciously asks
        // for another delivery. An equal admission replay that arrives after
        // that decision is still the same occurrence and must rejoin its Run
        // rather than be read as a conflicting reply target.
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                targetType: "existing_session",
                templateCiphertext: strictConversationRunRecipe({
                    kind: "existingSession",
                    sessionId: "session-conversation-target",
                }),
            },
        });
        const input = conversationInput();
        const admitted = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        });
        expect(admitted).toMatchObject({ kind: "admitted", checkpointSafe: true });
        const runId = admitted.kind === "admitted" ? admitted.runId : "";
        const accepted = await db.automationRun.update({
            where: { id: runId },
            data: {
                state: "succeeded",
                resultEnvelope: JSON.stringify({
                    t: "plain",
                    v: {
                        v: 1,
                        correspondence: {
                            accountId: ACCOUNT_ID,
                            automationId: AUTOMATION_ID,
                            runId,
                            handoffId: automationReplyHandoffIdForRunV1(runId),
                        },
                        result: { v: 1, kind: "text", text: "Finished" },
                    },
                }),
                replyHandoffState: "accepted",
                replyHandoffDueAt: null,
            },
            select: { revision: true },
        });

        await expect(authorizeAutomationReplyHandoffRedelivery({
            accountId: ACCOUNT_ID,
            runId,
            expectedRevision: accepted.revision,
        })).resolves.not.toBeNull();
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: runId },
            select: { replyHandoffId: true },
        })).resolves.toEqual({
            replyHandoffId: `${automationReplyHandoffIdForRunV1(runId)}#2`,
        });

        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        })).resolves.toEqual({ kind: "rejoined", runId, checkpointSafe: true });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("creates one Run and equality-rejoins an exact concurrent Conversation admission", async () => {
        const input = conversationInput({ resultDelivery: { kind: "none" } });
        const [first, second] = await Promise.all([
            admitAutomationConversationV1({ accountId: ACCOUNT_ID, caller, input }),
            admitAutomationConversationV1({ accountId: ACCOUNT_ID, caller, input }),
        ]);
        const results = [first, second];
        expect(results.map((result) => result.kind).sort()).toEqual(["admitted", "rejoined"]);
        expect(results.every((result) => result.checkpointSafe)).toBe(true);
        const runIds = results.flatMap((result) => (
            result.kind === "admitted" || result.kind === "rejoined" ? [result.runId] : []
        ));
        expect(new Set(runIds).size).toBe(1);
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("admits and rejoins Conversation occurrences beyond the former Account capacity without counting occupancy", async () => {
        const now = new Date();
        const retainedCount = 10_001; // Exceeds the removed 10,000-Run admission ceiling.
        await db.automationRun.createMany({ data: Array.from({ length: retainedCount }, (_, index) =>
            conversationCapacityRunSeed({ id: 'uncapped-conversation-' + index, index, now })) });
        const counts: string[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model === 'AutomationRun' && request.action === 'aggregate') counts.push(request.action);
        } });
        try {
            const input = conversationInput({ resultDelivery: { kind: 'none' } });
            const result = await admitAutomationConversationV1({ accountId: ACCOUNT_ID, caller, input });
            expect(result).toEqual({ kind: 'admitted', runId: expect.any(String), checkpointSafe: true });
            if (result.kind !== 'admitted') throw new Error('Expected Conversation admission');
            await expect(admitAutomationConversationV1({ accountId: ACCOUNT_ID, caller, input })).resolves.toEqual({
                kind: 'rejoined', runId: result.runId, checkpointSafe: true,
            });
            expect(counts).toEqual([]);
        } finally { stop(); }
        expect(await db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).toBe(retainedCount + 1);
    });

    it("admits the same observed occurrence independently for each matching Automation", async () => {
        const secondAutomationId = "automation-conversation-admission-second";
        await db.automation.create({
            data: {
                id: secondAutomationId,
                accountId: ACCOUNT_ID,
                name: "Second Conversation admission",
                enabled: true,
                targetType: "existing_session",
                templateCiphertext: strictConversationRunRecipe(),
                templateVersion: 3,
            },
        });
        await db.automationAssignment.create({
            data: { automationId: secondAutomationId, machineId: MACHINE_ID, enabled: true },
        });
        await db.automationTrigger.create({
            data: {
                automationId: secondAutomationId,
                kind: "schedule",
                enabled: true,
                revision: 1,
                scheduleKind: "interval",
                everyMs: 60_000,
            },
        });

        const input = conversationInput({ resultDelivery: { kind: "none" } });
        const [first, second] = await Promise.all([
            admitAutomationConversationV1({ accountId: ACCOUNT_ID, caller, input }),
            admitAutomationConversationV1({
                accountId: ACCOUNT_ID,
                caller,
                input: { ...input, automationId: secondAutomationId },
            }),
        ]);

        expect(first).toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        expect(second).toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        if (first.kind !== "admitted" || second.kind !== "admitted") {
            throw new Error("Expected both matching Automations to admit the occurrence");
        }
        expect(first.runId).not.toBe(second.runId);

        const runs = await db.automationRun.findMany({
            where: { accountId: ACCOUNT_ID },
            orderBy: { automationId: "asc" },
            select: { automationId: true, occurrenceKey: true },
        });
        expect(runs).toEqual([
            { automationId: AUTOMATION_ID, occurrenceKey: expect.any(String) },
            { automationId: secondAutomationId, occurrenceKey: expect.any(String) },
        ]);
        expect(new Set(runs.map((run) => run.occurrenceKey)).size).toBe(1);
    });

    it("creates one Run and conflicts a concurrent same occurrence from a different logical caller", async () => {
        const input = conversationInput({ resultDelivery: { kind: "none" } });
        const [first, second] = await Promise.all([
            admitAutomationConversationV1({ accountId: ACCOUNT_ID, caller, input }),
            admitAutomationConversationV1({
                accountId: ACCOUNT_ID,
                caller: {
                    ...caller,
                    contributionLocalId: "provider/other-observation-ingest-v1",
                },
                input,
            }),
        ]);
        const results = [first, second];
        expect(results.map((result) => result.kind).sort()).toEqual(["admitted", "blocked"]);
        expect(results.find((result) => result.kind === "blocked")).toEqual({
            kind: "blocked",
            reason: "occurrenceConflict",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("refuses a deleted Workflow binding without holding the ingress checkpoint", async () => {
        await configurePlainExistingSessionTarget();
        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID, caller, input: { automationId: AUTOMATION_ID, resultDelivery: "finalResult" },
        })).resolves.toEqual({ kind: "verified" });
        await expect(deleteAutomation({
            accountId: ACCOUNT_ID, automationId: AUTOMATION_ID,
        })).resolves.toEqual({ removedRevision: expect.any(Number) });

        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: conversationInput({ resultDelivery: { kind: "none" } }),
        })).resolves.toEqual({ kind: "refused", reason: "targetUnavailable", checkpointSafe: true });
        await expect(db.automationRun.count({ where: { automationId: AUTOMATION_ID } })).resolves.toBe(0);
    });

    it("omits a hosted Data View before paging and refuses its stale conversation binding", async () => {
        await configurePlainExistingSessionTarget();
        const hostedAutomationId = "automation-cloud-data-view";
        const view = await db.dataView.create({
            data: {
                accountId: ACCOUNT_ID,
                viewArtifactId: "conversation-view-artifact",
                sourceKind: "analytics_view",
                sourceRef: { kind: "analytics_view", id: "checkout" },
                revision: 1,
                hostedSourceCiphertext: new Uint8Array([1]),
                rowLimit: 10,
                outputBytesLimit: 1000,
            },
        });
        await db.automation.create({
            data: {
                id: hostedAutomationId,
                accountId: ACCOUNT_ID,
                name: "Hosted Data View",
                enabled: true,
                templateCiphertext: "",
                templateVersion: 3,
                cloudJobKind: "data_view_run",
                cloudDataViewId: view.id,
                cloudDataViewRevision: view.revision,
            },
        });
        for (const automationId of [hostedAutomationId, AUTOMATION_ID]) {
            await db.automationTrigger.create({
                data: { automationId, kind: "schedule", enabled: true, revision: 1, scheduleKind: "interval", everyMs: 60_000 },
            });
        }
        const target = await listAutomationConversationTargetsV1({ accountId: ACCOUNT_ID, caller, input: { limit: 1 } });
        expect.soft(target.items.map((item) => item.automationId)).toEqual([AUTOMATION_ID]);
        expect.soft(target.nextCursor).toBeNull();

        const verifyTarget = (automationId: string) => verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID, caller, input: { automationId, resultDelivery: "finalResult" },
        });
        expect.soft(await verifyTarget(hostedAutomationId)).toEqual({ kind: "notVerified", reason: "notFound" });
        expect(await verifyTarget(AUTOMATION_ID)).toEqual({ kind: "verified" });

        const admitTarget = (automationId: string) => admitAutomationConversationV1({
            accountId: ACCOUNT_ID, caller,
            input: { ...conversationInput({ resultDelivery: { kind: "none" } }), automationId },
        });
        expect.soft(await admitTarget(hostedAutomationId)).toEqual({
            kind: "refused", reason: "targetUnavailable", checkpointSafe: true,
        });
        expect(await admitTarget(AUTOMATION_ID)).toMatchObject({ kind: "admitted", checkpointSafe: true });
        expect(await db.automationRun.count({ where: { automationId: hostedAutomationId } })).toBe(0);
    });

    it("lists, verifies, and admits an existing Account Automation for an out-of-tree plugin", async () => {
        const externalPluginId = "acme.slack-bridge";
        const externalMaterializationId = "materialization-acme-slack-bridge";
        const externalReleaseFacts = normalizePluginReleaseFactsV1({
            ref: { pluginId: externalPluginId, version: PLUGIN_VERSION },
            archiveDigestSha256: ARCHIVE_DIGEST,
            normalizedManifest: {
                schemaVersion: 2,
                id: externalPluginId,
                version: PLUGIN_VERSION,
                displayName: "Out-of-tree bridge fixture",
                engines: { happier: "^1.0.0" },
                runtime: { apiVersion: 1 },
                entrypoints: { daemon: "./dist/index.js" },
                contributes: { actions: [], events: [], webhooks: [] },
            },
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: releaseFacts.packageAssetArchive,
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: externalPluginId,
                desiredVersion: PLUGIN_VERSION,
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: externalPluginId,
                version: PLUGIN_VERSION,
                archiveDigestSha256: externalReleaseFacts.archiveDigestSha256,
                normalizedManifest: externalReleaseFacts.normalizedManifest,
                collectionContracts: externalReleaseFacts.collectionContracts,
                uiSlots: externalReleaseFacts.uiSlots,
                packageAssetArchive: externalReleaseFacts.packageAssetArchive,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: externalMaterializationId,
                pluginId: externalPluginId,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: ARCHIVE_DIGEST,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-12T00:00:00.000Z"),
            },
        });

        const externalCaller = {
            pluginId: externalPluginId,
            contributionLocalId: "slack/observation-ingest-v1",
            machineId: MACHINE_ID,
            machineInstallationId: MACHINE_INSTALLATION_ID,
            materializationId: externalMaterializationId,
            sourceCustody: {
                kind: "managed",
                immutableGenerationId: "generation-slack-bridge-1",
                installSource: "archive",
            },
        } as const;
        const externalBindingId = "binding-acme-slack-bridge";

        // The target is an ordinary Account Automation with its own schedule.
        // The out-of-tree plugin never authors it; it binds the one the user
        // already has, exactly as the bundled plugin would.
        const scheduledAutomationId = "automation-conversation-admission-scheduled";
        await db.automation.create({
            data: {
                id: scheduledAutomationId,
                accountId: ACCOUNT_ID,
                name: "Slack bridge conversation",
                enabled: true,
                targetType: "existing_session",
                templateCiphertext: strictConversationRunRecipe({
                    kind: "existingSession",
                    sessionId: "session-slack-bridge-target",
                }),
                templateVersion: 3,
            },
        });
        await db.automationTrigger.create({
            data: {
                automationId: scheduledAutomationId,
                kind: "schedule",
                enabled: true,
                revision: 1,
                scheduleKind: "interval",
                everyMs: 60_000,
            },
        });
        await db.automationAssignment.create({
            data: {
                automationId: scheduledAutomationId,
                machineId: MACHINE_ID,
                enabled: true,
            },
        });
        const created = { kind: "created" as const, automationId: scheduledAutomationId };

        const externalTargets = await listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller: externalCaller,
            input: {},
        });
        const channelsTargets = await listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {},
        });
        // Identical capability: the out-of-tree plugin sees exactly the same
        // Account targets the bundled plugin does.
        expect(externalTargets).toEqual(channelsTargets);
        expect(externalTargets.items.map((item) => item.automationId).sort())
            .toEqual([AUTOMATION_ID, scheduledAutomationId].sort());

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller: externalCaller,
            input: {
                automationId: created.automationId,
                resultDelivery: "finalResult",
            },
        })).resolves.toEqual({ kind: "verified" });
        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: created.automationId,
                resultDelivery: "finalResult",
            },
        })).resolves.toEqual({ kind: "verified" });

        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller: externalCaller,
            input: {
                automationId: created.automationId,
                bindingId: externalBindingId,
                occurrenceId: "slack:event:1",
                occurredAt: 1_724_000_000_000,
                sender: { id: "U-123" },
                text: "Please summarize the latest change.",
                resultDelivery: {
                    kind: "finalResult",
                    actionRef: {
                        pluginId: externalPluginId,
                        localId: "automation/reply-deliver-v1",
                    },
                    opaqueContext: { channelId: "C-123" },
                },
            },
        })).resolves.toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });

        // The reply handoff is frozen onto the authoring plugin's own Action.
        await expect(db.automationRun.findFirst({
            where: { automationId: created.automationId },
            select: {
                replyHandoffActionPluginId: true,
                replyHandoffActionLocalId: true,
                replyHandoffTargetMachineId: true,
                replyHandoffState: true,
            },
        })).resolves.toEqual({
            replyHandoffActionPluginId: externalPluginId,
            replyHandoffActionLocalId: "automation/reply-deliver-v1",
            replyHandoffTargetMachineId: MACHINE_ID,
            replyHandoffState: "awaitingResult",
        });
    });

    it("admits a current external plugin materialization through the generic conversation policy", async () => {
        const otherReleaseFacts = normalizePluginReleaseFactsV1({
            ref: { pluginId: OTHER_PLUGIN_ID, version: PLUGIN_VERSION },
            archiveDigestSha256: ARCHIVE_DIGEST,
            normalizedManifest: {
                schemaVersion: 2,
                id: OTHER_PLUGIN_ID,
                version: PLUGIN_VERSION,
                displayName: "Other plugin fixture",
                engines: { happier: "^1.0.0" },
                runtime: { apiVersion: 1 },
                entrypoints: { daemon: "./dist/index.js" },
                contributes: { actions: [], events: [], webhooks: [] },
            },
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: releaseFacts.packageAssetArchive,
        });
        await db.accountPluginIntent.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: OTHER_PLUGIN_ID,
                desiredVersion: PLUGIN_VERSION,
                enabled: true,
                writableCollections: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: OTHER_PLUGIN_ID,
                version: PLUGIN_VERSION,
                archiveDigestSha256: otherReleaseFacts.archiveDigestSha256,
                normalizedManifest: otherReleaseFacts.normalizedManifest,
                collectionContracts: otherReleaseFacts.collectionContracts,
                uiSlots: otherReleaseFacts.uiSlots,
                packageAssetArchive: otherReleaseFacts.packageAssetArchive,
            },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "materialization-other-plugin",
                pluginId: OTHER_PLUGIN_ID,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: ARCHIVE_DIGEST,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-12T00:00:00.000Z"),
            },
        });

        const externalCaller = {
            ...caller,
            pluginId: OTHER_PLUGIN_ID,
            materializationId: "materialization-other-plugin",
        };
        // The Account's Automations belong to the user, not to a plugin: an
        // out-of-tree plugin binds the very same target the bundled plugin can,
        // with byte-identical capability and no policy row naming either id.
        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller: externalCaller,
            input: { automationId: AUTOMATION_ID },
        })).resolves.toEqual({ kind: "verified" });
        await expect(listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller: externalCaller,
            input: {},
        })).resolves.toEqual({
            items: [{
                automationId: AUTOMATION_ID,
                label: "Conversation admission",
                execution: { targetType: "existing_session", enabled: true },
            }],
            nextCursor: null,
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller: externalCaller,
            input: {
                ...conversationInput({ resultDelivery: { kind: "none" } }),
                bindingId: "binding-out-of-tree",
            },
        })).resolves.toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        await expect(db.automationRun.count()).resolves.toBe(1);
    });

    it("freezes finalResult custody and rejects a rejoin with a changed opaque context", async () => {
        await configurePlainExistingSessionTarget();
        const input = conversationInput();
        const finalResultDelivery = input.resultDelivery;
        if (finalResultDelivery.kind !== "finalResult") {
            throw new Error("Expected final-result test fixture");
        }
        const admitted = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        });

        expect(admitted).toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        if (admitted.kind !== "admitted") throw new Error("Expected Conversation admission");
        const run = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                replyContextEnvelope: true,
                replyHandoffActionPluginId: true,
                replyHandoffActionLocalId: true,
                replyHandoffTargetMachineId: true,
                replyHandoffTargetMachineInstallationId: true,
                replyHandoffTargetMaterializationId: true,
                replyHandoffId: true,
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
            },
        });

        expect(run).toEqual({
            replyContextEnvelope: expect.any(String),
            replyHandoffActionPluginId: "happier.channels",
            replyHandoffActionLocalId: "automation/result-deliver-v1",
            replyHandoffTargetMachineId: MACHINE_ID,
            replyHandoffTargetMachineInstallationId: MACHINE_INSTALLATION_ID,
            replyHandoffTargetMaterializationId: MATERIALIZATION_ID,
            replyHandoffId: expect.any(String),
            replyHandoffState: "awaitingResult",
            replyHandoffAttempt: 0,
            replyHandoffDueAt: null,
        });
        expect(JSON.parse(run.replyContextEnvelope!)).toEqual({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    automationId: AUTOMATION_ID,
                    occurrenceKey: expect.any(String),
                },
                opaqueContext: finalResultDelivery.opaqueContext,
            },
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });
        await db.pluginMachineMaterialization.update({
            where: {
                machineId_materializationId: {
                    machineId: MACHINE_ID,
                    materializationId: MATERIALIZATION_ID,
                },
            },
            data: { enabled: false },
        });
        await db.pluginMachineMaterialization.create({
            data: {
                accountId: ACCOUNT_ID,
                serverIdentityId: SERVER_IDENTITY_ID,
                machineId: MACHINE_ID,
                materializationId: "materialization-conversation-admission-v2",
                pluginId: PLUGIN_ID,
                version: PLUGIN_VERSION,
                sourceClass: "registryPackage",
                portableRelease: true,
                archiveDigestSha256: ARCHIVE_DIGEST,
                uiArtifacts: [],
                enabled: true,
                trustState: "trusted",
                observedAt: new Date("2026-08-12T00:01:00.000Z"),
            },
        });
        const replacementCaller = {
            ...caller,
            materializationId: "materialization-conversation-admission-v2",
        };
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller: replacementCaller,
            input,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: { replyHandoffTargetMaterializationId: true },
        })).resolves.toEqual({
            replyHandoffTargetMaterializationId: MATERIALIZATION_ID,
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller: replacementCaller,
            input: conversationInput({
                resultDelivery: {
                    kind: "finalResult",
                    actionRef: {
                        pluginId: "happier.channels",
                        localId: "automation/result-deliver-v1",
                    },
                    opaqueContext: {
                        connectionId: "connection-1",
                        bindingId: "binding-conversation-admission",
                        replacement: true,
                    },
                },
            }),
        })).resolves.toEqual({
            kind: "blocked",
            reason: "occurrenceConflict",
            checkpointSafe: false,
        });
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: { templateVersion: 4 },
        });
        const frozenReplyContext = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: { replyContextEnvelope: true },
        });
        expect(JSON.parse(frozenReplyContext.replyContextEnvelope!)).toEqual({
            t: "plain",
            v: {
                v: 1,
                correspondence: {
                    automationId: AUTOMATION_ID,
                    occurrenceKey: expect.any(String),
                },
                opaqueContext: finalResultDelivery.opaqueContext,
            },
        });
    });

    it.each([
        ["a template edit", async () => {
            await db.automation.update({
                where: { id: AUTOMATION_ID },
                data: { templateVersion: 4 },
            });
        }],
        ["disabling the Automation", async () => {
            await db.automation.update({
                where: { id: AUTOMATION_ID },
                data: { enabled: false },
            });
        }],
    ] as const)("rejoins an exact frozen final-result handoff after %s", async (_description, mutate) => {
        await configurePlainExistingSessionTarget();
        const input = conversationInput();
        const finalResultDelivery = input.resultDelivery;
        if (finalResultDelivery.kind !== "finalResult") {
            throw new Error("Expected final-result test fixture");
        }
        const admitted = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        });
        if (admitted.kind !== "admitted") throw new Error("Expected Conversation admission");

        const frozenHandoff = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                replyHandoffId: true,
                replyHandoffState: true,
                replyContextEnvelope: true,
            },
        });
        expect(JSON.parse(frozenHandoff.replyContextEnvelope!)).toMatchObject({
            v: {
                correspondence: {
                    automationId: AUTOMATION_ID,
                    occurrenceKey: expect.any(String),
                },
            },
        });
        const accountChangesBeforeReplay = await db.accountChange.count({
            where: { accountId: ACCOUNT_ID },
        });

        await mutate();

        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: conversationInput({
                resultDelivery: {
                    ...finalResultDelivery,
                    opaqueContext: {
                        connectionId: "connection-1",
                        bindingId: BINDING_ID,
                        changedAfterAdmission: true,
                    },
                },
            }),
        })).resolves.toEqual({
            kind: "blocked",
            reason: "occurrenceConflict",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(1);
        await expect(db.accountChange.count({
            where: { accountId: ACCOUNT_ID },
        })).resolves.toBe(accountChangesBeforeReplay);
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                replyHandoffId: true,
                replyHandoffState: true,
                replyContextEnvelope: true,
            },
        })).resolves.toEqual(frozenHandoff);
    });

    it("uses the current recipe at first admission and preserves that Run and handoff on replay", async () => {
        const target = {
            kind: "existingSession" as const,
            sessionId: "session-conversation-target",
        };
        const currentRecipe = strictConversationRunRecipe(target, 4);
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                targetType: "existing_session",
                templateCiphertext: currentRecipe,
                templateVersion: 4,
            },
        });

        const input = conversationInput();
        const admitted = await admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        });
        if (admitted.kind !== "admitted") throw new Error("Expected Conversation admission");

        const frozen = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                executionInputEnvelope: true,
                replyContextEnvelope: true,
                replyHandoffId: true,
            },
        });
        if (frozen.executionInputEnvelope === null) throw new Error("Expected frozen Conversation recipe");
        const frozenRecipe = parseAutomationRunExecutionRecipeV1(frozen.executionInputEnvelope);
        expect(frozenRecipe).toMatchObject({
            kind: "available",
            recipe: {
                templateVersion: 4,
                target,
            },
        });
        if (frozenRecipe.kind !== "available") throw new Error("Expected frozen Conversation recipe");
        expect(frozenRecipe.recipe.triggerEvidence).not.toBeNull();
        expect(JSON.parse(frozen.replyContextEnvelope!)).toMatchObject({
            t: "plain",
            v: {
                correspondence: {
                    automationId: AUTOMATION_ID,
                    occurrenceKey: expect.any(String),
                },
                opaqueContext: FINAL_RESULT_DELIVERY.opaqueContext,
            },
        });
        expect(JSON.parse(frozen.replyContextEnvelope!).v).not.toHaveProperty("templateVersion");

        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: {
                templateCiphertext: strictConversationRunRecipe(target, 5),
                templateVersion: 5,
            },
        });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                executionInputEnvelope: true,
                replyContextEnvelope: true,
                replyHandoffId: true,
            },
        })).resolves.toEqual(frozen);
    });

    it("switches encryption with a large saved definition and Conversation occurrence", async () => {
        if (!harness) throw new Error("Expected the SQLite harness");
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none",
        });
        const prompt = "p".repeat(171_000);
        const text = "m".repeat(171_000);
        const account = await configureE2eeAccount({ prompt });
        const saved = await db.automation.findUniqueOrThrow({
            where: { id: AUTOMATION_ID },
            select: { templateCiphertext: true, templateVersion: true },
        });
        const target = { kind: "existingSession", sessionId: "session-conversation-target" } as const;
        const hostEvidence = encryptedConversationHostEvidence({ account, nonceSeed: 12, text });
        const admitted = await admitEncryptedAutomationConversationV1({ accountId: ACCOUNT_ID, caller, hostEvidence });
        if (admitted.kind !== "admitted") throw new Error(`Expected an admitted Run, got ${JSON.stringify(admitted)}`);

        const run = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: { revision: true, triggerEvidenceEnvelope: true, executionInputEnvelope: true },
        });
        for (const value of [saved.templateCiphertext, run.triggerEvidenceEnvelope, run.executionInputEnvelope]) {
            const bytes = Buffer.byteLength(value ?? "");
            expect(bytes).toBeGreaterThan(220_512);
            expect(bytes).toBeLessThanOrEqual(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES);
        }
        const current = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { seq: true, settingsVersion: true, publicKey: true, contentPublicKey: true },
        });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
        const occurrence = conversationInput({ resultDelivery: { kind: "none" } });
        const evidence = buildAutomationConversationOccurrenceEvidenceV1({
            ...occurrence,
            accountMode: "plain",
            caller: { pluginId: caller.pluginId, contributionLocalId: caller.contributionLocalId, machineId: caller.machineId },
            text,
        });
        const frozen = parseAutomationRunExecutionRecipeV1(run.executionInputEnvelope);
        if (frozen.kind !== "available") throw new Error("Expected an admitted Run recipe");
        const executionInput = serializeAutomationRunExecutionRecipeV1({
            ...frozen.recipe,
            template: { t: "plain", v: { v: 1, prompt } },
            triggerEvidence: { t: "plain", v: { ...evidence, observationReceivedAt: 1_723_247_200_500 } },
            target,
        });
        if (executionInput.kind !== "available") throw new Error("Expected a valid plain Run recipe");

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        app.decorate("authenticate", async (request: FastifyRequest) => {
            request.userId = ACCOUNT_ID;
            request.authAuthority = "present_user";
            request.authTokenKind = "account";
            request.authMachineId = null;
            request.authTokenLegacy = false;
        });
        registerAccountEncryptionMigrateRoutes(app);
        try {
            const inventory = await app.inject({
                method: "GET",
                url: "/v1/account/encryption/migrate/automations/inventory",
            });
            expect(inventory.statusCode, inventory.body).toBe(200);
            expect(inventory.json()).toMatchObject({
                templates: [{ automationId: AUTOMATION_ID, templateCiphertext: saved.templateCiphertext }],
                runs: [{
                    runId: admitted.runId,
                    expectedRunRevision: run.revision,
                    triggerEvidenceEnvelope: run.triggerEvidenceEnvelope,
                    executionInputEnvelope: run.executionInputEnvelope,
                }],
            });

            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                payload: {
                    toMode: "plain",
                    expectedAccountVersion: current.seq,
                    expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                    expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                    expectedSettingsVersion: current.settingsVersion,
                    settingsContent: null,
                    connectedServices: { action: "assert_empty" },
                    automations: {
                        action: "migrate",
                        templates: [{
                            automationId: AUTOMATION_ID,
                            expectedTemplateVersion: saved.templateVersion,
                            templateCiphertext: strictConversationRunRecipe(target, saved.templateVersion + 1, prompt),
                            triggerDefinitionEnvelopes: [],
                        }],
                        runs: [{
                            runId: admitted.runId,
                            expectedRunRevision: run.revision,
                            triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
                            occurrenceEvidenceEqualityTag: null,
                            executionInputEnvelope: executionInput.serialized,
                            resultEnvelope: null,
                            replyContextEnvelope: null,
                            failureDetailEnvelope: null,
                        }],
                    },
                    machines: { action: "migrate", items: [{
                        machineId: MACHINE_ID,
                        expectedMetadataVersion: 0,
                        expectedDaemonStateVersion: 0,
                        expectedDataEncryptionKey: null,
                        metadata: encodePlainMachineStoredContent({ host: "test-machine" }),
                        daemonState: null,
                        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                        contentPublicKeyFingerprint: null,
                    }] },
                    todos: { action: "assert_empty" },
                    artifacts: { action: "assert_empty" },
                    sessions: { action: "assert_empty" },
                    reviewComments: { action: "assert_empty" },
                    sessionOrganization: { action: "assert_empty" },
                    pets: { action: "assert_empty" },
                },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ success: true, mode: "plain" });
            await expect(db.automationRun.findUniqueOrThrow({
                where: { id: admitted.runId },
                select: { executionInputEnvelope: true },
            })).resolves.toEqual({ executionInputEnvelope: executionInput.serialized });
        } finally {
            await app.close();
        }
    });

    it("admits an E2EE Conversation occurrence from sealed host evidence and rejoins its replay by tag", async () => {
        const account = await configureE2eeAccount();
        const hostEvidence = encryptedConversationHostEvidence({ account, nonceSeed: 1 });

        const admitted = await admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence,
        });
        expect(admitted).toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        if (admitted.kind !== "admitted") throw new Error("Expected an E2EE Conversation admission");

        const run = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                triggerId: true,
                causeKind: true,
                causeOccurredAt: true,
                occurrenceKey: true,
                occurrenceEvidenceEqualityTag: true,
                causeSourceSelectorId: true,
                triggerEvidenceEnvelope: true,
                executionInputEnvelope: true,
                replyContextEnvelope: true,
                replyHandoffState: true,
            },
        });
        expect(run.triggerId).toBeNull();
        expect(run.causeKind).toBe("conversation");
        expect(run.causeOccurredAt).toEqual(new Date(hostEvidence.occurredAt));
        expect(run.occurrenceKey).toBe(hostEvidence.occurrenceKey);
        expect(run.occurrenceEvidenceEqualityTag)
            .toBe(hostEvidence.occurrenceEvidenceEqualityTag);
        expect(run.causeSourceSelectorId).toBeNull();
        expect(run.replyContextEnvelope).toBeNull();
        expect(run.replyHandoffState).toBe("none");
        expect(JSON.parse(run.triggerEvidenceEnvelope ?? "null"))
            .toEqual(hostEvidence.triggerEvidenceEnvelope);
        // The sealed Run evidence must reach the frozen recipe: without it the
        // exact-machine materializer renders an empty Automation input.
        expect(JSON.parse(run.executionInputEnvelope ?? "null")).toMatchObject({
            triggerEvidence: hostEvidence.executionTriggerEvidenceEnvelope,
            template: { t: "encrypted" },
        });
        // Nothing the Account sealed may appear in any server-readable column.
        const storedBytes = JSON.stringify(run);
        expect(storedBytes).not.toContain("Please summarize the latest change.");
        expect(storedBytes).not.toContain("sender-1");
        expect(storedBytes).not.toContain(BINDING_ID);

        // A replay reseals the same occurrence under a different nonce, so only
        // the opaque equality tag can rejoin it.
        const replay = encryptedConversationHostEvidence({ account, nonceSeed: 140 });
        expect(replay.triggerEvidenceEnvelope.c)
            .not.toBe(hostEvidence.triggerEvidenceEnvelope.c);
        expect(replay.occurrenceEvidenceEqualityTag)
            .toBe(hostEvidence.occurrenceEvidenceEqualityTag);
        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence: replay,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });

        // Same occurrence identity, different sealed content: the tag differs
        // and the conflict is reported instead of silently rejoining.
        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence: encryptedConversationHostEvidence({
                account,
                nonceSeed: 200,
                text: "A different message under the same occurrence id.",
            }),
        })).resolves.toEqual({
            kind: "blocked",
            reason: "occurrenceConflict",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });

    it("freezes an E2EE final-result handoff before the Run exists and retains it for the actual Run", async () => {
        const account = await configureE2eeAccount({ target: "existingSession" });
        const hostEvidence = encryptedConversationHostEvidence({
            account,
            nonceSeed: 31,
            resultDelivery: FINAL_RESULT_DELIVERY,
        });

        const admitted = await admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence,
        });
        expect(admitted).toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        if (admitted.kind !== "admitted") throw new Error("Expected an E2EE Conversation admission");

        const run = await db.automationRun.findUniqueOrThrow({
            where: { id: admitted.runId },
            select: {
                occurrenceKey: true,
                replyContextEnvelope: true,
                replyHandoffActionPluginId: true,
                replyHandoffActionLocalId: true,
                replyHandoffId: true,
                replyHandoffState: true,
            },
        });
        expect(run.occurrenceKey).toBe(hostEvidence.occurrenceKey);
        expect(run.replyHandoffActionPluginId).toBe(FINAL_RESULT_DELIVERY.actionRef.pluginId);
        expect(run.replyHandoffActionLocalId).toBe(FINAL_RESULT_DELIVERY.actionRef.localId);
        expect(run.replyHandoffId).toBe(`automation-reply-handoff:${admitted.runId}`);
        expect(run.replyHandoffState).toBe("awaitingResult");
        expect(JSON.parse(run.replyContextEnvelope ?? "null")).toMatchObject({ t: "encrypted" });
        expect(JSON.stringify(run)).not.toContain(FINAL_RESULT_DELIVERY.opaqueContext.connectionId);

        const opened = openAutomationConversationReplyContextStoredEnvelopeV1({
            mode: "e2ee",
            material: account.snapshot.material,
            envelope: JSON.parse(run.replyContextEnvelope ?? "null"),
        });
        expect(opened).toEqual({
            kind: "available",
            correspondence: {
                automationId: AUTOMATION_ID,
                occurrenceKey: hostEvidence.occurrenceKey,
            },
            opaqueContext: FINAL_RESULT_DELIVERY.opaqueContext,
        });

        const replay = encryptedConversationHostEvidence({
            account,
            nonceSeed: 131,
            resultDelivery: FINAL_RESULT_DELIVERY,
        });
        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence: replay,
        })).resolves.toEqual({
            kind: "rejoined",
            runId: admitted.runId,
            checkpointSafe: true,
        });
    });

    it("rejects an E2EE executionRun final result before persistence", async () => {
        const account = await configureE2eeAccount();
        await db.automation.update({
            where: { id: AUTOMATION_ID },
            data: { targetType: "execution_run" },
        });
        const hostEvidence = encryptedConversationHostEvidence({
            account,
            nonceSeed: 41,
            resultDelivery: FINAL_RESULT_DELIVERY,
        });

        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence,
        })).resolves.toEqual({
            kind: "blocked",
            reason: "resultDeliveryUnsupported",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({
            where: { automationId: AUTOMATION_ID },
        })).resolves.toBe(0);
    });

    it("keeps each Account mode on its own admission arm", async () => {
        // A plain Account has no sealed carrier to admit.
        const strangerKeyPair = tweetnacl.box.keyPair();
        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence: encryptedConversationHostEvidence({
                account: {
                    snapshot: createAccountScopedCryptoMaterialSnapshotV1({
                        accountEncryptionMode: "e2ee",
                        material: { type: "dataKey", machineKey: strangerKeyPair.secretKey },
                        dataKeyPublicKey: strangerKeyPair.publicKey,
                    }),
                    accountCurrentness: {
                        mode: "e2ee",
                        version: 0,
                        contentKeyFingerprint: "not-the-current-account-key",
                    },
                },
                nonceSeed: 3,
            }),
        })).resolves.toEqual({
            kind: "blocked",
            reason: "temporarilyUnavailable",
            checkpointSafe: false,
        });

        // An E2EE Account may not admit plaintext sender/text/context. The
        // Automation template stays plain so nothing downstream of the Account
        // mode can refuse this: delete the refusal and the plain writer freezes
        // a recipe and persists a plaintext Run for an encrypted Account.
        await configureE2eeAccount({ resealAutomationTemplate: false });
        await expect(admitAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            input: conversationInput({ resultDelivery: { kind: "none" } }),
        })).resolves.toEqual({
            kind: "blocked",
            reason: "temporarilyUnavailable",
            checkpointSafe: false,
        });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(0);
    });

    it("refuses a changed Account key but admits unchanged sealed Conversation evidence after unrelated publication", async () => {
        const account = await configureE2eeAccount();

        // Current Account version, superseded content key. Only the content-key
        // match can refuse this, and admitting it would persist a Run sealed
        // under a retired key that no current-key reader could ever open.
        const supersededKey = encryptedConversationHostEvidence({ account, nonceSeed: 11 });
        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence: {
                ...supersededKey,
                accountCurrentness: {
                    ...supersededKey.accountCurrentness,
                    contentKeyFingerprint: "aemk1_superseded_content",
                },
            },
        })).resolves.toEqual({
            kind: "blocked",
            reason: "temporarilyUnavailable",
            checkpointSafe: false,
        });

        // An unrelated publication between sealing and admission changes no
        // content identity or permission for this immutable occurrence.
        const supersededVersion = encryptedConversationHostEvidence({ account, nonceSeed: 12 });
        await inTx(async tx => {
            await markAccountChanged(tx, { accountId: ACCOUNT_ID, kind: "kv", entityId: "unrelated-conversation-write" });
        });
        const advanced = await db.account.findUniqueOrThrow({ where: { id: ACCOUNT_ID }, select: { seq: true } });
        expect(advanced.seq).not.toBe(supersededVersion.accountCurrentness.version);
        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence: supersededVersion,
        })).resolves.toEqual({
            kind: "admitted",
            runId: expect.any(String),
            checkpointSafe: true,
        });

        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);

        // A newly sealed replay with a newer transported cursor rejoins the
        // same evidence identity without creating another Run.
        await expect(admitEncryptedAutomationConversationV1({
            accountId: ACCOUNT_ID,
            caller,
            hostEvidence: {
                ...encryptedConversationHostEvidence({ account, nonceSeed: 13 }),
                accountCurrentness: {
                    ...account.accountCurrentness,
                    version: advanced.seq,
                },
            },
        })).resolves.toEqual({
            kind: "rejoined",
            runId: expect.any(String),
            checkpointSafe: true,
        });
        await expect(db.automationRun.count({ where: { accountId: ACCOUNT_ID } })).resolves.toBe(1);
    });
});
