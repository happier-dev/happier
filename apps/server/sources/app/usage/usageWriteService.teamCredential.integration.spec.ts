import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { checkWorkSpendingLimitV1 } from "@happier-dev/protocol/usage/workSpendingLimitV1";
import type { UsageEventIngestRequest } from "@happier-dev/protocol";
import { USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";
import { UsageEventIngestRequestSchema } from "@happier-dev/protocol/usage/usageAnalyticsContracts";
import { EphemeralUpdateSchema } from "@happier-dev/protocol/updates";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eventRouter, type ClientConnection } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAccountUsageRoutes } from "@/app/api/routes/account/registerAccountUsageRoutes";
import { accountUsageRoutePaths } from "@/app/api/routes/account/accountUsageRoutePaths";
import { inTx, type Tx } from "@/storage/inTx";
import { settleUsageCount } from "./counted/usageCount";
import { discoverFirstUsageCountPage, initializeUsageCount } from "./counted/usageCountProgress";
import { readSettledPaidAutomaticWorkMonthInTx, readWorkflowRunUsageInTx } from "./usageQueryService";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { recordTeamCredentialExternalProviderTerminalUsageInTx } from "@/app/teams/credentials/externalProviderBrokerAdmission";
import {
    recordTeamCredentialAdmissionUsageEventInTx,
    recordTeamCredentialExternalTerminalUsageEventInTx,
    recordUsageEvent,
    recordWorkflowPaidWorkUsageInTx,
    type TeamCredentialUsageWriteAuthority,
} from "./usageWriteService";


