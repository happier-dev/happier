import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";

import { createAccountWorkflowTriggerActions } from "@happier-dev/protocol/actions";
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsResponseSchema, AutomationDefinitionReconcileRequestSchema, type AutomationArmingReadbackV1 } from "@happier-dev/protocol/automations/automationApiV3";
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { WorkflowTriggerListResultV1Schema } from "@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1";
import { reconcileAutomationDefinition } from "@/app/automations/automationCrudService";
import { auth } from "@/app/auth/auth";
import { db, prismaRuntime } from "@/storage/db";
import { jsonPathEquals } from "@/storage/jsonPathFilter";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { automationRoutes } from "./automationRoutes";

const ARM_BYTES = "arm-bytes-never-read-back";
const recipeIn = (directory: string, templateVersion: number) => AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
    v: 2, templateVersion, triggerEvidence: null,
    workflow: { t: "plain", v: { workspace: { directory }, executionTarget: { kind: "detached_run" } } },
});
const recipe = JSON.stringify(recipeIn("/repo", 1));

/** Stored arm shapes reduced to the fields the readback distinguishes, each carrying bytes that must not come back. */
function storedArm(kind: "hosted" | "broker" | "own" | "team" | "kept" | "nullIssuer", accountId: string) {
    switch (kind) {
        case "hosted": return { issuerMode: "hosted_escrow", hostedMaterial: ARM_BYTES };
        case "broker": return { issuerMode: "private_provision_broker", brokerArm: { sealed: ARM_BYTES } };
        case "own": return { sealedContent: ARM_BYTES, armingDelegation: { delegate: { kind: "teamController", accountId } } };
        case "nullIssuer": return { issuerMode: null, sealedContent: ARM_BYTES };
        case "kept": return { issuerMode: "kept_start", keptMaterial: ARM_BYTES };
        case "team": return { sealedContent: ARM_BYTES, armingDelegation: { delegate: { kind: "teamController", accountId: randomUUID() } } };
    }
}

