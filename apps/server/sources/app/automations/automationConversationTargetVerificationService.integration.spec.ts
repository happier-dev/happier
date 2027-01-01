import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";

import {
    admitAccountWritePolicy,
    AutomationTriggerIdSchema,
    createAccountScopedCryptoMaterialSnapshotV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    signAccountContentKeyBindingV1,
    normalizePluginReleaseFactsV1,
} from "@happier-dev/protocol";

import { AutomationConversationActionHttpPathsV1 } from "@happier-dev/protocol/automations/event";
import {
    createPluginInstallationManifestPublisherSigningInputV1,
    PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
    stringifyPluginInstallationManifestCanonicalJsonV1,
} from "@happier-dev/protocol/plugins/installations/manifests";

import type { Fastify } from "@/app/api/types";
import { registerAutomationConversationRoutes } from "@/app/api/routes/automations/registerAutomationConversationRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { captureSqliteTransactionModes } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    AutomationConversationTargetVerificationCallerError,
    listAutomationConversationTargetsV1,
    verifyAutomationConversationTargetV1,
} from "./automationConversationTargetVerificationService";

const ACCOUNT_ID = "account-conversation-target-verifier";
const FOREIGN_ACCOUNT_ID = "account-conversation-target-verifier-foreign";
const MACHINE_ID = "machine-conversation-target-verifier";
const MACHINE_INSTALLATION_ID = "installation-conversation-target-verifier";
const MATERIALIZATION_ID = "materialization-conversation-target-verifier";
const SERVER_IDENTITY_ID = "srv_conversationTargetVerifier";
const PLUGIN_ID = "happier.channels";
const PLUGIN_VERSION = "1.0.0";
const ARCHIVE_DIGEST = `sha256:${"a".repeat(64)}`;

