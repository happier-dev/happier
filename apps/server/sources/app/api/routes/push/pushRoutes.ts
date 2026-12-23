import { isDeepStrictEqual } from "node:util";
import { z } from "zod/mini";
import { ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1, AccountActivityDeliveryPresenceV1Schema } from '@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1';
import { readAccountDeliveryPresence } from '@/app/activity/readAccountDeliveryPresence';
import { markAccountPushRegistrationsChanged } from '@/app/activity/markAccountPushRegistrationsChanged';
import { inTx } from '@/storage/inTx';
import { PushNotificationTestResultSchema } from '@happier-dev/protocol/push/pushNotificationTest';
import { sendAccountExpoPushMessages } from '@/app/activity/accountPushTransport';
import { forgetAccountActivityBadgeDevice } from '@/app/activity/refreshAccountActivityBadgePushes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { type Fastify } from "../../types";
import { db, getActivePrismaRuntime } from "@/storage/db";
import { eventRouter } from '@/app/events/eventRouter';
import { shouldMuteMobileAlertsForComputerFocus } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { PushTokenRegisterRequestSchema } from '@happier-dev/protocol/push/pushTokenRegistration';
import { DeviceRemoteAlertPolicyV1Schema, resolveAccountRemoteAlertPolicyCurrentness } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import { redactSentryLogAttributes } from "@/app/monitoring/sentryLogRedaction";
import { isServerFeatureEnabledForRequest } from "@/app/features/catalog/serverFeatureGate";
import { readRequestHomeEnv } from "@/app/home/settings/requestHomeEnv";
import { recordAssembledResponse } from "@/app/api/utils/enableSchemaValidation";
import { createAccountScopedHttpEntityTagOnSend } from "@/app/api/utils/httpEntityTagOnSend";

const deliveryPresenceEntityTagOnSend = createAccountScopedHttpEntityTagOnSend('account-activity-delivery-presence:v1');
const pushTokensEntityTagOnSend = createAccountScopedHttpEntityTagOnSend('push-tokens:v1');

const PushTokenSuccessResponse200Schema = z.object({
    success: z.literal(true),
});

function normalizeClientServerUrl(raw: unknown): string | null {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) return null;
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        parsed.search = "";
        parsed.hash = "";
        return parsed.toString().replace(/\/+$/, "");
    } catch {
        return null;
    }
}

