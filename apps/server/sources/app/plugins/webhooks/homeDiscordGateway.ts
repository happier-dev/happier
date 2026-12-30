import { createFetchPluginHttpRuntime, type HttpService } from '@happier-dev/cli-common/plugins/http';
import { PluginWebhookDiscordInstallationScopeV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { openServerPluginWebSocket } from '@/app/net/openServerPluginWebSocket';
import { subscribeHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import type { ServerRole } from '@/config/backends';
import { acquireGlobalLock, MIN_GLOBAL_LOCK_TTL_MS, startGlobalLockLeaseMaintenance } from '@/storage/globalLock';
import { log } from '@/utils/logging/log';
import { delay } from '@/utils/runtime/delay';

import { readPrivateDeploymentBrokerOrigin } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';

import { readHomeDiscordBotConfiguration } from './homeDiscordApp';
import { admitVerifiedPluginWebhookV1 } from './ingest';
import { readDiscordGatewayRouteWithActiveBindingV1, type ActivePluginWebhookRouteV1 } from './routeStore';
import { discordProviderInstallationIdV1 } from './routingKind';
import { runHomeBrokerDiscordGateway } from './runHomeBrokerDiscordGateway';
import { logDiscordGatewayUnavailable } from './logDiscordGatewayUnavailable';
import { emitPluginWebhookDeliveryCommittedWakeV1 } from './wake';

const UTF8_ENCODER = new TextEncoder();

type DiscordHomeGatewayPlugin = typeof import('@happier-dev/plugins-channel-discord/home-gateway');
type GatewayDispatch = Omit<import('@happier-dev/plugins-channel-discord/home-gateway').DiscordHomeGatewayDispatch,
    'observation'> & { observation: unknown };

const leaseRetryMs = MIN_GLOBAL_LOCK_TTL_MS / 2;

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
            const maintenance = startGlobalLockLeaseMaintenance(lease);
            const leaseSignal = AbortSignal.any([signal, maintenance.signal]);
            try {
                await run(leaseSignal).catch(error => {
                    if (!leaseSignal.aborted) throw error;
                });
                if (!maintenance.signal.aborted || signal.aborted) return;
                log({ module: 'webhooks' }, 'Home Discord Gateway lease lost');
            } finally {
                maintenance.abort();
                // The gateway's run has closed its socket. Release checks the
                // owner token even if expiry let a standby take over meanwhile.
                await lease.release();
            }
        }
        await delay(leaseRetryMs, signal);
    }
}

/** Watches shared binding demand for the unsharded Home Gateway. */
export function startHomeDiscordGateway(params: Readonly<{
    env: NodeJS.ProcessEnv;
    role: ServerRole;
    redisEnabled?: boolean;
    http?: Pick<HttpService, 'request' | 'openWebSocket'>;
}>): { stop(): Promise<void> } | null {
    if (params.role === 'api') return null;
    const brokerOrigin = readPrivateDeploymentBrokerOrigin(params.env);
    const configuration = readHomeDiscordBotConfiguration(params.env);
    if (!configuration && !brokerOrigin) return null;
    const leaseId = configuration?.applicationId ?? 'broker';
    const controller = new AbortController();
    const runGateway = async (signal: AbortSignal, route: ActivePluginWebhookRouteV1, discord: DiscordHomeGatewayPlugin) => {
        async function admit(applicationId: string, dispatch: GatewayDispatch, deliverySignal: AbortSignal) {
            const scope = PluginWebhookDiscordInstallationScopeV1Schema.safeParse(dispatch.scope);
            if (!scope.success) return;
            const parentScope = discord.readDiscordGatewayParentScope(scope.data, dispatch.parentChannelId);
            const admission = await admitVerifiedPluginWebhookV1({
                verification: {
                    route,
                    providerDeliveryId: dispatch.providerDeliveryId,
                    sender: { kind: 'discordSenderAllowListV1', senderId: dispatch.senderId },
                    installation: { installationId: discordProviderInstallationIdV1(applicationId, scope.data) },
                    ...(parentScope ? {
                        providerParentInstallationId: discordProviderInstallationIdV1(applicationId, parentScope),
                    } : {}),
                },
                rawBody: UTF8_ENCODER.encode(JSON.stringify(dispatch.observation)),
                headers: { 'content-type': 'application/json' },
                signal: deliverySignal,
                onCommittedWake: emitPluginWebhookDeliveryCommittedWakeV1,
            });
            if (admission.kind === 'rejected' && admission.code === 'unavailable') {
                throw new Error('Home Discord Gateway delivery admission unavailable');
            }
        }
        if (configuration) {
            await discord.runDiscordGatewayConnection({
                configuration, signal, reportUnavailable: logDiscordGatewayUnavailable,
                http: params.http ?? { request: createFetchPluginHttpRuntime(globalThis.fetch).request, openWebSocket: openServerPluginWebSocket },
                admit: (dispatch, deliverySignal) => admit(configuration.applicationId, dispatch, deliverySignal),
            });
            return;
        }
        await runHomeBrokerDiscordGateway({
            discord, env: params.env, signal,
            admit: ({ applicationId, dispatch }, deliverySignal) => admit(applicationId, dispatch, deliverySignal),
        });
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
                    const result = runWithGatewayLease(leaseId, cancel.signal,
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
