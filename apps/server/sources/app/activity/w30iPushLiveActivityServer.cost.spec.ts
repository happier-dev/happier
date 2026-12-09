import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
    sendAccountExpoPushMessagesSpy,
    listSessionPersonalEventRecipientsSpy,
    isServerFeatureEnabledForHomeSpy,
    getOrCreateServerIdentityIdSpy,
    hasFocusedComputerUiForAccountsSpy,
    accountFindManySpy,
    accountPushTokenFindManySpy,
    sessionFindUniqueSpy,
    liveActivityFindManySpy,
    liveActivityUpsertSpy,
    sessionFindFirstSpy,
    expoSendPushNotificationsAsyncSpy,
    expoChunkPushNotificationsSpy,
} = vi.hoisted(() => ({
    sendAccountExpoPushMessagesSpy: vi.fn(async () => ({
        acceptedCount: 0,
        failedCount: 0,
        invalidCredentials: false,
        accepted: new Set(),
    })),
    listSessionPersonalEventRecipientsSpy: vi.fn(),
    isServerFeatureEnabledForHomeSpy: vi.fn(async () => true),
    getOrCreateServerIdentityIdSpy: vi.fn(async () => "server-w30i"),
    hasFocusedComputerUiForAccountsSpy: vi.fn(async () => new Set<string>()),
    accountFindManySpy: vi.fn(),
    accountPushTokenFindManySpy: vi.fn(),
    sessionFindUniqueSpy: vi.fn(),
    liveActivityFindManySpy: vi.fn(),
    liveActivityUpsertSpy: vi.fn(),
    sessionFindFirstSpy: vi.fn(),
    expoSendPushNotificationsAsyncSpy: vi.fn(),
    expoChunkPushNotificationsSpy: vi.fn(),
}));

vi.mock("@/storage/db", () => ({
    db: {
        account: { findMany: accountFindManySpy },
        accountPushToken: { findMany: accountPushTokenFindManySpy },
        session: { findUnique: sessionFindUniqueSpy, findFirst: sessionFindFirstSpy },
        accountLiveActivityTarget: {
            findMany: liveActivityFindManySpy,
            upsert: liveActivityUpsertSpy,
            updateMany: vi.fn(async () => ({ count: 1 })),
        },
    },
}));

vi.mock("@/app/session/personal/eventEligibility", () => ({
    listSessionPersonalEventRecipients: listSessionPersonalEventRecipientsSpy,
}));

vi.mock("@/app/features/catalog/serverFeatureGate", () => ({
    isServerFeatureEnabledForHome: isServerFeatureEnabledForHomeSpy,
}));

vi.mock("@/app/serverIdentity/serverIdentity", () => ({
    getOrCreateServerIdentityId: getOrCreateServerIdentityIdSpy,
}));

vi.mock("@/app/events/eventRouter", () => ({
    eventRouter: {
        hasFocusedComputerUiForAccounts: hasFocusedComputerUiForAccountsSpy,
        emitEphemeral: vi.fn(async () => undefined),
    },
}));

vi.mock("./accountPushTransport", () => ({
    sendAccountExpoPushMessages: sendAccountExpoPushMessagesSpy,
}));

vi.mock("expo-server-sdk", () => {
    class Expo {
        static isExpoPushToken(token: unknown) {
            return typeof token === "string" && token.startsWith("ExponentPushToken[");
        }
        chunkPushNotifications(messages: unknown[]) {
            return expoChunkPushNotificationsSpy(messages);
        }
        async sendPushNotificationsAsync(chunk: unknown[]) {
            return await expoSendPushNotificationsAsyncSpy(chunk);
        }
    }
    return { Expo };
});

import { ActivityRemoteAlertV2Schema } from "@happier-dev/protocol/push/activityRemoteAlert";
import {
    deriveAccountRemoteAlertPolicyV1,
    DeviceRemoteAlertPolicyV1Schema,
} from "@happier-dev/protocol/account/settings/accountRemoteAlertPolicy";
import { submitSessionActivityRemoteAlerts } from "./remoteAlerts/submitSessionActivityRemoteAlerts";
import { sendExpoBackgroundWakeLiveActivityUpdates } from "./liveActivities/providers/expoBackgroundWakeProvider";
import { liveActivityTargetsRoutes } from "@/app/api/routes/activity/liveActivityTargetsRoutes";

function buildRemoteAlertPolicy(mutePhoneWhenComputerFocused = false) {
    const policy = deriveAccountRemoteAlertPolicyV1({
        sessionRemoteAlertsEnabled: true,
        attentionDeliveryPolicyV1: {
            mutePhoneWhenComputerFocused,
            privacy: { defaultPreviewBehavior: "status_only" },
        },
    });
    return {
        settingsVersion: 5,
        policy,
    };
}

