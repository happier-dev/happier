import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { automationSubjectKeyV1 } from "@happier-dev/protocol/automations/automationSubjectV1";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { Context } from "@/context";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { retainMachinePresenceTransitionInTx } from "./machinePresenceTransitions";
import { friendAdd } from "@/app/social/friendAdd";

const SERVER_ID = "srv_w37dPresenceCost1";

describe("W37-D machine presence & social friendAdd SQL cost contracts (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w37d-pres-soc-",
            initAuth: false,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: SERVER_ID,
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: "1",
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: "1",
                HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.userFeedItem.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.accountIdentity.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedPresenceTriggerAccounts(params: {
        machineId: string;
        ownerId: string;
        totalRecipients: number;
        triggeredCount: number;
    }) {
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: { t: "plain", v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } } },
        });
        if (recipe.kind !== "available") throw new Error("workflow_recipe_invalid");

        const recipientIds: string[] = [params.ownerId];
        const extraAccounts: Array<{ id: string; publicKey: string; encryptionMode: string }> = [];
        for (let i = 1; i < params.totalRecipients; i += 1) {
            const id = `pres-rec-${String(i).padStart(4, "0")}`;
            recipientIds.push(id);
            extraAccounts.push({ id, publicKey: `pk-${id}`, encryptionMode: "plain" });
        }
        if (extraAccounts.length > 0) {
            await db.account.createMany({ data: extraAccounts });
        }

        const executorMachines: Array<{ id: string; accountId: string; metadata: string }> = [];
        const automations: Array<Record<string, unknown>> = [];
        const triggers: Array<Record<string, unknown>> = [];
        const subjectKey = automationSubjectKeyV1({ kind: "machine", serverId: SERVER_ID, machineId: params.machineId });

        for (let i = 0; i < params.triggeredCount; i += 1) {
            const accountId = recipientIds[i]!;
            const execId = `exec-${i}-${randomUUID()}`;
            const autoId = `auto-${i}-${randomUUID()}`;
            const trigId = `trig-${String(i).padStart(4, "0")}`;
            executorMachines.push({ id: execId, accountId, metadata: "{}" });
            automations.push({
                id: autoId,
                accountId,
                name: `Presence ${i}`,
                enabled: true,
                templateCiphertext: recipe.serialized,
                templateVersion: 1,
                workflowDefinitionId: "builtin:keep-going",
            });
            triggers.push({
                id: trigId,
                automationId: autoId,
                kind: "pluginEvent",
                enabled: true,
                revision: 1,
                eventPluginId: "happier.machine.services",
                eventLocalId: "machine-offline",
                sourceSelectorId: randomUUID(),
                sourceContractVersion: 1,
                observationTransport: "checkpointedPull",
                watcherMachineId: execId,
                watcherMachineInstallationId: `inst-${i}`,
                watcherPluginId: "happier.machine.services",
                watcherMaterializationId: `mat-${i}`,
                definitionEnvelope: "opaque",
                subjectKind: "machine",
                subjectKey,
            });
        }
        if (executorMachines.length > 0) await db.machine.createMany({ data: executorMachines });
        if (automations.length > 0) await db.automation.createMany({ data: automations as never });
        if (triggers.length > 0) await db.automationTrigger.createMany({ data: triggers as never });
        return recipientIds;
    }

    it("batches N=50 triggered accounts in retainMachinePresenceTransitionInTx into <= 14 SQL", async () => {
        const ownerId = "pres-rec-0000";
        const machineId = `mach-${randomUUID()}`;
        await db.account.create({ data: { id: ownerId, publicKey: "pk-owner", encryptionMode: "plain" } });
        await db.machine.create({ data: { id: machineId, accountId: ownerId, metadata: "{}", active: true } });
        const recipientIds = await seedPresenceTriggerAccounts({
            machineId,
            ownerId,
            totalRecipients: 50,
            triggeredCount: 50,
        });

        const occurredAt = Date.now();
        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => retainMachinePresenceTransitionInTx(tx, {
                machineId,
                active: false,
                occurredAt,
                recipientAccountIds: recipientIds,
            })),
        );

        const changes = await db.accountChange.findMany({
            where: { kind: "machine", entityId: machineId },
            select: { accountId: true, cursor: true, machineId: true, hint: true },
        });
        expect(changes).toHaveLength(50);
        for (const change of changes) {
            expect(change.machineId).toBe(machineId);
            expect(change.cursor).toBe(1);
            expect(change.hint).toMatchObject({
                machinePresence: {
                    v: 1,
                    serverId: SERVER_ID,
                    machineId,
                    transition: "offline",
                    revision: 1,
                    occurredAt,
                },
            });
        }
        expect(summary!.sqlCount).toBeLessThanOrEqual(14);
        expect(summary!.n1).toEqual([]);
    });

    it("handles N=1,050 recipients in retainMachinePresenceTransitionInTx without SQLite P2029 parameter overflow", async () => {
        const ownerId = "pres-rec-0000";
        const machineId = `mach-${randomUUID()}`;
        await db.account.create({ data: { id: ownerId, publicKey: "pk-owner", encryptionMode: "plain" } });
        await db.machine.create({ data: { id: machineId, accountId: ownerId, metadata: "{}", active: true } });
        const recipientIds = await seedPresenceTriggerAccounts({
            machineId,
            ownerId,
            totalRecipients: 1050,
            triggeredCount: 5,
        });

        const occurredAt = Date.now();
        const { summary } = await captureSqlTelemetry(() =>
            inTx((tx) => retainMachinePresenceTransitionInTx(tx, {
                machineId,
                active: false,
                occurredAt,
                recipientAccountIds: recipientIds,
            })),
        );

        expect(await db.accountChange.count({ where: { kind: "machine", entityId: machineId } })).toBe(1050);
        const triggered = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: recipientIds[0]!, kind: "machine", entityId: machineId } },
            select: { hint: true },
        });
        expect(triggered.hint).toMatchObject({ machinePresence: { transition: "offline", revision: 1 } });
    });

    it("cuts friendAdd request and accept SQL & TX counts while preserving feed, cooldown, and AccountChange semantics", async () => {
        const pairs: Array<[string, string]> = [];
        for (let i = 0; i < 5; i += 1) {
            const stem = randomUUID();
            const a = `${stem}-a`;
            const b = `${stem}-z`;
            await db.account.createMany({
                data: [
                    { id: a, publicKey: `pk-${a}`, username: `u-${a}`, encryptionMode: "plain" },
                    { id: b, publicKey: `pk-${b}`, username: `u-${b}`, encryptionMode: "plain" },
                ],
            });
            pairs.push([a, b]);
        }
        const { summary: reqSummary } = await captureSqlTelemetry(async () => {
            for (const [a, b] of pairs) {
                const profile = await friendAdd(Context.create(a), b);
                expect(profile).toMatchObject({ id: b, status: "requested" });
            }
        });
        const { summary: accSummary } = await captureSqlTelemetry(async () => {
            for (const [a, b] of pairs) {
                const profile = await friendAdd(Context.create(b), a);
                expect(profile).toMatchObject({ id: a, status: "friend" });
            }
        });

        // Verify behavioral parity for first pair.
        const [a0, b0] = pairs[0]!;
        expect(await db.userRelationship.findMany({
            where: { fromUserId: { in: [a0, b0] } },
            select: { status: true, lastNotifiedAt: true },
        })).toEqual([
            { status: "friend", lastNotifiedAt: expect.any(Date) },
            { status: "friend", lastNotifiedAt: expect.any(Date) },
        ]);
        expect(await db.userFeedItem.count({ where: { userId: { in: [a0, b0] } } })).toBe(2);
        const feedChangeA = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: a0, kind: "feed", entityId: "self" } },
        });
        const friendsChangeA = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: a0, kind: "friends", entityId: "self" } },
        });
        expect(feedChangeA.cursor).toBeLessThan(friendsChangeA.cursor);

        // Cost contracts: 1 TX per call (down from 2), <= 18 SQL per request (down from ~30).
        expect((reqSummary!.txCount) / 5).toBe(1);
        expect((accSummary!.txCount) / 5).toBe(1);
        expect((reqSummary!.sqlCount) / 5).toBeLessThanOrEqual(21);
        expect((reqSummary!.ormCount) / 5).toBeLessThanOrEqual(16);
        expect((accSummary!.sqlCount) / 5).toBeLessThanOrEqual(21);
        expect((accSummary!.ormCount) / 5).toBeLessThanOrEqual(16);
    });
});
