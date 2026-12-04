import { setTimeout as sleep } from 'node:timers/promises';

import type { HttpService } from '@happier-dev/cli-common/plugins/http';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { PluginWebhookDiscordInstallationScopeV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { subscribeHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import type { ServerRole } from '@/config/backends';
import { acquireGlobalLock, MIN_GLOBAL_LOCK_TTL_MS, type GlobalLockLease } from '@/storage/globalLock';
import { log } from '@/utils/logging/log';
import { delay } from '@/utils/runtime/delay';

import { admitVerifiedPluginWebhookV1 } from './ingest';
import { readDiscordGatewayRouteWithActiveBindingV1, type ActivePluginWebhookRouteV1 } from './routeStore';
import { discordProviderInstallationIdV1 } from './routingKind';
import { emitPluginWebhookDeliveryCommittedWakeV1 } from './wake';

type DiscordHomeGatewayPlugin = typeof import('@happier-dev/plugins-channel-discord/home-gateway');

// Renew halfway through the existing global-lock lifetime so the connection
// can close on lease loss without relying on the database call to finish.
const leaseRetryAndRenewMs = MIN_GLOBAL_LOCK_TTL_MS / 2;

async function maintainGatewayLease(lease: GlobalLockLease, controller: AbortController, signal: AbortSignal): Promise<void> {
    try {
        while (!signal.aborted) {
            const expiresAt = lease.expiresAtMs;
            if (expiresAt <= Date.now()) return;
            const disarmExpiry = armDeadlineTimer(expiresAt, () => controller.abort(), { unref: true });
            try {
                await delay(Math.max(0, expiresAt - Date.now() - leaseRetryAndRenewMs), signal);
                if (!await lease.renew({ ttlMs: MIN_GLOBAL_LOCK_TTL_MS })) return;
            } finally {
                disarmExpiry();
            }
        }
    } catch {
        // Abort and release below. The caller reports the loss when it leaves
        // the connection loop, including expiry during a stalled renewal.
    } finally {
        controller.abort();
    }
}

async function runWithGatewayLease(
    applicationId: string,
    signal: AbortSignal,
    run: (leaseSignal: AbortSignal) => Promise<void>,
): Promise<void> {
    while (!signal.aborted) {
        const lease = await acquireGlobalLock({
            key: `server.discord.home-gateway.${applicationId}`,
            ttlMs: MIN_GLOBAL_LOCK_TTL_MS,
        }).catch(() => {
            if (!signal.aborted) log({ module: 'webhooks' }, 'Home Discord Gateway lease unavailable');
            return null;
        });
        if (lease) {
            const connection = new AbortController();
            const leaseSignal = AbortSignal.any([signal, connection.signal]);
            void maintainGatewayLease(lease, connection, leaseSignal);
            try {
                await run(leaseSignal).catch(error => {
                    if (!leaseSignal.aborted) throw error;
                });
                if (!connection.signal.aborted || signal.aborted) return;
                log({ module: 'webhooks' }, 'Home Discord Gateway lease lost');
            } finally {
                connection.abort();
                // The gateway's run has closed its socket. Release checks the
                // owner token even if expiry let a standby take over meanwhile.
                await lease.release();
            }
        }
        await delay(leaseRetryAndRenewMs, signal);
    }
}

export function readHomeDiscordBotConfiguration(env: NodeJS.ProcessEnv) {
    const applicationId = env.HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID?.trim();
    const token = env.HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN?.trim();
    return applicationId && token ? { applicationId, token } : null;
}

/** Watches shared binding demand for the unsharded Home Gateway. */
export function startHomeDiscordGateway(params: Readonly<{
    env: NodeJS.ProcessEnv;
    role: ServerRole;
    redisEnabled?: boolean;
    http?: Pick<HttpService, 'request' | 'openWebSocket'>;
}>): { stop(): Promise<void> } | null {
    if (params.role === 'api') return null;
    const configuration = readHomeDiscordBotConfiguration(params.env);
    if (!configuration) return null;
    const { applicationId } = configuration;
    const controller = new AbortController();
    const runGateway = async (signal: AbortSignal, route: ActivePluginWebhookRouteV1, discord: DiscordHomeGatewayPlugin): Promise<void> => {
        const { calculateDiscordReconnectDelayMs, DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS,
            runDiscordHomeGateway } = discord;
        const http = params.http ?? await (async () => {
            const [{ createFetchPluginHttpRuntime, createPluginHttpService }, { openDiscordGatewaySocket }] = await Promise.all([
                import('@happier-dev/cli-common/plugins/http'),
                import('./discordGatewaySocket'),
            ]);
            return { ...createPluginHttpService({ adapter: createFetchPluginHttpRuntime(globalThis.fetch) }), openWebSocket: openDiscordGatewaySocket };
        })();
        let reconnectAttempt = 0;
        while (!signal.aborted) {
            const outcome = await runDiscordHomeGateway({
                ...configuration, http, signal,
                async admit(dispatch, deliverySignal) {
                    const scope = PluginWebhookDiscordInstallationScopeV1Schema.safeParse(dispatch.scope);
                    if (!scope.success) return;
                    const admission = await admitVerifiedPluginWebhookV1({
                        verification: {
                            route,
                            providerDeliveryId: dispatch.providerDeliveryId,
                            sender: { kind: 'discordSenderAllowListV1', senderId: dispatch.senderId },
                            installation: { installationId: discordProviderInstallationIdV1(configuration.applicationId, scope.data) },
                        },
                        rawBody: new TextEncoder().encode(JSON.stringify(dispatch.observation)),
                        headers: { 'content-type': 'application/json' },
                        signal: deliverySignal,
                        onCommittedWake: emitPluginWebhookDeliveryCommittedWakeV1,
                    });
                    if (admission.kind === 'rejected' && admission.code !== 'not_found' && admission.code !== 'unauthorized') {
                        throw new Error('Home Discord Gateway delivery admission unavailable');
                    }
                },
            });
            if (signal.aborted || outcome.kind === 'stopped') return;
            const reason = outcome.kind === 'notReady' ? outcome.failure.reason : outcome.kind;
            log({ module: 'webhooks', reason }, 'Home Discord Gateway unavailable');
            if (outcome.kind === 'terminal' || outcome.kind === 'messageContentIntentRecoveryRequired'
                || (outcome.kind === 'notReady' && outcome.failure.reason !== 'network' && outcome.failure.reason !== 'rateLimited')) return;

            const reconnectDelay = calculateDiscordReconnectDelayMs(reconnectAttempt++, DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS);
            const providerDelay = outcome.kind === 'blocked' ? outcome.retryAtMs - Date.now()
                : outcome.kind === 'notReady' ? outcome.failure.retryAfterMs ?? 0 : 0;
            await sleep(Math.max(reconnectDelay, providerDelay), undefined, { signal });
        }
    };

    let gateway: { cancel: AbortController; result: Promise<void> } | null = null;
    let reconciling: Promise<void> | null = null;
    let dirty = false;
    let unsubscribe: (() => void) | undefined;

    function wake(discord: DiscordHomeGatewayPlugin): void {
        if (controller.signal.aborted) return;
        dirty = true;
        if (reconciling) return;
        reconciling = (async () => {
            while (dirty && !controller.signal.aborted) {
                dirty = false;
                const route = await readDiscordGatewayRouteWithActiveBindingV1(discord.DISCORD_HOME_GATEWAY_CONTRIBUTION);
                if (controller.signal.aborted || dirty) continue;
                if (route && !gateway) {
                    const cancel = new AbortController();
                    const result = runWithGatewayLease(applicationId, cancel.signal,
                        signal => runGateway(signal, route, discord)).catch(() => {
                        if (!cancel.signal.aborted) log({ module: 'webhooks' }, 'Home Discord Gateway stopped unexpectedly');
                    }).finally(() => {
                        if (gateway === handle) gateway = null;
                    });
                    const handle = { cancel, result };
                    gateway = handle;
                } else if (!route && gateway) {
                    gateway.cancel.abort();
                    await gateway.result;
                }
            }
        })().catch(() => {
            if (!controller.signal.aborted) log({ module: 'webhooks' }, 'Could not reconcile Home Discord Gateway bindings');
        }).finally(() => {
            reconciling = null;
            if (dirty) wake(discord);
        });
    }

    const initialized = (async () => {
        if (!await isServerFeatureEnabledForHome('plugins.webhooks', { env: params.env }) || controller.signal.aborted) return;
        const discord = await import('@happier-dev/plugins-channel-discord/home-gateway');
        if (controller.signal.aborted) return;
        unsubscribe = subscribeHomeWorkerWake('discord', () => wake(discord), params.redisEnabled ?? false);
        wake(discord);
    })().catch(() => {
        if (!controller.signal.aborted) log({ module: 'webhooks' }, 'Home Discord Gateway could not initialize');
    });
    return { async stop() {
        controller.abort();
        unsubscribe?.();
        gateway?.cancel.abort();
        await initialized;
        await reconciling;
        await gateway?.result;
    } };
}