function buildDeviceRemoteAlerts() {
    return DeviceRemoteAlertPolicyV1Schema.parse({
        v: 1,
        enabled: true,
        nativeConsumer: "ios_service_extension_v1",
        quietHoursOverride: { mode: "account" },
        foregroundBehavior: "account",
        previewCeiling: "status_only",
        soundVolume: 1,
    });
}

describe("W30-I server push, remote alerts & Live Activity cost contracts", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        isServerFeatureEnabledForHomeSpy.mockResolvedValue(true);
        getOrCreateServerIdentityIdSpy.mockResolvedValue("server-w30i");
        hasFocusedComputerUiForAccountsSpy.mockResolvedValue(new Set<string>());
        sessionFindUniqueSpy.mockResolvedValue({ accountId: "owner-1", agentStateVersion: 1 });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("S1: validates ActivityRemoteAlertV2 once across N accounts x M devices, skips empty focus RPC, and overlaps account/device reads", async () => {
        const accountCount = 25;
        const devicesPerAccount = 3;
        const accountIds = Array.from({ length: accountCount }, (_, i) => `acct-${i}`);

        listSessionPersonalEventRecipientsSpy.mockResolvedValue(
            accountIds.map((accountId) => ({
                accountId,
                reason: "follow",
                follow: {
                    event: { kind: "finished" },
                    policies: [{ preset: "everything" }],
                },
            })),
        );

        let accountQueryStarted = false;
        let deviceQueryStarted = false;
        let overlappedQueries = false;
        let releaseAccounts!: () => void;
        const accountsGate = new Promise<void>((resolve) => { releaseAccounts = resolve; });

        accountFindManySpy.mockImplementation(async () => {
            accountQueryStarted = true;
            if (deviceQueryStarted) {
                overlappedQueries = true;
                releaseAccounts();
            } else {
                await Promise.race([
                    accountsGate,
                    new Promise<void>((resolve) => setTimeout(resolve, 25)),
                ]);
            }
            return accountIds.map((id) => ({
                id,
                settingsVersion: 5,
                remoteAlertPolicy: buildRemoteAlertPolicy(false),
            }));
        });

        accountPushTokenFindManySpy.mockImplementation(async () => {
            deviceQueryStarted = true;
            if (accountQueryStarted) {
                overlappedQueries = true;
                releaseAccounts();
            }
            return accountIds.flatMap((accountId) =>
                Array.from({ length: devicesPerAccount }, (_, d) => ({
                    accountId,
                    token: `ExponentPushToken[${accountId}-dev-${d}]`,
                    remoteAlerts: buildDeviceRemoteAlerts(),
                })),
            );
        });

        const parseSpy = vi.spyOn(ActivityRemoteAlertV2Schema, "parse");

        const alerted = await submitSessionActivityRemoteAlerts({
            sessionId: "sess-fanout-1",
            event: "ready",
            committedMessage: { domain: "session_transcript", seq: 42 },
            finishedOccurrence: {
                kind: "ready",
                messageSeq: 42,
                observedAtMs: 1_800_000_000_000,
            } as never,
            now: new Date(1_800_000_000_000),
        });

        expect(alerted).toHaveLength(accountCount);
        expect(sendAccountExpoPushMessagesSpy).toHaveBeenCalledTimes(1);
        const sentDeliveries = sendAccountExpoPushMessagesSpy.mock.calls[0]?.[0] as Array<{
            accountId: string;
            token: string;
            message: { data: Record<string, unknown> };
        }>;
        expect(sentDeliveries).toHaveLength(accountCount * devicesPerAccount);
        expect(sentDeliveries[0]?.message.data).toMatchObject({
            type: "activity_alert",
            v: 2,
            serverId: "server-w30i",
            sessionId: "sess-fanout-1",
            accountId: "acct-0",
            previewBehavior: "status_only",
        });
        expect(sentDeliveries.at(-1)?.message.data).toMatchObject({
            accountId: `acct-${accountCount - 1}`,
        });

        // Cost contracts:
        // 1) Parse ActivityRemoteAlertV2Schema at most once instead of 75 times
        expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(1);
        // 2) Skip hasFocusedComputerUiForAccounts when no policy enables mutePhoneWhenComputerFocused
        expect(hasFocusedComputerUiForAccountsSpy).not.toHaveBeenCalled();
        // 3) Overlap account.findMany and accountPushToken.findMany instead of serial awaits
        expect(overlappedQueries).toBe(true);
    });

    it("S2: measures shared Expo background-wake request payload once per batch and dispatches chunks concurrently", async () => {
        const sharedRequest = {
            v: 1 as const,
            requestId: "wake-batch-1",
            createdAt: 1_800_000_000_000,
            transportMode: "background_wake_best_effort" as const,
            activityKey: {
                serverId: "server-1",
                sessionId: "session-1",
                activityName: "HappierFocusLiveActivity" as const,
            },
            snapshotFingerprint: "fp-batch-1",
            event: "end" as const,
        };

        const items = Array.from({ length: 60 }, (_, idx) => ({
            expoPushToken: `ExponentPushToken[target-${idx}]`,
            request: sharedRequest,
        }));

        // Split into 4 chunks of 15 messages
        expoChunkPushNotificationsSpy.mockImplementation((messages: unknown[]) => {
            const chunks: unknown[][] = [];
            for (let i = 0; i < messages.length; i += 15) {
                chunks.push(messages.slice(i, i + 15));
            }
            return chunks;
        });

        let inFlight = 0;
        let maxInFlight = 0;
        expoSendPushNotificationsAsyncSpy.mockImplementation(async (chunk: unknown[]) => {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            await new Promise((resolve) => setTimeout(resolve, 15));
            inFlight -= 1;
            return chunk.map(() => ({ status: "ok" }));
        });

        let fullPayloadStringifies = 0;
        const originalStringify = JSON.stringify;
        vi.spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: unknown[]) => {
            if (value && typeof value === "object" && "data" in value) {
                fullPayloadStringifies += 1;
            }
            return (originalStringify as (...args: unknown[]) => string)(value, ...rest);
        }) as typeof JSON.stringify);

        const results = await sendExpoBackgroundWakeLiveActivityUpdates(items);

        expect(results).toHaveLength(60);
        expect(results.every((r) => r.status === "sent_best_effort")).toBe(true);
        // Cost contracts:
        // 1) Shared request payload serialized once (not 60 times)
        expect(fullPayloadStringifies).toBeLessThanOrEqual(2);
        // 2) Chunks dispatched concurrently (not strictly serially)
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
    });

    it("S3: GET /v1/live-activity-targets uses narrow explicit select excluding wide diagnostics/unused columns", async () => {
        const routes = new Map<string, (req: any, reply: any) => Promise<unknown>>();
        const fakeApp = {
            authenticate: vi.fn(),
            post: vi.fn((path: string, _opts: unknown, handler: (req: any, reply: any) => Promise<unknown>) => {
                routes.set(`POST ${path}`, handler);
            }),
            get: vi.fn((path: string, _opts: unknown, handler: (req: any, reply: any) => Promise<unknown>) => {
                routes.set(`GET ${path}`, handler);
            }),
            delete: vi.fn((path: string, _opts: unknown, handler: (req: any, reply: any) => Promise<unknown>) => {
                routes.set(`DELETE ${path}`, handler);
            }),
        };

        liveActivityTargetsRoutes(fakeApp as never);

        const now = new Date(1_800_000_000_000);
        liveActivityFindManySpy.mockResolvedValue([
            {
                id: "lat-1",
                deviceId: "dev-1",
                serverId: "srv-1",
                sessionId: "sess-1",
                activityInstanceKey: "srv-1:HappierFocusLiveActivity:sess-1",
                activityId: "act-1",
                activityName: "HappierFocusLiveActivity",
                transportMode: "direct_apns",
                bundleId: "dev.happier.app",
                environment: "sandbox",
                tokenKind: "activitykit_update_token",
                rawTokenEncrypted: new Uint8Array([1, 2, 3]),
                expoPushToken: null,
                clientServerUrl: "https://home.example",
                createdAt: now,
                updatedAt: now,
                endedAt: null,
                lastPushedAt: null,
                failureCount: 0,
                lastFailureCode: null,
            },
        ]);

        const sentReplies: unknown[] = [];
        const reply = {
            code: vi.fn().mockReturnThis(),
            send: vi.fn((body: unknown) => {
                sentReplies.push(body);
                return body;
            }),
        };

        const getHandler = routes.get("GET /v1/live-activity-targets");
        expect(getHandler).toBeDefined();
        await getHandler!({ userId: "acct-1" }, reply);

        expect(liveActivityFindManySpy).toHaveBeenCalledTimes(1);
        const queryArgs = liveActivityFindManySpy.mock.calls[0]?.[0] as { select?: Record<string, boolean> };
        // Cost contract: explicit select omits diagnostics / lastPayloadHash / targetIdentityHash / previewCeiling
        expect(queryArgs.select).toBeDefined();
        expect(queryArgs.select?.diagnostics).toBeUndefined();
        expect(queryArgs.select?.lastPayloadHash).toBeUndefined();
        expect(queryArgs.select?.targetIdentityHash).toBeUndefined();
        expect(queryArgs.select?.previewCeiling).toBeUndefined();
        expect(sentReplies[0]).toEqual({
            targets: [
                expect.objectContaining({
                    id: "lat-1",
                    hasRawToken: true,
                    hasExpoPushToken: false,
                }),
            ],
        });
    });
});
