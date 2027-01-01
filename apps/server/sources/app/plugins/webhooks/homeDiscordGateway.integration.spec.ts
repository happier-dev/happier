import { setImmediate } from 'node:timers/promises';

import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import type { HttpService, PluginWebSocketClose, PluginWebSocketConnection } from '@happier-dev/cli-common/plugins/http';
import { DISCORD_HOME_GATEWAY_CONTRIBUTION } from '@happier-dev/plugins-channel-discord/home-gateway';
import { PLUGIN_MANIFEST as DISCORD_MANIFEST } from '@happier-dev/plugins-channel-discord/manifest';
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, PluginWebhookContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import * as logging from '@/utils/logging/log';
import { inTx } from '@/storage/inTx';
import { getRedisClient } from '@/storage/redis/redis';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests, observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { resolveRedisAdapterValidationRedisUrl } from '../../../../scripts/resolveRedisAdapterValidationRedisUrl';
import { cleanupPluginWebhooksForAccountDeletionTxV1 } from './accountDeletion';
import { ensurePluginWebhookEndpointV1, revokePluginWebhookEndpointV1 } from './endpointStore';
import { startHomeDiscordGateway } from './homeDiscordGateway';
import { ensureDiscordGatewayWebhookRouteV1 } from './routeStore';
import { discordProviderInstallationIdV1 } from './routingKind';
import { authorizeSharedInstallationV1, issueSharedInstallationAuthorizationV1 } from './sharedInstallationAuthorization';

const applicationId = '144000000000000000';
const env = {
    HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
    HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
    HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: applicationId,
    HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: 'fixture-token',
};

function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>(fulfill => { resolve = fulfill; });
    return { promise, resolve };
}

function gatewayTransport() {
    const opened = deferred<void>();
    const close = { kind: 'local', code: 4_000, wasClean: true } as const;
    const closed = deferred<PluginWebSocketClose>();
    const frames = [
        { op: 10, d: { heartbeat_interval: 120_000 } },
        { op: 0, s: 1, t: 'READY', d: { session_id: 'fixture', resume_gateway_url: 'wss://gateway.discord.gg' } },
    ];
    const socket: PluginWebSocketConnection = {
        url: 'wss://gateway.discord.gg/?v=10&encoding=json', protocol: '', closed: closed.promise,
        async send() {},
        async receive() {
            const frame = frames.shift();
            return frame ? { kind: 'text', text: JSON.stringify(frame) } : { kind: 'closed', close: await closed.promise };
        },
        close: () => { closed.resolve(close); },
        async dispose() { closed.resolve(close); },
    };
    const responses: Record<string, unknown> = {
        '/api/v10/oauth2/applications/@me': { id: applicationId, flags: 0 },
        '/api/v10/users/@me': { id: '144000000000000005', bot: true, username: 'Happier' },
        '/api/v10/gateway/bot': { url: 'wss://gateway.discord.gg',
            session_start_limit: { total: 1_000, remaining: 1_000, reset_after: 86_400_000, max_concurrency: 1 } },
    };
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        const path = new URL(url).pathname;
        return { status: path in responses ? 200 : 404, finalUrl: url, headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify(responses[path] ?? {})) };
    });
    const openWebSocket = vi.fn<HttpService['openWebSocket']>(async (_input, options) => {
        options?.signal?.addEventListener('abort', () => socket.close(), { once: true });
        opened.resolve();
        return socket;
    });
    return {
        http: { request, openWebSocket },
        opened: opened.promise,
        closed: closed.promise,
        closeFromProvider: (code: number) => closed.resolve({ kind: 'remote', code, wasClean: false }),
    };
}