const caller = {
    pluginId: PLUGIN_ID,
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
        displayName: "Channels verifier fixture",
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

describe("Automation conversation target verification database boundary", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-conversation-target-verifier-",
            initAuth: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
        });
    }, 120_000);

    afterAll(async () => await harness?.close());

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.automationAssignment.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.pluginMachineMaterialization.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
            () => db.simpleCache.deleteMany(),
        ]);
    });

    beforeEach(async () => {
        await db.account.createMany({
            data: [
                { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
                { id: FOREIGN_ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
            ],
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
        await db.automation.createMany({
            data: [
                {
                    id: "automation-direct-owned",
                    accountId: ACCOUNT_ID,
                    name: "Owned direct target",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "direct-definition-content",
                    templateVersion: 3,
                },
                {
                    id: "automation-schedule-deleted",
                    accountId: ACCOUNT_ID,
                    name: "Deleted schedule",
                    enabled: true,
                    deletedAt: new Date("2026-08-12T00:00:00.000Z"),
                    targetType: "execution_run",
                    templateCiphertext: "deleted-definition-content",
                    templateVersion: 3,
                },
                {
                    id: "automation-schedule-owned",
                    accountId: ACCOUNT_ID,
                    name: "Owned schedule",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "schedule-definition-content",
                    templateVersion: 3,
                },
                {
                    id: "automation-schedule-foreign",
                    accountId: FOREIGN_ACCOUNT_ID,
                    name: "Foreign schedule",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "foreign-definition-content",
                    templateVersion: 3,
                },
            ],
        });
        await db.automationTrigger.createMany({
            data: [
                {
                    id: "trigger-schedule-deleted",
                    automationId: "automation-schedule-deleted",
                    kind: "schedule",
                    revision: 1,
                    scheduleKind: "interval",
                    everyMs: 60_000,
                },
                {
                    id: "trigger-schedule-owned",
                    automationId: "automation-schedule-owned",
                    kind: "schedule",
                    revision: 1,
                    scheduleKind: "interval",
                    everyMs: 60_000,
                },
                {
                    id: "trigger-schedule-foreign",
                    automationId: "automation-schedule-foreign",
                    kind: "schedule",
                    revision: 1,
                    scheduleKind: "interval",
                    everyMs: 60_000,
                },
            ],
        });
    });

    it("verifies an Automation with a schedule trigger so a conversation is an additional invocation source", async () => {
        // Direct conversation invocation does not mutate automatic triggers.
        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-schedule-owned",
            },
        })).resolves.toEqual({ kind: "verified" });

        await expect(db.automationTrigger.findMany({
            where: { automationId: "automation-schedule-owned" },
            select: { id: true, kind: true, scheduleKind: true, everyMs: true },
        })).resolves.toEqual([{
            id: "trigger-schedule-owned",
            kind: "schedule",
            scheduleKind: "interval",
            everyMs: 60_000,
        }]);
    });

    it("verifies a zero-trigger Automation for an authorized direct conversation invocation", async () => {
        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-direct-owned",
            },
        })).resolves.toEqual({ kind: "verified" });

        await expect(db.automationTrigger.count({
            where: { automationId: "automation-direct-owned" },
        })).resolves.toBe(0);
    });

    it("verifies one Automation for every distinct conversation binding that names it", async () => {
        // Multiple bindings feed one Automation, so verification carries no
        // per-binding exclusivity: the same target answers each binding.
        for (const _binding of ["binding-discord-thread-a", "binding-telegram-chat-b"]) {
            await expect(verifyAutomationConversationTargetV1({
                accountId: ACCOUNT_ID,
                caller,
                input: {
                    automationId: "automation-schedule-owned",
                },
            })).resolves.toEqual({ kind: "verified" });
        }
    });

    it.each(['plain', 'e2ee'] as const)('verifies only exact public scoped trigger correspondence in %s', async (mode) => {
        const content = tweetnacl.box.keyPair();
        const signing = tweetnacl.sign.keyPair();
        const material = createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: 'e2ee',
            material: { type: 'dataKey', machineKey: content.secretKey },
            dataKeyPublicKey: content.publicKey,
        }).material;
        if (mode === 'e2ee') await db.account.update({ where: { id: ACCOUNT_ID }, data: {
            encryptionMode: 'e2ee', publicKey: Buffer.from(signing.publicKey).toString('hex'),
            contentPublicKey: new Uint8Array(content.publicKey),
            contentPublicKeySig: new Uint8Array(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey: content.publicKey,
            })),
        } });
        const ref = { sessionId: 'session-pr-verifier', triggerId: AutomationTriggerIdSchema.parse('trigger-pr-verifier'),
            triggerRevision: 1, triggerKind: 'prComment' as const };
        const binding = { v: 1 as const, automationId: 'automation-schedule-owned', triggerId: ref.triggerId,
            triggerRevision: ref.triggerRevision, triggerKind: ref.triggerKind };
        const definition = { kind: 'prComment' as const, pullRequest: { repository: 'private-owner/private-repository', number: 17 } };
        const envelope = mode === 'plain'
            ? sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode, binding, definition })
            : sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material,
                randomBytes: (length) => new Uint8Array(length).fill(17), binding, definition });
        await db.automation.update({ where: { id: binding.automationId }, data: { scopeSessionId: ref.sessionId } });
        await db.automationTrigger.create({ data: { id: ref.triggerId, automationId: binding.automationId,
            kind: ref.triggerKind, revision: ref.triggerRevision, sourceSessionId: ref.sessionId,
            // Attachment verifies before the Action enables its newly created trigger.
            enabled: false, definitionEnvelope: JSON.stringify(envelope) } });

        const verify = async (scopedTrigger: unknown) => await verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID, caller, input: { automationId: binding.automationId, scopedTrigger },
        });
        expect(await verify(ref)).toEqual({ kind: 'verified' });
        for (const mismatch of [undefined,
            { ...ref, sessionId: 'another-session' },
            { ...ref, triggerId: 'another-trigger' },
            { ...ref, triggerRevision: 0 },
            { ...ref, triggerKind: 'ciFailed' },
        ]) expect(await verify(mismatch)).toEqual({ kind: 'notVerified', reason: 'scopedTriggerIdentityMismatch' });
    });

    it("verifies an Automation for a plugin that did not author it", async () => {
        // Automations belong to the Account, not to a plugin: any installed
        // plugin the user binds from reaches the same targets.
        await db.accountPluginRelease.create({
            data: {
                accountId: ACCOUNT_ID,
                pluginId: "acme.slack-bridge",
                version: PLUGIN_VERSION,
                archiveDigestSha256: releaseFacts.archiveDigestSha256,
                normalizedManifest: {
                    ...releaseFacts.normalizedManifest,
                    id: "acme.slack-bridge",
                },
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
                materializationId: "materialization-acme-slack-bridge",
                pluginId: "acme.slack-bridge",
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

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller: {
                pluginId: "acme.slack-bridge",
                machineId: MACHINE_ID,
                machineInstallationId: MACHINE_INSTALLATION_ID,
                materializationId: "materialization-acme-slack-bridge",
                sourceCustody: {
                    kind: "managed",
                    immutableGenerationId: "generation-acme-slack-bridge",
                    installSource: "archive",
                },
            },
            input: {
                automationId: "automation-schedule-owned",
            },
        })).resolves.toEqual({ kind: "verified" });
    });

    it.each([
        "automation-schedule-missing",
        "automation-schedule-deleted",
        "automation-schedule-foreign",
    ])("folds inaccessible target %s into the same notFound result", async (automationId) => {
        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: { automationId },
        })).resolves.toEqual({ kind: "notVerified", reason: "notFound" });
    });

    it("verifies against current recipe data without exposing or pinning its version", async () => {
        await db.automation.update({
            where: { id: "automation-schedule-owned" },
            data: { templateVersion: 4, templateCiphertext: "edited-definition-content" },
        });

        const result = await verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-schedule-owned",
            },
        });

        expect(result).toEqual({ kind: "verified" });
        expect(result).not.toHaveProperty("templateVersion");
        expect(result).not.toHaveProperty("templateCiphertext");
        expect(result).not.toHaveProperty("triggers");
    });

    it("refuses final-result delivery for a target that cannot carry a reply", async () => {
        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-schedule-owned",
                resultDelivery: "finalResult",
            },
        })).resolves.toEqual({ kind: "notVerified", reason: "resultDeliveryUnsupported" });
    });

    it("keeps final-result delivery verified before persistence for an E2EE Account", async () => {
        await db.automation.create({
            data: {
                id: "automation-session-target-owned",
                accountId: ACCOUNT_ID,
                name: "Owned session",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: "session-definition-content",
                templateVersion: 3,
            },
        });

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-session-target-owned",
                resultDelivery: "finalResult",
            },
        })).resolves.toEqual({ kind: "verified" });

        // A complete, verifiable content-key binding means E2EE itself is not
        // a target-verification refusal once the host can seal the context
        // before the unique Conversation Run exists.
        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        await db.account.update({
            where: { id: ACCOUNT_ID },
            data: {
                encryptionMode: "e2ee",
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                contentPublicKey: new Uint8Array(content.publicKey),
                contentPublicKeySig: new Uint8Array(signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey,
                    contentPublicKey: content.publicKey,
                })),
            },
        });

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-session-target-owned",
                resultDelivery: "finalResult",
            },
        })).resolves.toEqual({ kind: "verified" });

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-session-target-owned",
            },
        })).resolves.toEqual({ kind: "verified" });
    });

    it("refuses a caller whose plugin materialization is not current", async () => {
        await db.pluginMachineMaterialization.deleteMany({});

        await expect(verifyAutomationConversationTargetV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {
                automationId: "automation-schedule-owned",
            },
        })).rejects.toBeInstanceOf(AutomationConversationTargetVerificationCallerError);
    });

    it("projects every current Account Automation regardless of its trigger set, including disabled ones", async () => {
        await db.automation.create({
            data: {
                id: "automation-direct-disabled",
                accountId: ACCOUNT_ID,
                name: "Disabled direct target",
                enabled: false,
                targetType: "execution_run",
                templateCiphertext: "disabled-definition-content",
                templateVersion: 4,
            },
        });

        const keys = installationKeyPairFixture();
        await db.machine.update({
            where: { accountId_id: { accountId: ACCOUNT_ID, id: MACHINE_ID } },
            data: { installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) },
        });
        const path = AutomationConversationActionHttpPathsV1["automation.conversation.targets.list"];
        const body = {
            v: 1,
            caller: {
                pluginId: caller.pluginId,
                contributionLocalId: "binding/create-v1",
                occurrenceId: "conversation-target-list",
                sourceCustody: caller.sourceCustody,
                materialization: {
                    machineId: caller.machineId,
                    materializationId: caller.materializationId,
                    pluginId: caller.pluginId,
                },
            },
            input: { limit: 100 },
        };
        const proof = {
            v: 1 as const,
            alg: "ml-dsa-65-machine-installation-v1" as const,
            machineId: MACHINE_ID,
            installationId: MACHINE_INSTALLATION_ID,
            issuedAt: Date.now(),
            nonce: randomUUID(),
            method: "POST" as const,
            path,
            bodySha256Base64Url: createHash("sha256")
                .update(stringifyPluginInstallationManifestCanonicalJsonV1(body))
                .digest("base64url"),
        };
        const signature = signMachineInstallationMessage(
            createPluginInstallationManifestPublisherSigningInputV1({ proof }),
            keys.secretKey,
        );
        const publisher = Buffer.from(JSON.stringify({
            proof: { ...proof, signatureBase64Url: Buffer.from(signature).toString("base64url") },
        })).toString("base64url");
        await withAuthenticatedTestApp(registerAutomationConversationRoutes, async (app: Fastify) => {
            const { result: response, readSnapshots, writeTransactions } = await captureSqliteTransactionModes("Automation", () =>
                app.inject({
                    method: "POST", url: path, payload: body,
                    headers: { "x-test-user-id": ACCOUNT_ID, [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisher },
                }));
            expect(response.statusCode, response.body).toBe(200);
            expect({ readSnapshots, writeTransactions }).toEqual({ readSnapshots: 1, writeTransactions: 0 });
            expect(response.json()).toEqual({
                items: [
                    {
                        automationId: "automation-direct-disabled",
                        label: "Disabled direct target",
                        execution: { targetType: "execution_run", enabled: false },
                    },
                    {
                        automationId: "automation-direct-owned",
                        label: "Owned direct target",
                        execution: { targetType: "execution_run", enabled: true },
                    },
                    {
                        automationId: "automation-schedule-owned",
                        label: "Owned schedule",
                        execution: { targetType: "execution_run", enabled: true },
                    },
                ],
                nextCursor: null,
            });
        });
    });

    it("does not apply the released V2 representability filter to conversation targets", async () => {
        await db.automation.createMany({
            data: [
                {
                    id: "automation-multiple-triggers-owned",
                    accountId: ACCOUNT_ID,
                    name: "Multiple triggers",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "multiple-triggers-definition-content",
                    templateVersion: 5,
                },
                {
                    id: "automation-session-lifecycle-owned",
                    accountId: ACCOUNT_ID,
                    name: "Session lifecycle",
                    enabled: true,
                    targetType: "execution_run",
                    templateCiphertext: "session-lifecycle-definition-content",
                    templateVersion: 6,
                },
            ],
        });
        await db.automationTrigger.createMany({
            data: [
                {
                    id: "trigger-multiple-schedule-a",
                    automationId: "automation-multiple-triggers-owned",
                    kind: "schedule",
                    revision: 1,
                    scheduleKind: "interval",
                    everyMs: 60_000,
                },
                {
                    id: "trigger-multiple-schedule-b",
                    automationId: "automation-multiple-triggers-owned",
                    kind: "schedule",
                    revision: 1,
                    scheduleKind: "interval",
                    everyMs: 120_000,
                },
                {
                    id: "trigger-session-lifecycle",
                    automationId: "automation-session-lifecycle-owned",
                    kind: "sessionLifecycle",
                    revision: 1,
                    sessionLifecycleEventsJson: JSON.stringify(["parentTurnCompleted"]),
                    sessionLifecyclePolicyKind: "currentTurn",
                    sessionLifecycleMatchCount: null,
                    remainingOccurrences: 1,
                    sourceSessionId: "session-source",
                    sourceTurnId: "turn-source",
                },
            ],
        });

        const result = await listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller,
            input: { limit: 100 },
        });

        expect(result.items.map((item) => item.automationId)).toEqual([
            "automation-direct-owned",
            "automation-multiple-triggers-owned",
            "automation-schedule-owned",
            "automation-session-lifecycle-owned",
        ]);
    });

    it("offers no next page when the last page exactly fills the requested limit", async () => {
        await expect(listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller,
            input: { limit: 2 },
        })).resolves.toEqual({
            items: [
                { automationId: "automation-direct-owned", label: "Owned direct target", execution: { targetType: "execution_run", enabled: true } },
                { automationId: "automation-schedule-owned", label: "Owned schedule", execution: { targetType: "execution_run", enabled: true } },
            ],
            nextCursor: null,
        });
    });

    it("lists workflow recipe Automations whose target type is null", async () => {
        await db.automation.create({
            data: {
                id: "automation-workflow-owned",
                accountId: ACCOUNT_ID,
                name: "Workflow target",
                enabled: true,
                targetType: null,
                templateCiphertext: "workflow-recipe",
                templateVersion: 2,
            },
        });

        const result = await listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller,
            input: { limit: 100 },
        });
        expect(result.items).toContainEqual({
            automationId: "automation-workflow-owned",
            label: "Workflow target",
            execution: { targetType: null, enabled: true },
        });
    });

    it("uses a stateless ID keyset with the server's 100-item default", async () => {
        await db.automation.createMany({
            data: Array.from({ length: 101 }, (_, index) => {
                const serial = String(index + 1).padStart(3, "0");
                return {
                    id: `automation-page-${serial}`,
                    accountId: ACCOUNT_ID,
                    name: `Target ${serial}`,
                    enabled: index % 2 === 0,
                    targetType: "execution_run" as const,
                    templateCiphertext: `page-definition-${serial}`,
                    templateVersion: index,
                };
            }),
        });

        const firstPage = await listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller,
            input: {},
        });
        expect(firstPage.items).toHaveLength(100);
        expect(firstPage.items.map((item) => item.automationId)).toEqual([
            "automation-direct-owned",
            ...Array.from({ length: 99 }, (_, index) =>
                `automation-page-${String(index + 1).padStart(3, "0")}`,
            ),
        ]);
        expect(firstPage.nextCursor).toBe("automation-page-099");

        await expect(listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller,
            input: { cursor: firstPage.nextCursor },
        })).resolves.toEqual({
            items: [
                { automationId: "automation-page-100", label: "Target 100", execution: { targetType: "execution_run", enabled: false } },
                { automationId: "automation-page-101", label: "Target 101", execution: { targetType: "execution_run", enabled: true } },
                { automationId: "automation-schedule-owned", label: "Owned schedule", execution: { targetType: "execution_run", enabled: true } },
            ],
            nextCursor: null,
        });
    });

    it("accepts a deleted cursor and returns a later insert without cursor state", async () => {
        await db.automation.deleteMany({ where: { accountId: ACCOUNT_ID } });
        await db.automation.createMany({
            data: ["a", "b"].map((suffix, index) => ({
                id: `automation-keyset-${suffix}`,
                accountId: ACCOUNT_ID,
                name: `Keyset ${suffix}`,
                enabled: true,
                targetType: "execution_run" as const,
                templateCiphertext: `keyset-definition-${suffix}`,
                templateVersion: index,
            })),
        });
        await db.automation.delete({ where: { id: "automation-keyset-a" } });
        await db.automation.create({
            data: {
                id: "automation-keyset-c",
                accountId: ACCOUNT_ID,
                name: "Keyset c",
                enabled: false,
                targetType: "execution_run",
                templateCiphertext: "keyset-definition-c",
                templateVersion: 2,
            },
        });

        await expect(listAutomationConversationTargetsV1({
            accountId: ACCOUNT_ID,
            caller,
            input: { cursor: "automation-keyset-a" },
        })).resolves.toEqual({
            items: [
                { automationId: "automation-keyset-b", label: "Keyset b", execution: { targetType: "execution_run", enabled: true } },
                { automationId: "automation-keyset-c", label: "Keyset c", execution: { targetType: "execution_run", enabled: false } },
            ],
            nextCursor: null,
        });
    });
});
