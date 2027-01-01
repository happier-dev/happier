import { createHmac, randomUUID } from "node:crypto";

import {
    AutomationEventTriggerDefinitionStoredPayloadV1Schema,
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    normalizePluginReleaseFactsV1,
    openAutomationTriggerDefinitionStoredEnvelopeV1,
    PluginWebhookEndpointEnsureInputV1Schema,
    WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1,
    type PluginJsonSchemaV2,
} from "@happier-dev/protocol";
import { connectedAccountActionFormSelectionV1JsonSchema } from "@happier-dev/protocol/connect/connectedAccountPurposeBindings";
import { createPluginEventAutomationSetupResultV1JsonSchema } from "@happier-dev/protocol/automations/event-setup-result";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { eventRouter } from "@/app/events/eventRouter";
import { ensurePluginWebhookEndpointV1 } from "@/app/plugins/webhooks/endpointStore";
import { createReleaseLessDeclarationV1 } from "@/app/plugins/availability/currentDeclaration";
import { createPluginAvailabilityOperations } from "@/app/plugins/availability/operations";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";

import { createActionExecuteFailureError, isActionExecuteFailure } from "@happier-dev/protocol/actions/actionExecutionResult";
import type { PluginInvocationContext } from "@happier-dev/plugin-sdk";

import {
    claimPluginWebhookDeliveryV1, completePluginWebhookDeliveryV1,
    failPluginWebhookDeliveryV1, renewPluginWebhookDeliveryV1,
} from "@/app/plugins/webhooks/claimStore";
import { ingestPluginWebhookV1 } from "@/app/plugins/webhooks/ingest";

import { admitAutomationEventV1 } from "./automationEventAdmissionService";
import { reportAutomationEventSourceStatusV1 } from "./automationEventSourceStatusService";
import { readAutomationEventStoredDefinitionsV1 } from "./automationEventStoredDefinitionService";
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from "../../../../../packages/plugins/scm-github/src/githubAutomationEvents";
import { GITHUB_PLUGIN_ID } from "../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts";
import { receiveLinearAutomationWebhook } from "../../../../../packages/plugins/linear/src/webhook";

import { readDeclaredPackageAssetsV1 } from "@happier-dev/protocol/plugins/availability/packageAssetV1";

import {
    LINEAR_AUTOMATION_EVENT_REF,
    LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION,
    LINEAR_AUTOMATION_WEBHOOK_ID,
} from "../../../../../packages/plugins/linear/src/automationEvents";
import { LINEAR_ACTIONS, LINEAR_SERVICE_ID } from "../../../../../packages/plugins/linear/src/contracts";
import { PLUGIN_MANIFEST as LINEAR_MANIFEST } from "../../../../../packages/plugins/linear/src/manifest";

import {
    createAutomation,
    deleteAutomationTrigger,
    reconcileAutomationDefinition,
    updateAutomation,
    updateAutomationTrigger,
} from "./automationCrudService";
import { AutomationValidationError } from "./automationValidation";

const SERVER_IDENTITY_ID = "srv_automationDurablePush1";
const PLUGIN_ID = "com.acme.push-writer";
const PLUGIN_VERSION = "1.0.0";
const EVENT_LOCAL_ID = "repository-event";
const WEBHOOK_LOCAL_ID = "repository-webhook";
const HANDLER_ACTION_LOCAL_ID = "receive-repository-webhook";
const SETUP_ACTION_LOCAL_ID = "setup-repository-source";
const MACHINE_ID = "push-writer-machine";
const MACHINE_INSTALLATION_ID = "push-writer-installation";
const MATERIALIZATION_ID = "push-writer-materialization";
const ROUTING_SOURCE_INSTANCE_ID = "github:installation:2200";

const MATERIALIZATION_REF = {
    machineId: MACHINE_ID,
    materializationId: MATERIALIZATION_ID,
    pluginId: PLUGIN_ID,
} as const;

const RESOLVED_TARGET = {
    materialization: MATERIALIZATION_REF,
    machineInstallationId: MACHINE_INSTALLATION_ID,
    pluginVersion: PLUGIN_VERSION,
} as const;

const RESOLVED_CONTRIBUTION = {
    pluginId: PLUGIN_ID,
    localId: WEBHOOK_LOCAL_ID,
    handlerActionLocalId: HANDLER_ACTION_LOCAL_ID,
    verifierKind: "github_hmac_sha256_v1" as const,
    routingKind: "accountEndpoint" as const,
};

function executionRecipe(templateVersion: number) {
    return createAutomationWorkflowRecipeFixture({ templateVersion,
        directory: "/tmp/automation-durable-push", prompt: `Push recipe ${templateVersion}` });
}

