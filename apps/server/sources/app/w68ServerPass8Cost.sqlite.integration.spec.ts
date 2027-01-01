import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from "@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent";
import { serializeAutomationStoredDefinitionExecutionRecipeV1 } from "@happier-dev/protocol";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import {
    tombstoneSessionDraftsForLifecycleInTx,
    migrateNewSessionDraftsForAccountModeInTx,
} from "@/app/account/sessionDrafts/sessionDraftService";
import { sessionDraftPhysicalKey } from "@/app/account/sessionDrafts/sessionDraftPhysicalKey";
import { writeSessionTeamCredentialBindingsInTx } from "@/app/teams/credentials/sessionBinding";
import {
    createPlannedSessionTeamCredentialFixture,
    TEST_AUTHENTICATION,
} from "@/app/teams/credentials/sessionBinding.testkit";
import { admitAutomationRunsTx } from "@/app/automations/automationRunAdmissionService";
import { createInitialPluginWebhookCredentialV1 } from "@/app/plugins/webhooks/credentialStore";
import {
    SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    sweepSep3415WebhookSubscriptionRenewalsV1,
} from "@/app/plugins/webhooks/sep3415WebhookIngress";
import { readSessionMessagePage } from "@/app/api/routes/session/readSessionMessagePage";
import { retainArtifactBodyRevisionInTx } from "@/app/artifacts/artifactStorageService";
import { countActiveTeamOwnersInTx } from "@/app/teams/actorContext";
import { readGrowthPlacementForAdmissionInTx } from "@/app/growth/growthStore";
import { ACCOUNT_SCOPED_KV_RESERVED_PREFIX } from "@/app/kv/accountScopedKv";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function countSqlBindParameters(sql: string): number {
    const withoutStrings = sql.replace(/'(?:''|[^'])*'/g, "''");
    let count = 0;
    for (let i = 0; i < withoutStrings.length; i += 1) {
        if (withoutStrings.charCodeAt(i) === 63) count += 1;
    }
    return count;
}