export function pushRoutes(app: Fastify) {
    app.get(ACCOUNT_ACTIVITY_DELIVERY_PRESENCE_HTTP_PATH_V1, {
        schema: {
            response: {
                200: AccountActivityDeliveryPresenceV1Schema,
                304: z.undefined(),
                403: z.object({ error: z.enum(['forbidden', 'account_inactive']) }),
            },
        },
        preHandler: app.authenticate,
        onSend: deliveryPresenceEntityTagOnSend,
    }, async (request, reply) => {
        if (request.externalActionExecutionAuthorized === true
            || request.authTokenKind !== 'account' && request.authTokenKind !== 'terminal')
            return reply.code(403).send({ error: 'forbidden' });
        const presence = await readAccountDeliveryPresence(request.userId);
        return presence
            ? reply.send(recordAssembledResponse(AccountActivityDeliveryPresenceV1Schema, presence))
            : reply.code(403).send({ error: 'account_inactive' });
    });
    // Deliberate plumbing check: exact Account registration, fixed payload, ordinary
    // Home push transport. It changes no alert policy or enrollment state.
    app.post('/v1/push-tokens/:tokenId/test', {
        schema: { params: z.strictObject({ tokenId: z.string().check(z.minLength(1)) }),
            body: z.strictObject({}), response: { 200: PushNotificationTestResultSchema } },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const registration = await db.accountPushToken.findFirst({
            where: { id: request.params.tokenId, accountId: request.userId },
            select: { token: true, clientServerUrl: true },
        });
        if (!registration) return reply.send({ status: 'not_registered' as const });
        const serverId = await getOrCreateServerIdentityId();
        const result = await sendAccountExpoPushMessages([{
            accountId: request.userId, token: registration.token,
            message: { to: registration.token, title: 'Happier notification test',
                body: 'This is a remote push test requested from notification settings.',
                sound: 'default', priority: 'high', data: {
                    url: '/settings/notifications', serverId, accountId: request.userId,
                    ...(registration.clientServerUrl ? { serverUrl: registration.clientServerUrl } : {}),
                } },
        }], 'push-diagnostics');
        return reply.send({ status: result.acceptedCount === 1 && result.failedCount === 0 ? 'accepted' as const
            : result.invalidCredentials ? 'invalid_credentials' as const : 'rejected' as const });
    });
    
    // Push Token Registration API
    app.post('/v1/push-tokens', {
        schema: {
            body: PushTokenRegisterRequestSchema,
            response: {
                200: PushTokenSuccessResponse200Schema,
                404: z.object({ error: z.literal('push_token_not_found') }),
                500: z.object({
                    error: z.literal('Failed to register push token')
                })
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const userId = request.userId;
        const { token } = request.body;
        const rawClientServerUrl = request.body.clientServerUrl;
        const clientServerUrl =
            rawClientServerUrl === undefined ? undefined : normalizeClientServerUrl(rawClientServerUrl);

        try {
            const update: Record<string, unknown> = {
                updatedAt: new Date(),
            };
            if (clientServerUrl !== undefined) {
                update.clientServerUrl = clientServerUrl;
            }

            if (request.body.remoteAlerts !== undefined) {
                if (!isServerFeatureEnabledForRequest("sessions.following", requestHomeEnv)) {
                    return reply.code(404).send({ error: 'push_token_not_found' });
                }
                const registrationId = request.body.remoteAlerts.registrationId;
                const policy = request.body.remoteAlerts.policy;
                const where = { accountId: userId, token, id: registrationId };
                const current = await db.accountPushToken.findFirst({
                    where,
                    select: { id: true, clientServerUrl: true, remoteAlerts: true },
                });
                if (!current) return reply.code(404).send({ error: 'push_token_not_found' });
                const clientServerUrlUnchanged = clientServerUrl === undefined || current.clientServerUrl === clientServerUrl;
                if (clientServerUrlUnchanged && isDeepStrictEqual(current.remoteAlerts ?? null, policy)) {
                    return reply.send(recordAssembledResponse(PushTokenSuccessResponse200Schema, { success: true }));
                }
                const result = await inTx(async tx => {
                    const written = await tx.accountPushToken.updateMany({
                        where,
                        data: { ...update, remoteAlerts: policy === null ? getActivePrismaRuntime().DbNull : policy },
                    });
                    if (written.count > 0 && !clientServerUrlUnchanged) {
                        await markAccountPushRegistrationsChanged(tx, [userId]);
                    }
                    return written;
                });
                if (result.count === 0) return reply.code(404).send({ error: 'push_token_not_found' });
                return reply.send(recordAssembledResponse(PushTokenSuccessResponse200Schema, { success: true }));
            }

            // A registration is bound to the sign-in that last registered it; revoking that
            // sign-in deletes it (retireSignInBoundStateInTx). Re-registration rebinds.
            const signInId = request.authSignInId ?? null;
            const where = { accountId_token: { accountId: userId, token } };
            const current = await db.accountPushToken.findUnique({
                where, select: { id: true, clientServerUrl: true, signInId: true },
            });
            if (current && current.signInId === signInId
                && (clientServerUrl === undefined || current.clientServerUrl === clientServerUrl)) {
                return reply.send(recordAssembledResponse(PushTokenSuccessResponse200Schema, { success: true }));
            }
            const registration = await inTx(async tx => {
                const row = await tx.accountPushToken.upsert({
                    where,
                    update: { ...update, signInId },
                    create: { accountId: userId, token, clientServerUrl: clientServerUrl ?? null, signInId },
                    select: { id: true },
                });
                if (row.id !== current?.id || (clientServerUrl !== undefined && current?.clientServerUrl !== clientServerUrl)) {
                    await markAccountPushRegistrationsChanged(tx, [userId]);
                }
                return row;
            });
            if (registration.id !== current?.id) forgetAccountActivityBadgeDevice(userId, token);

            return reply.send(recordAssembledResponse(PushTokenSuccessResponse200Schema, { success: true }));
        } catch (error) {
            app.log.error({ err: error, userId }, 'Failed to register push token');
            return reply.code(500).send({ error: 'Failed to register push token' });
        }
    });

    // Delete Push Token API
    app.delete('/v1/push-tokens/:token', {
        schema: {
            params: z.object({
                token: z.string()
            }),
            response: {
                200: PushTokenSuccessResponse200Schema,
                500: z.object({
                    error: z.literal('Failed to delete push token')
                })
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;
        const { token } = request.params;

        try {
            await inTx(async tx => {
                const removed = await tx.accountPushToken.deleteMany({ where: { accountId: userId, token } });
                if (removed.count) await markAccountPushRegistrationsChanged(tx, [userId]);
            });
            forgetAccountActivityBadgeDevice(userId, token);

            return reply.send(recordAssembledResponse(PushTokenSuccessResponse200Schema, { success: true }));
        } catch (error) {
            app.log.error(redactSentryLogAttributes({ err: error, userId, token }), 'Failed to delete push token');
            return reply.code(500).send({ error: 'Failed to delete push token' });
        }
    });

    // Get Push Tokens API
    app.get('/v1/push-tokens', {
        schema: { querystring: z.object({ projectionVersion: z.optional(z.coerce.number().check(z.int())), suppressIfComputerFocused: z.optional(z.enum(['0', '1'])) }) },
        preHandler: app.authenticate,
        onSend: pushTokensEntityTagOnSend,
    }, async (request, reply) => {
        const requestHomeEnv = await readRequestHomeEnv(request);
        const userId = request.userId;

        if (request.query.suppressIfComputerFocused === '1' && shouldMuteMobileAlertsForComputerFocus({
            mutePhoneWhenComputerFocused: true,
            computerFocused: await eventRouter.hasFocusedComputerUi(userId),
        })) return reply.send({ tokens: [], suppressedByFocusedComputer: true });

        try {
            const projection = request.query.projectionVersion === 2
                && isServerFeatureEnabledForRequest("sessions.following", requestHomeEnv);
            const [tokens, account] = await Promise.all([
                db.accountPushToken.findMany({
                    where: { accountId: userId },
                    orderBy: { createdAt: 'desc' },
                    select: {
                        id: true,
                        token: true,
                        createdAt: true,
                        updatedAt: true,
                        clientServerUrl: true,
                        ...(projection ? { remoteAlerts: true } : {}),
                    },
                }),
                projection
                    ? db.account.findUniqueOrThrow({
                        where: { id: userId },
                        select: { settingsVersion: true, remoteAlertPolicy: true },
                    })
                    : Promise.resolve(null),
            ]);
            return reply.send({
                ...(account ? { v: 2, accountRemoteAlerts: {
                    settingsVersion: account.settingsVersion,
                    status: resolveAccountRemoteAlertPolicyCurrentness(account.remoteAlertPolicy, account.settingsVersion).status,
                } } : {}),
                tokens: tokens.map(t => ({
                    id: t.id,
                    token: t.token,
                    createdAt: t.createdAt.getTime(),
                    updatedAt: t.updatedAt.getTime(),
                    clientServerUrl: t.clientServerUrl ?? null,
                    ...(projection ? { remoteAlerts: DeviceRemoteAlertPolicyV1Schema.safeParse(t.remoteAlerts).data ?? null } : {}),
                }))
            });
        } catch (error) {
            app.log.error({ err: error, userId }, 'Failed to get push tokens');
            return reply.code(500).send({ error: 'Failed to get push tokens' });
        }
    });
}
