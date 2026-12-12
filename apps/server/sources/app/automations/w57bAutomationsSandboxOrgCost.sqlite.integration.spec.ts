import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AutomationRunExecutionRecipeV1Schema } from "@happier-dev/protocol/automations/automationRunExecutionRecipeV1";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol/automations/automationTriggerIdentity";
import type { AutomationSourceSelectorIdV1 } from "@happier-dev/protocol/automations/automationEventJsonBoundsV1";
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { admitAutomationEventV1 } from "./automationEventAdmissionService";
import { settleErasedHostedSandboxLeasesInTx } from "@/app/sandboxes/sandboxLedger";
import { setSessionTagAssignmentsForSessionsInTx } from "@/app/session/organization/organizationMutations";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W57-B Server Automations P2029, SandboxLedger N+1 & SessionOrg Re-read Cost Contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w57b-server-cost-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. admitAutomationEventV1 (verifiedSep3415Webhook) handles 1,050 overlap-checked triggers without SQLite P2029", async () => {
        const account = await db.account.create({
            data: { publicKey: `w57b-sep-p2029-${randomUUID()}`, encryptionMode: "plain" },
        });
        const endpointId = `ep-${randomUUID()}`;
        const triggerCount = 1_050;
        const recipe = JSON.stringify(AutomationRunExecutionRecipeV1Schema.parse({
            v: 1,
            templateVersion: 1,
            assignmentMachineIds: [],
            template: { t: "plain", v: { v: 1, prompt: "w57b sep p2029" } },
            triggerEvidence: null,
            target: {
                kind: "newSession",
                spawn: {
                    executionTarget: { serverId: "server-1", machineId: "machine-1" },
                    directory: { kind: "path", path: "/tmp/w57b" },
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                },
            },
        }));

        const automations = Array.from({ length: triggerCount }, (_, i) => ({
            id: `w57b-auto-${account.id}-${i}`,
            accountId: account.id,
            name: `Auto ${i}`,
            enabled: true,
            targetType: "new_session" as const,
            templateCiphertext: recipe,
            templateVersion: 1,
        }));
        const triggers = Array.from({ length: triggerCount }, (_, i) => {
            const automationId = automations[i]!.id;
            const id = `w57b-trig-${account.id}-${i}`;
            const sourceSelectorId = randomUUID();
            return {
                id,
                automationId,
                kind: "pluginEvent" as const,
                enabled: true,
                revision: 1,
                eventPluginId: "happier.scm.forge.github",
                eventLocalId: "issue-opened",
                sourceSelectorId,
                sourceContractVersion: 1,
                observationTransport: "durablePush" as const,
                webhookEndpointId: endpointId,
                observationStartsAt: new Date(Date.now() - 60_000),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "plain",
                    binding: {
                        v: 1,
                        automationId,
                        triggerId: AutomationTriggerIdSchema.parse(id),
                        triggerRevision: 1,
                        triggerKind: "pluginEvent",
                        eventRef: { pluginId: "happier.scm.forge.github", localId: "issue-opened" },
                        sourceSelectorId: sourceSelectorId as AutomationSourceSelectorIdV1,
                    },
                    definition: {
                        v: 1,
                        sourceInstanceId: "repo-1",
                        sourceConfig: { repo: "octo/app" },
                        displayLabel: `Trigger ${i}`,
                        filter: null,
                        maximumObservationAgeMs: null,
                        overlapPolicy: "skip_if_active",
                    },
                })),
            };
        });

        // Insert in chunks of 200 to stay well under SQLite bind limits during setup.
        for (let i = 0; i < automations.length; i += 200) {
            await db.automation.createMany({ data: automations.slice(i, i + 200) });
            await db.automationTrigger.createMany({ data: triggers.slice(i, i + 200) });
        }
        // Create 1 active run per trigger? Just 1 active run on trigger 0 is enough to prove overlap check works;
        // the critical query is tx.automationRun.findMany({ where: { triggerId: { in: overlapTriggerIds } } }) with 1,050 IDs!
        const result = await admitAutomationEventV1({
            kind: "verifiedSep3415Webhook",
            accountId: account.id,
            event: {
                endpointId,
                sourceIdentity: "repo-1",
                routingSourceInstanceId: "repo-1",
                eventId: `evt-${randomUUID()}`,
                occurredAt: Date.now(),
                observationReceivedAt: Date.now(),
                payload: { action: "opened" },
            },
        });
        expect(["admitted", "ineligible", "skipped"]).toContain(result.kind);
    }, 60_000);

    it("2. settleErasedHostedSandboxLeasesInTx batches 20 ManagedMachine lookups into 1 SELECT (20x SQL reduction)", async () => {
        const account = await db.account.create({
            data: { publicKey: `w57b-sandbox-${randomUUID()}`, encryptionMode: "plain" },
        });
        const leaseCount = 20;
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 3_600_000);

        for (let i = 0; i < leaseCount; i++) {
            const machine = await db.managedMachine.create({
                data: {
                    homeId: `home-${account.id}`,
                    custodianAccountId: account.id,
                    admittedActionRequestId: `req-${account.id}-${i}`,
                    admittedInput: {},
                    launch: {},
                    allocation: "confirmed-absent",
                    retention: {},
                    wakeOnAcceptedMessage: false,
                },
            });
            await db.hostedSandboxLease.create({
                data: {
                    accountId: account.id,
                    managedMachineId: machine.id,
                    provider: "e2b",
                    resourceTier: "standard_2vcpu_4gb",
                    reservedCredits: 0,
                    includedReservedCredits: 0,
                    expiresAt,
                    fenceToken: `fence-${i}`,
                    status: "hibernated",
                },
            });
        }

        const { result, summary } = await captureSqlTelemetry(
            async () => await inTx(async (tx) => await settleErasedHostedSandboxLeasesInTx(tx, account.id, now)),
        );
        expect(result).toBe(true);
        const managedMachineSelects = countTableVerb(summary!, "SELECT", "ManagedMachine");
        // BEFORE: 20 sequential findUnique SELECTs. AFTER: 1 batched findMany SELECT.
        expect(managedMachineSelects).toBe(1);
    });

    it("3. setSessionTagAssignmentsForSessionsInTx eliminates redundant post-write SessionTagAssignment SELECT re-read", async () => {
        const account = await db.account.create({
            data: { publicKey: `w57b-org-tags-${randomUUID()}`, encryptionMode: "plain" },
        });
        const sessionIds: string[] = [];
        for (let i = 0; i < 12; i++) {
            const s = await db.session.create({
                data: {
                    accountId: account.id,
                    tag: `w57b-tag-sess-${account.id}-${i}`,
                    metadata: "{}",
                },
            });
            sessionIds.push(s.id);
        }
        const tagIds: string[] = [];
        for (let i = 0; i < 5; i++) {
            const t = await db.sessionOrganizationTag.create({
                data: {
                    accountId: account.id,
                    tagKey: `tag-${i}`,
                    tagHash: `hash-${account.id}-${i}`,
                },
            });
            tagIds.push(t.id);
        }
        const sortedExpected = [...tagIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

        const { result, summary } = await captureSqlTelemetry(
            async () => await inTx(async (tx) => await setSessionTagAssignmentsForSessionsInTx(tx, {
                accountId: account.id,
                sessionIds,
                request: { tagIds: [...tagIds].reverse() },
                authentication: { authority: "present_user", env: process.env, authenticationEvidence: undefined } as unknown as Parameters<typeof setSessionTagAssignmentsForSessionsInTx>[1]["authentication"],
            })),
        );

        expect(result).toHaveLength(12);
        for (const entry of result) {
            expect("tagIds" in entry && entry.tagIds).toEqual(sortedExpected);
        }
        const tagAssignmentSelects = countTableVerb(summary!, "SELECT", "SessionTagAssignment");
        // BEFORE: 1 redundant post-write SELECT re-reading all rows just inserted. AFTER: 0 SELECTs on full replace!
        expect(tagAssignmentSelects).toBe(0);
    });
});