describe("usageWriteService Team credential attribution", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-team-usage-write-", initAuth: false });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.usageCountProgress.deleteMany(),
            () => db.usageEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.session.deleteMany(),
            () => db.team.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("measures only settled automatic work for this Account and UTC month", async () => {
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const start = new Date("2026-12-01T00:00:00.000Z");
        const now = new Date("2026-12-31T23:59:59.999Z");
        const common = { accountId: account.id, observedAt: start, agentId: "paid_automatic_work",
            source: "paid_automatic_work", scope: "turn_delta", currency: "USD" };
        await db.usageEvent.createMany({ data: [
            { ...common, reportedCostUsd: 0.1 },
            { ...common, reportedCostUsd: 0.2, observedAt: now },
            { ...common, reportedCostUsd: null, estimatedCostUsd: 2 },
            { ...common, reportedCostUsd: 8, currency: "EUR" },
            { ...common, reportedCostUsd: 4, source: "interactive" },
            { ...common, reportedCostUsd: 5, accountId: other.id },
            { ...common, reportedCostUsd: 6, observedAt: new Date(start.getTime() - 1) },
            { ...common, reportedCostUsd: 7, observedAt: new Date(now.getTime() + 1) },
        ] });
        await expect(inTx(tx => readSettledPaidAutomaticWorkMonthInTx(tx, { accountId: account.id, now }))).resolves.toEqual({
            settledUsd: { units: 3n, scale: 1 }, resetsAt: new Date("2027-01-01T00:00:00.000Z"),
        });
    });

    it("keeps paid automatic work exact and outside the counted table throughout the first count", async () => {
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const now = new Date("2026-12-20T00:00:00.000Z");
        await db.usageEvent.create({ data: {
            accountId: account.id, observedAt: now, agentId: "database", source: "paid_automatic_work",
            scope: "turn_delta", externalKey: "bigquery:pre-upgrade", currency: "USD", reportedCostUsd: 1.25,
        } });
        const readCount = () => db.usageCounted.aggregate({ where: { accountId: account.id }, _sum: { reportedPicoUsd: true } });
        expect(await inTx(tx => recordWorkflowPaidWorkUsageInTx(tx, {
            accountId: account.id, workflowRunId: 'paid-work-run', sessionId: null, machineId: 'workflow-machine',
            observation: { id: 'bigquery:live', observedAt: now.getTime(), reportedCostUsd: 0.25 },
        }))).toMatchObject({ ok: true });

        await expect(inTx(tx => readWorkflowRunUsageInTx(tx, {
            accountId: account.id, filters: { workflowRunIds: ['paid-work-run'] },
        }))).resolves.toMatchObject({ reportedUsd: { amount: { units: 25n, scale: 2 }, bound: "at_least" } });

        await initializeUsageCount();
        await settleUsageCount(account.id);
        expect((await readCount())._sum.reportedPicoUsd).toBeNull();
        await expect(inTx(tx => readSettledPaidAutomaticWorkMonthInTx(tx, { accountId: account.id, now })))
            .resolves.toMatchObject({ settledUsd: { units: 15n, scale: 1 } });

        await discoverFirstUsageCountPage();
        await settleUsageCount(account.id);
        expect((await readCount())._sum.reportedPicoUsd).toBeNull();
        expect(await db.usageCountedConversation.count({ where: { accountId: account.id } })).toBe(0);
        await expect(inTx(tx => readSettledPaidAutomaticWorkMonthInTx(tx, { accountId: account.id, now })))
            .resolves.toMatchObject({ settledUsd: { units: 15n, scale: 1 } });
    });

    it("settles Workflow Turn usage once and keeps a Workflow with an independently executed step incomplete", async () => {
        const account = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const other = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: account.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" } });
        const now = new Date();
        const makeRun = (owner: string) => db.automationRun.create({
            data: { accountId: owner, linkedAccountId: owner, scheduledAt: now, dueAt: now, originKind: "direct",
                causeKind: null, workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}" },
        });
        const run = await makeRun(account.id);
        const foreignRun = await makeRun(other.id);
        const makeInvocation = (runId: string) => db.workflowRunInvocation.create({
            data: { runId, sequence: 0n, memberOrdinal: 0n, contentEnvelope: "{}" },
        });
        const invocation = await makeInvocation(run.id);
        const foreign = await makeInvocation(foreignRun.id);
        const detachedStepId = crypto.randomUUID();
        await db.workflowRunInvocation.create({ data: {
            id: detachedStepId, runId: run.id, sequence: 1n, memberOrdinal: 0n, parentRecordId: invocation.id, lifecycle: "completed",
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "invocation_progress", accountId: account.id, runId: run.id,
                    recordId: detachedStepId, sequence: "1", memberOrdinal: "0", parentRecordId: invocation.id, attempt: "0" },
                progress: { kind: "happier.workflow-progress.v1", blockKind: "step", invocationPath: { blockId: "independent-agent", scope: [] },
                    attempt: "0", logicalInvocationRecordId: detachedStepId, result: "done",
                    execution: { kind: "detached_run", runId: "native-run", localInputId: "independent-input", runtimeSelection: {} } },
            })),
        } });
        const event = {
            sessionId: session.id, agentId: "claude", source: "provider", scope: "turn_delta",
            externalKey: "workflow-reply", turnId: "workflow-turn", observedAt: now.getTime(), isCumulative: false,
            tokens: { input: 2, output: 1, total: 3, reasoning: null, cacheRead: null, cacheWrite: null },
            cost: { reportedUsd: 0.1, estimatedUsd: null, currency: "USD" },
        } as const;
        const first = await recordUsageEvent(account.id, event);
        expect(first).toMatchObject({ ok: true });
        await db.sessionTurn.createMany({ data: [
            { turnId: "workflow-turn", initiator: "workflow", workflowInvocationJson: JSON.stringify({ runId: run.id, invocationRecordId: invocation.id }) },
            { turnId: "foreign-turn", initiator: "workflow", workflowInvocationJson: JSON.stringify({ runId: foreignRun.id, invocationRecordId: foreign.id }) },
            { turnId: "manual-turn", initiator: "user", workflowInvocationJson: null },
        ].map(turn => ({ ...turn, sessionId: session.id, status: "running",
            startedAt: BigInt(now.getTime()), updatedAt: BigInt(now.getTime()) })) });
        const replay = await recordUsageEvent(account.id, event);
        const { turnId: _turnId, ...unstampedReplay } = event;
        await recordUsageEvent(account.id, unstampedReplay);
        expect(replay).toMatchObject({ ok: true, ...(first.ok ? { event: first.event } : {}) });
        await recordUsageEvent(account.id, { ...event, externalKey: "manual-reply", turnId: "manual-turn" });
        await recordUsageEvent(account.id, { ...event, externalKey: "foreign-reply", turnId: "foreign-turn" });
        await recordUsageEvent(account.id, { ...event, externalKey: "workflow-reply-2", turnId: "workflow-turn",
            cost: { ...event.cost, reportedUsd: 0.2 } });
        expect(await db.usageEvent.findMany({ where: { accountId: account.id }, orderBy: { externalKey: "asc" } }))
            .toMatchObject([{ externalKey: "foreign-reply", workflowRunId: null }, { externalKey: "manual-reply", workflowRunId: null },
                { externalKey: "workflow-reply", workflowRunId: run.id }, { externalKey: "workflow-reply-2", workflowRunId: run.id }]);
        const read = (workflowRunIds: string[]) => inTx(tx => readWorkflowRunUsageInTx(tx, {
            accountId: account.id, filters: { workflowRunIds },
        }));
        await expect(read([run.id])).resolves.toMatchObject({ reportedUsd: { amount: { units: 3n, scale: 1 }, bound: "at_least" } });
        await expect(read([foreignRun.id])).resolves.toMatchObject({ reportedUsd: { amount: null, bound: "unknown" } });
    });

    async function createWorkflowUsageFixture() {
        const { id: accountId } = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const { id: sessionId } = await db.session.create({
            data: { accountId, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const now = new Date();
        async function addWorkflowTurn(turnId: string) {
            const run = await db.automationRun.create({
                data: { accountId, linkedAccountId: accountId, scheduledAt: now, dueAt: now, originKind: "direct",
                    causeKind: null, workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}" },
            });
            const invocation = await db.workflowRunInvocation.create({
                data: { runId: run.id, sequence: 0n, memberOrdinal: 0n, contentEnvelope: "{}" },
            });
            await db.sessionTurn.create({
                data: { turnId, sessionId, initiator: "workflow", status: "running",
                    workflowInvocationJson: JSON.stringify({ runId: run.id, invocationRecordId: invocation.id }),
                    startedAt: BigInt(now.getTime()), updatedAt: BigInt(now.getTime()) },
            });
            return run.id;
        }
        const event = {
            sessionId, agentId: "claude", source: "runtime", scope: "turn_delta", isCumulative: false,
            observedAt: now.getTime(), tokens: { input: 2, output: 1, total: 3, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            cost: { reportedUsd: null, estimatedUsd: null, currency: "USD" },
        } as const;
        return { accountId, event, addWorkflowTurn };
    }

    it("checks only metered Runs and their owner's current calendar month at list prices", async () => {
        const { accountId, event, addWorkflowTurn } = await createWorkflowUsageFixture();
        const { id: otherAccountId } = await db.account.create({ data: { publicKey: crypto.randomUUID() } });
        const selected = await addWorkflowTurn("selected-turn");
        const sibling = await addWorkflowTurn("sibling-turn");
        const atMonthStart = Date.parse("2026-11-30T23:00:00Z");
        const check = () => inTx(tx => checkWorkSpendingLimitV1({
            limit: { basis: "value_at_api_prices", unit: "cost_usd", amount: "0.000007",
                period: { kind: "month", timeZoneOffsetMinutes: 60 }, response: "pause" },
            members: [{ kind: "run", runId: selected }, { kind: "run", runId: selected }],
            requester: { accountId }, nowMs: Date.parse("2026-12-01T08:00:00Z"), omitsOtherAccounts: false,
        }, { readRuns: ({ runIds, dateRange }) => readWorkflowRunUsageInTx(tx, {
            accountId, filters: { workflowRunIds: runIds }, dateRange,
        }) }));
        const priced = { ...event, modelId: "claude-haiku-4-5",
            cost: { ...event.cost, reportedUsd: 99 }, observedAt: atMonthStart };
        for (const [turnId, externalKey, observedAt] of [
            ["selected-turn", "previous-month", atMonthStart - 1],
            ["selected-turn", "next-month", Date.parse("2026-12-31T23:00:00Z")],
            ["sibling-turn", "sibling", atMonthStart],
        ] as const) {
            await expect(recordUsageEvent(accountId, { ...priced, turnId, externalKey, observedAt }))
                .resolves.toMatchObject({ ok: true });
        }
        // A stored usage fact with another payer cannot enter the owner's total.
        await db.usageEvent.create({ data: { accountId: otherAccountId, workflowRunId: selected,
            observedAt: new Date(atMonthStart), source: "provider", scope: "turn_delta",
            agentId: priced.agentId, modelId: priced.modelId, inputTokens: 2, outputTokens: 1, totalTokens: 3 } });
        await expect(check()).resolves.toEqual({ status: "unresolved", amount: null, bound: "unknown" });

        await expect(recordUsageEvent(accountId, { ...priced, turnId: "selected-turn", externalKey: "unpriced",
            modelId: "no-list-price" })).resolves.toMatchObject({ ok: true });
        await expect(check()).resolves.toEqual({ status: "unresolved", amount: null, bound: "unknown" });

        const reading = { ...priced, turnId: "selected-turn", externalKey: "selected" };
        await expect(recordUsageEvent(accountId, reading)).resolves.toMatchObject({ ok: true });
        await expect(recordUsageEvent(accountId, reading)).resolves.toMatchObject({ ok: true });
        await expect(check()).resolves.toEqual({ status: "reached", response: "pause", amount: 0.000007, bound: "at_least" });
    });

    it("preserves uncertainty if attributed Run records disagree on an overlapping reply", async () => {
        const { accountId, event, addWorkflowTurn } = await createWorkflowUsageFixture();
        const runId = await addWorkflowTurn("overlapping-turn");
        const sameReply = { ...event, turnId: "overlapping-turn", modelId: "claude-haiku-4-5", externalKey: "shared-reply" };
        await expect(recordUsageEvent(accountId, sameReply)).resolves.toMatchObject({ ok: true });
        await expect(recordUsageEvent(accountId, { ...sameReply, source: "provider",
            tokens: { ...event.tokens, input: 5, total: 6 } })).resolves.toMatchObject({ ok: true });
        await expect(inTx(tx => readWorkflowRunUsageInTx(tx, {
            accountId, filters: { workflowRunIds: [runId] },
        }))).resolves.toMatchObject({ apiEquivalentUsd: { bound: "partial" }, tokens: { bound: "partial" } });
    });

    it("keeps a manual Turn unattributed when the same runtime reading is replayed under a Workflow Turn", async () => {
        const { accountId, event, addWorkflowTurn } = await createWorkflowUsageFixture();
        await addWorkflowTurn("workflow-turn");
        await db.sessionTurn.create({ data: {
            sessionId: event.sessionId, turnId: "manual-turn", initiator: "user", status: "running",
            startedAt: BigInt(event.observedAt), updatedAt: BigInt(event.observedAt),
        } });
        const { id: machineId } = await db.machine.create({ data: { id: crypto.randomUUID(), accountId, metadata: "{}" } });
        const externalKey = "same-runtime-reading";
        const request = { ...event, machineId, externalKey, metadata: {
            replayObservationId: externalKey,
            usageAccounting: { path: "runtime", status: "available", nativeSessionId: "native-session" },
        } };
        const first = await recordUsageEvent(accountId, { ...request, turnId: "manual-turn" });
        if (!first.ok) throw new Error(first.error);
        await expect(recordUsageEvent(accountId, { ...request, turnId: "workflow-turn" })).resolves.toMatchObject({ ok: true, event: first.event });
        await expect(db.usageEvent.findMany({
            where: { accountId, externalKey }, select: { turnId: true, workflowRunId: true },
        })).resolves.toEqual([{ turnId: "manual-turn", workflowRunId: null }]);
    });

    it.each([
        { modelId: "claude-haiku-4-5", apiEquivalentUsd: { amount: { units: 7n, scale: 6 }, bound: "at_least" } },
        { modelId: "model-without-a-list-price", apiEquivalentUsd: { amount: null, bound: "unknown" } },
    ])("prices Workflow Turn tokens for $modelId without reporting a billed amount", async ({ modelId, apiEquivalentUsd }) => {
        const { accountId, event, addWorkflowTurn } = await createWorkflowUsageFixture();
        const workflowRunId = await addWorkflowTurn("workflow-turn");
        await expect(recordUsageEvent(accountId, {
            ...event, turnId: "workflow-turn", externalKey: "token-only-reading", modelId,
        })).resolves.toMatchObject({ ok: true });
        await expect(inTx(tx => readWorkflowRunUsageInTx(tx, {
            accountId, filters: { workflowRunIds: [workflowRunId] },
        }))).resolves.toEqual({
            reportedUsd: { amount: null, bound: "unknown" },
            apiEquivalentUsd,
            tokens: { amount: { units: 3n, scale: 0 }, bound: "at_least" },
        });
    });

    async function createTeamFixture() {
        const storageAccount = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
        const actorA = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
        const actorB = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
        const team = await db.team.create({ data: { name: `Usage team ${crypto.randomUUID()}` } });
        const membershipA = await db.teamMembership.create({
            data: { teamId: team.id, accountId: actorA.id, role: "member" },
        });
        const membershipB = await db.teamMembership.create({
            data: { teamId: team.id, accountId: actorB.id, role: "member" },
        });
        const createResource = (displayName: string) => db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: storageAccount.id,
                displayName,
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: crypto.randomUUID(),
                    connectionSecurityFingerprint: `connection-security:v1:${crypto.randomUUID()}`,
                    credentialSlotId: "apiKey",
                }),
            },
        });
        const resourceA = await createResource("Resource A");
        const resourceB = await createResource("Resource B");
        return {
            storageAccount,
            actorA,
            actorB,
            team,
            membershipA,
            membershipB,
            resourceA,
            resourceB,
        };
    }

    function admissionAuthority(params: Readonly<{
        actorAccountId: string;
        resourceId: string;
        externalApiKeyId?: string | null;
        workerMachineId?: string | null;
        brokerMachineId?: string | null;
        sourceCredentialId?: string | null;
        executionRunId?: string | null;
        groupIds?: readonly string[];
    }>): Extract<TeamCredentialUsageWriteAuthority, { kind: "teamCredentialAdmission" }> {
        return {
            kind: "teamCredentialAdmission",
            requestingAccountId: params.actorAccountId,
            resourceId: params.resourceId,
            externalApiKeyId: params.externalApiKeyId ?? null,
            sourceCredentialId: params.sourceCredentialId ?? null,
            workerMachineId: params.workerMachineId ?? null,
            brokerMachineId: params.brokerMachineId ?? "broker-machine-1",
            deliveryMode: params.externalApiKeyId ? "external_api" : "brokered",
            executionRunId: params.executionRunId ?? null,
            groupIds: params.groupIds ?? [],
        };
    }

    it("scopes admission idempotency to storage Account, resource, actor Account, API key, request identity, and source", async () => {
        const fixture = await createTeamFixture();
        expect(fixture.membershipA.id).not.toBe(fixture.actorA.id);
        expect(fixture.membershipB.id).not.toBe(fixture.actorB.id);

        const keyA = await db.teamCredentialExternalApiKey.create({
            data: {
                resourceId: fixture.resourceA.id,
                teamMembershipId: fixture.membershipA.id,
                label: "Actor A key",
                displayPrefix: "hapek_v1_actor_a",
                secretDigest: crypto.randomUUID(),
            },
        });
        const keyB = await db.teamCredentialExternalApiKey.create({
            data: {
                resourceId: fixture.resourceA.id,
                teamMembershipId: fixture.membershipA.id,
                label: "Actor A second key",
                displayPrefix: "hapek_v1_actor_a_2",
                secretDigest: crypto.randomUUID(),
            },
        });
        const firstObservedAt = new Date("2026-09-08T08:00:00.000Z");
        const retryObservedAt = new Date("2026-09-08T09:00:00.000Z");
        const write = (authority: Extract<TeamCredentialUsageWriteAuthority, { kind: "teamCredentialAdmission" }>, observedAt = firstObservedAt) =>
            inTx((tx) => recordTeamCredentialAdmissionUsageEventInTx(tx, {
                accountId: fixture.storageAccount.id,
                sessionId: null,
                turnId: null,
                observedAt,
                externalKey: "provider-request-1",
                authority,
            }));

        const first = await write(admissionAuthority({
            actorAccountId: fixture.actorA.id,
            resourceId: fixture.resourceA.id,
            externalApiKeyId: keyA.id,
        }));
        const retry = await write(admissionAuthority({
            actorAccountId: fixture.actorA.id,
            resourceId: fixture.resourceA.id,
            externalApiKeyId: keyA.id,
        }), retryObservedAt);
        const otherApiKey = await write(admissionAuthority({
            actorAccountId: fixture.actorA.id,
            resourceId: fixture.resourceA.id,
            externalApiKeyId: keyB.id,
        }));
        const otherResource = await write(admissionAuthority({
            actorAccountId: fixture.actorA.id,
            resourceId: fixture.resourceB.id,
        }));
        const otherActor = await write(admissionAuthority({
            actorAccountId: fixture.actorB.id,
            resourceId: fixture.resourceA.id,
        }));

        expect(first.created).toBe(true);
        expect(retry).toEqual({ id: first.id, created: false });
        expect(new Set([first.id, otherApiKey.id, otherResource.id, otherActor.id]).size).toBe(4);
        expect(await db.usageEvent.count({ where: { source: "team_credential_admission" } })).toBe(4);
        expect(await db.usageEvent.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
            requestCount: 1, inputTokens: null, outputTokens: null, reasoningTokens: null,
            cacheReadTokens: null, cacheWriteTokens: null, totalTokens: null,
            reportedCostUsd: null, estimatedCostUsd: null, invoiceCostUsd: null,
        });
        expect((await db.teamCredentialExternalApiKey.findUniqueOrThrow({ where: { id: keyA.id } })).lastUsedAt)
            .toEqual(firstObservedAt);
        expect((await db.teamCredentialExternalApiKey.findUniqueOrThrow({ where: { id: keyB.id } })).lastUsedAt)
            .toEqual(firstObservedAt);

        const terminalAuthority = {
            kind: "teamCredentialExternalTerminal" as const,
            admissionUsageEventId: first.id,
            requestingAccountId: fixture.actorA.id,
            resourceId: fixture.resourceA.id,
            brokerMachineId: "broker-machine-1",
        };
        const terminalInput = {
            accountId: fixture.storageAccount.id,
            requestId: "provider-request-1",
            completedAt: new Date("2026-09-08T08:01:00.000Z"),
            outcome: "succeeded" as const,
            measurement: "reported" as const,
            modelId: "provider-model-1",
            tokens: { input: 5, output: 3, reasoning: 1, cacheRead: 0, cacheWrite: 0, total: 9 },
            cost: { reportedUsd: 0.12, estimatedUsd: null, currency: "USD", costSource: "provider_reported" as const, billingContext: "api_usage" as const },
            authority: terminalAuthority,
        };
        await db.machine.create({ data: { id: "broker-machine-1", accountId: fixture.storageAccount.id,
            metadata: "{}" } });
        // The CLI's real plugin/response observer test produces this strict DTO;
        // keep this suite at the server admission and database boundary.
        const request = { v: 1, admissionUsageEventId: first.id, requestId: terminalInput.requestId,
            brokerMachineId: "broker-machine-1", completedAtMs: terminalInput.completedAt.getTime(),
            measurement: "reported", outcome: terminalInput.outcome, actualModelId: terminalInput.modelId,
            tokens: terminalInput.tokens, reportedCostUsd: 0.12 };
        const terminal = await inTx((tx) => recordTeamCredentialExternalProviderTerminalUsageInTx(tx, {
            authenticatedBrokerAccountId: fixture.storageAccount.id, request,
        }));
        if (!terminal.ok) throw new Error(`Terminal charge rejected: ${terminal.reasonCode}`);
        await expect(inTx((tx) => recordTeamCredentialExternalTerminalUsageEventInTx(tx, terminalInput)))
            .resolves.toEqual({ id: terminal.usageEventId, created: false });
        await expect(inTx((tx) => recordTeamCredentialExternalTerminalUsageEventInTx(tx, {
            ...terminalInput,
            outcome: "failed",
        }))).rejects.toThrow("conflicting team credential terminal usage fact");
        expect(await db.usageEvent.count({ where: { source: "team_credential_external_terminal" } })).toBe(1);
        expect(await db.usageEvent.findUniqueOrThrow({ where: { id: terminal.usageEventId } })).toMatchObject({
            requestCount: 0,
            totalTokens: 9,
            modelId: "provider-model-1",
            reportedCostUsd: 0.12,
            estimatedCostUsd: null,
            invoiceCostUsd: null,
            costSource: "provider_reported",
            teamCredentialActorAccountId: fixture.actorA.id,
            teamCredentialExternalApiKeyId: keyA.id,
        });
        const unavailable = await inTx(tx => recordTeamCredentialExternalTerminalUsageEventInTx(tx, {
            ...terminalInput, measurement: 'unavailable', tokens: null, cost: null,
            authority: { ...terminalAuthority, admissionUsageEventId: otherApiKey.id },
        }));
        expect(await db.usageEvent.findUniqueOrThrow({ where: { id: unavailable.id } })).toMatchObject({
            requestCount: 0, totalTokens: null, inputTokens: null, reportedCostUsd: null,
            estimatedCostUsd: null, invoiceCostUsd: null,
        });
        expect(await db.usageCountedConversation.count({ where: { accountId: fixture.storageAccount.id } })).toBe(0);
        await initializeUsageCount();
        while (await discoverFirstUsageCountPage()) { /* Discover the genuine broker facts too. */ }
        expect(await db.usageCountedConversation.count({ where: { accountId: fixture.storageAccount.id } })).toBe(0);
    });

    it("derives ordinary Agent attribution from the immutable turn witness and copies only admitted budget Groups", async () => {
        const fixture = await createTeamFixture();
        const session = await db.session.create({
            data: {
                accountId: fixture.storageAccount.id,
                tag: crypto.randomUUID(),
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                active: true,
            },
        });
        const admittedGroupA = await db.teamGroup.create({
            data: { teamId: fixture.team.id, name: storedPlainPrivateLabel("Admitted A") },
        });
        const admittedGroupB = await db.teamGroup.create({
            data: { teamId: fixture.team.id, name: storedPlainPrivateLabel("Admitted B") },
        });
        const currentOnlyGroup = await db.teamGroup.create({
            data: { teamId: fixture.team.id, name: storedPlainPrivateLabel("Current only") },
        });
        await db.teamGroupMembership.createMany({
            data: [admittedGroupA, admittedGroupB, currentOnlyGroup].map((group) => ({
                teamId: fixture.team.id,
                teamGroupId: group.id,
                teamMembershipId: fixture.membershipA.id,
            })),
        });
        const turnId = "turn-team-usage";
        await db.sessionTurn.create({
            data: {
                sessionId: session.id,
                turnId,
                status: "active",
                startedAt: 1n,
                updatedAt: 1n,
                usageActorAccountId: fixture.actorA.id,
                teamCredentialResourceId: fixture.resourceA.id,
                credentialDeliveryMode: "brokered",
            },
        });
        const admit = (requestIdentity: string, groupIds: readonly string[]) => inTx((tx) =>
            recordTeamCredentialAdmissionUsageEventInTx(tx, {
                accountId: fixture.storageAccount.id,
                sessionId: session.id,
                turnId,
                observedAt: new Date("2026-09-08T10:00:00.000Z"),
                externalKey: requestIdentity,
                authority: admissionAuthority({
                    actorAccountId: fixture.actorA.id,
                    resourceId: fixture.resourceA.id,
                workerMachineId: "worker-machine-1",
                    sourceCredentialId: "source-member-1",
                    groupIds,
                }),
            }));
        await admit("provider-request-a", [admittedGroupA.id]);
        await admit("provider-request-b", [admittedGroupB.id]);

        const request = {
            sessionId: session.id,
            observedAt: Date.parse("2026-09-08T10:01:00.000Z"),
            agentId: "claude",
            backendMode: "remote",
            modelId: "claude-sonnet",
            projectKey: null,
            workspaceId: null,
            machineId: "worker-machine-1",
            source: "claude_sdk",
            scope: "turn_delta",
            externalKey: "agent-observation-1",
            turnId,
            isCumulative: false,
            tokens: { input: 8, output: 4, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 12 },
            cost: {
                reportedUsd: 0.11,
                estimatedUsd: 0,
                invoiceUsd: 0,
                costSource: "provider_reported",
                currency: "USD",
            },
            context: { usedTokens: 12, windowTokens: 200_000 },
        } satisfies UsageEventIngestRequest;

        // New writes reject caller-supplied attribution rather than stripping it.
        // The admitted ordinary request still derives only the immutable turn witness.
        const forgedRequest = {
            ...request,
            teamCredentialResourceId: fixture.resourceB.id,
            teamCredentialActorAccountId: fixture.actorB.id,
            teamCredentialGroups: [currentOnlyGroup.id],
        };
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const response = await app.inject({
                method: "POST", url: accountUsageRoutePaths.analyticsEventsIngest,
                headers: { "x-test-user-id": fixture.storageAccount.id }, payload: forgedRequest,
            });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toMatchObject({ error: "invalid-params" });
        });
        expect(await db.usageEvent.count({ where: { source: "claude_sdk", externalKey: request.externalKey } })).toBe(0);

        await expect(recordUsageEvent(fixture.storageAccount.id, request)).resolves.toMatchObject({ ok: true });

        const rows = await db.usageEvent.findMany({
            where: { accountId: fixture.storageAccount.id },
            orderBy: { observedAt: "asc" },
            select: {
                source: true,
                requestCount: true,
                totalTokens: true,
                reportedCostUsd: true,
                costSource: true,
                machineId: true,
                brokerMachineId: true,
                teamCredentialSourceCredentialId: true,
                teamCredentialResourceId: true,
                teamCredentialActorAccountId: true,
                credentialDeliveryMode: true,
                teamCredentialGroupAttributions: {
                    orderBy: { teamGroupId: "asc" },
                    select: { teamGroupId: true },
                },
            },
        });
        const agentRow = rows.find((row) => row.source === "claude_sdk");
        expect(rows.filter((row) => row.requestCount > 0)).toHaveLength(2);
        expect(rows.filter((row) => row.totalTokens !== null && row.totalTokens > 0)).toHaveLength(1);
        expect(agentRow).toEqual({
            source: "claude_sdk",
            requestCount: 0,
            totalTokens: 12,
            reportedCostUsd: 0.11,
            costSource: "provider_reported",
            machineId: "worker-machine-1",
            brokerMachineId: "broker-machine-1",
            teamCredentialSourceCredentialId: "source-member-1",
            teamCredentialResourceId: fixture.resourceA.id,
            teamCredentialActorAccountId: fixture.actorA.id,
            credentialDeliveryMode: "brokered",
            teamCredentialGroupAttributions: [admittedGroupA.id, admittedGroupB.id]
                .sort()
                .map((teamGroupId) => ({ teamGroupId })),
        });
        expect(agentRow?.teamCredentialGroupAttributions).not.toContainEqual({ teamGroupId: currentOnlyGroup.id });
        await settleUsageCount(fixture.storageAccount.id);
        expect(await db.usageCounted.aggregate({ where: { accountId: fixture.storageAccount.id },
            _sum: { totalTokens: true, events: true } })).toMatchObject({ _sum: { totalTokens: 12, events: 1 } });
    });

    it("derives attached Execution Run terminal attribution from its admitted Run-local turn witness", async () => {
        const fixture = await createTeamFixture();
        const session = await db.session.create({
            data: {
                accountId: fixture.storageAccount.id,
                tag: crypto.randomUUID(),
                encryptionMode: "e2ee",
                metadata: "ciphertext",
                active: true,
            },
        });
        const admittedGroup = await db.teamGroup.create({
            data: { teamId: fixture.team.id, name: storedPlainPrivateLabel("Run group") },
        });
        const turnId = "run-local-turn-1";
        await inTx((tx) => recordTeamCredentialAdmissionUsageEventInTx(tx, {
            accountId: fixture.storageAccount.id,
            sessionId: session.id,
            turnId,
            observedAt: new Date("2026-09-08T12:00:00.000Z"),
            externalKey: "run-provider-request-1",
            authority: admissionAuthority({
                actorAccountId: fixture.actorA.id,
                resourceId: fixture.resourceA.id,
                workerMachineId: "worker-machine-run",
                brokerMachineId: "broker-machine-run",
                sourceCredentialId: "source-member-run",
                executionRunId: "attached-execution-run-1",
                groupIds: [admittedGroup.id],
            }),
        }));

        const terminalRequest = {
            sessionId: session.id,
            observedAt: Date.parse("2026-09-08T12:01:00.000Z"),
            agentId: "codex",
            backendMode: "remote",
            modelId: "gpt-5",
            projectKey: null,
            workspaceId: null,
            machineId: "worker-machine-run",
            source: "codex_sdk",
            scope: "turn_delta",
            externalKey: "run-agent-observation-1",
            turnId,
            isCumulative: false,
            tokens: { input: 9, output: 3, reasoning: 1, cacheRead: 0, cacheWrite: 0, total: 13 },
            cost: { reportedUsd: 0.2, estimatedUsd: 0, invoiceUsd: 0, costSource: "provider_reported", currency: "USD" },
        } satisfies UsageEventIngestRequest;
        const firstTerminalWrite = await recordUsageEvent(fixture.storageAccount.id, terminalRequest);
        expect(firstTerminalWrite).toMatchObject({ ok: true });
        await expect(recordUsageEvent(fixture.storageAccount.id, terminalRequest)).resolves.toEqual({ ...firstTerminalWrite, newSessionUsage: undefined });

        const terminal = await db.usageEvent.findFirstOrThrow({
            where: { source: "codex_sdk", externalKey: "run-agent-observation-1" },
            include: { teamCredentialGroupAttributions: true },
        });
        expect(terminal).toMatchObject({
            sessionId: session.id,
            turnId,
            teamCredentialResourceId: fixture.resourceA.id,
            teamCredentialActorAccountId: fixture.actorA.id,
            credentialDeliveryMode: "brokered",
            machineId: "worker-machine-run",
            brokerMachineId: "broker-machine-run",
            teamCredentialSourceCredentialId: "source-member-run",
            totalTokens: 13,
            reportedCostUsd: 0.2,
        });
        expect(await db.$queryRaw<Array<{ executionRunId: string | null }>>`
            SELECT executionRunId FROM UsageEvent WHERE id = ${terminal.id}
        `).toEqual([{ executionRunId: "attached-execution-run-1" }]);
        expect(terminal.teamCredentialGroupAttributions).toEqual([
            expect.objectContaining({ teamGroupId: admittedGroup.id }),
        ]);
    });

    it("sets Execution Run attribution once on the winning row of an idempotent upsert", async () => {
        const fixture = await createTeamFixture();
        const accountId = fixture.storageAccount.id;
        const session = await db.session.create({
            data: { accountId, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}", active: true },
        });
        const observedAt = Date.parse("2026-09-08T12:01:00.000Z");
        const turnId = "colliding-turn";
        const request = (externalKey: string): UsageEventIngestRequest => ({
            sessionId: session.id,
            observedAt,
            agentId: "codex",
            source: "codex_sdk",
            scope: "turn_delta",
            externalKey,
            turnId,
            isCumulative: false,
            tokens: { input: 9, output: 3, reasoning: 1, cacheRead: 0, cacheWrite: 0, total: 13 },
            cost: { reportedUsd: 0.2, estimatedUsd: 0, currency: "USD" },
        });
        const occupied = request("winner-with-run");
        const vacant = request("winner-without-run");
        const occupiedWrite = await recordUsageEvent(accountId, occupied);
        const vacantWrite = await recordUsageEvent(accountId, vacant);
        if (!occupiedWrite.ok || !vacantWrite.ok) throw new Error("Expected both collision fixtures to be persisted");
        const occupiedId = occupiedWrite.event.id;
        const vacantId = vacantWrite.event.id;
        await db.usageEvent.update({ where: { id: occupiedId }, data: { executionRunId: "other-run" } });

        const readRun = async (id: string) => (await db.usageEvent.findUniqueOrThrow({
            where: { id },
            select: { executionRunId: true },
        })).executionRunId;
        expect(await readRun(vacantId)).toBeNull();

        const collide = async (incoming: UsageEventIngestRequest) => {
            const originalTransaction = db.$transaction;
            // Model the pre-upsert lookup missing a concurrent winner. Every
            // subsequent query, including the upsert and CAS, hits SQLite.
            db.$transaction = new Proxy(originalTransaction, { apply(target, receiver, [callback, ...options]) {
                const withMissedWinner = async (tx: Tx) => {
                    const lookup = vi.spyOn(tx.usageEvent, "findFirst").mockResolvedValueOnce(null);
                    try {
                        return await callback(tx);
                    } finally {
                        lookup.mockRestore();
                    }
                };
                return Reflect.apply(target, receiver, [withMissedWinner, ...options]);
            } });
            try {
                return await recordUsageEvent(accountId, incoming);
            } finally {
                db.$transaction = originalTransaction;
            }
        };

        await expect(collide(occupied)).resolves.toEqual({ ...occupiedWrite, newSessionUsage: undefined });
        expect(await readRun(occupiedId)).toBe("other-run");

        await inTx(tx => recordTeamCredentialAdmissionUsageEventInTx(tx, {
            accountId,
            sessionId: session.id,
            turnId,
            observedAt: new Date(observedAt - 1_000),
            externalKey: "admitted-run-request",
            authority: admissionAuthority({
                actorAccountId: fixture.actorA.id,
                resourceId: fixture.resourceA.id,
                executionRunId: "admitted-run",
            }),
        }));
        await expect(collide(vacant)).resolves.toEqual({ ...vacantWrite, newSessionUsage: undefined });
        expect(await readRun(vacantId)).toBe("admitted-run");
        await expect(collide(vacant)).resolves.toEqual({ ...vacantWrite, newSessionUsage: undefined });
        await expect(collide(occupied)).rejects.toThrow("usage event execution run attribution changed during write");
        expect(await readRun(occupiedId)).toBe("other-run");
    });

    it("resolves one Execution Run attribution across several admissions and none for a personal turn", async () => {
        const fixture = await createTeamFixture();
        const session = await db.session.create({
            data: {
                accountId: fixture.storageAccount.id,
                tag: crypto.randomUUID(),
                encryptionMode: "plain",
                metadata: "{}",
                active: true,
            },
        });
        const personalSession = await db.session.create({
            data: {
                accountId: fixture.storageAccount.id,
                tag: crypto.randomUUID(),
                encryptionMode: "plain",
                metadata: "{}",
                active: true,
            },
        });
        const turnId = "multi-admission-turn";
        for (const requestIndex of [1, 2, 3]) {
            await inTx((tx) => recordTeamCredentialAdmissionUsageEventInTx(tx, {
                accountId: fixture.storageAccount.id,
                sessionId: session.id,
                turnId,
                observedAt: new Date("2026-09-08T12:00:00.000Z"),
                externalKey: `multi-request-${requestIndex}`,
                authority: admissionAuthority({
                    actorAccountId: fixture.actorA.id,
                    resourceId: fixture.resourceA.id,
                    workerMachineId: "worker-multi",
                    brokerMachineId: "broker-multi",
                    sourceCredentialId: "source-multi",
                    executionRunId: "attached-run-multi",
                }),
            }));
        }
        const terminal = (externalKey: string, requestTurnId: string, sessionId: string) => ({
            sessionId,
            observedAt: Date.parse("2026-09-08T12:01:00.000Z"),
            agentId: "codex",
            backendMode: "remote",
            modelId: "gpt-5",
            projectKey: null,
            workspaceId: null,
            machineId: "worker-multi",
            source: "codex_sdk",
            scope: "turn_delta",
            externalKey,
            turnId: requestTurnId,
            isCumulative: false,
            tokens: { input: 4, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 6 },
            cost: {
                reportedUsd: 0.1, estimatedUsd: 0, invoiceUsd: 0,
                costSource: "provider_reported", currency: "USD",
            },
        } satisfies UsageEventIngestRequest);

        const queries: Array<{ query: string; params: string }> = [];
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        onDbClientQuery(client, ({ query, params }) => queries.push({ query: query.replace(/["\x60]/g, ""), params }));
        const transaction = db.$transaction;
        // Both the Fastify parser and a direct safeParse run the same schema.
        const parse = vi.spyOn(UsageEventIngestRequestSchema._zod, "run");
        const counts: Record<string, { total: number; admissionReads: number; usageEventWrites: number; teamScans: number; parses: number; accountingPublications: number; countedHeads: number }> = {};
        try {
            // Trace SQL at the storage boundary while exercising the real request handler.
            db.$transaction = new Proxy(transaction, { apply(_target, _receiver, args) {
                return Reflect.apply(client.$transaction, client, args);
            } });
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
                for (const [key, requestTurn, sessionId] of [
                    ["multi-observation", turnId, session.id],
                    ["personal-observation", "personal-turn", session.id],
                    ["personal-session-observation", "personal-turn", personalSession.id],
                ] as const) {
                    const start = queries.length;
                    const validationStart = parse.mock.calls.length;
                    const response = await app.inject({
                        method: "POST", url: accountUsageRoutePaths.analyticsEventsIngest,
                        headers: { "x-test-user-id": fixture.storageAccount.id }, payload: terminal(key, requestTurn, sessionId),
                    });
                    expect(response.statusCode).toBe(200);
                    expect(response.json()).toMatchObject({ success: true, eventId: expect.any(String), createdAt: expect.any(Number) });
                    const sql = queries.slice(start).filter(({ query }) => /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(query));
                    counts[key] = {
                        total: sql.length,
                        parses: parse.mock.calls.length - validationStart,
                        admissionReads: sql.filter(({ query, params }) => /^\s*SELECT\b/i.test(query)
                            && /\bFROM (?:main\.)?UsageEvent\b/i.test(query)
                            && params.includes("team_credential_admission")).length,
                        usageEventWrites: sql.filter(({ query }) => /^\s*UPDATE (?:main\.)?UsageEvent\b/i.test(query)).length,
                        teamScans: sql.filter(({ query }) => /GROUP BY .*teamCredentialResourceId/i.test(query)).length,
                        accountingPublications: sql.filter(({ query, params }) => /INSERT INTO (?:main\.)?AccountChange\b/i.test(query)
                            && params.includes(USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1)).length,
                        countedHeads: sql.filter(({ query }) => /^\s*INSERT INTO (?:main\.)?UsageCountedConversation\b/i.test(query)).length,
                    };
                }
            });
        } finally {
            parse.mockRestore();
            db.$transaction = transaction;
            await client.$disconnect();
        }
        const attributed = await db.usageEvent.findFirstOrThrow({
            where: { source: "codex_sdk", externalKey: "multi-observation" },
        });
        expect(attributed).toMatchObject({
            teamCredentialResourceId: fixture.resourceA.id,
            teamCredentialActorAccountId: fixture.actorA.id,
            brokerMachineId: "broker-multi",
            teamCredentialSourceCredentialId: "source-multi",
        });
        expect(await db.$queryRaw<Array<{ executionRunId: string | null }>>`
            SELECT executionRunId FROM UsageEvent WHERE id = ${attributed.id}
        `).toEqual([{ executionRunId: "attached-run-multi" }]);

        // A personal turn carries no Team attribution, and the admissions of a
        // different turn never leak into it.
        const personal = await db.usageEvent.findFirstOrThrow({
            where: { source: "codex_sdk", externalKey: "personal-observation" },
        });
        expect(personal).toMatchObject({
            teamCredentialResourceId: null,
            teamCredentialActorAccountId: null,
            brokerMachineId: null,
            teamCredentialSourceCredentialId: null,
        });
        expect(await db.$queryRaw<Array<{ executionRunId: string | null }>>`
            SELECT executionRunId FROM UsageEvent WHERE id = ${personal.id}
        `).toEqual([{ executionRunId: null }]);
        await expect(db.usageEvent.findFirstOrThrow({
            where: { source: "codex_sdk", externalKey: "personal-session-observation" },
        })).resolves.toMatchObject({ sessionId: personalSession.id, teamCredentialResourceId: null, executionRunId: null });
        console.info("USAGE_INGEST_SQL", JSON.stringify(counts));
        expect(counts, JSON.stringify(counts)).toEqual({
            "multi-observation": { total: 16, admissionReads: 1, usageEventWrites: 0, teamScans: 1, parses: 1, accountingPublications: 0, countedHeads: 1 },
            "personal-observation": { total: 7, admissionReads: 1, usageEventWrites: 0, teamScans: 0, parses: 1, accountingPublications: 0, countedHeads: 1 },
            "personal-session-observation": { total: 7, admissionReads: 1, usageEventWrites: 0, teamScans: 0, parses: 1, accountingPublications: 0, countedHeads: 1 },
        });
    });

    it("attributes two broker Machines independently and refuses to move a recorded request between them", async () => {
        const fixture = await createTeamFixture();
        const write = (requestIdentity: string, brokerMachineId: string, executionRunId: string | null = null) => inTx((tx) =>
            recordTeamCredentialAdmissionUsageEventInTx(tx, {
                accountId: fixture.storageAccount.id,
                sessionId: null,
                turnId: null,
                observedAt: new Date("2026-09-08T11:00:00.000Z"),
                externalKey: requestIdentity,
                authority: admissionAuthority({
                    actorAccountId: fixture.actorA.id,
                    resourceId: fixture.resourceA.id,
                    brokerMachineId,
                    executionRunId,
                }),
            }));

        const first = await write("brokered-request-1", "broker-machine-1", "detached-execution-run-1");
        const second = await write("brokered-request-2", "broker-machine-2");
        expect(first.created).toBe(true);
        expect(second.created).toBe(true);
        expect(second.id).not.toBe(first.id);
        await expect(write("brokered-request-1", "broker-machine-1", "detached-execution-run-1"))
            .resolves.toEqual({ id: first.id, created: false });

        const rows = await db.usageEvent.findMany({
            where: { source: "team_credential_admission" },
            orderBy: { id: "asc" as const },
            select: { id: true, brokerMachineId: true, externalKey: true },
        });
        expect(rows).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: first.id, brokerMachineId: "broker-machine-1", externalKey: "brokered-request-1" }),
            expect.objectContaining({ id: second.id, brokerMachineId: "broker-machine-2", externalKey: "brokered-request-2" }),
        ]));
        expect(await db.$queryRaw<Array<{ executionRunId: string | null }>>`
            SELECT executionRunId FROM UsageEvent WHERE id = ${first.id}
        `).toEqual([{ executionRunId: "detached-execution-run-1" }]);

        // The same request identity replayed against a different broker
        // Machine is a conflicting fact, never a silent dedupe or a new row.
        await expect(write("brokered-request-1", "broker-machine-2")).rejects.toThrow(
            "conflicting team credential usage admission fact",
        );
        await expect(write("brokered-request-1", "broker-machine-1", "forged-run-id")).rejects.toThrow(
            "conflicting team credential usage admission fact",
        );
        expect(await db.usageEvent.count({ where: { source: "team_credential_admission" } })).toBe(2);
    });

    it("wakes resource, Team and Home usage readers' app connections after each new immutable usage write", async () => {
        const fixture = await createTeamFixture();
        const manager = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const suspendedManager = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const homeAdmin = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain", homeRole: "admin" } });
        const homeOwner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain", homeRole: "owner" } });
        const suspendedHomeAdmin = await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain", homeRole: "admin", status: "suspended" },
        });
        const outsider = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        // Overlapping Home and Team audiences still receive one wake per fact.
        await db.account.update({ where: { id: manager.id }, data: { homeRole: "admin" } });
        await db.teamMembership.create({ data: { teamId: fixture.team.id, accountId: manager.id, role: "admin" } });
        const custodianMembership = await db.teamMembership.create({
            data: { teamId: fixture.team.id, accountId: fixture.storageAccount.id, role: "member" },
        });
        await db.teamMembership.create({
            data: { teamId: fixture.team.id, accountId: suspendedManager.id, role: "owner", status: "suspended" },
        });
        const connections: Array<Readonly<{ accountId: string; connection: ClientConnection }>> = [];
        const listen = (accountId: string, connectionType: "user-scoped" | "machine-scoped") => {
            const received: Array<Record<string, unknown>> = [];
            // The socket is the transport boundary; routing, filters and audience stay real.
            const socket = {
                emit: (eventName: string, payload: Record<string, unknown>) => {
                    if (eventName === "ephemeral" && payload.type === "team-credential-usage-changed") received.push(payload);
                },
            } as unknown as ClientConnection["socket"];
            const connection: ClientConnection = connectionType === "user-scoped"
                ? { connectionType, socket, userId: accountId }
                : { connectionType, socket, userId: accountId, machineId: `machine-${accountId}` };
            eventRouter.addConnection(accountId, connection);
            connections.push({ accountId, connection });
            return received;
        };
        try {
            const custodianApp = listen(fixture.storageAccount.id, "user-scoped");
            const managerApp = listen(manager.id, "user-scoped");
            const managerDaemon = listen(manager.id, "machine-scoped");
            const actorApp = listen(fixture.actorA.id, "user-scoped");
            const otherMemberApp = listen(fixture.actorB.id, "user-scoped");
            const suspendedManagerApp = listen(suspendedManager.id, "user-scoped");
            const homeAdminApp = listen(homeAdmin.id, "user-scoped");
            const homeOwnerApp = listen(homeOwner.id, "user-scoped");
            const homeAdminDaemon = listen(homeAdmin.id, "machine-scoped");
            const suspendedHomeAdminApp = listen(suspendedHomeAdmin.id, "user-scoped");
            const outsiderApp = listen(outsider.id, "user-scoped");
            const wake = { type: "team-credential-usage-changed", resourceId: fixture.resourceA.id, teamId: fixture.team.id };

            const session = await db.session.create({
                data: {
                    accountId: fixture.storageAccount.id,
                    tag: crypto.randomUUID(),
                    encryptionMode: "e2ee",
                    metadata: "ciphertext",
                    active: true,
                },
            });
            const turnId = "turn-usage-wake";
            await db.sessionTurn.create({
                data: {
                    sessionId: session.id,
                    turnId,
                    status: "active",
                    startedAt: 1n,
                    updatedAt: 1n,
                    usageActorAccountId: fixture.actorA.id,
                    teamCredentialResourceId: fixture.resourceA.id,
                    credentialDeliveryMode: "brokered",
                },
            });
            const admit = (externalKey = "wake-request-1") => inTx((tx) => recordTeamCredentialAdmissionUsageEventInTx(tx, {
                accountId: fixture.storageAccount.id,
                sessionId: session.id,
                turnId,
                observedAt: new Date("2026-09-08T12:00:00.000Z"),
                externalKey,
                authority: admissionAuthority({ actorAccountId: fixture.actorA.id, resourceId: fixture.resourceA.id }),
            }));

            await expect(admit()).resolves.toMatchObject({ created: true });
            // Home administration does not require a membership in this Team.
            expect(homeAdminApp).toEqual([wake]);
            expect(homeOwnerApp).toEqual([wake]);
            expect(custodianApp).toEqual([wake]);
            expect(managerApp).toEqual([wake]);
            expect(actorApp).toEqual([wake]);
            expect(EphemeralUpdateSchema.parse(homeAdminApp[0])).toEqual(wake);

            // An idempotent replay records nothing new, so nothing is woken.
            await expect(admit()).resolves.toMatchObject({ created: false });
            expect(managerApp).toEqual([wake]);
            expect(homeAdminApp).toEqual([wake]);

            // The Agent's terminal token/cost observation is the other immutable write.
            await expect(recordUsageEvent(fixture.storageAccount.id, {
                sessionId: session.id,
                observedAt: Date.parse("2026-09-08T12:01:00.000Z"),
                agentId: "claude",
                backendMode: "remote",
                modelId: "claude-sonnet",
                projectKey: null,
                workspaceId: null,
                machineId: "worker-machine-1",
                source: "claude_sdk",
                scope: "turn_delta",
                externalKey: "agent-observation-wake",
                turnId,
                isCumulative: false,
                tokens: { input: 1, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 2 },
                cost: { reportedUsd: 0.01, estimatedUsd: 0, invoiceUsd: 0, costSource: "provider_reported", currency: "USD" },
                context: { usedTokens: 2, windowTokens: 200_000 },
            } satisfies UsageEventIngestRequest)).resolves.toMatchObject({ ok: true });
            expect(custodianApp).toEqual([wake, wake]);
            expect(managerApp).toEqual([wake, wake]);
            expect(actorApp).toEqual([wake, wake]);
            expect(homeAdminApp).toEqual([wake, wake]);
            expect(homeOwnerApp).toEqual([wake, wake]);

            // A member reads only their own use; a suspended manager reads nothing;
            // daemons do not render usage and must not rehydrate on it.
            expect(otherMemberApp).toEqual([]);
            expect(suspendedManagerApp).toEqual([]);
            expect(managerDaemon).toEqual([]);
            expect(homeAdminDaemon).toEqual([]);
            expect(suspendedHomeAdminApp).toEqual([]);
            expect(outsiderApp).toEqual([]);

            // Who left the Team no longer reads its members' usage, also on their own credential.
            await db.teamMembership.delete({ where: { id: custodianMembership.id } });
            await expect(admit("wake-request-2")).resolves.toMatchObject({ created: true });
            expect(managerApp).toEqual([wake, wake, wake]);
            expect(custodianApp).toEqual([wake, wake]);
        } finally {
            for (const { accountId, connection } of connections) eventRouter.removeConnection(accountId, connection);
        }
    });
});
