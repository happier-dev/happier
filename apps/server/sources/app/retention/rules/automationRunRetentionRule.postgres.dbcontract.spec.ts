import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID } from "@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1";
import { ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID } from "@happier-dev/protocol/sessions/follow/changes";

import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { sourceKeyForSessionFollowSourceV1 } from "@/app/session/follow/sessionFollowSourceIdentity";
import { db, getDbProviderFromEnv, initDbPostgres } from "@/storage/db";

import { createAutomationRunRetentionRule } from "./automationRunRetentionRule";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("Automation Run retention (PostgreSQL)", () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Run with the disposable PostgreSQL DB-contract harness");
        }
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => { await db.$disconnect(); });

    it("removes an expired Run that other Accounts follow, tells them, and goes on to the next Account", async () => {
        const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain", automationRunRetention: "thirtyDays" } });
        const [owner, follower, receiver, later] = [await account(), await account(), await account(), await account()];
        const finishedAt = new Date(Date.now() - 60 * 86_400_000);
        // The rule walks Runs by id, so the followed Run comes before the next Account's Run.
        const run = (id: string, accountId: string) => db.automationRun.create({ data: {
            id, accountId, linkedAccountId: accountId, automationId: null, originKind: "direct", causeKind: null, state: "succeeded",
            workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "{}",
            scheduledAt: finishedAt, dueAt: finishedAt, finishedAt,
        } });
        const prefix = randomUUID();
        const followed = await run(`${prefix}-a`, owner.id);
        const next = await run(`${prefix}-b`, later.id);
        const session = await db.session.create({ data: { accountId: receiver.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" } });
        const sourceKey = sourceKeyForSessionFollowSourceV1({ kind: "workflow_run", runId: followed.id });
        await db.accountSessionFollow.create({ data: { accountId: follower.id, sourceKey, sourceWorkflowRunId: followed.id } });
        await db.sessionFollowEdge.create({ data: { destinationSessionId: session.id, relation: "follower", sourceKey, sourceWorkflowRunId: followed.id,
            policyJson: '{"preset":"quiet"}' } });
        const changed = async (accountId: string) => (await db.accountChange.findMany({ where: { accountId } })).map(change => change.entityId);
        try {
            const result = await createAutomationRunRetentionRule().run({
                policy: readRetentionPolicyFromEnv({}), batchSize: 100, maxDeletesPerRulePerRun: 100, dryRun: false, now: new Date(),
            });
            expect(result.deleted).toBe(2);
            expect(await db.automationRun.count({ where: { id: { in: [followed.id, next.id] } } })).toBe(0);
            expect(await changed(follower.id)).toContain(ACCOUNT_SESSION_FOLLOW_CHANGE_ENTITY_ID);
            expect(await changed(receiver.id)).toContain(ACCOUNT_WORKFLOW_FOLLOW_RECEIVERS_CHANGE_ENTITY_ID);
        } finally {
            await db.session.delete({ where: { id: session.id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, follower.id, receiver.id, later.id] } } });
        }
    });
});
