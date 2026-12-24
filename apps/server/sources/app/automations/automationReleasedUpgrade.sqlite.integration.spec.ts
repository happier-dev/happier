import { dirname } from "node:path";
import { afterEach, expect, it } from "vitest";

import { db, initDbSqlite, shutdownDbClient } from "@/storage/db";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";
import { encodeScheduleTriggerPolicyEnvelopeV1 } from "@/app/workflows/workflowPreflightAndDedupe";
import { openReleasedDatabase, type ReleasedDatabase } from "../../../scripts/migrations/releasedUpgrade.testkit";
import { cancelAutomationRun } from "./automationRunService";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";

const env = snapshotEnv();
let released: ReleasedDatabase | undefined;
afterEach(async () => {
    await shutdownDbClient();
    await released?.close();
    restoreEnv(env);
});

const dueAt = new Date("2026-08-27T10:00:00.000Z").getTime();
const everyMs = 3_600_000;

it("goes on with every schedule after the upgrade ended its Run", async () => {
    released = await openReleasedDatabase("sqlite");
    const names = ["scheduled", "one-at-a-time", "paused", "computer-gone"];
    const keys = createSignedAccountContentBinding();
    const blob = (bytes: Uint8Array) => `X'${Buffer.from(bytes).toString("hex")}'`;
    await released.execute(`INSERT INTO "Account" ("id", "publicKey", "contentPublicKey", "contentPublicKeySig", "updatedAt")
            VALUES ('account', '${keys.publicKey}', ${blob(keys.contentPublicKey)}, ${blob(keys.contentPublicKeySig)}, ${dueAt});
        INSERT INTO "Machine" ("id", "accountId", "metadata", "updatedAt") VALUES ('machine', 'account', '{}', ${dueAt});`);
    for (const name of names) {
        // As the released server leaves it: the cursor stays on the time of the Run that is under way.
        await released.execute(`
            INSERT INTO "Automation" ("id", "accountId", "name", "enabled", "scheduleKind", "everyMs", "targetType", "templateCiphertext", "nextRunAt", "updatedAt")
                VALUES ('${name}', 'account', '${name}', ${name !== "paused"}, 'interval', ${everyMs}, 'new_session', '{"kind":"happier_automation_template_encrypted_v1","payloadCiphertext":"sealed"}', ${dueAt}, ${dueAt});
            INSERT INTO "AutomationAssignment" ("id", "automationId", "machineId", "updatedAt") VALUES ('${name}', '${name}', 'machine', ${dueAt});
            INSERT INTO "AutomationRun" ("id", "automationId", "accountId", "state", "scheduledAt", "dueAt", "claimedAt", "startedAt",
                    "claimedByMachineId", "leaseExpiresAt", "attempt", "updatedAt")
                VALUES ('${name}', '${name}', 'account', 'running', ${dueAt - everyMs}, ${dueAt}, ${dueAt}, ${dueAt},
                    ${name === "computer-gone" ? "NULL" : "'machine'"}, ${dueAt + 60_000}, 1, ${dueAt});`);
    }
    await released.upgrade();
    applyEnvValues({ HAPPIER_DB_PROVIDER: "sqlite", DATABASE_URL: `file:${released.databasePath}`, HAPPIER_SERVER_LIGHT_DATA_DIR: dirname(released.databasePath) });
    await initDbSqlite();
    await db.automationTrigger.update({ where: { id: "one-at-a-time" }, data: {
        schedulePolicyEnvelope: encodeScheduleTriggerPolicyEnvelopeV1({ overlapPolicy: "keep_latest" }),
    } });

    const upgradedAt = new Date("2026-08-27T10:20:00.000Z");
    expect(await runAutomationScheduleWorkerPass({ now: upgradedAt })).toMatchObject({ progressed: true, failed: false });
    const readRuns = () => db.automationRun.findMany({ orderBy: [{ automationId: "asc" }, { state: "asc" }],
        select: { automationId: true, dueAt: true, state: true, errorCode: true } });
    const ended = (automationId: string) => ({ automationId, dueAt: new Date(dueAt), state: "failed", errorCode: "interrupted_by_update" });
    const again = (automationId: string) => ({ automationId, dueAt: new Date(dueAt), state: "queued", errorCode: null });
    // The interrupted time is due once more. A paused Automation stays paused.
    expect(await readRuns()).toEqual(["computer-gone", "one-at-a-time"].flatMap(name => [ended(name), again(name)])
        .concat(ended("paused"), ended("scheduled"), again("scheduled")).map(run => expect.objectContaining(run)));

    // Once that Run is over, the schedule goes on.
    for (const { id } of await db.automationRun.findMany({ where: { state: "queued" }, select: { id: true } })) {
        await cancelAutomationRun({ accountId: "account", runId: id });
    }
    const next = await db.automationTrigger.findMany({ orderBy: { id: "asc" }, select: { id: true, nextRunAt: true } });
    expect(next.map(({ id, nextRunAt }) => [id, nextRunAt !== null && nextRunAt > upgradedAt]))
        .toEqual([["computer-gone", true], ["one-at-a-time", true], ["paused", false], ["scheduled", true]]);
}, 120_000);