function releaseFacts(params: Readonly<{
    supportsDurablePush: boolean;
    retainedAccount?: boolean;
    pluginId?: string;
    eventLocalIds?: readonly string[];
}>) {
    const { supportsDurablePush, retainedAccount, pluginId = PLUGIN_ID, eventLocalIds = [EVENT_LOCAL_ID] } = params;
    const sourceConfigSchema = {
        type: "object",
        properties: { repositoryId: { type: "string" },
            ...(retainedAccount ? { account: connectedAccountActionFormSelectionV1JsonSchema({ teamSharesOnly: true }) } : {}),
        },
        required: ["repositoryId"],
        additionalProperties: false,
    } satisfies PluginJsonSchemaV2;
    return normalizePluginReleaseFactsV1({
        ref: { pluginId, version: PLUGIN_VERSION },
        archiveDigestSha256: `sha256:${"a".repeat(64)}`,
        packageAssetArchive: {
            archiveDigestSha256: `sha256:${"b".repeat(64)}`,
            resources: [],
        },
        normalizedManifest: {
            schemaVersion: 2,
            id: pluginId,
            version: PLUGIN_VERSION,
            displayName: "Durable push fixture",
            engines: { happier: "^1.0.0" },
            runtime: { apiVersion: 1 },
            entrypoints: { daemon: "./dist/index.js" },
            contributes: {
                actions: [{
                    id: SETUP_ACTION_LOCAL_ID,
                    title: "Set up repository source",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                    inputSchema: sourceConfigSchema,
                    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                }, {
                    id: HANDLER_ACTION_LOCAL_ID,
                    title: "Receive repository webhook",
                    scopes: ["global"],
                    surfaces: ["plugin"],
                    dangerLevel: "safe",
                    execution: { target: "daemon" },
                }],
                events: eventLocalIds.map(id => ({
                    id,
                    kind: "event",
                    title: "Repository event",
                    payloadSchema: {
                        type: "object",
                        additionalProperties: false,
                        properties: { action: { type: "string" } },
                        required: ["action"],
                    },
                    automation: {
                        v: 1,
                        eligible: true,
                        source: {
                            sourceContractVersion: 1,
                            supportedObservationTransports: retainedAccount ? ["durablePush"] : supportsDurablePush
                                ? ["checkpointedPull", "durablePush"] : ["checkpointedPull"],
                            ...(retainedAccount ? { connectedAccountPurposeBindings: [{ path: "account", purpose: "observe" }] } : {}),
                            ...(supportsDurablePush
                                ? {
                                    webhookContributionRef: {
                                        pluginId,
                                        localId: WEBHOOK_LOCAL_ID,
                                    },
                                }
                                : {}),
                            sourceConfigSchema,
                            setupActionRef: { pluginId, localId: SETUP_ACTION_LOCAL_ID },
                        },
                    },
                })),
                webhooks: [{
                    id: WEBHOOK_LOCAL_ID,
                    title: "Repository webhook",
                    verifier: { kind: "github_hmac_sha256_v1", routing: "accountEndpoint" },
                    handlerAction: { localId: HANDLER_ACTION_LOCAL_ID },
                }],
            },
        },
        collectionContracts: [],
        uiSlots: [],
    });
}