describe("saved arm readback", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-automation-arming-readback-",
            initAuth: true,
            env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1" },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    async function createAccountWithDefinitions(arms: readonly ("none" | "hosted" | "broker" | "own" | "team" | "kept" | "nullIssuer")[]) {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: "{}",
        } });
        const ids = new Map<string, "none" | "hosted" | "broker" | "own" | "team" | "kept" | "nullIssuer">();
        for (const arm of arms) {
            const automation = await db.automation.create({ data: {
                accountId: account.id, name: `Workflow ${arm}`, enabled: true, templateVersion: 1, templateCiphertext: recipe,
                assignments: { create: { machineId: machine.id, enabled: true } },
                triggers: { create: { kind: "schedule", scheduleKind: "interval", enabled: true, everyMs: 60_000 } },
                ...(arm === "none" ? {} : { armedWorkflowGrant: storedArm(arm, account.id) }),
            } });
            ids.set(automation.id, arm);
        }
        return { accountId: account.id, ids };
    }

    async function readArmings(accountId: string) {
        let armReads = 0;
        let sets = new Map<string, AutomationArmingReadbackV1 | undefined>();
        await withAuthenticatedTestApp(automationRoutes, async app => {
            const headers = { "x-test-user-id": accountId };
            const outsideFixture = () => { throw new Error("Unexpected host transport"); };
            const actions = createAccountWorkflowTriggerActions({
                resolveWorkflow: outsideFixture,
                resolveEncryption: async () => ({ kind: "available", witness: { mode: "plain", version: 1, contentKeyFingerprint: null } }),
                randomBytes: outsideFixture, newId: outsideFixture,
                automations: {
                    list: outsideFixture, create: outsideFixture, reconcile: outsideFixture, delete: outsideFixture,
                    listDetails: async selection => {
                        const response = await app.inject({ method: "POST", url: "/v3/automations/query",
                            headers, payload: { ...selection, details: true } });
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.body).not.toContain(ARM_BYTES);
                        return AutomationDefinitionDetailsResponseSchema.parse(response.json());
                    },
                    get: async automationId => {
                        const response = await app.inject({ method: "GET", url: `/v3/automations/${automationId}`, headers });
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.body).not.toContain(ARM_BYTES);
                        return AutomationDefinitionDetailSchema.parse(response.json());
                    },
                },
            });
            // Every id-only read of the arm column on this page.
            const stopObserving = observeSqliteRequests({ before: request => {
                if (request.model === "Automation" && request.action === "findMany"
                    && JSON.stringify(request.args).includes('"armedWorkflowGrant"')) armReads++;
            } });
            try {
                const page = WorkflowTriggerListResultV1Schema.parse(await actions.list({ scope: "account_all" }));
                sets = new Map(page.sets.map(set => [set.automationId, set.arming]));
            } finally {
                stopObserving();
            }
        });
        return { armReads, sets };
    }

    it.each([1, 3])("states who keeps each saved arm without reading any arm bytes, in three id reads for %i of each", async (copies) => {
        const { accountId, ids } = await createAccountWithDefinitions(
            Array.from({ length: copies }, () => ["none", "hosted", "broker", "own", "team", "kept", "nullIssuer"] as const).flat());
        const withoutIssuer = await db.automation.findMany({
            where: { accountId, armedWorkflowGrant: { not: prismaRuntime.DbNull },
                AND: { armedWorkflowGrant: jsonPathEquals(["issuerMode"], prismaRuntime.AnyNull) },
            },
            select: { id: true },
        });
        expect(new Set(withoutIssuer.map(({ id }) => ids.get(id))))
            .toEqual(new Set(["own", "team", "nullIssuer"]));
        expect(withoutIssuer).toHaveLength(copies * 3);
        const { armReads, sets } = await readArmings(accountId);
        const expected = {
            none: undefined,
            kept: undefined,
            nullIssuer: { kind: "device", scope: "own" },
            hosted: { kind: "hosted", scope: "own" },
            // A Broker's keys are held by Happier too.
            broker: { kind: "hosted", scope: "own" },
            own: { kind: "device", scope: "own" },
            team: { kind: "device", scope: "team" },
        } as const;
        expect(ids.size).toBe(copies * 7);
        for (const [id, arm] of ids) expect(sets.get(id), arm).toEqual(expected[arm]);
        expect(armReads).toBe(3);
    });

    it.each([1, 6])("reads the arm column once for a page of %i definitions with no arm", async (count) => {
        const { accountId, ids } = await createAccountWithDefinitions(Array.from({ length: count }, () => "none" as const));
        const { armReads, sets } = await readArmings(accountId);
        expect([...ids.keys()].map(id => sets.get(id))).toEqual(Array.from({ length: count }, () => undefined));
        expect(armReads).toBe(1);
    });

    it.each(["switched off", "moved to another computer"] as const)("keeps nothing of a saved start once its trigger is %s", async (change) => {
        const { accountId, ids } = await createAccountWithDefinitions(["hosted", "broker", "own", "team"]);
        const other = await db.machine.create({ data: { id: randomUUID(), accountId, installationId: randomUUID(), metadata: "{}" } });
        for (const [automationId, arm] of ids) {
            const { assignments, triggers } = await db.automation.findUniqueOrThrow({ where: { id: automationId },
                include: { assignments: true, triggers: true } });
            const moved = change === "moved to another computer";
            await reconcileAutomationDefinition({ accountId, automationId, input: AutomationDefinitionReconcileRequestSchema.parse({
                expectedTemplateVersion: 1, name: `Workflow ${arm}`, description: null, enabled: moved,
                ...(moved ? { executionRecipe: recipeIn("/elsewhere", 2) } : {}),
                assignments: [{ machineId: moved ? other.id : assignments[0]!.machineId, enabled: true }],
                triggers: [{ kind: "existing", triggerId: triggers[0]!.id, expectedRevision: triggers[0]!.revision }], removedTriggers: [],
            }) });
            const row = await db.automation.findUniqueOrThrow({ where: { id: automationId } });
            expect(row, arm).toMatchObject({ enabled: moved, templateVersion: 2, armedWorkflowGrant: null });
            expect(JSON.stringify(row)).not.toContain(ARM_BYTES);
        }
    });

    it("reads private definition bodies only for enabled automatic renewal candidates", async () => {
        const owner = await createAccountWithDefinitions(["none", "none", "none", "hosted", "kept", "own"]);
        const other = await createAccountWithDefinitions(["hosted"]);
        const unarmed = [...owner.ids].filter(([, arm]) => arm === "none").map(([id]) => id);
        const [ownComputer, foreignComputer, disabledAssignment] = unarmed;
        const [hosted, kept, disabledArm] = [...owner.ids].filter(([, arm]) => arm !== "none").map(([id]) => id);
        const foreignMachine = await db.machine.findFirstOrThrow({ where: { accountId: other.accountId } });
        await db.automationAssignment.createMany({ data: [
            { automationId: foreignComputer!, machineId: foreignMachine.id, enabled: true },
            { automationId: disabledAssignment!, machineId: foreignMachine.id, enabled: false },
        ] });
        await db.automation.update({ where: { id: disabledArm! }, data: { enabled: false } });

        await withAuthenticatedTestApp(automationRoutes, async app => {
            const query = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/v3/automations/query",
                headers: { "x-test-user-id": owner.accountId }, payload: { details: true, ...payload } });
            const full = await query({});
            expect(full.statusCode, full.body).toBe(200);
            expect(AutomationDefinitionDetailsResponseSchema.parse(full.json()).automations.map(row => row.id))
                .toEqual(expect.arrayContaining([ownComputer, disabledAssignment, disabledArm]));

            const response = await query({ renewalCandidates: true, limit: 1 });
            expect(response.statusCode, response.body).toBe(200);
            const ids: string[] = [];
            let page = AutomationDefinitionDetailsResponseSchema.parse(response.json());
            ids.push(...page.automations.map(row => row.id));
            while (page.nextCursor) {
                const next = await query({ renewalCandidates: true, limit: 1, cursor: page.nextCursor });
                expect(next.statusCode, next.body).toBe(200);
                expect(next.body).not.toContain(ARM_BYTES);
                page = AutomationDefinitionDetailsResponseSchema.parse(next.json());
                ids.push(...page.automations.map(row => row.id));
            }
            expect(response.body).not.toContain(ARM_BYTES);
            expect(ids.sort()).toEqual([hosted, kept, foreignComputer].sort());
        });
    });

    it("withdraws the signed-out Account's Home and Broker arms while keeping device and other Accounts' arms", async () => {
        const owner = await createAccountWithDefinitions(["hosted", "broker", "own"]);
        const other = await createAccountWithDefinitions(["hosted", "broker"]);
        const before = (await readArmings(owner.accountId)).sets;
        const otherBefore = (await readArmings(other.accountId)).sets;
        expect([...before.values()]).toContainEqual({ kind: "hosted", scope: "own" });

        await auth.signOutEverywhere(owner.accountId);

        const after = (await readArmings(owner.accountId)).sets;
        for (const [id, kind] of owner.ids) {
            expect(after.get(id)).toEqual(kind === "own" ? { kind: "device", scope: "own" } : undefined);
        }
        expect((await readArmings(other.accountId)).sets).toEqual(otherBefore);
    });
});
