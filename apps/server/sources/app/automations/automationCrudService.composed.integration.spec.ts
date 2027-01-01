import tweetnacl from "tweetnacl";
import { randomBytes, randomUUID } from "node:crypto";
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { WorkflowTriggerRunNowRequestV1Schema } from "@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1";
import { formatWorkflowDefinitionRefV1 } from "@happier-dev/protocol/workflows/workflowDefinitionRefV1";
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2';
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { AutomationSessionLifecycleTriggerSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import {
    admitAccountWritePolicy,
    AutomationRunExecutionInputV1Schema,
    AutomationDefinitionDetailSchema,
    AutomationStoredDefinitionExecutionRecipeV1Schema,
    AutomationStoredWorkflowDefinitionRecipeV2Schema,
    AutomationOccurrenceKeyV1Schema,
    AutomationTriggerIdSchema,
    WorkflowTriggerRemoveRequestV1Schema,
    createWorkflowTriggerActions,
    convertLegacyAutomationRecipeToInlineWorkflowV1,
    openAutomationTemplateStoredV1,
    AutomationTriggerDefinitionInputSchema,
    AutomationEncryptedTriggerDefinitionEnvelopeV1Schema,
    AutomationPullRequestTriggerSchema,
    openAutomationTriggerDefinitionStoredEnvelopeV1,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    createAccountScopedCryptoMaterialSnapshotV1,
    createActionExecutor,
    createWorkflowActionExecutor,
    createWorkflowDefinitionActions,
    WorkflowTriggerListResultV1Schema,
    WorkflowTriggerWriteResultV1Schema,
    AutomationDefinitionListResponseSchema,
    AutomationDefinitionDetailsResponseSchema,
    WorkflowDefinitionV1Schema,
    WorkflowDefinitionCreateRequestV1Schema,
} from "@happier-dev/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAutomationsDomain } from "../../../../ui/sources/sync/store/domains/automations";
import { createWorkflowRunsDomain } from "../../../../ui/sources/sync/store/domains/workflowRuns";
import type { StoreGet, StoreSet } from "../../../../ui/sources/sync/store/domains/_shared";


import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createSignedAccountContentBinding, createWaitingComputerFixture, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAutomationV3Routes } from "@/app/api/routes/automations/registerAutomationV3Routes";
import { registerAccountEncryptionMigrateRoutes } from "@/app/api/routes/account/registerAccountEncryptionMigrateRoutes";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";

import {
    AutomationDisabledError,
    AutomationDefinitionCreateConflictError,
    AutomationTriggerCreateConflictError,
    createAutomation,
    createAutomationTrigger,
    deleteAutomation,
    deleteAutomationTrigger,
    getAutomation,
    listAutomationDefinitionsPage,
    migrateAutomationAccountEncryptionInTx,
    reconcileAutomationDefinition,
    runAutomationNow,
    setAutomationEnabled,
    updateAutomation,
    updateAutomationTrigger,
} from "./automationCrudService";
import { AutomationValidationError, readLegacyExistingSessionTemplateAdmission } from "./automationValidation";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";
import { admitAutomationRunTx } from "./automationRunAdmissionService";
import { cancelAutomationRun } from "./automationRunService";
// Read the provenance-pinned output artifact without importing Protocol's TS
// test source into the server compiler's rootDir.
const v02FixtureSource = readFileSync(new URL(
    "../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures.ts", import.meta.url,
), "utf8");
function readV02Fixture(name: string): string {
    const match = v02FixtureSource.match(new RegExp(`^export const ${name} = '(.*)';$`, "m"));
    if (!match?.[1]) throw new Error(`Missing pinned predecessor vector ${name}`);
    return match[1];
}
const AUTOMATION_TEMPLATE_V02_ENCRYPTED = readV02Fixture("AUTOMATION_TEMPLATE_V02_ENCRYPTED");
const AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED = readV02Fixture("AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED");
const AUTOMATION_TEMPLATE_V02_PLAIN = readV02Fixture("AUTOMATION_TEMPLATE_V02_PLAIN");

function retainedPlainTemplate(fields: Readonly<Record<string, unknown>>): string {
    const original: { kind: string; payload: Record<string, unknown> } = JSON.parse(AUTOMATION_TEMPLATE_V02_PLAIN);
    return JSON.stringify({ ...original, payload: { ...original.payload, ...fields } });
}

