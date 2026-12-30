import { z } from "zod/mini";

import { resolveLiveActivityRemoteTransportConfig } from "@/app/activity/liveActivities/resolveLiveActivityRemoteTransport";
import { decryptLiveActivityTargetSecret, encryptLiveActivityTargetSecret } from "@/app/activity/liveActivities/providers/directApnsLiveActivityProvider";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { db, getActivePrismaRuntime } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import type { Fastify } from "../../types";
import { createAccountScopedHttpEntityTagOnSend } from "@/app/api/utils/httpEntityTagOnSend";

const liveActivityTargetsEntityTagOnSend = createAccountScopedHttpEntityTagOnSend("live-activity-targets:v1");
import {
    buildLiveActivityTargetIdentityHash,
    LiveActivityTargetRegistrationSchema,
    type LiveActivityTargetRegistration,
} from "./liveActivityTargetRegistration";
import { redactLiveActivityTarget } from "./redactLiveActivityTarget";

const LIVE_ACTIVITY_TARGET_REDACT_SELECT = {
    id: true,
    deviceId: true,
    serverId: true,
    sessionId: true,
    activityInstanceKey: true,
    activityId: true,
    activityName: true,
    transportMode: true,
    bundleId: true,
    environment: true,
    tokenKind: true,
    rawTokenEncrypted: true,
    expoPushToken: true,
    clientServerUrl: true,
    createdAt: true,
    updatedAt: true,
    endedAt: true,
    lastPushedAt: true,
    failureCount: true,
    lastFailureCode: true,
} as const;

const LIVE_ACTIVITY_TARGET_EXISTING_SELECT = {
    ...LIVE_ACTIVITY_TARGET_REDACT_SELECT,
    accountId: true,
    previewCeiling: true,
    signInId: true,
} as const;

async function assertSessionBelongsToAccount(accountId: string, sessionId: string): Promise<boolean> {
    const session = await db.session.findFirst({
        where: {
            id: sessionId,
            accountId,
        },
        select: { id: true },
    });
    return Boolean(session);
}

async function lockOwnedSessionForLiveActivityWriteInTx(
    tx: Tx,
    accountId: string,
    sessionId: string,
): Promise<boolean> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    if (dialect === "postgres") {
        // Lock Account then Session in canonical order (matching deleteOwnedSession /
        // acquireSessionAccountCursorLocksInTx) with KEY SHARE so concurrent registrations
        // and session writes do not contend, while Session deletion's FOR UPDATE and
        // Account erasure's FOR UPDATE serialize cleanly with zero deadlock.
        const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            'WITH locked_account AS MATERIALIZED (SELECT "id" FROM "Account" WHERE "id" = $1 FOR KEY SHARE) '
            + 'SELECT "id" FROM "Session" WHERE "id" = $2 AND "accountId" = $1 '
            + 'AND (SELECT COUNT(*) FROM locked_account) = 1 FOR KEY SHARE',
            accountId,
            sessionId,
        );
        return rows.length > 0;
    }
    if (dialect === "mysql") {
        // Lock Account then Session in canonical order using LOCK IN SHARE MODE
        // (compatible with MySQL 8 and MariaDB) so deleteOwnedSession's FOR UPDATE
        // serializes cleanly with zero deadlock.
        const accounts = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            "SELECT `id` FROM `Account` WHERE `id` = ? LOCK IN SHARE MODE",
            accountId,
        );
        if (accounts.length === 0) return false;
        const sessions = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            "SELECT `id` FROM `Session` WHERE `id` = ? AND `accountId` = ? LOCK IN SHARE MODE",
            sessionId,
            accountId,
        );
        return sessions.length > 0;
    }
    // SQLite write-mode inTx already holds BEGIN IMMEDIATE database-wide writer exclusion.
    const session = await tx.session.findFirst({
        where: {
            id: sessionId,
            accountId,
        },
        select: { id: true },
    });
    return session !== null;
}

async function registerDirectApnsTarget(config: ReturnType<typeof resolveLiveActivityRemoteTransportConfig>, input: LiveActivityTargetRegistration) {
    if (input.tokenKind !== "activitykit_update_token") {
        return {
            ok: false as const,
            status: 400,
            body: { code: "live_activity_invalid_target_kind" },
        };
    }
    if (!config.directApns.configured) {
        return {
            ok: false as const,
            status: 409,
            body: {
                code: "live_activity_transport_unavailable",
                reasons: config.capabilityDiagnostics.modes.direct_apns.reasons,
                diagnostics: config.directApns.diagnostics,
            },
        };
    }
    if (config.modeResolution.mode !== "direct_apns") {
        return {
            ok: false as const,
            status: 409,
            body: {
                code: "live_activity_transport_unavailable",
                reasons: config.capabilityDiagnostics.modes.direct_apns.reasons,
                mode: config.modeResolution.mode,
                modeReason: config.modeResolution.reason,
            },
        };
    }
    if (!input.rawToken || !input.bundleId || !input.environment) {
        return {
            ok: false as const,
            status: 400,
            body: { code: "live_activity_target_invalid" },
        };
    }
    if (!config.directApns.bundleIds.includes(input.bundleId) || config.directApns.environment !== input.environment) {
        return {
            ok: false as const,
            status: 409,
            body: {
                code: "live_activity_transport_unavailable",
                reasons: ["direct_apns_not_configured"],
            },
        };
    }

    return {
        ok: true as const,
        data: {
            rawToken: input.rawToken,
            expoPushToken: null,
        },
    };
}

