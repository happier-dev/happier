import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import * as sqlTelemetry from "@/utils/sqlTelemetry";
import Fastify from "fastify";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import type { Fastify as AppFastify } from "@/app/api/types";

vi.mock("expo-server-sdk", () => ({
    Expo: class {
        static isExpoPushToken(token: unknown) { return typeof token === "string" && token.startsWith("ExponentPushToken["); }
        chunkPushNotifications(messages: unknown[]) { return [messages]; }
        async sendPushNotificationsAsync(messages: unknown[]) { return messages.map(() => ({ status: "ok", id: "ticket-1" })); }
    },
}));

function createValidatedRouteTestApp(userId: string): AppFastify {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    app.decorate("authenticate", async (request: { userId?: string }) => { request.userId = userId; });
    return app as unknown as AppFastify;
}

import {
    listSessionIdsWithDiscussionCursorsInTx,
    loadDiscussionAttentionForAccountsInTx,
    loadDiscussionSessionFactsForAccountInTx,
} from "./attentionFacts";
import { purgeRetiredAccountDeploymentGraphInTx } from "@/app/deployments/deploymentAccountPurge";
import { liveActivityRemoteUpdateRoutes } from "@/app/api/routes/activity/liveActivityRemoteUpdateRoutes";

describe("W55-F Pillars 3 & 4: Discussion attention P2029 & wide-blob select narrowing contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w55f-disc-narrow-",
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
                HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATES_ENABLED: "1",
                HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_MODE: "background_wake_best_effort",
                HAPPIER_LIVE_ACTIVITY_BACKGROUND_WAKE_ENABLED: "1",
                HAPPIER_LIVE_ACTIVITY_REMOTE_UPDATE_DEDUPE_WINDOW_MS: "0",
                HAPPIER_LIVE_ACTIVITY_BACKGROUND_WAKE_MIN_INTERVAL_MS: "0",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("Pillar 3: handles >1,000 session IDs without SQLite P2029 in attentionFacts loaders", async () => {
        const owner = await db.account.create({
            data: { publicKey: `w55f-disc-owner-${randomUUID()}`, encryptionMode: "plain" },
        });
        const peer = await db.account.create({
            data: { publicKey: `w55f-disc-peer-${randomUUID()}`, encryptionMode: "plain" },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: `disc-s-${randomUUID()}`, metadata: "{}", encryptionMode: "plain" },
        });
        const discussion = await db.discussion.create({
            data: {
                ownerAccountId: owner.id,
                encryptionMode: "plain",
                dataEncryptionKey: Buffer.alloc(0),
                anchorSessionId: session.id,
                creationLocalId: `loc-${randomUUID()}`,
                creationEqualityEvidenceV1: { v: 1 },
                createdByAccountId: owner.id,
                titleContent: { t: "plain", v: { v: 1, title: "W55F Discussion" } },
                messageSeq: 2,
                lastMessageAt: new Date(),
            },
        });
        await db.discussionReadState.create({
            data: { discussionId: discussion.id, accountId: owner.id, lastReadSeq: 1 },
        });
        const msg1 = await db.discussionMessage.create({
            data: {
                discussionId: discussion.id,
                localId: `m1-${randomUUID()}`,
                requestEqualityEvidenceV1: { v: 1 },
                seq: 1,
                authorAccountId: owner.id,
                content: { t: "plain", v: { v: 1, text: "human post" } },
            },
        });
        const msg2 = await db.discussionMessage.create({
            data: {
                discussionId: discussion.id,
                localId: `m2-${randomUUID()}`,
                requestEqualityEvidenceV1: { v: 1 },
                seq: 2,
                authorAccountId: peer.id,
                content: { t: "plain", v: { v: 1, text: "unread mention" } },
            },
        });
        await db.discussionMessageMention.create({
            data: { messageId: msg2.id, accountId: owner.id },
        });
        expect(msg1.seq).toBe(1);

        const sessionIds = [session.id, ...Array.from({ length: 2_100 }, (_, i) => `sess_disc_w55f_${i}`)];
        const t0 = performance.now();

        const accountIds = [owner.id, ...Array.from({ length: 2_100 }, (_, i) => `acc_disc_w55f_${i}`)];
        const cursorSessionIds = await inTx((tx) =>
            listSessionIdsWithDiscussionCursorsInTx(tx, { accountIds, sessionIds }),
        );
        expect(cursorSessionIds).toEqual([session.id]);

        const attention = await inTx((tx) =>
            loadDiscussionAttentionForAccountsInTx(tx, { accountIds: [owner.id], sessionIds }),
        );
        expect(attention.get(owner.id)?.get(session.id)?.unreadConversationCount).toBe(1);
        expect(attention.get(owner.id)?.get(session.id)?.unreadMentionCount).toBe(1);

        const sessionFacts = await inTx((tx) =>
            loadDiscussionSessionFactsForAccountInTx(tx, { accountId: owner.id, sessionIds }),
        );
        expect(sessionFacts.participation.get(session.id)).toEqual({ humanAuthored: true, mentioned: true });
        expect(sessionFacts.attention.get(session.id)?.unreadConversationCount).toBe(1);

        const durationMs = Number((performance.now() - t0).toFixed(2));
        console.log("[W55F-P3-P2029]", JSON.stringify({
            sessionCount: sessionIds.length,
            durationMs,
            cursorSessionIds,
            participation: sessionFacts.participation.get(session.id),
            attention: sessionFacts.attention.get(session.id),
        }));
    });

    it("Pillar 4a: deploymentAccountPurge narrows ownedSources ProjectSource query to select id only", async () => {
        const account = await db.account.create({
            data: { publicKey: `w55f-purge-${randomUUID()}`, encryptionMode: "plain" },
        });
        await db.projectSource.create({
            data: {
                id: `ps-${randomUUID()}`,
                createdByAccountId: account.id,
                name: "W55F Source",
                repository: { v: 1, provider: "github", pad: "x".repeat(8_000) },
                owner: { kind: "account", accountId: account.id },
                audience: [],
                attachments: [{ blob: "y".repeat(4_000) }],
            },
        });

        const projectSourceSelects: Array<Record<string, unknown> | undefined> = [];
        const decision = await inTx((tx) => {
            const origFindMany = tx.projectSource.findMany.bind(tx.projectSource);
            const wrappedTx = new Proxy(tx, {
                get(target, prop, receiver) {
                    if (prop === "projectSource") {
                        return new Proxy(target.projectSource, {
                            get(mTarget, mProp, mReceiver) {
                                if (mProp === "findMany") {
                                    return (args?: Record<string, unknown>) => {
                                        projectSourceSelects.push(args);
                                        return origFindMany(args as never);
                                    };
                                }
                                return Reflect.get(mTarget, mProp, mReceiver);
                            },
                        });
                    }
                    return Reflect.get(target, prop, receiver);
                },
            });
            return purgeRetiredAccountDeploymentGraphInTx(wrappedTx, { accountId: account.id, preflight: true });
        });

        console.log("[W55F-P4-PURGE]", JSON.stringify({
            status: decision.status,
            firstProjectSourceArgs: projectSourceSelects[0],
        }));

        expect(decision.status).toBe("ok");
        expect(projectSourceSelects.length).toBeGreaterThanOrEqual(1);
        // First ProjectSource query is ownedSources; must select only { id: true } (not wide repository/owner/audience/attachments JSON blobs).
        expect(projectSourceSelects[0]?.select).toEqual({ id: true });
    });

    it("Pillar 4b: liveActivityRemoteUpdateRoutes narrows AccountLiveActivityTarget findMany select to omit diagnostics and unused rawTokenEncrypted", async () => {
        const account = await db.account.create({
            data: { publicKey: `w55f-liveact-${randomUUID()}`, encryptionMode: "plain" },
        });
        const sessionId = `sess-live-${randomUUID()}`;
        await db.accountLiveActivityTarget.create({
            data: {
                accountId: account.id,
                deviceId: "dev-1",
                serverId: "server-1",
                sessionId,
                activityInstanceKey: "inst-1",
                activityId: "act-1",
                activityName: "HappierFocusLiveActivity",
                targetIdentityHash: `hash-${randomUUID()}`,
                transportMode: "background_wake_best_effort",
                tokenKind: "expo_push_token",
                expoPushToken: "ExponentPushToken[w55f-narrow]",
                rawTokenEncrypted: Buffer.alloc(4096, 7),
                diagnostics: { huge: "d".repeat(16_384) },
            },
        });

        const capturedArgs: Array<Record<string, unknown> | undefined> = [];
        const targetDelegate = db.accountLiveActivityTarget as unknown as {
            findMany: (args?: Record<string, unknown>) => Promise<unknown>;
        };
        const origFindMany = targetDelegate.findMany.bind(targetDelegate);
        targetDelegate.findMany = (args?: Record<string, unknown>) => {
            capturedArgs.push(args);
            return origFindMany(args);
        };

        const app = createValidatedRouteTestApp(account.id);
        liveActivityRemoteUpdateRoutes(app);
        await app.ready();
        try {
            const now = 1_800_000_000_000;
            const { result: res } = await sqlTelemetry.captureSqlTelemetry(() => app.inject({
                method: "POST",
                url: "/v1/live-activity-remote-updates",
                payload: {
                    v: 1,
                    requestId: "req-w55f-narrow-1",
                    createdAt: now,
                    transportMode: "background_wake_best_effort",
                    activityKey: { serverId: "server-1", sessionId, activityName: "HappierFocusLiveActivity" },
                    snapshotFingerprint: "fp-w55f-narrow-1",
                    event: "update",
                    contentState: {
                        version: 1, generatedAt: now, staleAt: now + 30_000, sessionId,
                        title: "Working", subtitle: null, previewText: null, statusText: "Thinking",
                        attentionState: "thinking", defaultTarget: "happier://inbox",
                        sessionTarget: `happier://session/server-1/${sessionId}`,
                        overflowCount: 0, totalAttentionCount: 1, allowActionButtons: false,
                        labels: { title: "Happier", openLabel: "Open", inboxLabel: "Inbox", attentionLabel: "Attention" },
                    },
                },
            }));
            expect(res.statusCode, res.body).toBe(200);
            const select = capturedArgs[0]?.select as Record<string, unknown> | undefined;
            console.log("[W55F-P4-LIVEACT]", JSON.stringify({
                statusCode: res.statusCode,
                selectKeys: select ? Object.keys(select) : null,
            }));
            // BEFORE: select is undefined (fetches wide diagnostics JSON + rawTokenEncrypted Bytes + all 24 columns).
            // AFTER: explicit narrow select omitting diagnostics AND omitting rawTokenEncrypted on background_wake_best_effort.
            expect(select).toBeDefined();
            expect(select?.diagnostics).toBeUndefined();
            expect(select?.rawTokenEncrypted).toBeUndefined();
        } finally {
            targetDelegate.findMany = origFindMany;
            await app.close();
        }
    });
});