async function seedAccount(options: Readonly<{
    supportsDurablePush?: boolean;
    release?: ReturnType<typeof releaseFacts>;
}> = {}) {
    const release = options.release ?? releaseFacts({ supportsDurablePush: options.supportsDurablePush !== false });
    const { pluginId, version } = release.ref;
    const account = await db.account.create({
        data: { encryptionMode: "plain" },
        select: { id: true, seq: true },
    });
    await db.machine.create({
        data: {
            id: MACHINE_ID,
            accountId: account.id,
            metadata: "{}",
            installationId: MACHINE_INSTALLATION_ID,
            pluginMaterializationRevision: 1n,
            operationProtocolCapabilities: { pluginWebhookClaim: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        },
    });
    await db.accountPluginIntent.create({
        data: {
            accountId: account.id,
            pluginId,
            desiredVersion: version,
            enabled: true,
            writableCollections: [],
        },
    });
    await db.accountPluginRelease.create({
        data: {
            accountId: account.id,
            pluginId,
            version,
            archiveDigestSha256: release.archiveDigestSha256,
            normalizedManifest: release.normalizedManifest,
            collectionContracts: [],
            uiSlots: [],
            packageAssetArchive: release.packageAssetArchive,
        },
    });
    await db.pluginMachineMaterialization.create({
        data: {
            accountId: account.id,
            serverIdentityId: SERVER_IDENTITY_ID,
            machineId: MACHINE_ID,
            materializationId: MATERIALIZATION_ID,
            pluginId,
            version,
            sourceClass: "registryPackage",
            portableRelease: true,
            archiveDigestSha256: release.archiveDigestSha256,
            uiArtifacts: [],
            enabled: true,
            trustState: "trusted",
            observedAt: new Date("2026-08-20T00:00:00.000Z"),
        },
    });
    return account;
}

async function ensureEndpoint(accountId: string, idempotencyKey: string) {
    return await ensurePluginWebhookEndpointV1({
        accountId,
        input: PluginWebhookEndpointEnsureInputV1Schema.parse({
            webhookContribution: { pluginId: PLUGIN_ID, localId: WEBHOOK_LOCAL_ID },
            targetMaterialization: MATERIALIZATION_REF,
            sourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
            setup: { kind: "accountEndpointV1", credential: "serverGenerated" },
            idempotencyKey,
        }),
        contribution: RESOLVED_CONTRIBUTION,
        target: RESOLVED_TARGET,
        publicBaseUrl: "https://happier.example",
    });
}

function pushTrigger(params: Readonly<{
    webhookEndpointId: string;
    sourceInstanceId?: string;
    routingSourceInstanceId?: string;
    displayLabel?: string;
}>) {
    return {
        kind: "pluginEvent" as const,
        enabled: true,
        eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
        sourceInstanceId: params.sourceInstanceId ?? "repository-1",
        sourceContractVersion: 1,
        sourceConfig: { repositoryId: params.sourceInstanceId ?? "repository-1" },
        displayLabel: params.displayLabel ?? "repository-1",
        observationTransport: {
            kind: "durablePush" as const,
            webhookEndpointId: params.webhookEndpointId,
            endpointMaterializationRef: MATERIALIZATION_REF,
            webhookRoutingSourceInstanceId:
                params.routingSourceInstanceId ?? ROUTING_SOURCE_INSTANCE_ID,
            setup: { kind: "accountEndpointV1" as const, credential: "serverGenerated" as const },
        },
        filter: null,
        maximumObservationAgeMs: 60_000,
    };
}

function pullTrigger(params: Readonly<{
    sourceInstanceId?: string;
    displayLabel?: string;
}> = {}) {
    const sourceInstanceId = params.sourceInstanceId ?? "repository-pull-1";
    return {
        kind: "pluginEvent" as const,
        enabled: true,
        eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
        sourceInstanceId,
        sourceContractVersion: 1,
        sourceConfig: { repositoryId: sourceInstanceId },
        displayLabel: params.displayLabel ?? sourceInstanceId,
        observationTransport: {
            kind: "checkpointedPull" as const,
            watcherMaterializationRef: MATERIALIZATION_REF,
        },
        filter: null,
        maximumObservationAgeMs: 60_000,
    };
}

function triggerInput<T>(trigger: T) {
    return { triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger };
}

async function expectPluginEventTombstone(params: Readonly<{
    triggerId: string;
    revision: number;
    sourceSelectorId: string;
}>) {
    await expect(db.automationTrigger.findUniqueOrThrow({
        where: { id: params.triggerId },
        select: {
            kind: true,
            enabled: true,
            revision: true,
            deletedAt: true,
            eventPluginId: true,
            eventLocalId: true,
            sourceSelectorId: true,
            sourceContractVersion: true,
            scheduleKind: true,
            scheduleExpr: true,
            everyMs: true,
            timezone: true,
            nextRunAt: true,
            observationTransport: true,
            webhookEndpointId: true,
            observationStartsAt: true,
            watcherMachineId: true,
            watcherMachineInstallationId: true,
            watcherPluginId: true,
            watcherMaterializationId: true,
            definitionEnvelope: true,
            sessionLifecycleEventsJson: true,
            sessionLifecyclePolicyKind: true,
            sessionLifecycleMatchCount: true,
            remainingOccurrences: true,
            sourceSessionId: true,
            sourceTurnId: true,
        },
    })).resolves.toEqual({
        kind: "pluginEvent",
        enabled: false,
        revision: params.revision + 1,
        deletedAt: expect.any(Date),
        eventPluginId: PLUGIN_ID,
        eventLocalId: EVENT_LOCAL_ID,
        sourceSelectorId: params.sourceSelectorId,
        sourceContractVersion: 1,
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
    });
}

describe("Automation durable-push authoring", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automation-durable-push-",
            initEncrypt: true,
            env: {
                HANDY_MASTER_SECRET: "automation-durable-push-master-secret",
                HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
                HAPPIER_PUBLIC_SERVER_URL: "https://happier.example",
            },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    beforeEach(() => {
        const emit = vi.fn();
        eventRouter.setIo({ to: vi.fn().mockReturnValue({ emit }) } as never);
    });

    afterEach(async () => {
        harness.resetEnv({
            HANDY_MASTER_SECRET: "automation-durable-push-master-secret",
            HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
            HAPPIER_PUBLIC_SERVER_URL: "https://happier.example",
        });
        eventRouter.clearIo();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationEventSourceCatalogStatus.deleteMany(),
            () => db.automationEventSourceStatus.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.pluginWebhookEndpointOperation.deleteMany(),
            () => db.pluginWebhookCredential.deleteMany(),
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

    it("creates a trigger on its watcher Machine after a sibling claims fewer same-version Events", async () => {
        const account = await seedAccount();
        const sibling = { machineId: "push-writer-sibling", installationId: "push-writer-sibling-installation" };
        await db.machine.create({ data: { id: sibling.machineId, accountId: account.id,
            metadata: "{}", installationId: sibling.installationId } });
        await db.accountPluginIntent.update({
            where: { accountId_pluginId: { accountId: account.id, pluginId: PLUGIN_ID } },
            data: { desiredVersion: null },
        });
        await db.pluginMachineMaterialization.update({
            where: { machineId_materializationId: { machineId: MACHINE_ID, materializationId: MATERIALIZATION_ID } },
            data: { sourceClass: "localPath", portableRelease: false, archiveDigestSha256: null },
        });
        const manifest = releaseFacts({ supportsDurablePush: true }).normalizedManifest;
        const availability = createPluginAvailabilityOperations();
        await availability.claimCollectionWriters({ accountId: account.id, input: { manifest },
            ...{ publisher: { machineId: MACHINE_ID, installationId: MACHINE_INSTALLATION_ID } } });
        await availability.claimCollectionWriters({ accountId: account.id,
            input: { manifest: { ...manifest, contributes: { ...manifest.contributes, events: [], webhooks: [] } } },
            ...{ publisher: sibling } });
        const automationId = randomUUID();
        const trigger = triggerInput(pullTrigger());
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: "POST", url: "/v3/automations",
                headers: { "x-test-user-id": account.id }, payload: {
                    automationId, name: "Watcher declaration", enabled: true,
                    triggers: [trigger], executionRecipe: executionRecipe(1),
                    assignments: [{ machineId: MACHINE_ID }],
                } });
            expect(response.statusCode).toBe(200);
        });
        expect(await db.automationTrigger.findUnique({ where: { id: trigger.triggerId } })).toMatchObject({
            automationId, kind: "pluginEvent", eventPluginId: PLUGIN_ID, eventLocalId: EVENT_LOCAL_ID,
            watcherMachineId: MACHINE_ID, watcherMachineInstallationId: MACHINE_INSTALLATION_ID,
        });
    });

    it("saves a pull request lifecycle event for a checkout Workflow and refuses a checks event", async () => {
        const { pullRequestLifecycle, checksFailed } = GITHUB_AUTOMATION_EVENT_LOCAL_IDS;
        const account = await seedAccount({
            release: releaseFacts({ supportsDurablePush: false, pluginId: GITHUB_PLUGIN_ID,
                eventLocalIds: [pullRequestLifecycle, checksFailed] }),
        });
        await db.machine.update({ where: { id: MACHINE_ID }, data: { active: true, accessClass: "full" } });
        const workflowDefinitionId = "repo:.happier/workflows/suite.yaml";
        const recipe = { v: 2, templateVersion: 1, triggerEvidence: null, workflow: { t: "plain", v: {
            executionTarget: { kind: "session" },
            workspace: { directory: "/tmp/automation-durable-push", workspaceRefId: "suite-checkout" },
            workflowTarget: { workflowDefinitionId, owner: null },
        } } };
        const headers = { "x-test-user-id": account.id };
        const lifecycleId = randomUUID();
        const checksId = randomUUID();

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const save = (automationId: string, localId: string) => {
                const trigger = pullTrigger();
                return app.inject({ method: "POST", url: "/v3/automations", headers, payload: {
                    automationId, workflowDefinitionId, name: "Repository suite", enabled: true,
                    executionRecipe: recipe, assignments: [{ machineId: MACHINE_ID }],
                    triggers: [triggerInput({ ...trigger, eventRef: { pluginId: GITHUB_PLUGIN_ID, localId },
                        observationTransport: { ...trigger.observationTransport,
                            watcherMaterializationRef: { ...MATERIALIZATION_REF, pluginId: GITHUB_PLUGIN_ID } } })],
                } });
            };
            const accepted = await save(lifecycleId, pullRequestLifecycle);
            expect(accepted.statusCode, accepted.body).toBe(200);
            const refused = await save(checksId, checksFailed);
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toMatchObject({ error: WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1 });
        });
        await expect(db.automationTrigger.findFirst({ where: { automationId: lifecycleId } })).resolves.toMatchObject({
            kind: "pluginEvent", eventPluginId: GITHUB_PLUGIN_ID, eventLocalId: pullRequestLifecycle, watcherMachineId: MACHINE_ID,
            checkpointedPullStartsAt: expect.any(Date), observationStartsAt: null,
        });
        await expect(db.automation.findUnique({ where: { id: checksId } })).resolves.toBeNull();
    });

    it("returns a typed refusal for a watcher belonging to another Account", async () => {
        await seedAccount();
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const ownedMachineId = randomUUID();
        await db.machine.create({ data: { id: ownedMachineId, accountId: account.id, metadata: "{}", installationId: randomUUID() } });
        const automationId = randomUUID();
        const trigger = triggerInput(pullTrigger());
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: "POST", url: "/v3/automations",
                headers: { "x-test-user-id": account.id }, payload: {
                    automationId, name: "Foreign watcher", enabled: true,
                    triggers: [trigger], executionRecipe: executionRecipe(1),
                    assignments: [{ machineId: ownedMachineId }],
                } });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: "event_watcher_not_owned" });
        });
        expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();
        expect(await db.automationTrigger.findUnique({ where: { id: trigger.triggerId } })).toBeNull();
    });

    it("returns a typed declaration conflict when a release-less claim omits the selected Event", async () => {
        const account = await seedAccount();
        const manifest = releaseFacts({ supportsDurablePush: true }).normalizedManifest;
        await db.accountPluginIntent.update({
            where: { accountId_pluginId: { accountId: account.id, pluginId: PLUGIN_ID } },
            data: { desiredVersion: null, releaseLessDeclaration: createReleaseLessDeclarationV1({
                ...manifest, contributes: { ...manifest.contributes, events: [] },
            }) },
        });
        const automationId = randomUUID();
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: "POST", url: "/v3/automations",
                headers: { "x-test-user-id": account.id }, payload: {
                    automationId, name: "Deployment failure", enabled: true,
                    triggers: [triggerInput(pullTrigger())], executionRecipe: executionRecipe(1),
                    assignments: [{ machineId: MACHINE_ID }],
                } });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: "event_contribution_not_current" });
        });
        expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();
    });

    it("requires an assignee on saved Linear assignments and admits a signed assignment once", async () => {
        const { id: pluginId, version } = LINEAR_MANIFEST;
        const baseRelease = releaseFacts({ supportsDurablePush: true });
        const account = await seedAccount({
            release: normalizePluginReleaseFactsV1({
                ...baseRelease, ref: { pluginId, version }, normalizedManifest: LINEAR_MANIFEST,
                packageAssetArchive: {
                    ...baseRelease.packageAssetArchive,
                    resources: readDeclaredPackageAssetsV1(LINEAR_MANIFEST)!.map(asset => ({
                        ...asset, byteSize: 1, digestSha256: baseRelease.archiveDigestSha256,
                    })),
                },
            }),
        });
        const materialization = { ...MATERIALIZATION_REF, pluginId };
        const webhookContribution = { pluginId, localId: LINEAR_AUTOMATION_WEBHOOK_ID };
        const teamId = randomUUID();
        const assigneeId = randomUUID();
        const allowedActorId = randomUUID();
        const sourceConfig = {
            v: 1, teamId, teamName: "Engineering", teamKey: "ENG", mentionHandle: "@happier",
            credentialRef: { service: { pluginId, localId: LINEAR_SERVICE_ID }, accountId: "linear-account" },
            webhookRoutingPolicy: { kind: "linearActorAllowListV1" as const, allowedSenderIds: [allowedActorId] },
        };
        async function save(kind: Parameters<typeof LINEAR_AUTOMATION_EVENT_REF>[0], assignee?: string) {
            const sourceInstanceId = `linear:team:${teamId}:${randomUUID()}`;
            const setup = { kind: "accountEndpointV1", credential: "serverGenerated",
                routingPolicy: sourceConfig.webhookRoutingPolicy } as const;
            const endpoint = await ensurePluginWebhookEndpointV1({
                accountId: account.id,
                input: PluginWebhookEndpointEnsureInputV1Schema.parse({
                    webhookContribution, targetMaterialization: materialization,
                    sourceInstanceId, setup, idempotencyKey: randomUUID(),
                }),
                contribution: { ...webhookContribution, handlerActionLocalId: LINEAR_ACTIONS.automationWebhook,
                    verifierKind: "linear_hmac_sha256_v1", routingKind: "accountEndpoint" },
                target: { ...RESOLVED_TARGET, materialization, pluginVersion: version },
                publicBaseUrl: "https://happier.example",
            });
            const automationId = randomUUID();
            const created = await createAutomation({
                accountId: account.id,
                input: {
                    automationId, name: "Linear webhook", description: null, enabled: true,
                    triggers: [triggerInput({
                        ...pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId }),
                        eventRef: LINEAR_AUTOMATION_EVENT_REF(kind), sourceInstanceId,
                        sourceContractVersion: LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION,
                        sourceConfig: assignee === undefined ? sourceConfig : { ...sourceConfig, assigneeId: assignee },
                        observationTransport: { kind: "durablePush", webhookEndpointId: endpoint.webhookEndpointId,
                            endpointMaterializationRef: materialization, webhookRoutingSourceInstanceId: sourceInstanceId,
                            setup },
                    })],
                    executionRecipe: executionRecipe(1),
                    assignments: [{ machineId: MACHINE_ID }],
                },
            });
            return { automationId, endpoint, triggers: created.triggers };
        }

        const assignment = await save("issueAssigned", assigneeId);
        expect(assignment.triggers).toEqual([
            expect.objectContaining({ eventLocalId: LINEAR_AUTOMATION_EVENT_REF("issueAssigned").localId }),
        ]);
        expect((await save("commentMentioned")).triggers).toEqual([
            expect.objectContaining({ eventLocalId: LINEAR_AUTOMATION_EVENT_REF("commentMentioned").localId }),
        ]);
        await expect(save("issueAssigned")).rejects.toThrow(
            new AutomationValidationError("Automation Event source configuration does not match its declaration"),
        );

        const signingSecret = assignment.endpoint.oneTimeGeneratedSecret;
        if (!signingSecret) throw new Error("Missing Linear signing secret");
        const rawBody = Buffer.from(JSON.stringify({
            type: "Issue", action: "update", webhookTimestamp: Date.now(),
            actor: { type: "user", id: allowedActorId },
            data: { id: randomUUID(), identifier: "ENG-1", title: "Assigned issue",
                url: "https://linear.app/example/issue/ENG-1", teamId, assigneeId },
            updatedFrom: { assigneeId: null },
        }));
        const providerDeliveryId = randomUUID();
        const deliver = () => ingestPluginWebhookV1({
            opaqueRouteId: new URL(assignment.endpoint.publicUrl).pathname.split("/").at(-1)!,
            rawBody,
            headers: { "content-type": "application/json", "linear-event": "Issue",
                "linear-delivery": providerDeliveryId,
                "linear-signature": createHmac("sha256", signingSecret).update(rawBody).digest("hex") },
        });
        const delivered = await deliver();
        expect(delivered).toMatchObject({ kind: "accepted", duplicate: false });
        const machine = { machineId: MACHINE_ID, machineInstallationId: MACHINE_INSTALLATION_ID };
        const claim = await claimPluginWebhookDeliveryV1({ accountId: account.id, machine });
        if (claim.kind !== "delivery") throw new Error("Expected the signed Linear delivery");
        expect(claim.endpoint.webhookEndpointId).toBe(assignment.endpoint.webhookEndpointId);

        const [worker, definitions, event] = await Promise.all([
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/webhooks/webhookDeliveryWorker")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost")>,
            import(/* @vite-ignore */ new URL("../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor.ts", import.meta.url).href) as Promise<typeof import("../../../../cli/src/plugins/runtime/automations/automationEventActionExecutor")>,
        ]);
        const credentials = { token: "composed-daemon", encryption: null };
        const signal = new AbortController().signal;
        const occurrenceId = "linear-composed-occurrence";
        const sourceCustody = { kind: "account_release", pluginId, version, archiveDigestSha256: baseRelease.archiveDigestSha256 } as const;
        const caller = { ...materialization, ...machine, sourceCustody };
        const revalidateCaller = { revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true };
        const adoptedEvents = definitions.createAutomationEventAdoptedDefinitionSetHostV1({
            credentials, caller: materialization, occurrenceId, sourceCustody, transport: { kind: "durablePush" },
            occurrenceSignal: signal, isOccurrenceCurrent: () => true, ...revalidateCaller,
            resolveAccountEncryptionCurrentness: async () => {
                const current = await db.account.findUniqueOrThrow({ where: { id: account.id } });
                return { mode: "plain", version: current.seq, signingKeyFingerprint: null, contentKeyFingerprint: null,
                    updatedAt: current.updatedAt.getTime(), recipientEnvelopeReadiness: { status: "available" } };
            },
            readStoredDefinitions: ({ input, webhookInvocationReference }) =>
                readAutomationEventStoredDefinitionsV1({ accountId: account.id, caller, input, webhookInvocationReference }),
        });
        const executeEvent = event.createAutomationEventActionExecutor({
            credentials, resolveAccountId: async () => account.id, ...revalidateCaller,
            resolveAdoptedDefinitionSet: (_caller, _occurrence, transport) => transport.kind === "durablePush" ? adoptedEvents : null,
            transport: { async execute(actionId, request) {
                if (actionId === "automation.event.admit") {
                    return await admitAutomationEventV1({ accountId: account.id, caller, request });
                }
                if (actionId === "automation.event.source.status.report" && "input" in request) {
                    return await reportAutomationEventSourceStatusV1({ accountId: account.id, caller, input: request.input });
                }
                throw new Error(`Unexpected Automation Event transport Action ${actionId}`);
            } },
        });
        const execute = async (actionId: Parameters<typeof executeEvent>[0]["actionId"], input: unknown) => {
            const result = await executeEvent({ actionId, input, caller: {
                kind: "plugin", pluginId, contributionLocalId: LINEAR_ACTIONS.automationWebhook,
                occurrenceId, sourceCustody, materialization,
            } });
            if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
            return result;
        };
        let handled: Awaited<ReturnType<typeof receiveLinearAutomationWebhook>> | undefined;
        const settled = await worker.processClaimedPluginWebhookDeliveryV1({
            claim, credentials, signal,
            transport: {
                renew: input => renewPluginWebhookDeliveryV1({ accountId: account.id, ...input }),
                complete: ({ result, ...input }) => completePluginWebhookDeliveryV1({
                    accountId: account.id, ...input, disposition: result.disposition,
                }),
                fail: input => failPluginWebhookDeliveryV1({ accountId: account.id, ...input }),
            },
            execute: async (_actionId, input, options) => {
                await options?.beforeHandlerInvocation();
                handled = await receiveLinearAutomationWebhook(input, {
                    plugin: { id: pluginId, version }, surface: "plugin", signal: options?.signal ?? signal,
                    caller: { kind: "host", domain: "ingress", originSurface: "webhook",
                        contribution: { id: webhookContribution.localId, qualifiedId: `${pluginId}/${webhookContribution.localId}` } },
                    services: { actions: { execute } },
                } as unknown as PluginInvocationContext);
                return handled;
            },
        });
        expect(handled).toEqual({ kind: "settled", disposition: "accepted" });
        expect(settled).toMatchObject({ kind: "settled" });
        await expect(deliver()).resolves.toMatchObject({ kind: "accepted", duplicate: true, deliveryId: claim.deliveryId });
        await expect(db.automationRun.findMany({ where: { automationId: assignment.automationId } })).resolves.toEqual([
            expect.objectContaining({ causeEventLocalId: LINEAR_AUTOMATION_EVENT_REF("issueAssigned").localId }),
        ]);
    });

    it("persists a durable-push trigger only through the shared correspondence owner", async () => {
        const account = await seedAccount();
        const endpoint = await ensureEndpoint(account.id, "ensure-durable-push-0001");

        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Repository webhooks",
                description: null,
                enabled: true,
                triggers: [triggerInput(pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId }))],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        });

        expect(created.triggers).toEqual([expect.objectContaining({
            kind: "pluginEvent",
            eventPluginId: PLUGIN_ID,
            eventLocalId: EVENT_LOCAL_ID,
            observationTransport: "durablePush",
            webhookEndpointId: endpoint.webhookEndpointId,
            watcherMachineId: null,
            watcherMachineInstallationId: null,
            watcherPluginId: null,
            watcherMaterializationId: null,
        })]);
        const createdTrigger = created.triggers[0]!;
        const persisted = await db.automationTrigger.findUniqueOrThrow({
            where: { id: createdTrigger.id },
            select: {
                observationTransport: true,
                webhookEndpointId: true,
                observationStartsAt: true,
                watcherMachineId: true,
            },
        });
        expect(persisted.observationTransport).toBe("durablePush");
        expect(persisted.webhookEndpointId).toBe(endpoint.webhookEndpointId);
        expect(persisted.observationStartsAt).toBeInstanceOf(Date);
        expect(persisted.watcherMachineId).toBeNull();

        // The endpoint-routing source instance is retained privately in the
        // sealed definition and never becomes the Event's own source identity.
        const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "plain",
            binding: {
                v: 1,
                automationId: created.id,
                triggerId: AutomationTriggerIdSchema.parse(createdTrigger.id),
                triggerRevision: createdTrigger.revision,
                triggerKind: "pluginEvent",
                eventRef: { pluginId: PLUGIN_ID, localId: EVENT_LOCAL_ID },
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(
                    createdTrigger.sourceSelectorId,
                ),
            },
            envelope: JSON.parse(createdTrigger.definitionEnvelope!),
        });
        expect(opened.kind).toBe("available");
        expect(AutomationEventTriggerDefinitionStoredPayloadV1Schema.parse(
            (opened as Extract<typeof opened, { kind: "available" }>).definition,
        )).toMatchObject({
            sourceInstanceId: "repository-1",
            webhookRoutingSourceInstanceId: ROUTING_SOURCE_INSTANCE_ID,
        });
    });

    it("guides a stale personal share to an own or Team Event source before saving", async () => {
        const account = await seedAccount({ release: releaseFacts({ supportsDurablePush: true, retainedAccount: true }) });
        const endpoint = await ensureEndpoint(account.id, "ensure-retained-account");
        const automationId = randomUUID();
        const trigger = pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId });
        const selection = { source: "team_resource", resourceId: "shared-resource", deliveryMode: "brokered" };
        const save = (teamId: string | null) => createAutomation({
            accountId: account.id,
            input: {
                automationId, name: "Repository share", description: null, enabled: true,
                triggers: [triggerInput({ ...trigger, sourceConfig: {
                    ...trigger.sourceConfig, account: { teamId, selection },
                } })],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        });
        await expect(save(null)).rejects.toThrow("Use your own connected account or an account shared by a Team.");
        await expect(db.automation.findUnique({ where: { id: automationId } })).resolves.toBeNull();
        await expect(save("team")).resolves.toMatchObject({ id: automationId });
    });

    it("refuses a durable-push trigger whose endpoint no longer corresponds", async () => {
        const account = await seedAccount();
        const endpoint = await ensureEndpoint(account.id, "ensure-durable-push-0002");

        await expect(createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Wrong routing source",
                description: null,
                enabled: true,
                triggers: [triggerInput(pushTrigger({
                    webhookEndpointId: endpoint.webhookEndpointId,
                    routingSourceInstanceId: "github:installation:9999",
                }))],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);

        await db.pluginWebhookEndpoint.updateMany({
            where: { accountId: account.id },
            data: { revokedAt: new Date(), enabled: false },
        });
        await expect(createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Revoked endpoint",
                description: null,
                enabled: true,
                triggers: [triggerInput(pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId }))],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);

        expect(await db.automation.count()).toBe(0);
    });

    it("attaches a durable-push trigger before the provider has ever delivered", async () => {
        const account = await seedAccount();
        const endpoint = await ensureEndpoint(account.id, "ensure-durable-push-0005");

        // AUTO-19 correspondence is endpoint existence, ownership, route,
        // target and currentness. Provider configuration is a later external
        // step, and the delivery that would prove it cannot arrive before the
        // Automation that receives it exists, so requiring it here would make
        // first-time authoring unreachable.
        await expect(db.pluginWebhookEndpoint.findUnique({
            where: { id: endpoint.webhookEndpointId },
            select: { providerConfirmedAt: true },
        })).resolves.toEqual({ providerConfirmedAt: null });

        await expect(createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Unconfirmed endpoint",
                description: null,
                enabled: true,
                triggers: [triggerInput(pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId }))],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        })).resolves.toMatchObject({
            triggers: [expect.objectContaining({
                observationTransport: "durablePush",
                webhookEndpointId: endpoint.webhookEndpointId,
            })],
        });
    });

    it("refuses durable push when the current Event declaration does not support it", async () => {
        const account = await seedAccount({ supportsDurablePush: false });
        const endpoint = await ensureEndpoint(account.id, "ensure-durable-push-0003");

        await expect(createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Unsupported transport",
                description: null,
                enabled: true,
                triggers: [triggerInput(pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId }))],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        expect(await db.automation.count()).toBe(0);
    });

    it("soft-deletes checkpointed-pull and durable-push triggers through the one CRUD tombstone", async () => {
        const account = await seedAccount();
        const endpoint = await ensureEndpoint(account.id, "ensure-durable-push-delete-0001");
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Delete Event transports",
                description: null,
                enabled: true,
                triggers: [
                    triggerInput(pullTrigger()),
                    triggerInput(pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId })),
                ],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        });
        const pull = created.triggers.find((trigger) => (
            trigger.kind === "pluginEvent"
            && trigger.observationTransport === "checkpointedPull"
        ))!;
        const push = created.triggers.find((trigger) => (
            trigger.kind === "pluginEvent"
            && trigger.observationTransport === "durablePush"
        ))!;
        if (pull.kind !== "pluginEvent" || push.kind !== "pluginEvent") {
            throw new Error("Expected checkpointed-pull and durable-push Event triggers");
        }

        await expect(deleteAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId: pull.id,
            expectedRevision: pull.revision,
        })).resolves.toMatchObject({
            triggers: [expect.objectContaining({ id: push.id })],
        });
        await expectPluginEventTombstone({
            triggerId: pull.id,
            revision: pull.revision,
            sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(pull.sourceSelectorId),
        });

        await expect(deleteAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId: push.id,
            expectedRevision: push.revision,
        })).resolves.toMatchObject({ triggers: [] });
        await expectPluginEventTombstone({
            triggerId: push.id,
            revision: push.revision,
            sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(push.sourceSelectorId),
        });
    });

    it("atomically removes checkpointed-pull and durable-push triggers through plural reconciliation", async () => {
        const account = await seedAccount();
        const endpoint = await ensureEndpoint(account.id, "ensure-durable-push-delete-0002");
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Reconcile Event transports",
                description: "Both rows use the same tombstone arm",
                enabled: true,
                triggers: [
                    triggerInput(pullTrigger({ sourceInstanceId: "repository-pull-2" })),
                    triggerInput(pushTrigger({
                        webhookEndpointId: endpoint.webhookEndpointId,
                        sourceInstanceId: "repository-push-2",
                    })),
                ],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        });
        expect(created.triggers).toHaveLength(2);

        await expect(reconcileAutomationDefinition({
            accountId: account.id,
            automationId: created.id,
            input: {
                expectedTemplateVersion: created.templateVersion,
                name: created.name,
                description: created.description,
                enabled: created.enabled,
                assignments: created.assignments.map((assignment) => ({
                    machineId: assignment.machineId,
                    enabled: assignment.enabled,
                    priority: assignment.priority,
                })),
                triggers: [],
                removedTriggers: created.triggers.map((trigger) => ({
                    triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    expectedRevision: trigger.revision,
                })),
            },
        })).resolves.toMatchObject({ triggers: [] });

        for (const trigger of created.triggers) {
            if (trigger.kind !== "pluginEvent") {
                throw new Error("Expected only plugin Event trigger fixtures");
            }
            await expectPluginEventTombstone({
                triggerId: trigger.id,
                revision: trigger.revision,
                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId),
            });
        }
    });

    it("preserves the observation boundary across a cosmetic edit and resets it when eligibility changes", async () => {
        const account = await seedAccount();
        const endpoint = await ensureEndpoint(account.id, "ensure-durable-push-0004");

        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Repository webhooks",
                description: null,
                enabled: true,
                triggers: [triggerInput(pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId }))],
                executionRecipe: executionRecipe(1),
                assignments: [{ machineId: MACHINE_ID }],
            },
        });
        const createdTrigger = created.triggers[0]!;
        const firstBoundary = createdTrigger.observationStartsAt;
        expect(firstBoundary).toBeInstanceOf(Date);

        const renamed = await updateAutomation({
            accountId: account.id,
            automationId: created.id,
            expectedTemplateVersion: 1,
            input: {
                name: "Renamed repository webhooks",
                executionRecipe: executionRecipe(2),
            },
        });
        expect(renamed?.triggers[0]).toMatchObject({
            id: createdTrigger.id,
            revision: createdTrigger.revision,
        });
        expect(renamed?.triggers[0]?.observationStartsAt?.getTime())
            .toBe(firstBoundary!.getTime());

        const relabelled = await updateAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId: createdTrigger.id,
            expectedRevision: createdTrigger.revision,
            trigger: pushTrigger({
                webhookEndpointId: endpoint.webhookEndpointId,
                displayLabel: "Repository one",
            }),
        });
        expect(relabelled?.triggers[0]?.observationStartsAt?.getTime())
            .toBe(firstBoundary!.getTime());

        const relabelledTrigger = relabelled!.triggers[0]!;
        const refiltered = await updateAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId: relabelledTrigger.id,
            expectedRevision: relabelledTrigger.revision,
            trigger: {
                ...pushTrigger({ webhookEndpointId: endpoint.webhookEndpointId }),
                maximumObservationAgeMs: 120_000,
            },
        });
        expect(refiltered?.triggers[0]?.observationStartsAt?.getTime())
            .toBeGreaterThan(firstBoundary!.getTime());
    });
});