async function bindDirectMessages(userId: string) {
    const accountId = `discord-account-${userId}`;
    await db.account.create({ data: { id: accountId, publicKey: null, encryptionMode: 'plain' } });
    const route = (await ensureDiscordGatewayWebhookRouteV1(DISCORD_HOME_GATEWAY_CONTRIBUTION))!;
    const scope = { kind: 'directMessage', userId } as const;
    const installationAuthorizationRef = await issueSharedInstallationAuthorizationV1({ accountId,
        routeId: route.routeId, providerInstallationId: discordProviderInstallationIdV1(applicationId, scope) }, new Date(Date.now() + 60_000));
    const materialization = { machineId: 'fixture-machine', materializationId: 'fixture-materialization',
        pluginId: DISCORD_HOME_GATEWAY_CONTRIBUTION.pluginId };
    const contribution = PluginWebhookContributionV1Schema.parse(
        DISCORD_MANIFEST.contributes?.webhooks?.find(({ id }) => id === DISCORD_HOME_GATEWAY_CONTRIBUTION.localId),
    );
    if (!('handlerAction' in contribution)) throw new Error('Expected the Discord Gateway delivery Action');
    const endpoint = await ensurePluginWebhookEndpointV1({ accountId, authorizeSharedInstallation: authorizeSharedInstallationV1,
        publicBaseUrl: 'https://happier.example',
        contribution: { ...DISCORD_HOME_GATEWAY_CONTRIBUTION, routingKind: 'providerInstallation',
            handlerActionLocalId: contribution.handlerAction.localId, verifierKind: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 },
        target: { materialization, machineInstallationId: 'fixture-installation', pluginVersion: DISCORD_MANIFEST.version },
        input: { webhookContribution: DISCORD_HOME_GATEWAY_CONTRIBUTION, targetMaterialization: materialization,
            sourceInstanceId: 'channels.connection.discord-fixture', idempotencyKey: 'discord-gateway-fixture-ensure',
            setup: { kind: 'discordSharedInstallationV1', applicationId, scope, installationAuthorizationRef } },
    });
    return { accountId, revoke: () => revokePluginWebhookEndpointV1({ accountId, webhookEndpointId: endpoint.webhookEndpointId,
        expectedRevision: endpoint.revision, idempotencyKey: 'discord-gateway-fixture-revoke' }) };
}