describe("W68-SERVER-P8 Scale-to-500k SQL N+1, Credential/Automation Batching & SQLite P2029 Cliffs (Pass #8)", () => {
    let harness: LightSqliteHarness | undefined;
    let maxObservedBinds = 0;
    let maxObservedSql = "";
    let dueEndpointCustodySelects = 0;
    const homeId = `srv_${"c".repeat(32)}`;

    function resetBindTracker() {
        maxObservedBinds = 0;
        maxObservedSql = "";
    }

    function expectPortableBindCeiling(label: string) {
        expect(
            maxObservedBinds,
            `${label} exceeded SQLite 999 bind-parameter ceiling (${maxObservedBinds} binds): ${maxObservedSql.slice(0, 200)}`,
        ).toBeLessThanOrEqual(999);
    }

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        vi.stubEnv("HAPPIER_SERVER_IDENTITY_ID", homeId);
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w68-srv-p8-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
            onSqliteStatementAttempt: (sql) => {
                if (/\bAS "privateCredentialJson"\s+FROM "PluginWebhookEndpoint"\s/.test(sql)) {
                    dueEndpointCustodySelects += 1;
                }
                const binds = countSqlBindParameters(sql);
                if (binds > maxObservedBinds) {
                    maxObservedBinds = binds;
                    maxObservedSql = sql;
                }
            },
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_FEATURE_TEAMS__ENABLED: "1",
                HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: homeId,
            },
        });
    }, 180_000);

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("1. Session draft lifecycle tombstone and encryption migration batch AccountChange publication (15 -> 1 Account UPDATE)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: { accountId: account.id, tag: `w68-draft-${randomUUID()}`, encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });

        const draftAddresses = [
            { kind: "session" as const, sessionId: session.id },
            ...Array.from({ length: 14 }, (_, i) => ({
                kind: "run" as const,
                sessionId: session.id,
                runId: `run-${i}`,
            })),
        ];
        await db.userKVStore.createMany({
            data: draftAddresses.map((address) => ({
                accountId: account.id,
                key: sessionDraftPhysicalKey(address)!,
                version: 1,
                value: Buffer.from(JSON.stringify({
                    t: "plain",
                    v: { v: 2, address, text: "hello draft", updatedAt: Date.now() },
                })),
            })),
        });

        const tombstoneCapture = await captureSqlTelemetry(() =>
            inTx((tx) => tombstoneSessionDraftsForLifecycleInTx(tx, {
                accountIds: [account.id],
                sessionId: session.id,
            })),
        );
        expect(tombstoneCapture.result).toBe(true);
        const tombstoneSummary = tombstoneCapture.summary!;
        const tombstoneAccountUpdates = countTableVerb(tombstoneSummary, "UPDATE", "Account");
        const tombstoneChangeWrites =
            countTableVerb(tombstoneSummary, "INSERT", "AccountChange")
            + countTableVerb(tombstoneSummary, "UPDATE", "AccountChange");

        // Verify all 15 drafts are tombstoned and all 15 AccountChange rows exist
        const remainingNonNull = await db.userKVStore.count({
            where: { accountId: account.id, value: { not: null } },
        });
        expect(remainingNonNull).toBe(0);
        const changesCount = await db.accountChange.count({
            where: { accountId: account.id, kind: "account" },
        });
        expect(changesCount).toBe(15);

        // Cost contract: batched AccountChange publication uses 1 Account seq UPDATE instead of 15
        expect(tombstoneAccountUpdates).toBeLessThanOrEqual(1);
        expect(tombstoneChangeWrites).toBeLessThanOrEqual(2);

        // Also verify Account-owned new-session draft migration batches AccountChange publication
        const migrationAccount = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const newDraftAddresses = Array.from({ length: 15 }, (_, i) => ({
            kind: "newSession" as const,
            draftId: `draft-${i}`,
        }));
        await db.userKVStore.createMany({
            data: newDraftAddresses.map((address) => ({
                accountId: migrationAccount.id,
                key: sessionDraftPhysicalKey(address)!,
                version: 1,
                value: Buffer.from(JSON.stringify({
                    t: "plain",
                    v: { v: 2, address, text: "plain draft", updatedAt: Date.now() },
                })),
            })),
        });

        const migrateCapture = await captureSqlTelemetry(() =>
            inTx((tx) => migrateNewSessionDraftsForAccountModeInTx(tx, {
                accountId: migrationAccount.id,
                toMode: "e2ee",
                directive: {
                    v: 2,
                    items: newDraftAddresses.map((address) => ({
                        address,
                        expectedRevision: 1,
                        content: { t: "encrypted" as const, c: "ciphertext-blob" },
                    })),
                },
            })),
        );
        expect(migrateCapture.result.status).toBe("applied");
        if (migrateCapture.result.status === "applied") {
            expect(migrateCapture.result.records).toHaveLength(15);
        }
        const migrateSummary = migrateCapture.summary!;
        const migrateAccountUpdates = countTableVerb(migrateSummary, "UPDATE", "Account");
        // One for the changes, one for the Account itself; never one per draft.
        expect(migrateAccountUpdates).toBeLessThanOrEqual(2);
    });

    it("2. writeSessionTeamCredentialBindingsInTx batches replaceExisting and incremental slot mutations (46 -> 2 SQL)", async () => {
        const fixture = await createPlannedSessionTeamCredentialFixture("personal_allowed");
        const session = await db.session.create({
            data: {
                accountId: fixture.creator.id,
                primaryTeamId: fixture.team.id,
                tag: `w68-cred-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
            },
            select: { id: true },
        });

        const makeSlot = (i: number) => ({
            kind: "connected_service_purpose" as const,
            purpose: {
                consumer: { pluginId: "happier.test", localId: "svc" },
                purpose: `purpose-${i}`,
            },
        });

        const intents = Array.from({ length: 15 }, (_, i) => ({
            v: 1 as const,
            slot: makeSlot(i),
            resourceId: fixture.resource.id,
            expectedResourceRevision: fixture.resource.revision,
            deliveryMode: "brokered" as const,
        }));

        const replaceCapture = await captureSqlTelemetry(() =>
            inTx((tx) => writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId: session.id,
                accountId: fixture.creator.id,
                intents,
                authentication: TEST_AUTHENTICATION,
                replaceExisting: true,
            })),
        );
        expect(replaceCapture.result).toEqual({ ok: true });
        const replaceSummary = replaceCapture.summary!;
        const bindingDeletes = countTableVerb(replaceSummary, "DELETE", "SessionTeamCredentialBinding");
        const bindingInserts = countTableVerb(replaceSummary, "INSERT", "SessionTeamCredentialBinding");
        const bindingSelects = countTableVerb(replaceSummary, "SELECT", "SessionTeamCredentialBinding");

        const storedAfterReplace = await db.sessionTeamCredentialBinding.count({
            where: { sessionId: session.id },
        });
        expect(storedAfterReplace).toBe(15);

        // Cost contract: replaceExisting deletes once and inserts once (not 16 DELETEs + 15 INSERTs)
        expect(bindingDeletes).toBeLessThanOrEqual(1);
        expect(bindingInserts).toBeLessThanOrEqual(1);
        expect(bindingSelects).toBeLessThanOrEqual(2);

        // Incremental mutation (replaceExisting: false): 5 clears + 5 new + 5 unchanged
        const incrementalIntents = [
            ...Array.from({ length: 5 }, (_, i) => ({
                v: 1 as const,
                slot: makeSlot(i),
                resourceId: null,
            })),
            ...Array.from({ length: 5 }, (_, i) => ({
                v: 1 as const,
                slot: makeSlot(i + 5),
                resourceId: fixture.resource.id,
                expectedResourceRevision: fixture.resource.revision,
                deliveryMode: "brokered" as const,
            })),
            ...Array.from({ length: 5 }, (_, i) => ({
                v: 1 as const,
                slot: makeSlot(i + 15),
                resourceId: fixture.resource.id,
                expectedResourceRevision: fixture.resource.revision,
                deliveryMode: "brokered" as const,
            })),
        ];

        const incCapture = await captureSqlTelemetry(() =>
            inTx((tx) => writeSessionTeamCredentialBindingsInTx(tx, {
                sessionId: session.id,
                accountId: fixture.creator.id,
                intents: incrementalIntents,
                authentication: TEST_AUTHENTICATION,
                replaceExisting: false,
            })),
        );
        expect(incCapture.result).toEqual({ ok: true });
        const incSummary = incCapture.summary!;
        expect(countTableVerb(incSummary, "DELETE", "SessionTeamCredentialBinding")).toBeLessThanOrEqual(1);
        expect(countTableVerb(incSummary, "INSERT", "SessionTeamCredentialBinding")).toBeLessThanOrEqual(1);
        expect(countTableVerb(incSummary, "UPDATE", "SessionTeamCredentialBinding")).toBe(0);

        const storedAfterInc = await db.sessionTeamCredentialBinding.count({
            where: { sessionId: session.id },
        });
        expect(storedAfterInc).toBe(15);
    });

    it("3. admitAutomationRunsTx batches scoped conversation trigger verification across N admissions (2N -> 2 SELECTs)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId: randomUUID(),
                active: true,
                metadata: "{}",
                metadataVersion: 1,
            },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                tag: `w68-auto-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
            },
            select: { id: true },
        });

        const count = 12;
        const fixtures: Array<{ automationId: string; triggerId: any }> = [];
        for (let i = 0; i < count; i += 1) {
            const automationId = randomUUID();
            const triggerId = `trg_${randomUUID().replace(/-/g, "")}` as any;
            const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: "prComment" },
                definition: {
                    kind: "prComment",
                    pullRequest: { repository: "owner/repo", number: 100 + i },
                },
            });
            const definition = serializeAutomationStoredDefinitionExecutionRecipeV1({
                v: 1,
                templateVersion: 1,
                template: { t: "plain", v: { v: 1, prompt: "review" } },
                triggerEvidence: null,
                target: { kind: "existingSession", sessionId: session.id },
            });
            if (definition.kind !== "available") {
                throw new Error(`Failed to serialize automation definition: ${definition.kind}`);
            }
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: account.id,
                    name: `Scoped PR Automation ${i}`,
                    enabled: true,
                    targetType: "existing_session",
                    scopeSessionId: session.id,
                    templateCiphertext: definition.serialized,
                    templateVersion: 1,
                    triggers: {
                        create: [{
                            id: triggerId,
                            kind: "prComment",
                            enabled: true,
                            revision: 1,
                            sourceSessionId: session.id,
                            definitionEnvelope: JSON.stringify(envelope),
                        }],
                    },
                    assignments: {
                        create: [{ machineId: machine.id, enabled: true, priority: 10 }],
                    },
                },
            });
            fixtures.push({ automationId, triggerId });
        }

        const nowMs = Date.now();
        const now = new Date(nowMs);
        const triggerEvidenceEnvelope = JSON.stringify({ t: "plain", v: { v: 1, text: "PR comment" } });
        const admissions = [
            ...fixtures.map(({ automationId, triggerId }, i) => ({
                automationId,
                now,
                cause: {
                    kind: "conversation" as const,
                    triggerId,
                    occurrenceKey: createHash("sha256").update(`conv-${i}`).digest("base64url") as any,
                    occurredAt: nowMs,
                },
                triggerEvidenceEnvelope,
                scopedConversationTrigger: {
                    triggerId,
                    triggerKind: "prComment" as const,
                    triggerRevision: 1,
                    sessionId: session.id,
                    pullRequest: { repository: "owner/repo", number: 100 + i },
                },
            })),
            // 1 mismatched PR number to prove fail-closed verification is preserved
            {
                automationId: fixtures[0]!.automationId,
                now,
                cause: {
                    kind: "conversation" as const,
                    triggerId: fixtures[0]!.triggerId,
                    occurrenceKey: createHash("sha256").update("conv-mismatch").digest("base64url") as any,
                    occurredAt: nowMs,
                },
                triggerEvidenceEnvelope,
                scopedConversationTrigger: {
                    triggerId: fixtures[0]!.triggerId,
                    triggerKind: "prComment" as const,
                    triggerRevision: 1,
                    sessionId: session.id,
                    pullRequest: { repository: "owner/repo", number: 99999 },
                },
            },
        ];

        const capture = await captureSqlTelemetry(() =>
            inTx((tx) => admitAutomationRunsTx({
                tx,
                accountId: account.id,
                admissions,
            })),
        );
        expect(capture.result).toHaveLength(count + 1);
        for (let i = 0; i < count; i += 1) {
            expect(capture.result[i]?.kind).toBe("admitted");
        }
        expect(capture.result[count]).toEqual({ kind: "ineligible", reason: "triggerKindMismatch" });

        const summary = capture.summary!;
        const triggerSelects = countTableVerb(summary, "SELECT", "AutomationTrigger");
        const accountSelects = countTableVerb(summary, "SELECT", "Account");

        // Cost contract: batched scoped trigger verification eliminates the N per-admission trigger+account SELECTs (14 -> 3, 12 -> 1)
        expect(triggerSelects).toBeLessThanOrEqual(4);
        expect(accountSelects).toBeLessThanOrEqual(3);
    });

    it("4. sweepSep3415WebhookSubscriptionRenewalsV1 batches credential reads across 15 renewable endpoints (15 -> 1 Route SELECT)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const now = new Date("2026-12-10T12:00:00.000Z");
        const soonExpiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
        const extendedExpiresAt = new Date(now.getTime() + 24 * 60 * 60_000).toISOString();

        const expectedSecretsBySub = new Map<string, string>();
        for (let i = 0; i < 15; i += 1) {
            const opaqueRouteId = `opaque_w68_${i}_${randomUUID()}`;
            const endpointId = `wh_ep_w68_${i}_${randomUUID()}`;
            const subscriptionId = `sub_w68_${i}`;
            const signingSecret = `whsec_${Buffer.from(`secret-${i}-${"x".repeat(24)}`).toString("base64")}`;
            expectedSecretsBySub.set(subscriptionId, signingSecret);

            const route = await db.pluginWebhookRoute.create({
                data: {
                    opaqueRouteId,
                    routingKind: "accountEndpoint",
                    verifierKind: "standard_webhooks_v1",
                    enabled: true,
                    policyVersion: 1,
                },
                select: { id: true },
            });
            await db.pluginWebhookEndpoint.create({
                data: {
                    id: endpointId,
                    accountId: account.id,
                    pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
                    webhookContributionId: "sep3415-standard-webhook",
                    handlerActionId: "happier.mcp.events/ingest",
                    sourceInstanceId: `src-${i}-${randomUUID()}`,
                    setupKind: "accountEndpointV1",
                    routeId: route.id,
                    routingKind: "accountEndpoint",
                    enabled: true,
                    revision: 1,
                    providerRepositoryHookId: subscriptionId,
                    routingPolicy: {
                        sep3415Subscription: {
                            v: 1,
                            subscriptionId,
                            eventName: "issues.opened",
                            callbackUrl: `https://home.example/v1/plugins/webhooks/${opaqueRouteId}`,
                            expiresAt: soonExpiresAt,
                            requiresMachineOnlySecret: false,
                        },
                    },
                },
            });
            await db.pluginWebhookRoute.update({
                where: { id: route.id },
                data: { accountEndpointId: endpointId },
            });
            await createInitialPluginWebhookCredentialV1({
                routeId: route.id,
                credentialVersionId: `cred_${i}_${randomUUID()}`,
                secret: signingSecret,
            });
        }

        dueEndpointCustodySelects = 0;
        const observedSecrets = new Map<string, string | undefined>();
        const capture = await captureSqlTelemetry(() =>
            sweepSep3415WebhookSubscriptionRenewalsV1({
                now,
                batchSize: 50,
                renewSubscription: async (req) => {
                    observedSecrets.set(req.subscriptionId, req.signingSecret);
                    return { expiresAt: extendedExpiresAt };
                },
            }),
        );

        expect(capture.result.renewed).toBe(15);
        for (const [subId, expectedSecret] of expectedSecretsBySub) {
            expect(observedSecrets.get(subId)).toBe(expectedSecret);
        }

        const summary = capture.summary!;
        const routeSelects = countTableVerb(summary, "SELECT", "PluginWebhookRoute");
        const credSelects = countTableVerb(summary, "SELECT", "PluginWebhookCredential");

        // The due-endpoint SELECT is attributed to the Route table because its
        // custody subquery contains the first FROM. Credential loading still
        // has exactly one batched Route SELECT across all 15 endpoints.
        expect(dueEndpointCustodySelects).toBe(1);
        expect(routeSelects - dueEndpointCustodySelects).toBe(1);
        expect(credSelects).toBeLessThanOrEqual(2);
    });

    it("5. readSessionMessagePage turnProjection handles 1,050 seqs on SQLite without P2029 (>999 binds)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `w68-p2029-msg-${randomUUID()}`,
                encryptionMode: "plain",
                metadata: "{}",
                seq: 1050,
            },
            select: { id: true },
        });
        const allSeqs = Array.from({ length: 1050 }, (_, i) => i + 1);
        const now = new Date();
        for (let offset = 0; offset < allSeqs.length; offset += 100) {
            const slice = allSeqs.slice(offset, offset + 100);
            await db.sessionMessage.createMany({
                data: slice.map((seq) => ({
                    sessionId: session.id,
                    seq,
                    content: { t: "plain", v: { role: "user", content: { type: "text", text: `m-${seq}` } } },
                    createdAt: now,
                    updatedAt: now,
                })),
            });
        }
        await db.sessionTurn.create({
            data: {
                sessionId: session.id,
                turnId: "turn-large-1",
                status: "completed",
                startedAt: BigInt(now.getTime()),
                updatedAt: BigInt(now.getTime()),
                transcriptAnchorProjectionVersion: 1,
                transcriptAnchorMinSeq: 1,
                transcriptAnchorMaxSeq: 1050,
                transcriptAnchorsJson: JSON.stringify({
                    v: 1,
                    userMessageSeqs: allSeqs,
                    finalAssistantMessageSeq: 1050,
                }),
            },
        });

        resetBindTracker();
        const page = await readSessionMessagePage({
            userId: account.id,
            sessionId: session.id,
            authentication: TEST_AUTHENTICATION,
            query: { projection: "turns", limit: 10 },
        });
        expect(page.status).toBe(200);
        if (page.status === 200) {
            expect(page.body.messages).toHaveLength(1050);
            expect(page.body.messages[0]?.seq).toBe(1050);
            expect(page.body.messages[1049]?.seq).toBe(1);
        }
        expectPortableBindCeiling("readSessionMessagePage(turnProjection, 1,050 seqs)");
    });

    it("6. retainArtifactBodyRevisionInTx handles 1,050 pinnedBodyVersions on SQLite without P2029 (>999 binds)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const now = new Date();
        const artifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                header: Buffer.from("{}"),
                headerVersion: 1,
                body: Buffer.from("{}"),
                bodyVersion: 3,
                dataEncryptionKey: Buffer.from("plain"),
            },
            select: { id: true },
        });
        await db.artifactRevision.createMany({
            data: [
                { artifactId: artifact.id, bodyVersion: 1, body: Buffer.from("v1"), createdAt: now },
                { artifactId: artifact.id, bodyVersion: 2, body: Buffer.from("v2"), createdAt: now },
            ],
        });

        resetBindTracker();
        const pinnedVersions = Array.from({ length: 1050 }, (_, i) => i + 10);
        await inTx((tx) => retainArtifactBodyRevisionInTx(tx, {
            artifactId: artifact.id,
            bodyVersion: 3,
            bodyWrittenBy: null,
            body: new Uint8Array(Buffer.from("v3")),
            createdAt: now,
            pinnedBodyVersions: pinnedVersions,
        }));
        expectPortableBindCeiling("retainArtifactBodyRevisionInTx(1,050 pinnedBodyVersions)");
    });

    it("7. countActiveTeamOwnersInTx handles 1,050 excludeMembershipIds on SQLite without P2029 (>999 binds)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const team = await db.team.create({ data: { name: `W68 Team ${randomUUID()}` }, select: { id: true } });
        const ownerMembership = await db.teamMembership.create({
            data: { teamId: team.id, accountId: account.id, role: "owner", status: "active" },
            select: { id: true },
        });
        const fakeExcluded = Array.from({ length: 1050 }, (_, i) => `fake-membership-${i}`);

        resetBindTracker();
        const countExcludingFakes = await inTx((tx) =>
            countActiveTeamOwnersInTx(tx, { teamId: team.id, excludeMembershipIds: fakeExcluded }),
        );
        expect(countExcludingFakes).toBe(1);
        expectPortableBindCeiling("countActiveTeamOwnersInTx(1,050 fake excluded)");

        resetBindTracker();
        const countExcludingOwner = await inTx((tx) =>
            countActiveTeamOwnersInTx(tx, {
                teamId: team.id,
                excludeMembershipIds: [...fakeExcluded, ownerMembership.id],
            }),
        );
        expect(countExcludingOwner).toBe(0);
        expectPortableBindCeiling("countActiveTeamOwnersInTx(1,051 excluded incl owner)");
    });

    it("8. growthStore.ts reuses module-level TextDecoder (0 per-call allocations across 15 reads)", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const siteId = `site-${randomUUID()}`;
        const placementKey = `${ACCOUNT_SCOPED_KV_RESERVED_PREFIX}growth/v1/placement/${Buffer.from(siteId, "utf8").toString("hex")}`;
        await db.userKVStore.create({
            data: {
                accountId: account.id,
                key: placementKey,
                version: 1,
                value: Buffer.from(JSON.stringify({ v: 1, placement: { kind: "cloud" } })),
            },
        });
        const OriginalTextDecoder = globalThis.TextDecoder;
        let textDecoderAllocations = 0;
        class CountingTextDecoder extends OriginalTextDecoder {
            constructor(...args: ConstructorParameters<typeof TextDecoder>) {
                super(...args);
                textDecoderAllocations += 1;
            }
        }
        vi.stubGlobal("TextDecoder", CountingTextDecoder);
        for (let i = 0; i < 15; i += 1) {
            const rec = await inTx((tx) => readGrowthPlacementForAdmissionInTx(tx, account.id, siteId));
            expect(rec?.placement.kind).toBe("cloud");
        }
        expect(textDecoderAllocations).toBe(0);
    });
});