async function registerHostedRelayTarget(config: ReturnType<typeof resolveLiveActivityRemoteTransportConfig>, input: LiveActivityTargetRegistration) {
    if (input.tokenKind !== "activitykit_update_token") {
        return {
            ok: false as const,
            status: 400,
            body: { code: "live_activity_invalid_target_kind" },
        };
    }
    const hostedDiagnostics = config.capabilityDiagnostics.modes.hosted_happier_relay;
    if (config.modeResolution.mode !== "hosted_happier_relay") {
        return {
            ok: false as const,
            status: 409,
            body: {
                code: "live_activity_transport_unavailable",
                reasons: hostedDiagnostics.reasons,
                mode: config.modeResolution.mode,
                modeReason: config.modeResolution.reason,
            },
        };
    }
    if (!hostedDiagnostics.available) {
        return {
            ok: false as const,
            status: 409,
            body: {
                code: "live_activity_transport_unavailable",
                reasons: hostedDiagnostics.reasons,
            },
        };
    }
    if (!input.rawToken || !input.bundleId || !input.environment) {
        return {
            ok: false as const,
            status: 400,
            body: { code: "live_activity_target_invalid" },
        };
    }

    return {
        ok: true as const,
        data: {
            rawToken: input.rawToken,
            expoPushToken: null,
        },
    };
}

async function registerBackgroundWakeTarget(config: ReturnType<typeof resolveLiveActivityRemoteTransportConfig>, accountId: string, input: LiveActivityTargetRegistration) {
    if (input.tokenKind !== "expo_push_token") {
        return {
            ok: false as const,
            status: 400,
            body: { code: "live_activity_invalid_target_kind" },
        };
    }
    if (!config.backgroundWake.enabled) {
        return {
            ok: false as const,
            status: 409,
            body: {
                code: "live_activity_transport_unavailable",
                reasons: config.capabilityDiagnostics.modes.background_wake_best_effort.reasons,
            },
        };
    }
    if (config.modeResolution.mode !== "background_wake_best_effort") {
        return {
            ok: false as const,
            status: 409,
            body: {
                code: "live_activity_transport_unavailable",
                reasons: config.capabilityDiagnostics.modes.background_wake_best_effort.reasons,
                mode: config.modeResolution.mode,
                modeReason: config.modeResolution.reason,
            },
        };
    }
    if (!input.expoPushToken) {
        return {
            ok: false as const,
            status: 400,
            body: { code: "live_activity_target_invalid" },
        };
    }
    const regularPushToken = await db.accountPushToken.findUnique({
        where: {
            accountId_token: {
                accountId,
                token: input.expoPushToken,
            },
        },
        select: { token: true },
    });
    if (!regularPushToken) {
        return {
            ok: false as const,
            status: 409,
            body: { code: "live_activity_expo_push_token_not_registered" },
        };
    }

    return {
        ok: true as const,
        data: {
            rawToken: null,
            expoPushToken: input.expoPushToken,
        },
    };
}

