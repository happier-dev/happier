import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";

import { createAccountWorkflowTriggerActions } from "@happier-dev/protocol/actions";
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsResponseSchema, type AutomationArmingReadbackV1 } from "@happier-dev/protocol/automations/automationApiV3";
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { WorkflowTriggerListResultV1Schema } from "@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { automationRoutes } from "./automationRoutes";

const ARM_BYTES = "arm-bytes-never-read-back";
const recipe = JSON.stringify(AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
    v: 2, templateVersion: 1, triggerEvidence: null,
    workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "detached_run" } } },
}));

/** Stored arm shapes reduced to the fields the readback distinguishes, each carrying bytes that must not come back. */
function storedArm(kind: "hosted" | "broker" | "own" | "team", accountId: string) {
    switch (kind) {
        case "hosted": return { issuerMode: "hosted_escrow", hostedMaterial: ARM_BYTES };
        case "broker": return { issuerMode: "private_provision_broker", brokerArm: { sealed: ARM_BYTES } };
        case "own": return { sealedContent: ARM_BYTES, armingDelegation: { delegate: { kind: "teamController", accountId } } };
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

    async function createAccountWithDefinitions(arms: readonly ("none" | "hosted" | "broker" | "own" | "team")[]) {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), metadata: "{}",
        } });
        const ids = new Map<string, "none" | "hosted" | "broker" | "own" | "team">();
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
            Array.from({ length: copies }, () => ["none", "hosted", "broker", "own", "team"] as const).flat());
        const { armReads, sets } = await readArmings(accountId);
        const expected = {
            none: undefined,
            hosted: { kind: "hosted", scope: "own" },
            // A Broker's keys are held by Happier too.
            broker: { kind: "hosted", scope: "own" },
            own: { kind: "device", scope: "own" },
            team: { kind: "device", scope: "team" },
        } as const;
        expect(ids.size).toBe(copies * 5);
        for (const [id, arm] of ids) expect(sets.get(id), arm).toEqual(expected[arm]);
        expect(armReads).toBe(3);
    });

    it.each([1, 6])("reads the arm column once for a page of %i definitions with no arm", async (count) => {
        const { accountId, ids } = await createAccountWithDefinitions(Array.from({ length: count }, () => "none" as const));
        const { armReads, sets } = await readArmings(accountId);
        expect([...ids.keys()].map(id => sets.get(id))).toEqual(Array.from({ length: count }, () => undefined));
        expect(armReads).toBe(1);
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
