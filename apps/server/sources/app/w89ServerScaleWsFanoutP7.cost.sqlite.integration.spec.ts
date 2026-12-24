import { randomUUID } from "node:crypto";
import tweetnacl from "tweetnacl";
import type { Server } from "socket.io";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
    AutomationRunCauseSchema,
    deriveAutomationOccurrenceKeyV1,
    encodePasswordCredentialFieldV1,
    serializeAutomationRunExecutionRecipeV1,
    signAccountContentKeyBindingV1,
    type SessionServerStartDispatchRequestV1,
} from "@happier-dev/protocol";
import { ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1 } from "@happier-dev/protocol/auth/accountSecurity";

import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { createSessionServerStartAutomationIngress, createSessionServerStartDaemonDispatcher } from "@/app/api/socket/sessionServerStartDispatcher";
import { buildAccountConnectedServicesProjection } from "@/app/api/routes/account/connectedServicesProjection";
import { completeVoiceSession, readVoiceSessionCompletionLease } from "@/app/api/routes/voice/voiceSessionComplete";
import { createVoiceProviderConversationIdentity } from "@/app/api/routes/voice/voiceProviderConversationIdentity";
import {
    createConnectedAccountAttemptTransaction,
    readConnectedAccountAttemptTransaction,
} from "@/app/api/routes/connect/connectedAccountAttemptTransactions/connectedAccountAttemptTransactionStore";
import { registerAccountSecurityRoutes } from "@/app/api/routes/auth/registerAccountSecurityRoutes";
import { registerSlackSharedInstallationOAuthRoutes } from "@/app/api/routes/plugins/webhooks/registerSlackSharedInstallationOAuthRoutes";
import { oauthStateAttemptKey } from "@/app/api/routes/connect/connectRoutes.oauthStateAttempt";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { db } from "@/storage/db";
import * as inTxModule from "@/storage/inTx";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

type SqlSummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countTableVerb(summary: SqlSummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W89-SERVER-SCALE-WS-FANOUT-P7 SQLite Cost Contracts (W4, W6, W7, W8)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w89-srv-ws-p7-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
                HAPPIER_PUBLIC_SERVER_URL: "https://home.example.test",
                HAPPIER_SERVER_IDENTITY_ID: "srv_w89_home",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 300_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("W4: sessionServerStartDispatcher uses inReadSnapshot (0 write-mode inTx) and short-circuits missing target", async () => {
        const suffix = randomUUID();
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const sourceMachineId = `w4-src-${suffix}`;
        const targetMachineId = `w4-tgt-${suffix}`;
        const targetInstallationId = `w4-inst-${suffix}`;
        await db.machine.create({ data: { id: sourceMachineId, accountId: account.id, metadata: "{}" } });
        await db.machine.create({
            data: {
                id: targetMachineId,
                accountId: account.id,
                metadata: "{}",
                installationId: targetInstallationId,
                operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        const recipe = serializeAutomationRunExecutionRecipeV1({
            v: 1,
            templateVersion: 1,
            template: { t: "plain", v: { v: 1, prompt: "Run" } },
            triggerEvidence: null,
            target: {
                kind: "newSession",
                spawn: {
                    executionTarget: { serverId: "server-1", machineId: targetMachineId },
                    directory: { kind: "path", path: "/workspace" },
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.example", localId: "example" } },
                },
            },
            assignmentMachineIds: [targetMachineId],
        });
        if (recipe.kind !== "available") throw new Error("recipe failed");
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: `w4-auto-${suffix}`,
                enabled: true,
                targetType: "new_session",
                templateCiphertext: recipe.serialized,
                templateVersion: 1,
                triggers: {
                    create: {
                        kind: "schedule",
                        scheduleKind: "interval",
                        everyMs: 120_000,
                    },
                },
            },
            select: { id: true, triggers: { select: { id: true, revision: true } } },
        });
        const trigger = automation.triggers[0]!;
        const scheduledFor = new Date(Date.now() - 60_000);
        const cause = AutomationRunCauseSchema.parse({
            kind: "trigger",
            triggerId: trigger.id,
            triggerRevision: trigger.revision,
            triggerKind: "schedule",
            occurrenceKey: deriveAutomationOccurrenceKeyV1({
                triggerId: trigger.id,
                evidence: {
                    v: 1,
                    kind: "schedule",
                    scheduledFor: scheduledFor.getTime(),
                },
            }),
            occurredAt: scheduledFor.getTime(),
            evidence: { scheduledFor: scheduledFor.getTime() },
        });
        const run = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: automation.id,
                state: "running",
                claimedByMachineId: sourceMachineId,
                attempt: 1,
                scheduledAt: scheduledFor,
                dueAt: new Date(Date.now() - 30_000),
                startedAt: new Date(Date.now() - 20_000),
                leaseExpiresAt: new Date(Date.now() + 60_000),
                executionInputEnvelope: recipe.serialized,
                ...encodeAutomationRunCause(cause),
            },
            select: { id: true },
        });

        const inTxSpy = vi.spyOn(inTxModule, "inTx");
        const inReadSpy = vi.spyOn(inTxModule, "inReadSnapshot");

        let capturedDispatch: SessionServerStartDispatchRequestV1 | null = null;
        const ingress = createSessionServerStartAutomationIngress({
            forward: async (raw) => {
                capturedDispatch = raw as SessionServerStartDispatchRequestV1;
                return { type: "error", code: "target_unavailable", retryable: true };
            },
        });
        await ingress({
            accountId: account.id,
            sourceMachineId,
            request: {
                v: 1,
                kind: "session.serverStart.ingress",
                runId: run.id,
                attempt: 1,
                requestEnvelope: { t: "plain", v: { prompt: "go" } },
            },
        });
        expect(capturedDispatch).not.toBeNull();
        // BEFORE: resolveSessionServerStartDispatchFromServer called write-mode inTx.
        // AFTER: 0 write-mode inTx calls, uses inReadSnapshot.
        expect(inTxSpy).toHaveBeenCalledTimes(0);
        expect(inReadSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

        // Also test resolveCurrentTargetFromServer via dispatcher with a missing machine -> short-circuits!
        inTxSpy.mockClear();
        inReadSpy.mockClear();
        const missingDispatch: SessionServerStartDispatchRequestV1 = {
            ...capturedDispatch!,
            target: {
                ...capturedDispatch!.target,
                machineId: `missing-mach-${suffix}`,
            },
        };
        const fakeTarget = {
            id: "sock-1",
            data: {
                clientType: "machine-scoped",
                machineId: missingDispatch.target.machineId,
                verifiedMachineInstallationId: missingDispatch.target.machineInstallationId,
            },
        } as never;
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as unknown as Server,
            forwardRpc: async (params) => {
                const guarded = await params.targetGuard?.runOperation?.({
                    target: fakeTarget,
                    readLatestTarget: async () => fakeTarget,
                    operation: async () => "ok",
                });
                expect(guarded?.status).toBe("unavailable");
                return { ok: false, error: "unavailable" };
            },
            wakeManagedTarget: async () => undefined,
        });
        const { summary } = await captureSqlTelemetry(() => dispatcher(missingDispatch));
        expect(inTxSpy).toHaveBeenCalledTimes(0);
        expect(inReadSpy).toHaveBeenCalledTimes(1);
        // BEFORE: ran Promise.all([machine, currentness, automationRun]) = 3 SELECTs even when machine was missing!
        // AFTER: short-circuits after machine SELECT = 0 AutomationRun SELECTs!
        expect(countTableVerb(summary!, "SELECT", "AutomationRun")).toBe(0);
    });

    it("W6: completeVoiceSession avoids legacy null-key VoiceConversation query when keyed conversation exists", async () => {
        const suffix = randomUUID();
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const conversationId = `conv-w6-${suffix}`;
        const identity = createVoiceProviderConversationIdentity({
            providerId: hostedRealtimeBridgeProviderId,
            providerConversationId: conversationId,
        });
        const lease = await db.voiceSessionLease.create({
            data: {
                accountId: account.id,
                providerId: hostedRealtimeBridgeProviderId,
                grantedBy: "plan",
                periodKey: "2026-12",
                providerBindingNonce: `nonce-${suffix}`,
                providerConversationId: conversationId,
                reservedSeconds: 60,
                attestedDurationSeconds: 15,
                claimedAt: new Date(Date.now() - 20_000),
                endedAt: new Date(Date.now() - 5_000),
                expiresAt: new Date(Date.now() + 60_000),
            },
            select: { id: true },
        });
        await db.voiceConversation.create({
            data: {
                accountId: account.id,
                leaseId: lease.id,
                providerId: hostedRealtimeBridgeProviderId,
                providerConversationId: conversationId,
                providerConversationKey: identity.providerConversationKey,
                durationSeconds: 15,
                grantedBy: "plan",
                grantPeriodKey: "2026-12",
            },
        });
        // Simulate concurrent completion after initial replay read (lease.conversation === null).
        const loadedLease = await readVoiceSessionCompletionLease(account.id, lease.id);
        expect(loadedLease).not.toBeNull();
        const staleLease = { ...loadedLease!, conversation: null };

        const { result, summary } = await captureSqlTelemetry(() =>
            completeVoiceSession({
                userId: account.id,
                leaseId: lease.id,
                providerConversationId: conversationId,
                lease: staleLease,
            }),
        );
        expect(result).toEqual({ ok: true, durationSeconds: 15 });
        // BEFORE: Promise.all ran BOTH keyed findUnique AND legacy providerConversationKey: null findFirst (3 VoiceConversation SELECTs, 7 SQL total).
        // AFTER: sequential reads skip legacy scan when keyed row exists (<= 2 VoiceConversation SELECTs, <= 6 SQL total).
        expect(countTableVerb(summary!, "SELECT", "VoiceConversation")).toBeLessThanOrEqual(2);
        expect(summary!.sqlCount).toBeLessThanOrEqual(6);
    });

    it("W7: buildAccountConnectedServicesProjection short-circuits empty accounts portably on SQLite with 0 Promise.all in tx", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const promiseAllSpy = vi.spyOn(Promise, "all");
        const { result, summary } = await captureSqlTelemetry(() =>
            inReadSnapshot((tx) =>
                buildAccountConnectedServicesProjection({
                    tx,
                    accountId: account.id,
                    includeGroups: true,
                    env: process.env,
                }),
            ),
        );
        expect(result.connectedAccountsV4).toEqual([]);
        expect(result.connectedAccountGroupsV4).toEqual([]);
        expect(promiseAllSpy).toHaveBeenCalledTimes(0);
        // BEFORE on SQLite: ran Promise.all([ServiceAccountToken findMany, ConnectedServiceAuthGroup findMany]) (2 Promise.all calls, 5 SQL incl. BEGIN/PRAGMA/COMMIT).
        // AFTER: 1 portable EXISTS check, 0 Promise.all in tx, 4 SQL total (BEGIN/PRAGMA/EXISTS/COMMIT)!
        expect(summary!.sqlCount).toBeLessThanOrEqual(4);
        expect(countTableVerb(summary!, "SELECT", "ConnectedServiceAuthGroup")).toBe(0);
    });

    it("W8: pure-read attempt transaction, E2EE password challenge, and Slack OAuth callback use inReadSnapshot (0 write-mode inTx)", async () => {
        const suffix = randomUUID();
        const signing = tweetnacl.sign.keyPair();
        const content = tweetnacl.box.keyPair();
        const account = await db.account.create({
            data: {
                encryptionMode: "e2ee",
                publicKey: Buffer.from(signing.publicKey).toString("hex"),
                contentPublicKey: new Uint8Array(content.publicKey),
                contentPublicKeySig: signAccountContentKeyBindingV1({
                    accountSigningSecretKey: signing.secretKey,
                    contentPublicKey: content.publicKey,
                }),
            },
            select: { id: true },
        });
        const plainAccount = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });

        const nowMs = Date.now();
        const created = await createConnectedAccountAttemptTransaction({
            accountId: plainAccount.id,
            kind: "oauth",
            attemptId: `att-w8-${suffix}`,
            content: { t: "plain", v: { step: 1 } },
            expiresAtMs: nowMs + 60_000,
            scope: {
                machineId: "m-w8",
                service: { pluginId: "acme.test", localId: "default" },
                modeId: "oauth",
                intent: "connect",
                phase: "awaitingOAuth",
                createdAtMs: nowMs,
            },
        });
        expect(created.status).toBe("ok");

        const inTxSpy = vi.spyOn(inTxModule, "inTx");

        // W8a: readConnectedAccountAttemptTransaction (active non-expired row) -> 0 write-mode inTx!
        const readAttempt = await readConnectedAccountAttemptTransaction({
            accountId: plainAccount.id,
            attemptId: `att-w8-${suffix}`,
            nowMs: nowMs + 1_000,
        });
        expect(readAttempt.status).toBe("ok");
        expect(inTxSpy).toHaveBeenCalledTimes(0);

        // W8b: registerAccountSecurityRoutes E2EE password mutation challenge -> 0 write-mode inTx!
        const app = createAuthenticatedTestApp();
        registerAccountSecurityRoutes(app);
        const res = await app.inject({
            method: "POST",
            url: ACCOUNT_PASSWORD_MUTATION_CHALLENGE_PATH_V1,
            headers: { "x-test-user-id": account.id },
            payload: {
                v: 1,
                action: "connect",
                expectedCredentialRevision: null,
                normalizedNativeEmail: `w8-${suffix}@example.com`,
                newE2eePassword: {
                    authKey: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(7)),
                    envelope: {
                        v: 1,
                        accountSigningPublicKey: encodePasswordCredentialFieldV1(signing.publicKey),
                        kdf: {
                            algorithm: "argon2id13",
                            salt: encodePasswordCredentialFieldV1(new Uint8Array(16).fill(1)),
                            opsLimit: 3,
                            memLimitBytes: 64 * 1024 * 1024,
                            outputBytes: 32,
                        },
                        cipher: {
                            algorithm: "aes256gcm",
                            nonce: encodePasswordCredentialFieldV1(new Uint8Array(12).fill(2)),
                            ciphertext: encodePasswordCredentialFieldV1(new Uint8Array(48).fill(3)),
                        },
                    },
                },
            },
        });
        expect(res.statusCode, res.body).toBe(200);
        expect(inTxSpy).toHaveBeenCalledTimes(0);

        // W8c: registerSlackSharedInstallationOAuthRoutes callback -> 0 write-mode inTx!
        const slackApp = createAuthenticatedTestApp();
        const slackEnv: NodeJS.ProcessEnv = {
            ...process.env,
            HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            PUBLIC_SERVER_URL: "https://home.example.test",
            HAPPIER_ALWAYS_ON_SLACK_APP_ID: "A123",
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: "C123",
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: "S123",
            HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: "chat:write",
            HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: `wh-slack-${suffix}`,
        };
        registerSlackSharedInstallationOAuthRoutes(slackApp, { env: slackEnv });
        const state = `st-${suffix}`;
        await db.repeatKey.create({
            data: {
                key: oauthStateAttemptKey(`webhook_slack_${state}`),
                value: JSON.stringify({
                    accountId: plainAccount.id,
                    app: {
                        routeId: "missing-route",
                        appId: "A123",
                        clientId: "C123",
                        redirectUri: "https://home.example.test/v1/plugins/webhooks/slack/callback",
                    },
                }),
                expiresAt: new Date(Date.now() + 60_000),
            },
        });
        const slackRes = await slackApp.inject({
            method: "GET",
            url: `/v1/plugins/webhooks/slack/callback?state=${encodeURIComponent(state)}&code=test-code`,
        });
        expect(slackRes.statusCode, slackRes.body).toBe(302);
        expect(inTxSpy).toHaveBeenCalledTimes(0);

        await app.close();
        await slackApp.close();
    });
});