export function liveActivityTargetsRoutes(app: Fastify) {
    app.post("/v1/live-activity-targets", {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const parsed = LiveActivityTargetRegistrationSchema.safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ code: "live_activity_target_invalid" });
        }

        const input = parsed.data;
        const accountId = request.userId;
        const sessionBelongsToAccount = await assertSessionBelongsToAccount(accountId, input.sessionId);
        if (!sessionBelongsToAccount) {
            return reply.code(404).send({ code: "live_activity_session_not_found" });
        }

        const config = resolveLiveActivityRemoteTransportConfig(await readRequestHomeEnv(request));
        const transportData =
            input.transportMode === "direct_apns"
                ? await registerDirectApnsTarget(config, input)
                : input.transportMode === "hosted_happier_relay"
                    ? await registerHostedRelayTarget(config, input)
                    : await registerBackgroundWakeTarget(config, accountId, input);
        if (!transportData.ok) {
            return reply.code(transportData.status).send(transportData.body);
        }

        const targetIdentityHash = buildLiveActivityTargetIdentityHash(accountId, input);
        // Bound to the registering sign-in; revoking it deletes the target (retireSignInBoundStateInTx).
        const signInId = request.authSignInId ?? null;
        const bundleId = input.bundleId ?? null;
        const environment = input.environment ?? null;
        const clientServerUrl = input.clientServerUrl ?? null;
        const previewCeiling = input.previewCeiling ?? null;
        const existing = await db.accountLiveActivityTarget.findUnique({
            where: {
                accountId_targetIdentityHash: {
                    accountId,
                    targetIdentityHash,
                },
            },
            select: LIVE_ACTIVITY_TARGET_EXISTING_SELECT,
        });
        const keepDeliveryState = existing !== null
            && existing.endedAt === null
            && existing.expoPushToken === transportData.data.expoPushToken
            && (transportData.data.rawToken === null
                ? existing.rawTokenEncrypted === null
                : existing.rawTokenEncrypted !== null && (() => {
                    try {
                        return decryptLiveActivityTargetSecret(existing, "rawToken") === transportData.data.rawToken;
                    } catch {
                        return false;
                    }
                })());
        if (
            keepDeliveryState
            && existing.deviceId === input.deviceId
            && existing.serverId === input.serverId
            && existing.sessionId === input.sessionId
            && existing.activityInstanceKey === input.activityInstanceKey
            && existing.activityId === input.activityId
            && existing.activityName === input.activityName
            && existing.transportMode === input.transportMode
            && existing.bundleId === bundleId
            && existing.environment === environment
            && existing.tokenKind === input.tokenKind
            && existing.clientServerUrl === clientServerUrl
            && existing.previewCeiling === previewCeiling
            && existing.signInId === signInId
        ) {
            return reply.send({ success: true, target: redactLiveActivityTarget(existing) });
        }

        const rawTokenEncrypted = keepDeliveryState
            ? existing.rawTokenEncrypted
            : transportData.data.rawToken === null
                ? null
                : encryptLiveActivityTargetSecret({
                    accountId,
                    serverId: input.serverId,
                    sessionId: input.sessionId,
                    activityId: input.activityId,
                    field: "rawToken",
                    value: transportData.data.rawToken,
                });
        const target = await inTx(async (tx) => {
            if (!await lockOwnedSessionForLiveActivityWriteInTx(tx, accountId, input.sessionId)) {
                return null;
            }
            return tx.accountLiveActivityTarget.upsert({
                where: {
                    accountId_targetIdentityHash: {
                        accountId,
                        targetIdentityHash,
                    },
                },
                update: {
                    deviceId: input.deviceId,
                    serverId: input.serverId,
                    sessionId: input.sessionId,
                    activityInstanceKey: input.activityInstanceKey,
                    activityId: input.activityId,
                    activityName: input.activityName,
                    transportMode: input.transportMode,
                    bundleId,
                    environment,
                    tokenKind: input.tokenKind,
                    clientServerUrl,
                    previewCeiling,
                    signInId,
                    ...(keepDeliveryState ? {} : {
                        rawTokenEncrypted,
                        expoPushToken: transportData.data.expoPushToken,
                        endedAt: null,
                        lastPushedAt: null,
                        lastPayloadHash: null,
                        failureCount: 0,
                        lastFailureCode: null,
                        diagnostics: getActivePrismaRuntime().DbNull,
                    }),
                },
                create: {
                    accountId,
                    deviceId: input.deviceId,
                    serverId: input.serverId,
                    sessionId: input.sessionId,
                    activityInstanceKey: input.activityInstanceKey,
                    activityId: input.activityId,
                    activityName: input.activityName,
                    targetIdentityHash,
                    transportMode: input.transportMode,
                    bundleId,
                    environment,
                    tokenKind: input.tokenKind,
                    rawTokenEncrypted,
                    expoPushToken: transportData.data.expoPushToken,
                    clientServerUrl,
                    previewCeiling,
                    signInId,
                },
                select: LIVE_ACTIVITY_TARGET_REDACT_SELECT,
            });
        }, {
            isolationLevel: "ReadCommitted",
            transactionClass: "live-activity-target-register",
        });
        if (!target) {
            return reply.code(404).send({ code: "live_activity_session_not_found" });
        }

        return reply.send({ success: true, target: redactLiveActivityTarget(target) });
    });

    app.get("/v1/live-activity-targets", {
        preHandler: app.authenticate,
        onSend: liveActivityTargetsEntityTagOnSend,
    }, async (request, reply) => {
        const targets = await db.accountLiveActivityTarget.findMany({
            where: { accountId: request.userId, endedAt: null },
            orderBy: { updatedAt: "desc" },
            select: LIVE_ACTIVITY_TARGET_REDACT_SELECT,
        });
        return reply.send({ targets: targets.map(redactLiveActivityTarget) });
    });

    app.delete("/v1/live-activity-targets/:id", {
        preHandler: app.authenticate,
        schema: {
            params: z.object({ id: z.string().check(z.trim(), z.minLength(1)) }),
        },
    }, async (request, reply) => {
        await db.accountLiveActivityTarget.updateMany({
            where: {
                id: request.params.id,
                accountId: request.userId,
                endedAt: null,
            },
            data: {
                endedAt: new Date(),
            },
        });
        return reply.send({ success: true });
    });
}