describe('shared Home Discord Gateway', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-home-discord-gateway-' });
        harness.resetEnv(env);
    }, 120_000);

    afterAll(async () => { await harness?.close(); });

    it('parks with no bindings, wakes on the first commit and releases its socket and lease on the last revoke', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        const gateway = gatewayTransport();
        const startupRead = deferred<void>();
        const released = deferred<void>();
        let demandReads = 0;
        let lockRequests = 0;
        const stopObserving = observeSqliteRequests({ after: ({ model, action, transactionId }) => {
            if (model === 'PluginWebhookRoute' && action === 'findFirst' && !transactionId) {
                demandReads++;
                startupRead.resolve();
            }
            if (model === 'GlobalLock') {
                lockRequests++;
                if (action === 'deleteMany') released.resolve();
            }
        } });
        const worker = startHomeDiscordGateway({ env, role: 'all', http: gateway.http })!;
        try {
            await Promise.race([startupRead.promise, gateway.opened]);
            expect(gateway.http.openWebSocket).not.toHaveBeenCalled();
            expect(gateway.http.request).not.toHaveBeenCalled();
            expect(lockRequests).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(120_000);
            expect(demandReads).toBe(1);

            const first = await bindDirectMessages('144000000000000006');
            await gateway.opened;
            const last = await bindDirectMessages('144000000000000007');
            await expect(first.revoke()).resolves.toMatchObject({ kind: 'revoked' });
            await setImmediate();
            expect(gateway.http.openWebSocket).toHaveBeenCalledOnce();
            await expect(db.globalLock.count()).resolves.toBe(1);

            await expect(last.revoke()).resolves.toMatchObject({ kind: 'revoked' });
            await gateway.closed;
            await released.promise;
            await expect(db.globalLock.count()).resolves.toBe(0);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            stopObserving();
            await worker.stop();
            vi.useRealTimers();
        }
    });

    it('never opens the Home bot on Happier Cloud, even with its values and a binding', async () => {
        const { revoke } = await bindDirectMessages('144000000000000014');
        const gateway = gatewayTransport();
        const worker = startHomeDiscordGateway({
            env: { ...env, HAPPIER_CANONICAL_SERVER_URL: HAPPIER_CLOUD_ORIGIN }, role: 'worker', http: gateway.http,
        });
        try {
            expect(worker).toBeNull();
        } finally {
            await worker?.stop();
            await revoke();
        }
    });

    it('keeps one provider connection across workers and transfers it when the owner stops', async () => {
        const { revoke } = await bindDirectMessages('144000000000000008');
        const incumbent = gatewayTransport();
        const standby = gatewayTransport();
        const standbyAttemptSettled = deferred<void>();
        const owner = startHomeDiscordGateway({ env, role: 'all', http: incumbent.http })!;
        await incumbent.opened;
        const stopObserving = observeSqliteRequests({ after: ({ model, action }) => {
            if (model === 'GlobalLock' && action === 'updateMany') standbyAttemptSettled.resolve();
        } });
        const contender = startHomeDiscordGateway({ env, role: 'worker', http: standby.http })!;
        try {
            await Promise.race([standby.opened, standbyAttemptSettled.promise]);
            expect(incumbent.http.openWebSocket).toHaveBeenCalledOnce();
            expect(standby.http.openWebSocket).not.toHaveBeenCalled();
            expect(standby.http.request).not.toHaveBeenCalled();

            await owner.stop();
            await incumbent.closed;
            await standby.opened;
            expect(standby.http.openWebSocket).toHaveBeenCalledOnce();
        } finally {
            stopObserving();
            await Promise.all([owner.stop(), contender.stop()]);
            await revoke();
        }
        await expect(db.globalLock.count()).resolves.toBe(0);
    });

    it('renews an idle connection and closes it at expiry while storage renewal is stalled', async () => {
        const { revoke } = await bindDirectMessages('144000000000000009');
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const incumbent = gatewayTransport();
        const standby = gatewayTransport();
        const renewed = deferred<void>();
        const renewalStalled = deferred<void>();
        const resumeRenewal = deferred<void>();
        const standbyAttemptSettled = deferred<void>();
        let renewals = 0;
        const stopObserving = observeSqliteRequests({
            async before({ model, action, args }) {
                if (model !== 'GlobalLock' || action !== 'updateMany' || !isOwnershipRenewal(args)) return;
                renewals++;
                if (renewals === 2) {
                    renewalStalled.resolve();
                    await resumeRenewal.promise;
                }
            },
            after({ model, action, args }) {
                if (model !== 'GlobalLock' || action !== 'updateMany') return;
                if (isOwnershipRenewal(args)) renewed.resolve();
                else standbyAttemptSettled.resolve();
            },
        });
        const owner = startHomeDiscordGateway({ env, role: 'worker', http: incumbent.http })!;
        let contender: ReturnType<typeof startHomeDiscordGateway> = null;
        try {
            await incumbent.opened;
            const original = await db.globalLock.findFirstOrThrow();
            const ttlMs = original.expiresAt.getTime() - Date.now();
            await vi.advanceTimersByTimeAsync(ttlMs / 2);
            await renewed.promise;
            const current = await db.globalLock.findFirstOrThrow();
            expect(current.expiresAt.getTime()).toBeGreaterThan(original.expiresAt.getTime());

            await vi.advanceTimersByTimeAsync(ttlMs / 2);
            await renewalStalled.promise;
            contender = startHomeDiscordGateway({ env, role: 'worker', http: standby.http });
            await Promise.race([standby.opened, standbyAttemptSettled.promise]);
            expect(standby.http.openWebSocket).not.toHaveBeenCalled();
            const firstTransportChange = Promise.race([
                incumbent.closed.then(() => 'closed'),
                standby.opened.then(() => 'opened'),
            ]);
            await vi.advanceTimersByTimeAsync(current.expiresAt.getTime() - Date.now());
            await expect(firstTransportChange).resolves.toBe('closed');
            await standby.opened;
            expect(standby.http.openWebSocket).toHaveBeenCalledOnce();
        } finally {
            resumeRenewal.resolve();
            stopObserving();
            await Promise.all([owner.stop(), contender?.stop()]);
            vi.useRealTimers();
            await revoke();
        }
        await expect(db.globalLock.count()).resolves.toBe(0);
    });

    it('opens a replacement on a binding wake after a terminal close and stays stopped after shutdown', async () => {
        const logs = vi.spyOn(logging, 'log');
        const bindings = [await bindDirectMessages('144000000000000011')];
        const incumbent = gatewayTransport();
        const replacement = gatewayTransport();
        // A wrapper, because vi.fn on the replacement's own mock would count the first opening there too.
        const openWebSocket = vi.fn<HttpService['openWebSocket']>((...args) => replacement.http.openWebSocket(...args))
            .mockImplementationOnce(incumbent.http.openWebSocket);
        const worker = startHomeDiscordGateway({ env, role: 'worker', http: {
            request: incumbent.http.request,
            openWebSocket,
        } })!;
        try {
            await incumbent.opened;
            incumbent.closeFromProvider(4_011); // Discord's terminal sharding-required close.
            await vi.waitFor(async () => { expect(await db.globalLock.count()).toBe(0); });
            expect(openWebSocket).toHaveBeenCalledOnce();
            expect(logs).toHaveBeenCalledWith(
                { module: 'webhooks', reason: 'shardingRequired' }, 'Home Discord Gateway unavailable',
            );

            bindings.push(await bindDirectMessages('144000000000000012'));
            await vi.waitFor(() => expect(replacement.http.openWebSocket).toHaveBeenCalledOnce());
            await expect(db.globalLock.count()).resolves.toBe(1);

            await worker.stop();
            await replacement.closed;
            bindings.push(await bindDirectMessages('144000000000000013'));
            await setImmediate();
            expect(openWebSocket).toHaveBeenCalledTimes(2);
            await expect(db.globalLock.count()).resolves.toBe(0);
        } finally {
            await worker.stop();
            logs.mockRestore();
            for (const binding of bindings) await binding.revoke();
        }
    });

    it('receives committed API binding changes on a separate worker through Redis', async () => {
        const { redisUrl, redisMemory } = await resolveRedisAdapterValidationRedisUrl({ env: {} });
        vi.stubEnv('REDIS_URL', redisUrl);
        const gateway = gatewayTransport();
        const startupReconciled = deferred<void>();
        let demandReads = 0;
        // Separate module graphs model the worker and API's independent process-local wake listeners.
        vi.resetModules();
        const workerStorage = await import('@/storage/db');
        const { getRedisClient: getWorkerRedis } = await import('@/storage/redis/redis');
        const { startHomeDiscordGateway: startWorkerGateway } = await import('./homeDiscordGateway');
        let worker: ReturnType<typeof startHomeDiscordGateway> = null;
        let stopObserving: (() => void) | undefined;
        try {
            await workerStorage.initDbSqlite();
            stopObserving = observePrismaRequests(workerStorage.db, { after: ({ model, action, transactionId }) => {
                // The second read is the worker's reconciliation after Redis SUBSCRIBE is acknowledged.
                if (model === 'PluginWebhookRoute' && action === 'findFirst' && !transactionId && ++demandReads === 2) {
                    startupReconciled.resolve();
                }
            } });
            expect(startHomeDiscordGateway({ env, role: 'api', http: gateway.http, redisEnabled: true })).toBeNull();
            worker = startWorkerGateway({ env, role: 'worker', http: gateway.http, redisEnabled: true });
            await startupReconciled.promise;
            expect(gateway.http.request).not.toHaveBeenCalled();
            const { accountId } = await bindDirectMessages('144000000000000010');
            await gateway.opened;
            await expect(inTx(tx => cleanupPluginWebhooksForAccountDeletionTxV1(tx, { accountId })))
                .resolves.toMatchObject({ sharedEndpointsScrubbed: 1 });
            await gateway.closed;
        } finally {
            stopObserving?.();
            await worker?.stop();
            await workerStorage.shutdownDbClient();
            getRedisClient().disconnect();
            getWorkerRedis().disconnect();
            vi.unstubAllEnvs();
            await redisMemory?.stop();
        }
        await expect(db.globalLock.count()).resolves.toBe(0);
    }, 120_000);
});

function isOwnershipRenewal(args: unknown): boolean {
    if (!args || typeof args !== 'object' || !('where' in args)) return false;
    const where = args.where;
    return !!where && typeof where === 'object' && 'value' in where;
}