function historicalRecipe(templateVersion: number) {
    return AutomationStoredDefinitionExecutionRecipeV1Schema.parse({
        v: 1,
        templateVersion,
        template: { t: "plain", v: { v: 1, prompt: `Recipe ${templateVersion}` } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server", machineId: "machine" },
                directory: { kind: "path", path: "/tmp/automation-crud" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    });
}

function currentRecipe(templateVersion: number) {
    return workflowRecipe(templateVersion, "unused", { directory: "/tmp/automation-crud", prompt: `Recipe ${templateVersion}` });
}

function workflowRecipe(templateVersion: number, _machineId: string, content?: Readonly<{ directory: string; prompt: string }>) {
    return createAutomationWorkflowRecipeFixture({ templateVersion,
        directory: content?.directory ?? "/tmp/automation-workflow", prompt: content?.prompt ?? "Work" });
}

function intervalTrigger(everyMs: number, enabled = true) {
    return {
        kind: "schedule" as const,
        enabled,
        schedule: {
            kind: "interval" as const,
            scheduleExpr: null,
            everyMs,
            timezone: null,
        },
    };
}

function triggerInput(trigger: ReturnType<typeof intervalTrigger>) {
    return { triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger };
}

function legacyTemplateEnvelope(payloadCiphertext = "ciphertext-base64"): string {
    return JSON.stringify({
        kind: "happier_automation_template_encrypted_v1",
        payloadCiphertext,
    });
}

/** Creates one revocable account machine for enabled-Automation assignment fixtures. */
async function seedExecutionMachine(accountId: string): Promise<string> {
    const machineId = `execution-machine-${randomUUID()}`;
    await db.machine.create({
        data: { id: machineId, accountId, metadata: "{}" },
    });
    return machineId;
}

async function seedPluginEventTriggerWithStatus(automationId: string, suffix: string) {
    const trigger = await db.automationTrigger.create({
        data: {
            id: `event-trigger-${suffix}-${randomUUID()}`,
            automationId,
            kind: "pluginEvent",
            enabled: true,
            eventPluginId: "happier.github",
            eventLocalId: "repository-pushed",
            sourceSelectorId: `selector-${suffix}-${randomUUID()}`,
            sourceContractVersion: 1,
            observationTransport: "checkpointedPull",
            watcherMachineId: `watcher-machine-${suffix}`,
            watcherMachineInstallationId: `watcher-installation-${suffix}`,
            watcherPluginId: "happier.github",
            watcherMaterializationId: `watcher-materialization-${suffix}`,
            definitionEnvelope: JSON.stringify({ v: 1, suffix }),
        },
        select: {
            id: true,
            revision: true,
            eventPluginId: true,
            eventLocalId: true,
            sourceSelectorId: true,
        },
    });
    await db.automationEventSourceStatus.create({
        data: {
            triggerId: trigger.id,
            eventPluginId: trigger.eventPluginId!,
            eventLocalId: trigger.eventLocalId!,
            sourceSelectorId: trigger.sourceSelectorId!,
            triggerRevision: trigger.revision,
            reporterMachineId: `reporter-machine-${suffix}`,
            reporterMachineInstallationId: `reporter-installation-${suffix}`,
            reporterMaterializationId: `reporter-materialization-${suffix}`,
            reporterSourceCustody: { kind: "development", registeredRootId: `reporter-generation-${suffix}` },
            state: "observing",
        },
    });
    return trigger;
}

describe("automationCrudService (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automation-crud-",
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationEventSourceStatus.deleteMany(),
            () => db.automationEventSourceCatalogStatus.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("refuses to save a new one-time Workflow after its chosen time has passed", async () => {
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(), encryptionMode: "plain",
        } });
        const machineId = await seedExecutionMachine(owner.id);
        const automationId = randomUUID();
        const triggerId = randomUUID();
        const payload = {
            automationId, name: "One-time Workflow", enabled: true,
            assignments: [{ machineId }], executionRecipe: workflowRecipe(1, machineId),
        };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const save = (scheduledAt: number) => app.inject({
                method: "POST", url: "/v3/automations", headers: { "x-test-user-id": owner.id },
                payload: { ...payload, triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true,
                    schedule: { kind: "once", scheduledAt } } }] },
            });
            const refused = await save(Date.now() - 60_000);
            expect.soft(refused.statusCode, refused.body).toBe(400);
            expect.soft(refused.json()).toMatchObject({ error: "automation_once_time_in_past" });
            expect.soft(await db.automation.count({ where: { id: automationId } })).toBe(0);
            expect.soft(await db.automationRun.count({ where: { automationId } })).toBe(0);
            if (refused.statusCode !== 400) return;
            const future = await save(Date.now() + 60_000);
            expect(future.statusCode, future.body).toBe(200);
        });
    });

    it("refuses to arm hosted Learning before the Account can receive its result", async () => {
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 30, supporter: null,
        plans: [{ id: 'pro', name: 'Pro', limits: {
            sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
            pinnedSessions: null, artifactStorageBytes: null, growthCrawlPagesPerMonth: 3, growthGscSyncsPerMonth: 2,
            growthSocialJobsPerMonth: 2,
            hostedAnalyticsEventsPerMonth: 3, hostedIngressEventsPerMonth: 3,
        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
        }) });
        const recoverySecret = tweetnacl.randomBytes(32);
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(recoverySecret)), encryptionMode: "e2ee", plan: "pro",
        } });
        const workflow = formatWorkflowDefinitionRefV1({ kind: "plugin", contribution: {
            pluginId: "happier.social", localId: "social-weekly-learning",
        } });
        const cloudGrowth = { jobKind: "workflow_template", siteId: null, workflow };
        const automationId = randomUUID();
        const triggerId = randomUUID();
        const executionRecipe = { v: 2, templateVersion: 1, triggerEvidence: null, workflow: {
            t: "encrypted", c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
                kind: "automation_template_payload", material: { type: "legacy", secret: randomBytes(32) },
                payload: { workspace: { directory: "/repo" }, executionTarget: { kind: "detached_run" } }, randomBytes,
            }),
        } };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": owner.id };
            const definition = { name: "Weekly Social", assignments: [] };
            const create = { ...definition, automationId, workflowDefinitionId: workflow, executionRecipe, cloudGrowth,
                triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true,
                    schedule: { kind: "once", scheduledAt: Date.now() + 60_000 } } }] };
            const saved = await app.inject({ method: "POST", url: "/v3/automations", headers,
                payload: { ...create, enabled: false } });
            expect(saved.statusCode, saved.body).toBe(200);
            const refusedId = randomUUID();
            const added = await app.inject({ method: "POST", url: "/v3/automations", headers,
                payload: { ...create, automationId: refusedId, enabled: true,
                    triggers: [{ ...create.triggers[0], triggerId: randomUUID() }] } });
            const refusal = { error: "recipient_key_unavailable", reason: "update_required" };
            expect.soft(added.statusCode).toBe(409);
            expect.soft(added.json()).toMatchObject(refusal);
            for (const replaceTarget of [true, false]) {
                const id = replaceTarget ? randomUUID() : automationId;
                const scheduleId = replaceTarget ? randomUUID() : triggerId;
                const disabled = replaceTarget
                    ? await app.inject({ method: "POST", url: "/v3/automations", headers, payload: {
                        ...create, automationId: id, enabled: false,
                        triggers: [{ ...create.triggers[0], triggerId: scheduleId }],
                    } })
                    : saved;
                expect(disabled.statusCode, disabled.body).toBe(200);
                const current = disabled.json();
                const payload = { ...definition, description: null, expectedTemplateVersion: current.templateVersion,
                    enabled: true, removedTriggers: [], triggers: [{ kind: "existing", triggerId: scheduleId,
                        expectedRevision: current.triggers[0].revision }], ...(replaceTarget ? { cloudGrowth } : {}) };
                const updated = await app.inject({ method: "PUT", url: `/v3/automations/${id}`, headers, payload });
                const path = replaceTarget ? "replace Learning target" : "retain Learning target";
                expect.soft(updated.statusCode, path).toBe(409);
                expect.soft(updated.json(), path).toMatchObject(refusal);
            }
            const stored = await app.inject({ method: "GET", url: `/v3/automations/${automationId}`, headers });
            expect.soft(stored.json()).toMatchObject({ enabled: false, templateVersion: 1 });
            expect(await db.automation.count({ where: { id: refusedId } })).toBe(0);

            // With its new key the Account can receive the result, also while one of its computers still waits for that key.
            await createWaitingComputerFixture(owner.id);
            await enrollE2eeFixtureAccount(owner.id, recoverySecret);
            expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { accountScopedWriteV2At: true } }))
                .toEqual({ accountScopedWriteV2At: null });
            const turnedOn = await app.inject({ method: "PUT", url: `/v3/automations/${automationId}`, headers, payload: {
                ...definition, description: null, expectedTemplateVersion: 1, enabled: true, removedTriggers: [],
                triggers: [{ kind: "existing", triggerId, expectedRevision: saved.json().triggers[0].revision }] } });
            expect(turnedOn.statusCode, turnedOn.body).toBe(200);
            expect(turnedOn.json()).toMatchObject({ enabled: true });
        });
    });

    it.each(["plain", "e2ee"] as const)("migrates retained 0.3 Session selections without restarting their registrations (%s)", async (mode) => {
        const account = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}) } });
        const machineId = await seedExecutionMachine(account.id);
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(),
            metadata: "{}", encryptionMode: "plain", latestTurnId: "terminal-turn", latestTurnStatus: "completed" } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: "terminal-turn", status: "completed",
            startedAt: 1_700_000_000_000n, updatedAt: 1_700_000_001_000n, terminalAt: 1_700_000_001_000n } });
        const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ ...workflowRecipe(1, machineId),
            ...(mode === "e2ee" ? { workflow: { t: "encrypted", c: "retained-workflow-context" } } : {}) });
        const automation = await createAutomation({ accountId: account.id, input: {
            automationId: randomUUID(), name: "Retained registrations", enabled: true,
            scopeSessionId: session.id, executionRecipe: recipe, assignments: [{ machineId }],
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: {
                kind: "schedule", enabled: true, schedule: { kind: "once", scheduledAt: Date.now() + 60_000 },
            } }],
        } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const control = await app.inject({ method: "POST", url: "/v3/automations/query",
                headers: { "x-test-user-id": account.id }, payload: { details: true } });
            expect(control.statusCode, control.body).toBe(200);
            expect(AutomationDefinitionDetailsResponseSchema.parse(control.json()).automations.map(item => item.id)).toContain(automation.id);
        });
        // These are the exact no-envelope physical fields written by current 0.3
        // before subject selection; do not encode them through the new writer.
        const retained = await Promise.all((["currentTurn", "firstMatch"] as const).map(policy => db.automationTrigger.create({
            data: { id: randomUUID(), automationId: automation.id, kind: "sessionLifecycle", revision: 4,
                enabled: policy === "currentTurn", sourceSessionId: session.id,
                sourceTurnId: policy === "currentTurn" ? "terminal-turn" : null,
                sessionLifecycleEventsJson: JSON.stringify(["parentTurnCompleted"]),
                sessionLifecyclePolicyKind: policy, remainingOccurrences: 0,
            },
        })));
        const missed = await db.automationRun.create({ data: { automationId: automation.id, accountId: account.id,
            state: "missed", triggerId: retained[0]!.id, scheduledAt: new Date(1_700_000_000_000), dueAt: new Date(1_700_000_000_000),
            causeKind: "trigger", occurrenceKey: "retained-session-occurrence",
            automationScopeCaptured: true, automationScopeSessionId: session.id,
            causeTriggerKind: "sessionLifecycle", causeTriggerRevision: 4, causeSourceSessionId: session.id,
            causeSourceTurnId: "terminal-turn", causeSessionLifecyclePolicyKind: "currentTurn",
            causeOccurredAt: new Date(1_700_000_000_000),
            causeSessionLifecycleEvent: "parentTurnCompleted", executionInputEnvelope: createCanonicalJsonSigningInput(recipe.workflow),
        } });
        const before = await db.automation.findUniqueOrThrow({ where: { id: automation.id } });
        const scheduleBefore = await db.automationTrigger.findUniqueOrThrow({ where: { id: automation.triggers[0]!.id } });
        const encryption = mode === "plain" ? { mode: "plain" as const } : { mode: "e2ee" as const,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
            material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee",
                material: { type: "legacy", secret: new Uint8Array(32).fill(7) } }).material,
            randomBytes: (length: number) => new Uint8Array(length).fill(1) };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": account.id };
            const page = await app.inject({ method: "POST", url: "/v3/automations/query", headers,
                payload: { details: true, legacySessionLifecycleSelections: true, limit: 1 } });
            expect(page.statusCode, page.body).toBe(200);
            const inventory = AutomationDefinitionDetailsResponseSchema.parse(page.json());
            expect(inventory.automations).toEqual([]);
            expect(inventory.legacySessionLifecycleSelections).toHaveLength(1);
            const selected = inventory.legacySessionLifecycleSelections![0]!;
            expect(selected).toMatchObject({ automationId: automation.id, expectedTemplateVersion: before.templateVersion });
            expect(selected.selections.map(item => item.triggerId).sort()).toEqual(retained.map(item => item.id).sort());
            const sessionLifecycleMigrations = selected.selections.map(selection => ({ triggerId: selection.triggerId,
                expectedRevision: selection.triggerRevision,
                triggerDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    ...encryption,
                    binding: { v: 1, automationId: automation.id, triggerId: selection.triggerId,
                        triggerRevision: selection.triggerRevision, triggerKind: "sessionLifecycle" },
                    definition: AutomationSessionLifecycleTriggerSchema.parse({ kind: "sessionLifecycle",
                        subject: selection.subject, events: selection.events, policy: selection.policy }),
                }),
            }));
            const stale = await app.inject({ method: "PATCH", url: `/v3/automations/${automation.id}`, headers,
                payload: { expectedTemplateVersion: selected.expectedTemplateVersion,
                    sessionLifecycleMigrations: sessionLifecycleMigrations.map((item, index) => index === 0
                        ? { ...item, expectedRevision: item.expectedRevision + 1 } : item) } });
            expect(stale.statusCode).toBe(400);
            expect(await db.automationTrigger.findMany({ where: { id: { in: retained.map(item => item.id) } },
                orderBy: { id: "asc" } })).toEqual([...retained].sort((a, b) => a.id.localeCompare(b.id)));
            const patch = await app.inject({ method: "PATCH", url: `/v3/automations/${automation.id}`, headers,
                payload: { expectedTemplateVersion: selected.expectedTemplateVersion, sessionLifecycleMigrations } });
            expect(patch.statusCode, patch.body).toBe(200);
            const repeated = await app.inject({ method: "PATCH", url: `/v3/automations/${automation.id}`, headers,
                payload: { expectedTemplateVersion: selected.expectedTemplateVersion, sessionLifecycleMigrations } });
            expect(repeated.statusCode).toBe(400);
            const afterPage = await app.inject({ method: "POST", url: "/v3/automations/query", headers,
                payload: { details: true, legacySessionLifecycleSelections: true } });
            expect(afterPage.statusCode).toBe(200);
            expect(AutomationDefinitionDetailsResponseSchema.parse(afterPage.json()).legacySessionLifecycleSelections).toEqual([]);
        });
        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id } })).toEqual(before);
        expect(await db.automationTrigger.findUniqueOrThrow({ where: { id: scheduleBefore.id } })).toEqual(scheduleBefore);
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: missed.id } })).toEqual(missed);
        for (const original of retained) {
            const current = await db.automationTrigger.findUniqueOrThrow({ where: { id: original.id } });
            const { definitionEnvelope, subjectKind, subjectKey, ...unchanged } = current;
            const { definitionEnvelope: _envelope, subjectKind: _kind, subjectKey: _key, ...oldUnchanged } = original;
            expect(unchanged).toEqual({ ...oldUnchanged,
                sourceSessionId: original.sessionLifecyclePolicyKind === "currentTurn" ? session.id : null });
            expect(subjectKind).toBe("session");
            expect(subjectKey).toBeTruthy();
            expect(openAutomationTriggerDefinitionStoredEnvelopeV1({
                ...encryption,
                binding: { v: 1, automationId: automation.id, triggerId: original.id, triggerRevision: 4, triggerKind: "sessionLifecycle" },
                envelope: JSON.parse(definitionEnvelope!),
            })).toMatchObject({ kind: "available", definition: { kind: "sessionLifecycle",
                subject: { kind: "session", sessionId: session.id }, policy: { kind: original.sessionLifecyclePolicyKind } } });
        }
    });

    it.each([
        { mode: "plain", offline: false, predecessorPolicy: false }, { mode: "e2ee", offline: false, predecessorPolicy: false },
        { mode: "plain", offline: true, predecessorPolicy: false }, { mode: "e2ee", offline: true, predecessorPolicy: false },
        { mode: "e2ee", offline: false, predecessorPolicy: true },
    ] as const)("rejoins a $mode Workflow schedule after Home commits and loses its reply (read offline: $offline, predecessor policy: $predecessorPolicy)", async ({ mode, offline, predecessorPolicy }) => {
        const account = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}) } });
        const machineId = await seedExecutionMachine(account.id);
        const definitionId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const secret = randomBytes(32);
        const encryption = mode === "plain"
            ? { kind: "available", witness: { mode, version: 1, contentKeyFingerprint: null } } as const
            : { kind: "available", witness: { mode, version: 1, contentKeyFingerprint: "schedule-test-key" },
                material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: mode,
                    material: { type: "legacy", secret } }),
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }) } as const;
        const input = WorkflowDefinitionCreateRequestV1Schema.parse({
            definitionId, metadata: { title: "Private schedule" },
            definition: WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {},
                blocks: [{ kind: "step", id: "first", document: { text: "Review", references: [], attachments: [] },
                    execution: { agentTarget: { kind: "agent", identity: { pluginId: "acme.agent", localId: "agent" } } },
                    result: { kind: "text" } }] }),
            schedule: { project: { machineId, directory: "/original" }, triggers: [{ triggerId,
                trigger: { kind: "schedule", enabled: true,
                    schedule: { kind: "cron", scheduleExpr: "0 9 * * *", everyMs: null, timezone: "UTC" } } }] },
        });
        const { schedule, ...definitionInput } = input;
        if (!schedule) throw new Error("Missing schedule fixture");
        const request = { ...definitionInput, ...schedule, definition: WorkflowDefinitionV1Schema.parse(definitionInput.definition) };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": account.id };
            let repliesLost = 0;
            let readOffline: boolean = offline;
            const unavailable = () => Object.assign(new Error("Response lost"), { code: "workflow_outcome_unresolved" });
            const unused = async (): Promise<never> => { throw new Error("Unexpected Automation operation"); };
            const owner = () => createAccountWorkflowTriggerActions({
                resolveEncryption: async () => encryption, randomBytes, newId: randomUUID, resolveWorkflow: unused,
                resolveWorkflowTeamIds: async id => {
                    expect(id).toBe(definitionId);
                    return [];
                },
                automations: {
                    list: unused, listDetails: unused, reconcile: unused, delete: unused,
                    get: async id => {
                        if (readOffline) throw unavailable();
                        const response = await app.inject({ method: "GET", url: `/v3/automations/${id}`, headers });
                        if (response.statusCode === 404) return null;
                        expect(response.statusCode).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    create: async (input, beforeWrite) => {
                        await beforeWrite?.();
                        const response = await app.inject({ method: "POST", url: "/v3/automations", headers, payload: input });
                        if (response.statusCode === 409) throw Object.assign(new Error("Create conflict"), {
                            code: "automation_create_conflict", status: 409,
                        });
                        expect(response.statusCode, response.body).toBe(200);
                        if (repliesLost++ === 0) {
                            // Reopen a retained first-revision schedule whose predecessor omitted the policy envelope.
                            if (predecessorPolicy) await db.automationTrigger.update({ where: { id: triggerId }, data: { schedulePolicyEnvelope: null } });
                            throw unavailable();
                        }
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                },
            });
            const caller = { surface: "ui", authority: "present_user", actionCaller: { kind: "host" },
                runtimeAccountId: account.id } as const;
            const first = owner().saveWorkflowSchedule({ ...request, triggers: [...request.triggers] }, caller);
            if (offline) await expect(first).rejects.toMatchObject({ code: "workflow_outcome_unresolved" });
            else await expect(first).resolves.toBeUndefined();
            const saved = await db.automation.findUniqueOrThrow({ where: { id: definitionId },
                include: { assignments: true, triggers: true } });
            expect(saved).toMatchObject({ enabled: true, lastRunAt: null,
                assignments: [{ machineId, enabled: true }],
                triggers: [{ id: triggerId, enabled: true, scheduleExpr: "0 9 * * *" }] });
            readOffline = false;
            await expect(owner().saveWorkflowSchedule({ ...request, triggers: [...request.triggers] }, caller)).resolves.toBeUndefined();
            await expect(owner().saveWorkflowSchedule({ ...request, project: { machineId, directory: "/different" },
                triggers: [...request.triggers] }, caller)).rejects.toMatchObject({ code: "automation_create_conflict" });
            if (predecessorPolicy) {
                const withExplicitOverlap = { ...request.triggers[0]!.trigger, overlapPolicy: "keep_latest" } as const;
                await expect(owner().saveWorkflowSchedule({ ...request, triggers: [{ triggerId, trigger: withExplicitOverlap }] }, caller))
                    .rejects.toMatchObject({ code: "automation_create_conflict" });
            }
            const changed = { ...request.triggers[0]!.trigger,
                schedule: { ...request.triggers[0]!.trigger.schedule, scheduleExpr: "0 10 * * *" } };
            await expect(owner().saveWorkflowSchedule({ ...request, triggers: [{ triggerId, trigger: changed }] }, caller))
                .rejects.toMatchObject({ code: "automation_create_conflict" });
            expect(await db.automation.count({ where: { accountId: account.id } })).toBe(1);
            expect(await db.automation.findUniqueOrThrow({ where: { id: definitionId },
                include: { assignments: true, triggers: true } })).toEqual(saved);
        });
    });

    it("stores and reads a Session-B Habit targeting A through the Action, HTTP and SQLite owners", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = await seedExecutionMachine(account.id);
        const sessionA = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" } });
        const sessionB = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" } });
        const destination = { kind: "existing_session", sessionId: sessionA.id, machineId } as const;
        const project = { machineId, directory: "/authored-a" };
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: { conversation: destination },
            blocks: [{ kind: "step", id: "first", name: "Habit B", document: { text: "Reply HABIT B", references: [], attachments: [] },
                execution: { agentTarget: { kind: "agent", identity: { pluginId: "acme.external-agent", localId: "agent" } },
                    conversation: destination }, result: { kind: "text" } }] });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async (app) => {
            const headers = { "x-test-user-id": account.id };
            const unexpected = async (): Promise<never> => { throw new Error("Unexpected Artifact or saved Workflow access"); };
            const definitions = createWorkflowDefinitionActions({ artifactStore: { read: unexpected, list: unexpected,
                create: unexpected, update: unexpected, delete: unexpected }, encodeListCursor: (row) => row.artifactId, assertDefinitionWriteAllowed: unexpected });
            const triggers = createAccountWorkflowTriggerActions({
                resolveEncryption: async () => ({ kind: "available", witness: { mode: "plain", version: 1, contentKeyFingerprint: null } }),
                randomBytes,
                automations: {
                    create: async (input, beforeWrite) => {
                        await beforeWrite?.();
                        const response = await app.inject({ method: "POST", url: "/v3/automations", headers, payload: input });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    get: async (id) => {
                        const response = await app.inject({ method: "GET", url: `/v3/automations/${id}`, headers });
                        expect(response.statusCode).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    list: async (input) => {
                        const query = new URLSearchParams(Object.entries(input).flatMap(([key, value]) => value == null ? [] : [[key, String(value)]]));
                        const response = await app.inject({ method: "GET", url: `/v3/automations?${query}`, headers });
                        expect(response.statusCode).toBe(200);
                        return AutomationDefinitionListResponseSchema.parse(response.json());
                    },
                    listDetails: async input => {
                        const response = await app.inject({ method: "POST", url: "/v3/automations/query", headers,
                            payload: { ...input, details: true } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    reconcile: async (id, input, _current, beforeWrite) => {
                        await beforeWrite?.();
                        const response = await app.inject({ method: "PUT", url: `/v3/automations/${id}`, headers, payload: input });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    delete: unexpected,
                },
                newId: () => randomUUID(), resolveWorkflow: unexpected,
                resolveSession: async (id) => {
                    const row = await db.session.findFirst({ where: { id, accountId: account.id } });
                    if (!row) throw Object.assign(new Error("target_unavailable"), { code: "target_unavailable" });
                    return { project, nativeGoalOwner: false };
                },
            });
            const boundary = createActionExecutor({ workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true,
                definitions, triggers, runs: { execute: unexpected } }) });
            const caller = { surface: "ui", authority: "present_user" } as const;
            const request = { lifetimeSession: { sessionId: sessionB.id }, project, target: { kind: "inline", definition }, trigger: {
                kind: "schedule", enabled: false, schedule: { kind: "cron", scheduleExpr: "0 9 * * *", everyMs: null, timezone: "UTC" } } } as const;
            const added = await boundary.execute("workflow.trigger.add", request, caller);
            expect(added).toMatchObject({ ok: true });
            if (!added.ok) throw new Error(added.errorCode);
            const receipt = WorkflowTriggerWriteResultV1Schema.parse(added.result);
            expect(await db.automation.findUnique({ where: { id: receipt.set.automationId }, include: { assignments: true } }))
                .toMatchObject({ scopeSessionId: sessionB.id, assignments: [{ machineId }] });
            const listed = await boundary.execute("workflow.trigger.list", { lifetimeSession: request.lifetimeSession }, caller);
            expect(listed).toMatchObject({ ok: true });
            if (!listed.ok) throw new Error(listed.errorCode);
            expect(WorkflowTriggerListResultV1Schema.parse(listed.result).sets).toEqual([receipt.set]);
            expect(receipt.set).toMatchObject({ project, destinations: { targetSessionIds: [sessionA.id] },
                context: { inlineDefinition: { defaults: { conversation: destination }, blocks: [{ execution: { conversation: destination } }] } } });
            const copyRevision = await boundary.execute("workflow.trigger.update", {
                automationId: receipt.set.automationId, triggerId: receipt.triggerId,
                expectedRevision: receipt.set.revision, patch: { trigger: {
                    kind: "schedule", schedule: request.trigger.schedule, advanceRevision: true,
                } },
            }, caller);
            expect(copyRevision).toMatchObject({ ok: true, result: { triggerRevision: 1 } });
            if (!copyRevision.ok) throw new Error(JSON.stringify(copyRevision));
            const copyReceipt = WorkflowTriggerWriteResultV1Schema.parse(copyRevision.result);
            const subject = { kind: "session", serverId: await getOrCreateServerIdentityId(), sessionId: sessionB.id } as const;
            const updated = await boundary.execute("workflow.trigger.update", { automationId: receipt.set.automationId, triggerId: receipt.triggerId,
                expectedRevision: copyReceipt.set.revision, patch: { trigger: { kind: "sessionLifecycle", subject,
                    events: ["parentTurnCompleted"], policy: { kind: "everyMatch" } } } }, caller);
            if (!updated.ok) throw new Error(JSON.stringify(updated));
            expect(updated).toMatchObject({ ok: true, result: { set: { project, destinations: { targetSessionIds: [sessionA.id] },
                triggers: [{ kind: "sessionLifecycle", subject }] } } });
            expect(await db.automation.count({ where: { accountId: account.id } })).toBe(1);
        });
    });

    it("admits retained predecessor ciphertext only for the Account's E2EE Session", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            id: "session-old", accountId: account.id, tag: randomUUID(),
            metadata: "opaque-retained-e2ee-metadata", encryptionMode: "e2ee",
        } });
        const input = {
            name: "Retained Session", enabled: false, schedule: { kind: "manual" as const },
            targetType: "existing_session" as const, templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
            legacyTemplateEnvelopeAdmission: readLegacyExistingSessionTemplateAdmission(
                AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, "existing_session"),
        };
        const retained = await createAutomation({ accountId: account.id, input });
        expect(retained).toMatchObject({ templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, templateVersion: 1 });
        await expect(reconcileAutomationDefinition({ accountId: account.id, automationId: retained.id, input: {
            expectedTemplateVersion: 1, name: "Retained Session", description: null,
            enabled: false, assignments: [], triggers: [], removedTriggers: [],
        } })).resolves.toMatchObject({ templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, templateVersion: 1 });
        await expect(updateAutomation({ accountId: account.id, automationId: retained.id,
            input: { targetType: "new_session" } })).rejects.toBeInstanceOf(AutomationValidationError);
        await withAuthenticatedTestApp(registerAutomationV3Routes, async (app) => {
            const response = await app.inject({ method: "PATCH", url: `/v3/automations/${retained.id}`,
                headers: { "x-test-user-id": account.id }, payload: {
                    expectedTemplateVersion: 1,
                    templateCiphertext: JSON.stringify({ kind: "happier_automation_template_plain_v1",
                        payload: { ...JSON.parse(AUTOMATION_TEMPLATE_V02_PLAIN).payload, existingSessionId: session.id } }),
                } });
            expect(response.statusCode).toBe(400);
        });
        await expect(createAutomation({ accountId: account.id, input: {
            ...input, templateCiphertext: AUTOMATION_TEMPLATE_V02_ENCRYPTED,
            legacyTemplateEnvelopeAdmission: undefined,
        } })).rejects.toBeInstanceOf(AutomationValidationError);
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        await expect(createAutomation({ accountId: other.id, input })).rejects.toBeInstanceOf(AutomationValidationError);
        await db.session.update({ where: { id: session.id }, data: { encryptionMode: "plain" } });
        await expect(createAutomation({ accountId: account.id, input })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(updateAutomation({ accountId: account.id, automationId: retained.id,
            input: { name: "Cannot rename after target mode changed" } })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(getAutomation({ accountId: account.id, automationId: retained.id }))
            .resolves.toMatchObject({ name: "Retained Session", templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, templateVersion: 1 });
        await db.session.update({ where: { id: session.id }, data: {
            metadata: JSON.stringify({ flavor: "pi", piSessionId: "plain-session" }),
        } });
        const otherTarget = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), encryptionMode: "plain",
            metadata: JSON.stringify({ flavor: "pi", piSessionId: "other-plain-session" }),
        } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async (app) => {
            const headers = { "x-test-user-id": account.id };
            const plainTemplate = (sessionId: string) => JSON.stringify({ kind: "happier_automation_template_plain_v1",
                payload: { ...JSON.parse(AUTOMATION_TEMPLATE_V02_PLAIN).payload, existingSessionId: sessionId } });
            const retarget = await app.inject({ method: "PATCH", url: `/v3/automations/${retained.id}`, headers,
                payload: { expectedTemplateVersion: 1, templateCiphertext: plainTemplate(otherTarget.id) } });
            expect(retarget.statusCode).toBe(400);
            const recovery = await app.inject({ method: "PATCH", url: `/v3/automations/${retained.id}`, headers,
                payload: { expectedTemplateVersion: 1, templateCiphertext: plainTemplate(session.id) } });
            expect(recovery.statusCode, recovery.body).toBe(200);
            expect(recovery.json()).toMatchObject({ targetType: "existingSession", templateVersion: 2,
                templateCiphertext: plainTemplate(session.id) });
        });
    });

    it.each(["existing_session", "new_session"] as const)("refuses arbitrary retained ciphertext on a plain Account even on a non-template patch (%s)", async (targetType) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const retained = await db.automation.create({ data: {
            accountId: account.id, name: "Unbound predecessor", enabled: false,
            targetType, templateCiphertext: AUTOMATION_TEMPLATE_V02_ENCRYPTED, templateVersion: 1,
        } });
        await expect(updateAutomation({ accountId: account.id, automationId: retained.id,
            input: { name: "Bypass" } })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(db.automation.findUniqueOrThrow({ where: { id: retained.id } }))
            .resolves.toMatchObject({ name: "Unbound predecessor", templateVersion: 1 });
        await expect(deleteAutomation({ accountId: account.id, automationId: retained.id })).resolves.toEqual({ removedRevision: retained.templateVersion });
    });

    it.each([
        { caseName: "retained encrypted Session", reason: "review_required",
            targetType: "existing_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED },
        { caseName: "missing retained Session id", reason: "conversation_unrepresentable",
            targetType: "existing_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN },
        { caseName: "legacy encryption choice on a new Session", reason: "spawn_unrepresentable",
            targetType: "new_session", templateCiphertext: retainedPlainTemplate({ sessionEncryptionMode: "plain" }) },
        { caseName: "legacy terminal settings", reason: "settings_unrepresentable",
            targetType: "new_session", templateCiphertext: retainedPlainTemplate({ terminal: { mode: "retired-0.2-mode" } }) },
        { caseName: "predecessor UI Codex selector with incompatible settings", reason: "settings_unrepresentable",
            targetType: "new_session", templateCiphertext: retainedPlainTemplate({
                agent: "codex", terminal: { mode: "retired-0.2-mode" }, codexBackendMode: "mcp",
            }) },
        // The predecessor server accepted arbitrary plain payload fields. Its UI wrote the
        // Codex selector above, while a direct client could include a runtime descriptor.
        { caseName: "retained explicit runtime descriptor with incompatible settings", reason: "runtime_descriptor_unsupported",
            targetType: "new_session", templateCiphertext: retainedPlainTemplate({
                agent: "codex", terminal: { mode: "retired-0.2-mode" },
                runtimeDescriptorV1: { v: 1, agentId: "codex", agent: { backendMode: "appServer" } },
            }) },
        { caseName: "legacy Machine id beyond the Workflow target bound", reason: "workspace_unrepresentable",
            targetType: "new_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN, machineId: "m".repeat(192) },
    ] as const)("refuses $caseName without changing a retained 0.2 row", async (fixture) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = "machineId" in fixture ? fixture.machineId : await seedExecutionMachine(account.id);
        if ("machineId" in fixture) await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: "{}" } });
        const row = await db.automation.create({ data: {
            accountId: account.id, name: "Retained refusal", enabled: true, targetType: fixture.targetType,
            templateCiphertext: fixture.templateCiphertext, templateVersion: 7,
            assignments: { create: { machineId, enabled: true, priority: 3 } },
            triggers: { create: { kind: "schedule", enabled: true, scheduleKind: "interval", everyMs: 60_000 } },
        } });
        const where = { id: row.id };
        const readStored = () => db.automation.findUniqueOrThrow({ where, include: { assignments: true, triggers: true } });
        const before = await readStored();
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": account.id };
            const url = `/v3/automations/${row.id}`;
            const read = async () => {
                const response = await app.inject({ method: "GET", url, headers });
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json());
            };
            const unused = async (): Promise<never> => { throw new Error("Unexpected Automation transport operation"); };
            const actions = createAccountWorkflowTriggerActions({
                resolveEncryption: async () => ({ kind: "available", witness: { mode: "plain", version: 1, contentKeyFingerprint: null } }),
                randomBytes, newId: randomUUID, resolveWorkflow: unused,
                automations: {
                    get: read, list: unused, listDetails: unused, create: unused, delete: unused,
                    reconcile: async (_id, input) => {
                        const response = await app.inject({ method: "PUT", url, headers, payload: input });
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                },
            });
            const persisted = await read();
            expect(persisted.templateCiphertext).toBe(fixture.templateCiphertext);
            expect(await actions.list({ automationId: row.id })).toMatchObject({
                sets: [{ automationId: row.id, revision: 7, enabled: true, legacy: { editable: false, reason: "created_in_0_2" } }],
            });
            await expect(actions.update({ automationId: row.id, expectedRevision: 7, patch: { enabled: false } }))
                .rejects.toMatchObject({ code: "legacy_conversion_unsupported", details: { reason: fixture.reason } });
            expect(await read()).toEqual(persisted);
        });
        expect(await readStored()).toEqual(before);
    });

    it("leaves contradictory retained Session framing unchanged when the current read refuses it", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const retained = await db.automation.create({ data: {
            accountId: account.id, name: "Wrong predecessor target", targetType: "new_session",
            templateCiphertext: readV02Fixture("AUTOMATION_TEMPLATE_V02_EXISTING_PLAIN"), templateVersion: 1,
        } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: "GET", url: `/v3/automations/${retained.id}`,
                headers: { "x-test-user-id": account.id } });
            expect(response.statusCode).toBe(409);
            expect(response.json()).toEqual({ error: "automation_stored_content_unavailable" });
        });
        expect(await db.automation.findUniqueOrThrow({ where: { id: retained.id } })).toEqual(retained);
    });

    it.each(["zero", "plural"] as const)("converts a real 0.2 row through canonical reconciliation without changing its %s placements", async (placement) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const assignments = placement === "zero" ? [] : [
            { machineId: await seedExecutionMachine(account.id), enabled: true, priority: 2 },
            { machineId: await seedExecutionMachine(account.id), enabled: false, priority: 7 },
        ];
        const retained = await db.automation.create({ data: {
            id: randomUUID(), accountId: account.id, name: "Predecessor placements", enabled: placement === "plural",
            targetType: "new_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN, templateVersion: 1,
            assignments: { create: assignments },
        } });
        await expect(getAutomation({ accountId: account.id, automationId: retained.id }))
            .resolves.toMatchObject({ templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN, templateVersion: 1 });
        const opened = openAutomationTemplateStoredV1({ templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN, accountMode: "plain" });
        if (!opened.ok) throw new Error(opened.code);
        const conversion = convertLegacyAutomationRecipeToInlineWorkflowV1({
            legacyTemplate: { template: opened.template, targetType: "new_session" }, machineId: null,
        });
        if (conversion.kind !== "available") throw new Error(conversion.reason);
        const { machineId: _machineId, ...workspace } = conversion.project;
        const convertedRecipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 2,
            triggerEvidence: null, workflow: { t: "plain", v: { workspace, executionTarget: conversion.executionTarget,
                inlineDefinition: conversion.definition } } });
        const input = { expectedTemplateVersion: 1, name: retained.name, description: null, enabled: retained.enabled,
            assignments, triggers: [], removedTriggers: [], executionRecipe: convertedRecipe };
        const converted = await reconcileAutomationDefinition({ accountId: account.id, automationId: retained.id, input });
        expect(converted).toMatchObject({ id: retained.id, enabled: retained.enabled, templateVersion: 2, targetType: null });
        const placements = converted!.assignments.map(({ machineId, enabled, priority }) => ({ machineId, enabled, priority }));
        expect(placements.sort((left, right) => left.machineId.localeCompare(right.machineId)))
            .toEqual([...assignments].sort((left, right) => left.machineId.localeCompare(right.machineId)));
        expect(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(JSON.parse(converted!.templateCiphertext))).toEqual(convertedRecipe);
        if (placement === "plural") {
            await expect(reconcileAutomationDefinition({ accountId: account.id, automationId: retained.id,
                input: { ...input, expectedTemplateVersion: 2, executionRecipe: currentRecipe(3),
                    assignments: assignments.map((assignment) => ({ ...assignment, priority: assignment.priority + 1 })) },
            })).rejects.toBeInstanceOf(AutomationValidationError);
            await expect(getAutomation({ accountId: account.id, automationId: retained.id }))
                .resolves.toMatchObject({ enabled: true, templateVersion: 2, templateCiphertext: converted!.templateCiphertext });
        }
    });

    it("recovers a legacy encrypted new-Session template through the existing templateVersion CAS", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const retained = await db.automation.create({ data: {
            accountId: account.id, name: "Recoverable predecessor", enabled: false,
            targetType: "new_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_ENCRYPTED, templateVersion: 1,
        } });
        const recovered = await updateAutomation({ accountId: account.id, automationId: retained.id,
            expectedTemplateVersion: 1, input: { executionRecipe: currentRecipe(2) } });
        expect(recovered).toMatchObject({ templateVersion: 2 });
        expect(JSON.parse(recovered!.templateCiphertext)).toMatchObject({ workflow: { t: "plain" } });
        await expect(updateAutomation({ accountId: account.id, automationId: retained.id,
            expectedTemplateVersion: 1, input: { executionRecipe: currentRecipe(2) } }))
            .rejects.toMatchObject({ name: "AutomationTemplateMutationConflictError" });
        await expect(getAutomation({ accountId: account.id, automationId: retained.id }))
            .resolves.toMatchObject({ templateVersion: 2, templateCiphertext: recovered!.templateCiphertext });
    });

    it("recovers an opaque predecessor through authenticated inventory and the canonical v3 PATCH", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const retained = await db.automation.create({ data: {
            accountId: account.id, name: "HTTP recovery", enabled: false,
            targetType: "new_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_ENCRYPTED, templateVersion: 1,
        } });
        await withAuthenticatedTestApp((app) => {
            registerAutomationV3Routes(app);
            registerAccountEncryptionMigrateRoutes(app);
        }, async (app) => {
            const headers = { "x-test-user-id": account.id };
            const inventory = await app.inject({ method: "GET", headers,
                url: "/v1/account/encryption/migrate/automations/inventory" });
            expect(inventory.statusCode, inventory.body).toBe(200);
            expect(inventory.json().templates).toEqual([expect.objectContaining({
                automationId: retained.id, expectedTemplateVersion: 1,
                templateCiphertext: AUTOMATION_TEMPLATE_V02_ENCRYPTED,
            })]);
            const detail = await app.inject({ method: "GET", headers, url: `/v3/automations/${retained.id}` });
            expect(detail.statusCode).toBe(409);
            expect(detail.json()).toEqual({ error: "automation_stored_content_unavailable" });
            const patch = { expectedTemplateVersion: inventory.json().templates[0].expectedTemplateVersion,
                templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN };
            const malformed = await app.inject({ method: "PATCH", headers,
                url: `/v3/automations/${retained.id}`, payload: { ...patch, templateCiphertext: JSON.stringify({
                    kind: "happier_automation_template_plain_v1", payload: { arbitrary: "not an Automation template" },
                }) } });
            expect(malformed.statusCode).toBe(400);
            for (const privateOrWrongTarget of [
                { sessionEncryptionKeyBase64: "" }, { sessionEncryptionVariant: "dataKey" },
                { sessionEncryptionMode: "e2ee" }, { existingSessionId: "retarget" },
            ]) {
                const invalid = await app.inject({ method: "PATCH", headers,
                    url: `/v3/automations/${retained.id}`, payload: { ...patch, templateCiphertext: JSON.stringify({
                        kind: "happier_automation_template_plain_v1",
                        payload: { ...JSON.parse(AUTOMATION_TEMPLATE_V02_PLAIN).payload, ...privateOrWrongTarget },
                    }) } });
                expect(invalid.statusCode).toBe(400);
            }
            const mixed = await app.inject({ method: "PATCH", headers,
                url: `/v3/automations/${retained.id}`, payload: { ...patch, executionRecipe: currentRecipe(2) } });
            expect(mixed.statusCode).toBe(400);
            const recovered = await app.inject({ method: "PATCH", headers,
                url: `/v3/automations/${retained.id}`, payload: patch });
            expect(recovered.statusCode, recovered.body).toBe(200);
            expect(recovered.json()).toMatchObject({ id: retained.id, templateVersion: 2 });
            expect(recovered.json().templateCiphertext).toBe(AUTOMATION_TEMPLATE_V02_PLAIN);
            const stale = await app.inject({ method: "PATCH", headers,
                url: `/v3/automations/${retained.id}`, payload: patch });
            expect(stale.statusCode).toBe(409);
            expect(stale.json()).toEqual({ error: "automation_template_version_conflict" });
            const reloaded = await db.automation.findUniqueOrThrow({ where: { id: retained.id } });
            expect(reloaded.templateVersion).toBe(2);
            expect(reloaded).toMatchObject({ targetType: "new_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_PLAIN });
            const strict = await db.automation.create({ data: {
                accountId: account.id, name: "Current recipe", enabled: false, targetType: "new_session",
                templateCiphertext: JSON.stringify(historicalRecipe(1)), templateVersion: 1,
            } });
            const downgrade = await app.inject({ method: "PATCH", headers,
                url: `/v3/automations/${strict.id}`, payload: patch });
            expect(downgrade.statusCode).toBe(400);
            await expect(db.automation.findUniqueOrThrow({ where: { id: strict.id } }))
                .resolves.toMatchObject({ templateCiphertext: JSON.stringify(historicalRecipe(1)), templateVersion: 1 });
        });
    });

    it("keeps the exact retained E2EE-Session template during the Account transition", async () => {
        const account = await db.account.create({ data: {
            encryptionMode: "e2ee", ...createSignedAccountContentBinding(),
        } });
        await db.session.create({ data: {
            id: "session-old", accountId: account.id, tag: randomUUID(),
            metadata: "opaque-retained-e2ee-metadata", encryptionMode: "e2ee",
        } });
        const retained = await createAutomation({ accountId: account.id, input: {
            name: "Retained during transition", enabled: false, schedule: { kind: "manual" },
            targetType: "existing_session", templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
            legacyTemplateEnvelopeAdmission: readLegacyExistingSessionTemplateAdmission(
                AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, "existing_session"),
        } });
        const directive = { action: "migrate" as const, templates: [{
            automationId: retained.id, expectedTemplateVersion: retained.templateVersion,
            templateCiphertext: retained.templateCiphertext, triggerDefinitionEnvelopes: [],
        }], runs: [] };
        await expect(inTx(async (tx) => migrateAutomationAccountEncryptionInTx({
            tx, accountId: account.id, toMode: "plain", directive,
        }))).resolves.toEqual({ status: "applied" });
        await expect(db.automation.findUniqueOrThrow({ where: { id: retained.id } }))
            .resolves.toMatchObject({ templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED, templateVersion: 2 });
        await expect(db.session.findUniqueOrThrow({ where: { id: "session-old" } }))
            .resolves.toMatchObject({ encryptionMode: "e2ee" });
    });

    it("selects only saved Account cleanup bodies when a Session retains the same source", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: "{}" } });
        const source = randomUUID();
        const savedId = randomUUID();
        await db.automation.createMany({ data: [
            { id: savedId, accountId: account.id, name: "Saved cleanup", workflowDefinitionId: source, templateCiphertext: "{}" },
            { id: randomUUID(), accountId: account.id, name: "Session", scopeSessionId: session.id,
                workflowDefinitionId: source, templateCiphertext: "{}" },
            { id: randomUUID(), accountId: account.id, name: "Inline", templateCiphertext: "{}" },
            { id: randomUUID(), accountId: other.id, name: "Other Account", workflowDefinitionId: source, templateCiphertext: "{}" },
        ] });
        const selected = await listAutomationDefinitionsPage({ accountId: account.id,
            scope: "account_saved", workflowDefinitionIds: [source], details: true });
        expect(selected.automations).toHaveLength(1);
        expect(selected.automations.map(row => row.id)).toEqual([savedId]);
    });

    it("persists workflow trigger references and session scope through create, patch and reconciliation", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = await seedExecutionMachine(account.id);
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", agentState: "{}",
        } });
        const automation = await createAutomation({ accountId: account.id, input: {
            automationId: randomUUID(), name: "Scoped workflow", enabled: true,
            workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id,
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                v: 2, templateVersion: 1, triggerEvidence: null,
                workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
            }),
            assignments: [{ machineId }], triggers: [],
        } });
        expect(automation).toMatchObject({
            workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id,
        });
        await expect(createAutomation({ accountId: account.id, input: {
            automationId: automation.id, name: automation.name, enabled: true,
            workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id,
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(JSON.parse(automation.templateCiphertext)), assignments: [{ machineId }], triggers: [],
        } })).resolves.toMatchObject({ id: automation.id });
        await expect(createAutomation({ accountId: account.id, input: {
            automationId: automation.id, name: automation.name, enabled: true,
            workflowDefinitionId: "builtin:review-converge", scopeSessionId: session.id,
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(JSON.parse(automation.templateCiphertext)), assignments: [{ machineId }], triggers: [],
        } })).rejects.toBeInstanceOf(AutomationDefinitionCreateConflictError);
        expect((await listAutomationDefinitionsPage({
            accountId: account.id, workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id,
        })).automations.map((item) => item.id)).toEqual([automation.id]);
        expect((await listAutomationDefinitionsPage({ accountId: account.id, scope: "account_inline" })).automations).toEqual([]);
        const patched = await updateAutomation({ accountId: account.id, automationId: automation.id,
            input: { workflowDefinitionId: "builtin:review-converge", scopeSessionId: null },
        });
        expect(patched).toMatchObject({ workflowDefinitionId: "builtin:review-converge", scopeSessionId: null });
        const reconciled = await reconcileAutomationDefinition({
            accountId: account.id, automationId: automation.id, input: {
                expectedTemplateVersion: automation.templateVersion,
                name: automation.name, description: null, enabled: true,
                workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id,
                assignments: [{ machineId }], triggers: [], removedTriggers: [],
            },
        });
        expect(reconciled).toMatchObject({ workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id });
        await expect(updateAutomation({ accountId: account.id, automationId: automation.id,
            input: { assignments: [{ machineId }, { machineId: await seedExecutionMachine(account.id) }] },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        const foreignAccount = await db.account.create({ data: { encryptionMode: "plain" } });
        const foreignSession = await db.session.create({ data: {
            accountId: foreignAccount.id, tag: randomUUID(), metadata: "{}", agentState: "{}",
        } });
        await expect(updateAutomation({ accountId: account.id, automationId: automation.id,
            input: { scopeSessionId: foreignSession.id },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        await withAuthenticatedTestApp(registerAutomationV3Routes, async (app) => {
            const headers = { "x-test-user-id": account.id };
            const response = await app.inject({ method: "POST", url: "/v3/automations", headers, payload: {
                automationId: randomUUID(), name: "HTTP trigger", enabled: true,
                workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id,
                executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(JSON.parse(automation.templateCiphertext)),
                assignments: [{ machineId }], triggers: [],
            } });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ workflowDefinitionId: "builtin:keep-going", scopeSessionId: session.id });
            const listed = await app.inject({ method: "GET", url: `/v3/automations?scopeSessionId=${session.id}`, headers });
            expect(listed.statusCode).toBe(200);
            expect(listed.json().automations).toHaveLength(2);
            const patchedResponse = await app.inject({ method: "PATCH", url: `/v3/automations/${response.json().id}`,
                headers, payload: { expectedTemplateVersion: 1, scopeSessionId: null, workflowDefinitionId: "builtin:review-converge" },
            });
            expect(patchedResponse.statusCode).toBe(200);
            expect(patchedResponse.json()).toMatchObject({ workflowDefinitionId: "builtin:review-converge", scopeSessionId: null });
        });
    });

    it.each(["prComment", "ciFailed"] as const)("persists scoped %s selectors through CRUD without Event routing", async (kind) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = await seedExecutionMachine(account.id);
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", agentState: "{}",
        } });
        const automation = await createAutomation({ accountId: account.id, input: {
            automationId: randomUUID(), name: "PR trigger", enabled: true,
            scopeSessionId: session.id, workflowDefinitionId: null,
            executionRecipe: workflowRecipe(1, machineId), assignments: [{ machineId }], triggers: [],
        } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const trigger = AutomationTriggerDefinitionInputSchema.parse({
            kind, enabled: true, pullRequest: { repository: "owner/repo", number: 42 },
            defaultApprovalProfileId: kind === "prComment" ? "profile:private-pr" : null,
        });
        const write = () => createAutomationTrigger({ accountId: account.id,
            automationId: automation.id, triggerId, trigger });
        const created = await write();
        if (!created) throw new Error("Missing created Automation");
        expect(created.triggers[0]).toMatchObject({ kind, sourceSessionId: session.id,
            eventPluginId: null, eventLocalId: null, sourceSelectorId: null });
        await expect(write()).resolves.toMatchObject({ id: automation.id });
        await expect(updateAutomation({ accountId: account.id, automationId: automation.id,
            input: { scopeSessionId: null } })).rejects.toBeInstanceOf(AutomationValidationError);
        const paused = await updateAutomationTrigger({ accountId: account.id, automationId: automation.id,
            triggerId, expectedRevision: 0, enabled: false });
        if (!paused) throw new Error("Missing paused Automation");
        const stored = paused.triggers[0];
        const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "plain",
            binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 1, triggerKind: kind },
            envelope: JSON.parse(stored.definitionEnvelope!),
        });
        expect(opened.kind).toBe("available");
        if (opened.kind !== "available") throw new Error("PR selection unavailable");
        expect(AutomationPullRequestTriggerSchema.parse(opened.definition)).toEqual({ kind,
            pullRequest: { repository: "owner/repo", number: 42 },
            defaultApprovalProfileId: kind === "prComment" ? "profile:private-pr" : null });
        await deleteAutomationTrigger({ accountId: account.id, automationId: automation.id, triggerId, expectedRevision: 1 });
        expect((await getAutomation({ accountId: account.id, automationId: automation.id }))?.triggers).toEqual([]);
    });

    it("keeps encrypted PR selection opaque and requires a resealed enablement revision", async () => {
        const account = await db.account.create({ data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() } });
        const machineId = await seedExecutionMachine(account.id);
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", agentState: "{}",
        } });
        const automation = await createAutomation({ accountId: account.id, input: {
            automationId: randomUUID(), name: "Private PR", enabled: true, scopeSessionId: session.id,
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ ...workflowRecipe(1, machineId),
                workflow: { t: "encrypted", c: "opaque-workflow-context" } }),
            assignments: [{ machineId }], triggers: [],
        } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee",
            material: { type: "legacy", secret: new Uint8Array(32).fill(7) } }).material;
        const envelope = (triggerRevision: number) => sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: "e2ee", writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, randomBytes: (length) => new Uint8Array(length).fill(1),
            binding: { v: 1, automationId: automation.id, triggerId, triggerRevision, triggerKind: "prComment" },
            definition: { kind: "prComment", pullRequest: { repository: "private/repo", number: 42 } },
        });
        const trigger = AutomationTriggerDefinitionInputSchema.parse({ kind: "prComment", enabled: true,
            triggerDefinitionEnvelope: envelope(0) });
        const created = await createAutomationTrigger({ accountId: account.id, automationId: automation.id, triggerId, trigger });
        expect(created?.triggers[0]?.definitionEnvelope).not.toContain("private/repo");
        await expect(updateAutomationTrigger({ accountId: account.id, automationId: automation.id,
            triggerId, expectedRevision: 0, enabled: false })).rejects.toBeInstanceOf(AutomationValidationError);
        const paused = await updateAutomationTrigger({ accountId: account.id, automationId: automation.id,
            triggerId, expectedRevision: 0, enabled: false,
            triggerDefinitionEnvelope: AutomationEncryptedTriggerDefinitionEnvelopeV1Schema.parse(envelope(1)),
        });
        expect(paused?.triggers[0]).toMatchObject({ kind: "prComment", revision: 1, enabled: false, sourceSessionId: session.id });
        const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: "e2ee", material,
            binding: { v: 1, automationId: automation.id, triggerId, triggerRevision: 1, triggerKind: "prComment" },
            envelope: JSON.parse(paused!.triggers[0]!.definitionEnvelope!),
        });
        expect(opened).toMatchObject({ kind: "available", definition: { kind: "prComment", pullRequest: { repository: "private/repo", number: 42 } } });
    });

    it.each(["plain", "e2ee", "legacy"] as const)("advances the exposed revision on recipe-free trigger changes (%s)", async (mode) => {
        const account = await db.account.create({ data: {
            encryptionMode: mode === "e2ee" ? "e2ee" : "plain",
            ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}),
        } });
        const machineId = await seedExecutionMachine(account.id);
        const common = {
            name: "Versioned trigger set", enabled: false,
            assignments: [{ machineId }],
        };
        const automation = await createAutomation({ accountId: account.id, input: mode === "legacy"
                ? { ...common, schedule: { kind: "interval", everyMs: 60_000 }, targetType: "new_session", templateCiphertext: JSON.stringify({ kind: "happier_automation_template_plain_v1", payload: { prompt: "Retained prompt" } }) }
                : { ...common, automationId: randomUUID(), triggers: [triggerInput(intervalTrigger(60_000))], executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                    ...workflowRecipe(1, "unused"),
                    ...(mode === "e2ee" ? { workflow: { t: "encrypted", c: "unavailable-private-context" } } : {}),
                }) },
        });
        const removed = await reconcileAutomationDefinition({ accountId: account.id, automationId: automation.id, input: {
            expectedTemplateVersion: automation.templateVersion, name: automation.name, description: null, enabled: false,
            assignments: [{ machineId }], triggers: [], removedTriggers: [{
                triggerId: AutomationTriggerIdSchema.parse(automation.triggers[0]!.id), expectedRevision: automation.triggers[0]!.revision,
            }],
        } });
        expect(removed!.templateVersion).toBeGreaterThan(automation.templateVersion);
        expect(removed!.triggers).toEqual([]);
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const added = await reconcileAutomationDefinition({ accountId: account.id, automationId: automation.id, input: {
            expectedTemplateVersion: removed!.templateVersion, name: automation.name, description: null, enabled: false,
            assignments: [{ machineId }], triggers: [{ kind: "new", triggerId, trigger: intervalTrigger(60_000) }], removedTriggers: [],
        } });
        expect(added!.templateVersion).toBeGreaterThan(removed!.templateVersion);
        const disabled = await reconcileAutomationDefinition({ accountId: account.id, automationId: automation.id, input: {
            expectedTemplateVersion: added!.templateVersion, name: automation.name, description: null, enabled: false,
            assignments: [{ machineId }], triggers: [{ kind: "existing", triggerId, expectedRevision: added!.triggers[0]!.revision, enabled: false }], removedTriggers: [],
        } });
        expect(disabled!.templateVersion).toBeGreaterThan(added!.templateVersion);
        if (mode === "legacy") {
            expect(disabled!.templateCiphertext).toBe(automation.templateCiphertext);
        } else {
            const before = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(JSON.parse(automation.templateCiphertext));
            const after = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(JSON.parse(disabled!.templateCiphertext));
            expect(after.templateVersion).toBe(disabled!.templateVersion);
            expect(after.workflow).toEqual(before.workflow);
        }
    });

    it("advances the same revision through individual trigger mutations", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = await createAutomation({ accountId: account.id, input: {
            automationId: randomUUID(), name: "Individual mutations", enabled: false,
            executionRecipe: currentRecipe(1), triggers: [],
        } });
        const triggerId = randomUUID();
        const added = await createAutomationTrigger({ accountId: account.id, automationId: automation.id, triggerId, trigger: intervalTrigger(60_000) });
        expect(added!.templateVersion).toBeGreaterThan(automation.templateVersion);
        const changed = await updateAutomationTrigger({ accountId: account.id, automationId: automation.id, triggerId,
            expectedRevision: added!.triggers[0]!.revision, enabled: false });
        expect(changed!.templateVersion).toBeGreaterThan(added!.templateVersion);
        const removed = await deleteAutomationTrigger({ accountId: account.id, automationId: automation.id, triggerId,
            expectedRevision: changed!.triggers[0]!.revision });
        expect(removed!.templateVersion).toBeGreaterThan(changed!.templateVersion);
        const after = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse(JSON.parse(removed!.templateCiphertext));
        expect(after).toEqual({ ...currentRecipe(1), templateVersion: removed!.templateVersion });
    });

    it("does not resurrect a removed trigger when the UI store receives a delayed pre-removal list", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = await seedExecutionMachine(account.id);
        const automation = await createAutomation({ accountId: account.id, input: {
            automationId: randomUUID(), name: "Missing source", enabled: true,
            workflowDefinitionId: "builtin:keep-going",
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1,
                workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } }, triggerEvidence: null }),
            assignments: [{ machineId }], triggers: [triggerInput(intervalTrigger(60_000))],
        } });
        type TriggerState = ReturnType<typeof createAutomationsDomain> & ReturnType<typeof createWorkflowRunsDomain>
            & { profileScope: { serverId: string; accountId: string } };
        // Zustand belongs to UI; resolve its real external module there, with the store's domain types retained below.
        const uiRequire = createRequire(new URL("../../../../ui/package.json", import.meta.url));
        const { createStore } = await import(uiRequire.resolve("zustand/vanilla"));
        const store: { getState(): TriggerState } = createStore((set: StoreSet<TriggerState>, get: StoreGet<TriggerState>) => ({
            profileScope: { serverId: "automation-crud-home", accountId: account.id },
            ...createWorkflowRunsDomain({ set, get }),
            ...createAutomationsDomain({ set, get }),
        }));
        await withAuthenticatedTestApp(registerAutomationV3Routes, async (app) => {
            const headers = { "x-test-user-id": account.id };
            const read = async () => {
                const response = await app.inject({ method: "GET", url: `/v3/automations/${automation.id}`, headers });
                expect(response.statusCode).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json());
            };
            const actions = createWorkflowTriggerActions({
                automations: {
                    get: read,
                    list: async () => ({ automations: [await read()], nextCursor: null }),
                    listDetails: async input => {
                        const response = await app.inject({ method: "POST", url: "/v3/automations/query", headers,
                            payload: { ...input, details: true } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    reconcile: async (id, input) => {
                        const response = await app.inject({ method: "PUT", url: `/v3/automations/${id}`, headers, payload: input });
                        expect(response.statusCode).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                    create: async () => { throw new Error("Unexpected create"); },
                    delete: async () => { throw new Error("Unexpected delete"); },
                },
                newId: () => { throw new Error("Unexpected identity allocation"); },
                openContext: async () => { throw Object.assign(new Error("source_unavailable"), { code: "source_unavailable" }); },
                sealContext: async () => { throw new Error("Removal must preserve opaque content"); },
                resolveWorkflow: async () => { throw new Error("Removal must not resolve the source"); },
            });
            const delayed = await actions.list({ workflow: "builtin:keep-going" });
            const queryKey = "workflow:builtin:keep-going";
            store.getState().applyWorkflowTriggerSetPage({ queryKey, sets: delayed.sets });
            const removed = await actions.remove(WorkflowTriggerRemoveRequestV1Schema.parse({ automationId: automation.id, triggerId: automation.triggers[0]!.id }));
            store.getState().upsertWorkflowTriggerSet({ queryKey, set: removed.set });
            store.getState().applyWorkflowTriggerSetPage({ queryKey, sets: delayed.sets });
            expect(store.getState().workflowTriggerSetsById[automation.id]!.triggers).toEqual([]);
            expect(removed.set.revision).toBeGreaterThan(delayed.sets[0]!.revision);
            expect((await read()).triggers).toEqual([]);
        });
    });

    it("accepts zero or many automatic triggers with independent state", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const executionMachineId = await seedExecutionMachine(account.id);
        const directOnly = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Direct only",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: executionMachineId }],
                triggers: [],
            },
        });
        expect(directOnly.triggers).toEqual([]);

        const scheduled = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Two independent schedules",
                enabled: false,
                executionRecipe: currentRecipe(1),
                triggers: [
                    triggerInput(intervalTrigger(60_000)),
                    triggerInput(intervalTrigger(120_000, false)),
                ],
            },
        });
        expect(scheduled.triggers).toHaveLength(2);
        expect(scheduled.triggers.find((trigger) => trigger.everyMs === 60_000)).toMatchObject({
            kind: "schedule", enabled: true, revision: 0, everyMs: 60_000,
        });
        expect(scheduled.triggers.find((trigger) => trigger.everyMs === 120_000)).toMatchObject({
            kind: "schedule", enabled: false, revision: 0, everyMs: 120_000,
        });
        expect(scheduled.triggers[0]!.id).not.toBe(scheduled.triggers[1]!.id);
    });

    it("publishes independent concurrent trigger revisions through HTTP and rejects a mis-bound trigger", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": account.id };
            const create = await app.inject({ method: "POST", url: "/v3/automations", headers, payload: {
                automationId: randomUUID(), name: "Concurrent trigger edits", enabled: false,
                executionRecipe: currentRecipe(1), assignments: [],
                triggers: [triggerInput(intervalTrigger(60_000, false)), triggerInput(intervalTrigger(120_000, false))],
            } });
            expect(create.statusCode, create.body).toBe(200);
            const definition = AutomationDefinitionDetailSchema.parse(create.json());
            const responses = await Promise.all(definition.triggers.map(trigger => app.inject({
                method: "PATCH", url: `/v3/automations/${definition.id}/triggers`, headers,
                payload: { triggerId: trigger.id, expectedRevision: trigger.revision, enabled: true },
            })));
            const updates = responses.map(response => {
                expect(response.statusCode, response.body).toBe(200);
                return AutomationDefinitionDetailSchema.parse(response.json());
            });
            expect(updates.map(update => update.templateVersion).sort()).toEqual([2, 3]);
            const read = await app.inject({ method: "GET", url: `/v3/automations/${definition.id}`, headers });
            expect(read.statusCode, read.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(read.json())).toMatchObject({
                templateVersion: 3, triggers: definition.triggers.map(trigger => ({ id: trigger.id, revision: 1, enabled: true })),
            });
            const stale = await app.inject({ method: "PATCH", url: `/v3/automations/${definition.id}/triggers`, headers,
                payload: { triggerId: definition.triggers[0]!.id, expectedRevision: 0, enabled: false } });
            expect(stale.statusCode).toBe(409);
            expect(stale.json()).toEqual({ error: "automation_trigger_revision_conflict" });

            const other = await createAutomation({ accountId: account.id, input: {
                automationId: randomUUID(), name: "Other definition", enabled: false,
                executionRecipe: currentRecipe(1), assignments: [], triggers: [],
            } });
            const misBound = await app.inject({ method: "PATCH", url: `/v3/automations/${other.id}/triggers`, headers,
                payload: { triggerId: definition.triggers[0]!.id, expectedRevision: 1, enabled: false } });
            expect(misBound.statusCode).toBe(404);
            expect(misBound.json()).toEqual({ error: "automation_not_found" });
            expect((await getAutomation({ accountId: account.id, automationId: other.id }))?.templateVersion).toBe(1);
            expect((await getAutomation({ accountId: account.id, automationId: definition.id }))?.templateVersion).toBe(3);
        });
    });

    it.each(["plain", "e2ee"] as const)("rejoins the first mapped Workflow inputs on manual admission (%s)", async mode => {
        const account = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}) } });
        const machineId = await seedExecutionMachine(account.id);
        const recipe = workflowRecipe(1, machineId);
        const context = AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.t === "plain" ? recipe.workflow.v : null);
        if (!context.inlineDefinition) throw new Error("Missing inline fixture");
        const savedContext = {
            ...context, inputs: { kept: "default constant" },
            inlineDefinition: { ...context.inlineDefinition, inputs: [
                { name: "observed", valueType: "number", required: true },
                { name: "limit", valueType: "number", required: true },
                { name: "day", valueType: "json", required: true },
                { name: "chart", valueType: "json", required: true },
                { name: "kept", valueType: "string", required: true },
            ] },
        };
        const material = mode === "e2ee" ? createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: mode,
            material: { type: "legacy", secret: randomBytes(32) } }) : null;
        const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
        const encryption = material ? { kind: "available", witness: { mode: "e2ee", version: 1,
            contentKeyFingerprint: "manual-workflow-input-test" }, material, writePolicy } as const
            : { kind: "available", witness: { mode: "plain", version: 1, contentKeyFingerprint: null } } as const;
        const automation = await createAutomation({ accountId: account.id, input: {
            automationId: randomUUID(), name: "Mapped Workflow start", enabled: true,
            executionRecipe: AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
                ...recipe, workflow: material ? { t: "encrypted", c: sealAccountScopedBlobCiphertext({
                    kind: "automation_template_payload", material: material.material, writePolicy,
                    payload: savedContext, randomBytes,
                }) } : { t: "plain", v: savedContext },
            }),
            assignments: [{ machineId }], triggers: [],
        } });
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const url = `/v3/automations/${automation.id}`;
            const headers = { "x-test-user-id": account.id };
            const unused = async (): Promise<never> => { throw new Error("Unexpected Automation operation"); };
            const owner = createAccountWorkflowTriggerActions({
                resolveEncryption: async () => encryption, randomBytes, newId: randomUUID, resolveWorkflow: unused,
                automations: {
                    list: unused, listDetails: unused, reconcile: unused, delete: unused, create: unused,
                    get: async () => AutomationDefinitionDetailSchema.parse((await app.inject({ method: "GET", url, headers })).json()),
                    runNow: async (_id, options) => {
                        const { idempotencyKey, workflowDefinition } = options ?? {};
                        if (mode === "e2ee") expect(workflowDefinition).toMatchObject({ envelope: { t: "encrypted" } });
                        const response = await app.inject({ method: "POST", url: `${url}/run-now`,
                            headers: { ...headers, "idempotency-key": idempotencyKey },
                            payload: { workflowDefinition } });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationV3RunMutationResponseSchema.parse(response.json());
                    },
                },
            });
            const start = { automationId: automation.id, idempotencyKey: randomUUID() };
            const workflowInputs = { observed: 4, limit: 4.5, day: { from: 1, to: 2 }, chart: { artifactId: "saved-chart" } };
            expect(WorkflowTriggerRunNowRequestV1Schema.safeParse({ ...start, workflowInputs }).success).toBe(false);
            expect(WorkflowTriggerRunNowRequestV1Schema.safeParse(start).success).toBe(true);
            const caller = { surface: "ui", authority: "present_user" } as const;
            await expect(owner.runNow(start, { ...caller, workflowRunNowInputs: { removed: 1 } })).rejects.toMatchObject({
                code: "invalid_input", details: { issues: [{ code: "invalid_input", path: "/inputs/removed" }] },
            });
            if (mode === "plain") {
                const rejected = await app.inject({ method: "POST", url: `${url}/run-now`,
                    headers: { ...headers, "idempotency-key": randomUUID() },
                    payload: { workflowDefinition: { templateVersion: 1,
                        envelope: { t: "plain", v: { ...savedContext, workspace: { directory: "/tmp/other" } } },
                    } } });
                expect(rejected.statusCode, rejected.body).toBe(400);
            }
            const first = await owner.runNow(start, { ...caller, workflowRunNowInputs: workflowInputs });
            const replay = await owner.runNow(start, { ...caller, workflowRunNowInputs: { ...workflowInputs, observed: 90 } });
            expect(replay).toEqual(first);
            const rows = await db.automationRun.findMany({ where: { automationId: automation.id }, select: {
                triggerEvidenceEnvelope: true, executionInputEnvelope: true,
            } });
            expect(rows).toHaveLength(1);
            expect(rows[0]!.triggerEvidenceEnvelope).toBeNull();
            const envelope = JSON.parse(rows[0]!.executionInputEnvelope!);
            const definition = material ? openAccountScopedBlobCiphertext({
                kind: "automation_template_payload", ciphertext: envelope.c, material: material.material,
            })?.value : envelope.v;
            expect(definition).toEqual({ ...savedContext, inputs: { ...savedContext.inputs, ...workflowInputs } });
        });
    });

    it("requires workflow occurrence evidence exactly for private-input causes", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const machineId = await seedExecutionMachine(account.id);
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Workflow evidence",
                enabled: true,
                executionRecipe: workflowRecipe(1, machineId),
                assignments: [{ machineId }],
                triggers: [],
            },
        });

        const missingConversationEvidence = await inTx(async (tx) => await admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: created.id,
            now: new Date(),
            cause: {
                kind: "conversation",
                occurrenceKey: AutomationOccurrenceKeyV1Schema.parse(
                    "izTbwsBetNfiXUjv6s6CRWsWzudgvK6AwVf1KjwueHs",
                ),
                occurredAt: Date.now(),
            },
        }));
        expect(missingConversationEvidence).toEqual({ kind: "ineligible", reason: "definitionInvalid" });

        const authoredManualEvidence = await inTx(async (tx) => await admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: created.id,
            now: new Date(),
            cause: { kind: "manual", invokedAt: Date.now() },
            executionTriggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: { input: "forged" } }),
        }));
        expect(authoredManualEvidence).toEqual({ kind: "ineligible", reason: "definitionInvalid" });
        await expect(db.automationRun.count({ where: { automationId: created.id } })).resolves.toBe(0);
    });

    it("does not admit workflow recipes while the canonical workflow feature is disabled", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const machineId = await seedExecutionMachine(account.id);
        const workflow = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(), name: "Workflow", enabled: true,
                executionRecipe: workflowRecipe(1, machineId), assignments: [{ machineId }], triggers: [],
            },
        });
        harness.resetEnv({ HAPPIER_FEATURE_WORKFLOWS__ENABLED: "0" });
        const workflowAdmission = await inTx(async (tx) => await admitAutomationRunTx({
                tx, accountId: account.id, automationId: workflow.id, now: new Date(),
                cause: { kind: "manual", invokedAt: Date.now() },
            }));

        expect(workflowAdmission).toEqual({ kind: "ineligible", reason: "featureDisabled" });
        await expect(runAutomationNow({
            accountId: account.id,
            automationId: workflow.id,
        })).rejects.toMatchObject({ code: "feature_disabled" });
        await expect(db.automationRun.count({ where: { automationId: workflow.id } })).resolves.toBe(0);
    });

    it("advances Event catalog truth when an already-disabled trigger or Automation is deleted", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const createDisabledDefinition = async (name: string) => await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name,
                enabled: false,
                executionRecipe: currentRecipe(1),
                assignments: [],
                triggers: [],
            },
        });
        const triggerDeletion = await createDisabledDefinition("disabled trigger deletion");
        const trigger = await seedPluginEventTriggerWithStatus(triggerDeletion.id, "disabled-trigger");
        await db.automationTrigger.update({
            where: { id: trigger.id },
            data: { enabled: false },
        });
        const automationDeletion = await createDisabledDefinition("disabled Automation deletion");
        const secondTrigger = await seedPluginEventTriggerWithStatus(
            automationDeletion.id,
            "disabled-automation",
        );
        await db.automationTrigger.update({
            where: { id: secondTrigger.id },
            data: { enabled: false },
        });
        const reconciliationDeletion = await createDisabledDefinition("disabled reconciliation deletion");
        const thirdTrigger = await seedPluginEventTriggerWithStatus(
            reconciliationDeletion.id,
            "disabled-reconciliation",
        );
        await db.automationTrigger.update({
            where: { id: thirdTrigger.id },
            data: { enabled: false },
        });

        await deleteAutomationTrigger({
            accountId: account.id,
            automationId: triggerDeletion.id,
            triggerId: trigger.id,
            expectedRevision: trigger.revision,
        });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 1n });

        await expect(deleteAutomation({
            accountId: account.id,
            automationId: automationDeletion.id,
        })).resolves.toEqual({ removedRevision: automationDeletion.templateVersion });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 2n });

        await reconcileAutomationDefinition({
            accountId: account.id,
            automationId: reconciliationDeletion.id,
            input: {
                expectedTemplateVersion: reconciliationDeletion.templateVersion,
                name: reconciliationDeletion.name,
                description: reconciliationDeletion.description,
                enabled: false,
                assignments: [],
                triggers: [],
                removedTriggers: [{
                    triggerId: AutomationTriggerIdSchema.parse(thirdTrigger.id),
                    expectedRevision: thirdTrigger.revision,
                }],
            },
        });
        await expect(db.automationEventCatalogState.findUniqueOrThrow({
            where: { accountId: account.id },
            select: { eventSourceDefinitionsRevision: true },
        })).resolves.toEqual({ eventSourceDefinitionsRevision: 3n });
    });

    it("pages the ordinary V3 definition order by stable updatedAt/id keyset", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
        for (const id of ids) {
            await createAutomation({
                accountId: account.id,
                input: {
                    automationId: id,
                    name: id,
                    enabled: false,
                    executionRecipe: currentRecipe(1),
                    triggers: [],
                },
            });
        }
        const sameUpdatedAt = new Date("2026-08-29T10:00:00.000Z");
        await db.automation.updateMany({
            where: { id: { in: ids } },
            data: { updatedAt: sameUpdatedAt },
        });

        const first = await listAutomationDefinitionsPage({
            accountId: account.id,
            limit: 2,
        });
        expect(first.automations.map((automation) => automation.id)).toEqual(ids.slice(0, 2));
        expect(first.nextCursor).not.toBeNull();

        // Cursor progression is independent of the cursor row continuing to
        // exist; numeric offsets would skip the remaining definition here.
        await db.automation.update({
            where: { id: ids[1]! },
            data: { deletedAt: new Date("2026-08-29T10:01:00.000Z") },
        });
        const second = await listAutomationDefinitionsPage({
            accountId: account.id,
            limit: 2,
            cursor: first.nextCursor,
        });
        expect(second.automations.map((automation) => automation.id)).toEqual([ids[2]]);
        expect(second.nextCursor).toBeNull();

        await expect(listAutomationDefinitionsPage({
            accountId: account.id,
            cursor: "not-a-cursor",
        })).rejects.toThrow(AutomationValidationError);
    });

    it("keeps private trigger definition envelopes out of the list response and omits unused status relations from the read", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const automation = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "List read narrowing",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: await seedExecutionMachine(account.id) }],
                triggers: [triggerInput(intervalTrigger(60_000))],
            },
        });
        const privateEnvelope = JSON.stringify({
            v: 1,
            sourceInstanceId: "repository-private",
            displayLabel: "Private repository label",
            sourceConfig: { repositoryId: "repository-private" },
        });
        await db.automationTrigger.create({
            data: {
                automationId: automation.id,
                kind: "pluginEvent",
                eventPluginId: "happier.github",
                eventLocalId: "repository-pushed",
                sourceSelectorId: `selector-${randomUUID()}`,
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                watcherMachineId: "watcher-machine",
                watcherMachineInstallationId: "watcher-installation",
                watcherPluginId: "happier.github",
                watcherMaterializationId: "watcher-materialization",
                definitionEnvelope: privateEnvelope,
            },
            select: { id: true },
        });

        const { automations: listed } = await listAutomationDefinitionsPage({ accountId: account.id, details: true });
        const listedAutomation = listed.find((row) => row.id === automation.id);
        expect(listedAutomation).toBeDefined();
        const listedEventTrigger = listedAutomation!.triggers.find((trigger) => trigger.kind === "pluginEvent");
        expect(listedEventTrigger).toBeDefined();
        expect(listedEventTrigger!).not.toHaveProperty("eventSourceStatus");

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const response = await app.inject({ method: "POST", url: "/v3/automations/query",
                headers: { "x-test-user-id": account.id }, payload: {} });
            expect(response.statusCode, response.body).toBe(200);
            const page = AutomationDefinitionListResponseSchema.parse(response.json());
            const publicTrigger = page.automations.find(row => row.id === automation.id)?.triggers
                .find(trigger => trigger.kind === "pluginEvent");
            expect(publicTrigger).toBeDefined();
            expect(publicTrigger).not.toHaveProperty("triggerDefinitionEnvelope");
            expect(response.body).not.toContain("Private repository label");
        });

        const detail = await getAutomation({ accountId: account.id, automationId: automation.id });
        const detailEventTrigger = detail?.triggers.find((trigger) => trigger.kind === "pluginEvent");
        expect(detailEventTrigger).toBeDefined();
        expect(detailEventTrigger!).toHaveProperty("definitionEnvelope", privateEnvelope);
    });

    it.each(["trigger", "Automation"] as const)("saves a new trigger after deleting the old %s", async deletion => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const trigger = intervalTrigger(60_000);
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const headers = { "x-test-user-id": owner.id };
            const input = {
                automationId, name: "Assignment starter", description: null, enabled: false,
                executionRecipe: currentRecipe(1), assignments: [], triggers: [{ triggerId, trigger }],
            };
            const create = (payload: typeof input) => app.inject({ method: "POST", url: "/v3/automations", headers, payload });
            const resolve = (accountId: string) => app.inject({
                method: "POST", url: "/v3/automations/query", headers: { "x-test-user-id": accountId },
                payload: { successorTriggerId: triggerId },
            });
            const saved = await create(input);
            expect(saved.statusCode, saved.body).toBe(200);
            const scheduledAt = new Date();
            const recorded = await db.automationRun.create({ data: {
                automationId, triggerId, accountId: owner.id, state: "missed", scheduledAt, dueAt: scheduledAt,
                causeKind: "trigger", causeTriggerKind: "schedule", causeTriggerRevision: saved.json().triggers[0].revision,
                causeOccurredAt: scheduledAt, causeScheduledFor: scheduledAt, occurrenceKey: randomUUID(),
            } });
            const removed = await app.inject({
                method: "DELETE", headers,
                url: deletion === "trigger" ? `/v3/automations/${automationId}/triggers` : `/v3/automations/${automationId}`,
                ...(deletion === "trigger" ? { payload: { triggerId, expectedRevision: saved.json().triggers[0].revision } } : {}),
            });
            expect(removed.statusCode, removed.body).toBe(200);
            const stale = await create({ ...input, automationId: randomUUID() });
            expect(stale.statusCode, stale.body).toBe(409);
            const next = await resolve(owner.id);
            expect(next.statusCode, next.body).toBe(200);
            const replacement = AutomationTriggerIdSchema.parse(next.json().triggerId);
            expect(replacement).not.toBe(triggerId);
            expect((await resolve(other.id)).json()).toEqual({ triggerId });
            if (deletion === "trigger") {
                const expectedTemplateVersion: number = removed.json().templateVersion;
                const reconcile = (id: typeof triggerId) => app.inject({
                    method: "PUT", url: `/v3/automations/${automationId}`, headers,
                    payload: {
                        expectedTemplateVersion, name: input.name, description: null, enabled: false,
                        assignments: [], triggers: [{ kind: "new", triggerId: id, trigger }], removedTriggers: [],
                    },
                });
                const staleEdit = await reconcile(triggerId);
                expect(staleEdit.statusCode, staleEdit.body).toBe(409);
                const together = await Promise.all([reconcile(replacement), reconcile(replacement)]);
                expect(together.map(response => response.statusCode).sort()).toEqual([200, 409]);
            } else {
                const second = { ...input, automationId: randomUUID(), triggers: [{ triggerId: replacement, trigger }] };
                const together = await Promise.all([create(second), create(second)]);
                for (const response of together) expect(response.statusCode, response.body).toBe(200);
                const collision = await create({ ...second, automationId: randomUUID() });
                expect(collision.statusCode, collision.body).toBe(409);
            }
            expect((await resolve(owner.id)).json()).toEqual({ triggerId: replacement });
            expect(await db.automationRun.findUnique({ where: { id: recorded.id } })).toEqual(recorded);
            expect(await db.automationTrigger.count({ where: { id: replacement } })).toBe(1);
            expect(await db.automationTrigger.findUnique({ where: { id: triggerId } }))
                .toMatchObject({ automationId, enabled: false });
        });
    });

    it("rejoins an identical one-time Workflow create after its chosen time passes", async () => {
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(), encryptionMode: "plain",
        } });
        const machineId = await seedExecutionMachine(owner.id);
        const automationId = randomUUID();
        const triggerId = randomUUID();
        const now = Date.now();
        const payload = {
            automationId, name: "One-time Workflow", enabled: true,
            assignments: [{ machineId }], executionRecipe: workflowRecipe(1, machineId),
            triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true,
                schedule: { kind: "once", scheduledAt: now + 60_000 } } }],
        };
        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const create = () => app.inject({ method: "POST", url: "/v3/automations",
                headers: { "x-test-user-id": owner.id }, payload });
            vi.useFakeTimers({ toFake: ["Date"] });
            try {
                vi.setSystemTime(now);
                const created = await create();
                expect(created.statusCode, created.body).toBe(200);

                vi.setSystemTime(now + 61_000);
                const replayed = await create();
                expect(replayed.statusCode, replayed.body).toBe(200);
                expect(replayed.json()).toEqual(created.json());
                expect(await db.automationTrigger.count({ where: { automationId } })).toBe(1);
                expect(await db.automationRun.count({ where: { automationId } })).toBe(0);
            } finally {
                vi.useRealTimers();
            }
        });
    });

    it("rejoins an identical client-identified Automation create after response loss", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const automationId = randomUUID();
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const input = {
            automationId,
            name: "Response-loss Automation",
            description: null,
            enabled: false,
            executionRecipe: currentRecipe(1),
            assignments: [] as const,
            triggers: [{ triggerId, trigger: intervalTrigger(60_000) }],
        };

        const created = await createAutomation({ accountId: account.id, input });
        const rejoined = await createAutomation({ accountId: account.id, input });

        expect(rejoined.id).toBe(created.id);
        expect(rejoined.triggers).toHaveLength(1);
        await expect(db.automation.count({ where: { id: automationId } })).resolves.toBe(1);
        await expect(db.automationTrigger.count({ where: { id: triggerId } })).resolves.toBe(1);

        await expect(createAutomation({
            accountId: account.id,
            input: { ...input, name: "Conflicting Automation" },
        })).rejects.toBeInstanceOf(AutomationDefinitionCreateConflictError);
    });

    it("rejoins an identical client-identified trigger create after response loss", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Trigger response loss",
                enabled: false,
                executionRecipe: currentRecipe(1),
                triggers: [],
            },
        });
        const triggerId = randomUUID();
        const trigger = intervalTrigger(90_000, false);

        const first = await createAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId,
            trigger,
        });
        const rejoined = await createAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId,
            trigger,
        });

        expect(rejoined?.triggers).toEqual(first?.triggers);
        await expect(db.automationTrigger.count({ where: { id: triggerId } })).resolves.toBe(1);

        await expect(createAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId,
            trigger: intervalTrigger(120_000, false),
        })).rejects.toBeInstanceOf(AutomationTriggerCreateConflictError);
    });

    it.each(["patch", "reconcile", "trigger"] as const)(
        "leaves equal %s authoring without writes, publications or revision changes",
        async operation => {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const created = await createAutomation({ accountId: account.id, input: {
                automationId: randomUUID(), name: "Unchanged authoring", description: null,
                enabled: false, executionRecipe: currentRecipe(1), assignments: [],
                triggers: [triggerInput(intervalTrigger(60_000))],
            } });
            const trigger = created.triggers[0]!;
            const before = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } });
            const writes: string[] = [];
            // Observe actual database IO; normalization, admission and publication stay real.
            const restore = observeSqliteRequests({ before(request) {
                if (request.model?.startsWith("Automation") || request.model === "AccountChange") {
                    if (/^(create|update|delete|upsert)/u.test(request.action)) writes.push(`${request.model}.${request.action}`);
                }
            } });
            try {
                const unchanged = operation === "patch"
                    ? await updateAutomation({ accountId: account.id, automationId: created.id,
                        expectedTemplateVersion: created.templateVersion,
                        input: { name: created.name, description: created.description, enabled: created.enabled, assignments: [] } })
                    : operation === "trigger"
                        ? await updateAutomationTrigger({ accountId: account.id, automationId: created.id,
                            triggerId: trigger.id, expectedRevision: trigger.revision,
                            trigger: intervalTrigger(60_000) })
                        : await reconcileAutomationDefinition({ accountId: account.id, automationId: created.id, input: {
                            expectedTemplateVersion: created.templateVersion, name: created.name,
                            description: created.description, enabled: created.enabled, assignments: [], removedTriggers: [],
                            triggers: [{ kind: "existing", triggerId: trigger.id, expectedRevision: trigger.revision,
                                enabled: trigger.enabled, trigger: intervalTrigger(60_000) }],
                        } });
                expect(unchanged).toMatchObject({ id: created.id, templateVersion: created.templateVersion,
                    updatedAt: created.updatedAt, triggers: [{ id: trigger.id, revision: trigger.revision, updatedAt: trigger.updatedAt }] });
                expect(writes).toEqual([]);
                await expect(db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).resolves.toEqual(before);
            } finally { restore(); }
        },
    );

    it("preserves trigger identities, revisions, and next-run state across name and recipe edits", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Stable schedules",
                enabled: false,
                executionRecipe: currentRecipe(1),
                triggers: [
                    triggerInput(intervalTrigger(60_000)),
                    triggerInput(intervalTrigger(120_000)),
                ],
            },
        });
        const firstNextRunAt = new Date("2026-08-27T10:00:00.000Z");
        const secondNextRunAt = new Date("2026-08-27T11:00:00.000Z");
        const firstTrigger = created.triggers.find((trigger) => trigger.everyMs === 60_000)!;
        const secondTrigger = created.triggers.find((trigger) => trigger.everyMs === 120_000)!;
        await Promise.all([
            db.automationTrigger.update({
                where: { id: firstTrigger.id }, data: { nextRunAt: firstNextRunAt },
            }),
            db.automationTrigger.update({
                where: { id: secondTrigger.id }, data: { nextRunAt: secondNextRunAt },
            }),
        ]);

        const renamed = await updateAutomation({
            accountId: account.id,
            automationId: created.id,
            expectedTemplateVersion: 1,
            input: {
                name: "Renamed stable schedules",
                executionRecipe: currentRecipe(2),
            },
        });
        expect(renamed).toMatchObject({
            name: "Renamed stable schedules",
            templateVersion: 2,
        });
        expect(renamed?.triggers.map((trigger) => ({
            id: trigger.id,
            revision: trigger.revision,
            nextRunAt: trigger.nextRunAt,
        }))).toEqual(expect.arrayContaining([
            { id: firstTrigger.id, revision: 0, nextRunAt: firstNextRunAt },
            { id: secondTrigger.id, revision: 0, nextRunAt: secondNextRunAt },
        ]));

        const edited = await updateAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId: firstTrigger.id,
            expectedRevision: firstTrigger.revision,
            trigger: {
                kind: "schedule",
                schedule: intervalTrigger(180_000).schedule,
            },
        });
        expect(edited?.triggers).toEqual(expect.arrayContaining([
            expect.objectContaining({
                id: firstTrigger.id,
                revision: 1,
                everyMs: 180_000,
            }),
            expect.objectContaining({
                id: secondTrigger.id,
                revision: 0,
                everyMs: 120_000,
            }),
        ]));

        const thirdTriggerId = randomUUID();
        const withThird = await createAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId: thirdTriggerId,
            trigger: intervalTrigger(240_000, false),
        });
        const third = withThird?.triggers.find((trigger) => trigger.everyMs === 240_000);
        expect(third).toMatchObject({
            id: thirdTriggerId,
            kind: "schedule",
            enabled: false,
            revision: 0,
        });

        const withoutThird = await deleteAutomationTrigger({
            accountId: account.id,
            automationId: created.id,
            triggerId: third!.id,
            expectedRevision: third!.revision,
        });
        expect(withoutThird?.triggers.map((trigger) => trigger.id)).toEqual([
            created.triggers[0]!.id,
            created.triggers[1]!.id,
        ]);
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: third!.id },
            select: {
                enabled: true,
                deletedAt: true,
                scheduleKind: true,
                scheduleExpr: true,
                everyMs: true,
                timezone: true,
                nextRunAt: true,
                eventPluginId: true,
                eventLocalId: true,
                sourceSelectorId: true,
                sourceContractVersion: true,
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
            enabled: false,
            deletedAt: expect.any(Date),
            scheduleKind: null,
            scheduleExpr: null,
            everyMs: null,
            timezone: null,
            nextRunAt: null,
            eventPluginId: null,
            eventLocalId: null,
            sourceSelectorId: null,
            sourceContractVersion: null,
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
    });

    it("deletes Event source projection state when its trigger is retired", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const automation = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Retired Event status",
                enabled: false,
                executionRecipe: currentRecipe(1),
                triggers: [],
            },
        });
        const trigger = await seedPluginEventTriggerWithStatus(automation.id, "retired");

        await expect(deleteAutomationTrigger({
            accountId: account.id,
            automationId: automation.id,
            triggerId: trigger.id,
            expectedRevision: trigger.revision,
        })).resolves.not.toBeNull();
        await expect(db.automationEventSourceStatus.findUnique({
            where: { triggerId: trigger.id },
        })).resolves.toBeNull();
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: trigger.id },
            select: {
                deletedAt: true,
                eventPluginId: true,
                eventLocalId: true,
                sourceSelectorId: true,
                definitionEnvelope: true,
            },
        })).resolves.toEqual({
            deletedAt: expect.any(Date),
            eventPluginId: trigger.eventPluginId,
            eventLocalId: trigger.eventLocalId,
            sourceSelectorId: trigger.sourceSelectorId,
            definitionEnvelope: null,
        });
    });

    it("deletes every child Event source status when its parent Automation is deleted", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const automation = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Deleted parent Event statuses",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: await seedExecutionMachine(account.id) }],
                triggers: [],
            },
        });
        const first = await seedPluginEventTriggerWithStatus(automation.id, "parent-first");
        const second = await seedPluginEventTriggerWithStatus(automation.id, "parent-second");

        await expect(deleteAutomation({
            accountId: account.id,
            automationId: automation.id,
        })).resolves.toEqual({ removedRevision: automation.templateVersion });
        await expect(db.automationEventSourceStatus.count({
            where: { triggerId: { in: [first.id, second.id] } },
        })).resolves.toBe(0);
        await expect(db.automationTrigger.count({
            where: {
                id: { in: [first.id, second.id] },
                enabled: false,
                deletedAt: null,
            },
        })).resolves.toBe(2);
    });

    it("runs a zero-trigger Automation manually and rejoins only the same invocation", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "On demand",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: await seedExecutionMachine(account.id) }],
                triggers: [],
            },
        });
        const first = await runAutomationNow({
            accountId: account.id,
            automationId: created.id,
            idempotencyKey: "ci-build-44",
        });
        const replay = await runAutomationNow({
            accountId: account.id,
            automationId: created.id,
            idempotencyKey: "ci-build-44",
        });
        expect(first).toMatchObject({
            triggerId: null, causeKind: "manual", causeTriggerKind: null, state: "queued",
        });
        expect(first).toMatchObject({
            occurrenceKey: expect.any(String),
            legacyManualIdempotencyKey: null,
        });
        expect(replay?.id).toBe(first?.id);
        expect(replay?.causeOccurredAt).toEqual(first?.causeOccurredAt);
        await expect(db.automationRun.count({ where: { automationId: created.id } }))
            .resolves.toBe(1);

        const prefixedManual = await runAutomationNow({
            accountId: account.id,
            automationId: created.id,
            idempotencyKey: "conversation:reserved-for-direct-invocation",
        });
        await expect(runAutomationNow({
            accountId: account.id,
            automationId: created.id,
            idempotencyKey: "conversation:reserved-for-direct-invocation",
        })).resolves.toMatchObject({ id: prefixedManual!.id, causeKind: "manual" });

        expect(prefixedManual!.id).not.toBe(first!.id);
        const queuedManualRuns = await db.automationRun.findMany({
            where: { automationId: created.id }, select: { id: true, state: true },
        });
        expect(queuedManualRuns).toHaveLength(2);
        expect(queuedManualRuns).toEqual(expect.arrayContaining([
            { id: first!.id, state: "queued" },
            { id: prefixedManual!.id, state: "queued" },
        ]));

        await setAutomationEnabled({
            accountId: account.id, automationId: created.id, enabled: false,
        });
        await expect(runAutomationNow({
            accountId: account.id,
            automationId: created.id,
            idempotencyKey: "ci-build-44",
        })).resolves.toMatchObject({ id: first!.id, causeKind: "manual" });
        await expect(runAutomationNow({
            accountId: account.id,
            automationId: created.id,
            idempotencyKey: "ci-build-45",
        })).rejects.toBeInstanceOf(AutomationDisabledError);
    });


    it.each([
        { kind: "cron", scheduleExpr: "* * * * *", everyMs: null, timezone: "UTC" },
        { kind: "interval", scheduleExpr: null, everyMs: 60_000, timezone: null },
    ] as const)("pauses an existing $kind schedule and admits only the first tick after its deadline", async (schedule) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(), name: "Paused check", enabled: true, executionRecipe: currentRecipe(1),
                assignments: [{ machineId: await seedExecutionMachine(account.id) }],
                triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
                    trigger: { kind: "schedule", schedule, enabled: true } }],
            },
        });
        const trigger = created.triggers[0]!;
        const firstDue = trigger.nextRunAt!.getTime();
        const deadline = firstDue + 120_000;

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const url = `/v3/automations/${created.id}/triggers`;
            const headers = { "x-test-user-id": account.id };
            const paused = await app.inject({ method: "PATCH", url, headers,
                payload: { triggerId: trigger.id, expectedRevision: trigger.revision, pausedUntil: deadline } });
            expect(paused.statusCode, paused.body).toBe(200);
            const pausedRow = AutomationDefinitionDetailSchema.parse(paused.json());
            expect(pausedRow.triggers[0]).toMatchObject({ enabled: true, nextRunAt: deadline + 60_000, pausedUntil: deadline });

            const edited = await app.inject({ method: "PATCH", url, headers, payload: {
                triggerId: trigger.id, expectedRevision: pausedRow.triggers[0]!.revision,
                trigger: { kind: "schedule", schedule, overlapPolicy: "allow_concurrent" },
            } });
            expect(edited.statusCode, edited.body).toBe(200);
            expect(AutomationDefinitionDetailSchema.parse(edited.json()).triggers[0]).toMatchObject({
                enabled: true, nextRunAt: deadline + 60_000, pausedUntil: deadline, overlapPolicy: "allow_concurrent",
            });
        });
        await runAutomationScheduleWorkerPass({ now: new Date(deadline) });
        await expect(db.automationRun.count({ where: { automationId: created.id } })).resolves.toBe(0);
        await runAutomationScheduleWorkerPass({ now: new Date(deadline + 60_000) });
        await expect(db.automationRun.findMany({ where: { automationId: created.id }, select: { causeScheduledFor: true } }))
            .resolves.toEqual([{ causeScheduledFor: new Date(deadline + 60_000) }]);

        await withAuthenticatedTestApp(registerAutomationV3Routes, async app => {
            const url = `/v3/automations/${created.id}`;
            const headers = { "x-test-user-id": account.id };
            const stored = await app.inject({ method: "GET", url, headers });
            const detail = AutomationDefinitionDetailSchema.parse(stored.json());
            const unused = async (): Promise<never> => { throw new Error("Unexpected Automation operation"); };
            const owner = createAccountWorkflowTriggerActions({
                resolveEncryption: async () => ({ kind: "available", witness: { mode: "plain", version: 1, contentKeyFingerprint: null } }),
                randomBytes, newId: randomUUID, resolveWorkflow: unused, resolveWorkflowTeamIds: unused,
                automations: {
                    list: unused, listDetails: unused, reconcile: unused, delete: unused, create: unused,
                    get: async () => AutomationDefinitionDetailSchema.parse((await app.inject({ method: "GET", url, headers })).json()),
                    updateSchedulePolicy: async (_id, payload) => {
                        const response = await app.inject({ method: "PATCH", url: `${url}/triggers`, headers, payload });
                        expect(response.statusCode, response.body).toBe(200);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                },
            });
            const caller = { surface: "ui", authority: "present_user", actionCaller: { kind: "host" }, runtimeAccountId: account.id } as const;
            const secondDeadline = Date.now() + 180_000;
            const paused = await owner.update({
                automationId: created.id, triggerId: trigger.id, expectedRevision: detail.templateVersion,
                patch: { pausedUntil: secondDeadline },
            }, caller);
            expect(paused.set.triggers[0]).toMatchObject({ enabled: true, pausedUntil: secondDeadline });
            const resumed = await owner.update({
                automationId: created.id, triggerId: trigger.id, expectedRevision: paused.set.revision,
                patch: { pausedUntil: null },
            }, caller);
            const resumedTrigger = resumed.set.triggers[0];
            expect(resumedTrigger).toMatchObject({ kind: "schedule", enabled: true });
            expect(resumedTrigger).not.toHaveProperty("pausedUntil");
            if (resumedTrigger?.kind !== "schedule") throw new Error("Expected a schedule");
            expect(resumedTrigger.nextRunAt).toBeGreaterThan(Date.now());
            expect(resumedTrigger.nextRunAt).toBeLessThan(secondDeadline);
        });
    });

    it("soft-deletes a definition without rewriting its admitted Run cause", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Retained history",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: await seedExecutionMachine(account.id) }],
                triggers: [triggerInput(intervalTrigger(60_000))],
            },
        });
        const trigger = created.triggers[0]!;
        await expect(db.automationRun.count({ where: { automationId: created.id } })).resolves.toBe(0);
        const dueAt = new Date();
        await db.automationTrigger.update({ where: { id: trigger.id }, data: { nextRunAt: dueAt } });
        await runAutomationScheduleWorkerPass({ now: dueAt });
        const admitted = await db.automationRun.findFirstOrThrow({
            where: { automationId: created.id, triggerId: trigger.id },
            select: { id: true },
        });
        await expect(deleteAutomation({
            accountId: account.id, automationId: created.id,
        })).resolves.toEqual({ removedRevision: created.templateVersion });
        await expect(listAutomationDefinitionsPage({ accountId: account.id })).resolves.toMatchObject({ automations: [] });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: admitted.id },
            select: {
                triggerId: true,
                causeKind: true,
                causeTriggerKind: true,
                causeTriggerRevision: true,
            },
        })).resolves.toEqual({
            triggerId: trigger.id,
            causeKind: "trigger",
            causeTriggerKind: "schedule",
            causeTriggerRevision: trigger.revision,
        });
    });


    it("fails closed for current E2EE authoring and inconsistent Account currentness", async () => {
        const e2ee = await db.account.create({
            data: createSignedAccountContentBinding(), select: { id: true },
        });
        await expect(createAutomation({
            accountId: e2ee.id,
            input: {
                automationId: randomUUID(),
                name: "Unavailable current E2EE writer",
                enabled: true,
                executionRecipe: currentRecipe(1),
                triggers: [],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(db.automation.count({ where: { accountId: e2ee.id } })).resolves.toBe(0);

        const legacy = await createAutomation({
            accountId: e2ee.id,
            input: {
                name: "Retained encrypted V2 schedule",
                enabled: true,
                schedule: { kind: "interval", everyMs: 300_000, timezone: null },
                targetType: "new_session",
                templateCiphertext: legacyTemplateEnvelope(),
                assignments: [{ machineId: await seedExecutionMachine(e2ee.id) }],
            },
        });
        await db.account.update({
            where: { id: e2ee.id },
            data: { contentPublicKey: null, contentPublicKeySig: null },
        });
        await expect(runAutomationNow({
            accountId: e2ee.id,
            automationId: legacy.id,
        })).resolves.toBeNull();
        await expect(updateAutomation({
            accountId: e2ee.id,
            automationId: legacy.id,
            input: { name: "must not write" },
        })).resolves.toBeNull();
        await expect(deleteAutomation({
            accountId: e2ee.id,
            automationId: legacy.id,
        })).resolves.toBe(false);
    });

    it("rejects an enabled create with zero enabled assignments and admits a disabled draft with none", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        await expect(createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Enabled without assignment",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [],
                triggers: [],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        // An all-disabled replacement set is still zero enabled assignments.
        const disabledOnlyMachineId = await seedExecutionMachine(account.id);
        await expect(createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Enabled with only disabled assignments",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: disabledOnlyMachineId, enabled: false }],
                triggers: [],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(db.automation.count({ where: { accountId: account.id } })).resolves.toBe(0);

        // A disabled draft may own zero enabled assignments.
        await expect(createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Disabled draft",
                enabled: false,
                executionRecipe: currentRecipe(1),
                assignments: [],
                triggers: [],
            },
        })).resolves.toMatchObject({ id: expect.any(String), enabled: false });
    });

    it("rejects enabling without an enabled assignment and accepts enabling with one", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const draft = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Enable gate",
                enabled: false,
                executionRecipe: currentRecipe(1),
                assignments: [],
                triggers: [],
            },
        });
        await expect(setAutomationEnabled({
            accountId: account.id,
            automationId: draft.id,
            enabled: true,
        })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(db.automation.findUniqueOrThrow({
            where: { id: draft.id },
            select: { enabled: true },
        })).resolves.toMatchObject({ enabled: false });

        const executionMachineId = await seedExecutionMachine(account.id);
        await expect(updateAutomation({
            accountId: account.id,
            automationId: draft.id,
            input: {
                enabled: true,
                assignments: [{ machineId: executionMachineId }],
            },
        })).resolves.toMatchObject({ enabled: true });
    });

    it("rejects newly assigning a replaced machine while preserving an unchanged assignment", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const replacedMachineId = await seedExecutionMachine(account.id);
        const replacementMachineId = await seedExecutionMachine(account.id);
        const retained = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Reversible replacement assignment",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: replacedMachineId }],
                triggers: [],
            },
        });
        await db.machine.update({
            where: { id: replacedMachineId },
            data: { replacedByMachineId: replacementMachineId, replacedAt: new Date() },
        });

        // An unrelated whole-definition edit preserves the configured
        // assignment so clearing replacement can naturally reactivate it.
        await expect(updateAutomation({
            accountId: account.id,
            automationId: retained.id,
            input: {
                name: "Reversible replacement assignment renamed",
                assignments: [{ machineId: replacedMachineId }],
            },
        })).resolves.toMatchObject({
            name: "Reversible replacement assignment renamed",
            assignments: [{ machineId: replacedMachineId, enabled: true }],
        });

        const otherMachineId = await seedExecutionMachine(account.id);
        const other = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Available assignment",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: otherMachineId }],
                triggers: [],
            },
        });
        await expect(updateAutomation({
            accountId: account.id,
            automationId: other.id,
            input: { assignments: [{ machineId: replacedMachineId }] },
        })).rejects.toMatchObject({
            name: "AutomationValidationError",
            message: `Unavailable machine assignments: ${replacedMachineId}`,
        });
        await expect(getAutomation({ accountId: account.id, automationId: other.id }))
            .resolves.toMatchObject({
                assignments: [{ machineId: otherMachineId, enabled: true }],
            });
    });

    it("rejects removing or disabling the last enabled assignment while enabled, atomically", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const executionMachineId = await seedExecutionMachine(account.id);
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Last assignment gate",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: executionMachineId }],
                triggers: [],
            },
        });
        await expect(updateAutomation({
            accountId: account.id,
            automationId: created.id,
            input: { assignments: [] },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(updateAutomation({
            accountId: account.id,
            automationId: created.id,
            input: {
                assignments: [{ machineId: executionMachineId, enabled: false }],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        // The whole patch rolled back: the enabled assignment survived.
        await expect(getAutomation({ accountId: account.id, automationId: created.id }))
            .resolves.toMatchObject({
                enabled: true,
                assignments: [{ machineId: executionMachineId, enabled: true }],
            });

        // Pausing first makes the same removal a legal disabled draft edit.
        await expect(setAutomationEnabled({
            accountId: account.id,
            automationId: created.id,
            enabled: false,
        })).resolves.toMatchObject({ enabled: false });
        await expect(updateAutomation({
            accountId: account.id,
            automationId: created.id,
            input: { assignments: [] },
        })).resolves.toMatchObject({ enabled: false, assignments: [] });
    });

    it("rejects a whole-editor Save leaving an enabled Automation with zero enabled assignments, atomically", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const executionMachineId = await seedExecutionMachine(account.id);
        const created = await createAutomation({
            accountId: account.id,
            input: {
                automationId: randomUUID(),
                name: "Save atomicity",
                enabled: true,
                executionRecipe: currentRecipe(1),
                assignments: [{ machineId: executionMachineId }],
                triggers: [triggerInput(intervalTrigger(60_000))],
            },
        });
        await expect(reconcileAutomationDefinition({
            accountId: account.id,
            automationId: created.id,
            input: {
                expectedTemplateVersion: 1,
                name: "Save without assignment",
                description: null,
                enabled: true,
                assignments: [],
                triggers: created.triggers.map((trigger) => ({
                    kind: "existing" as const,
                    triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    expectedRevision: trigger.revision,
                })),
                removedTriggers: [],
            },
        })).rejects.toBeInstanceOf(AutomationValidationError);
        // Nothing committed: name, template revision, and assignments intact.
        await expect(getAutomation({ accountId: account.id, automationId: created.id }))
            .resolves.toMatchObject({
                name: "Save atomicity",
                templateVersion: 1,
                enabled: true,
                assignments: [{ machineId: executionMachineId, enabled: true }],
            });

        // Pausing in the same Save accepts the empty assignment set.
        await expect(reconcileAutomationDefinition({
            accountId: account.id,
            automationId: created.id,
            input: {
                expectedTemplateVersion: 1,
                name: "Save without assignment",
                description: null,
                enabled: false,
                assignments: [],
                triggers: created.triggers.map((trigger) => ({
                    kind: "existing" as const,
                    triggerId: AutomationTriggerIdSchema.parse(trigger.id),
                    expectedRevision: trigger.revision,
                })),
                removedTriggers: [],
            },
        })).resolves.toMatchObject({ enabled: false, assignments: [] });
    });

    it("pauses and resumes a historical strict existingSession definition against a layout-one Session", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "plain" }, select: { id: true },
        });
        const executionMachineId = await seedExecutionMachine(account.id);
        const sessionId = `session-layout-one-${randomUUID()}`;
        await db.session.create({
            data: {
                id: sessionId,
                accountId: account.id,
                tag: "automation-existing-session-layout-one",
                metadata: JSON.stringify({
                    v: 1,
                    summary: { text: "Spawned layout-one Session", updatedAt: 1 },
                }),
                metadataLayoutVersion: 1,
                ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1 } }),
                encryptionMode: "plain",
            },
            select: { id: true },
        });
        await db.accessKey.create({
            data: {
                accountId: account.id,
                machineId: executionMachineId,
                sessionId,
                data: "opaque-machine-correspondence",
            },
        });

        // Historical undeployed V1 target custody remains readable, but is never a current write fixture.
        const created = await db.automation.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                name: "Layout-one existing session",
                enabled: true,
                targetType: "existing_session",
                templateVersion: 1,
                templateCiphertext: JSON.stringify(AutomationStoredDefinitionExecutionRecipeV1Schema.parse({
                    v: 1,
                    templateVersion: 1,
                    template: { t: "plain", v: { v: 1, prompt: "Continue the target Session" } },
                    triggerEvidence: null,
                    target: { kind: "existingSession", sessionId },
                })),
                assignments: { create: { machineId: executionMachineId, enabled: true } },
                triggers: { create: { id: randomUUID(), kind: "schedule", enabled: true,
                    scheduleKind: "interval", everyMs: 60_000 } },
            },
        });
        expect(created.targetType).toBe("existing_session");

        // A non-template definition mutation (pause/resume) revalidates the
        // retained strict target instead of reparsing it as a legacy envelope.
        await expect(setAutomationEnabled({
            accountId: account.id,
            automationId: created.id,
            enabled: false,
        })).resolves.toMatchObject({ enabled: false });
        await expect(setAutomationEnabled({
            accountId: account.id,
            automationId: created.id,
            enabled: true,
        })).resolves.toMatchObject({ enabled: true });

        // Revoked-first + available-sibling correspondence: a Session may retain
        // a revoked machine's key beside an available machine's key, and the
        // available sibling must satisfy the target proof.
        const siblingMachineId = await seedExecutionMachine(account.id);
        await db.accessKey.create({
            data: {
                accountId: account.id,
                machineId: siblingMachineId,
                sessionId,
                data: "opaque-sibling-correspondence",
            },
        });
        await db.machine.update({
            where: { id: executionMachineId },
            data: { revokedAt: new Date() },
        });
        await expect(setAutomationEnabled({
            accountId: account.id,
            automationId: created.id,
            enabled: false,
        })).resolves.toMatchObject({ enabled: false });

        // With only the revoked machine's correspondence left, the same target
        // fails typed and the mutation rolls back atomically.
        await db.accessKey.deleteMany({
            where: { accountId: account.id, machineId: siblingMachineId },
        });
        await expect(setAutomationEnabled({
            accountId: account.id,
            automationId: created.id,
            enabled: true,
        })).rejects.toBeInstanceOf(AutomationValidationError);
        await expect(db.automation.findUniqueOrThrow({
            where: { id: created.id },
            select: { enabled: true },
        })).resolves.toMatchObject({ enabled: false });
    });
});
