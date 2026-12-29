import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import type { BoundServerListener } from '@/app/runtime/startupReceipt';
import type { HomeConnectionDescriptorContinuityStore } from '@/app/features/homeConnectionDescriptorContinuity';
import { readHomeConnectionDescriptor } from '@/app/features/homeConnectionDescriptorPublication';
import { onShutdown } from '@/utils/process/shutdown';
import { readHomeConfigValueSource } from '@/app/home/settings/homeConfigProvenance';
import { log } from '@/utils/logging/log';

import {
    beginHomeIrohEndpointStartup,
    ensureHomeIrohEndpoint,
    markHomeIrohEndpointRetired,
    markHomeIrohEndpointStartupUnavailable,
    registerHomeIrohComposition,
    readHomeIrohComposition,
    readHomeIrohEndpointLifecycleState,
    retireHomeIrohEndpoint,
    stopHomeIrohEndpoint,
    subscribeHomeIrohEndpointStateChange,
    type HomeIrohEndpointState,
} from './homeIrohEndpoint';
import { verifyPersonalHomeExposureProof } from './personalHomeExposureProof';
import { readHomeIrohTopologyFailure } from './topology';

/**
 * Starts the registered composition, at startup and when the owner turns direct connections on.
 * `env` is the Home's configuration at that moment, so exposure is judged by the current settings.
 * After an owner retirement the key is gone and the endpoint starts with a new identity.
 */
export async function startComposedHomeIrohEndpoint(env: ServerConfigEnv): Promise<HomeIrohEndpointState> {
    const composition = readHomeIrohComposition();
    if (!composition) return readHomeIrohEndpointLifecycleState();
    if (readHomeIrohEndpointLifecycleState().status === 'retired') beginHomeIrohEndpointStartup();
    if (!verifyPersonalHomeExposureProof({ env, listener: composition.listener })) {
        markHomeIrohEndpointStartupUnavailable('exposure_proof_missing');
        return readHomeIrohEndpointLifecycleState();
    }
    return await ensureHomeIrohEndpoint({
        env,
        apiPort: composition.apiPort,
        preferredUdpPort: composition.listener?.port,
        continuityStore: composition.continuityStore,
        ...(composition.native !== undefined ? { native: composition.native } : {}),
    });
}

/** API roles prepare before listen so discovery never mistakes startup for retirement. */
export function prepareHomeIrohStartup(env: ServerConfigEnv) {
    const topologyFailure = readHomeIrohTopologyFailure(env);
    const retired = readServerConfig(env, SERVER_CONFIG.HAPPIER_HOME_IROH_MODE) === 'disabled';
    if (readServerConfig(env, SERVER_CONFIG.HAPPIER_HOME_IROH_HOLDER) === true) {
        log({ module: 'iroh', level: 'warn', diagnostic: 'iroh_holder_declared', mode: retired ? 'disabled' : 'enabled' },
            'This process is declared the sole Home Iroh holder. Exactly one API process may hold the endpoint key; the declaration does not verify exclusivity.');
    }
    if (topologyFailure) markHomeIrohEndpointStartupUnavailable(topologyFailure);
    else if (!retired) beginHomeIrohEndpointStartup();

    return async (params: Readonly<{
        listener: BoundServerListener | null;
        ingressPort: number | null;
        continuityStore: HomeConnectionDescriptorContinuityStore | null;
        resolveCurrentEnv?: () => ServerConfigEnv | Promise<ServerConfigEnv>;
        publicAddressInference?: Promise<boolean>;
    }>): Promise<void> => {
        const { continuityStore } = params;
        if (!continuityStore) {
            if (!topologyFailure) markHomeIrohEndpointStartupUnavailable('continuity_metadata_unavailable');
            return;
        }

        let unsubscribeEndpointStateChange: (() => void) | null = null;
        const settleEndpoint = async (): Promise<boolean> => {
            if (topologyFailure) return false;
            if (!params.ingressPort) {
                markHomeIrohEndpointStartupUnavailable('api_listen_port_unavailable');
                return false;
            }
            onShutdown('iroh', async () => {
                unsubscribeEndpointStateChange?.();
                unsubscribeEndpointStateChange = null;
                await stopHomeIrohEndpoint();
            });
            registerHomeIrohComposition({
                env,
                listener: params.listener,
                apiPort: params.ingressPort,
                continuityStore,
            });
            if (retired) {
                if (readHomeConfigValueSource(env, SERVER_CONFIG.HAPPIER_HOME_IROH_MODE.key) === 'home') {
                    await retireHomeIrohEndpoint();
                } else {
                    markHomeIrohEndpointRetired();
                }
                return true;
            }
            const state = await startComposedHomeIrohEndpoint(env);
            return state.status === 'active' || state.failureReason === 'exposure_proof_missing';
        };
        const observeEndpoint = await settleEndpoint().catch(async () => {
            await stopHomeIrohEndpoint().catch(() => {
                log({ module: 'iroh', level: 'warn' }, 'Home Iroh cleanup remains pending');
            });
            markHomeIrohEndpointStartupUnavailable('native_error');
            return false;
        });

        await readHomeConnectionDescriptor({
            env,
            continuityStore,
            visibility: 'authenticated',
        }).catch((error: unknown) => {
            log(
                {
                    module: 'iroh',
                    level: 'warn',
                    diagnostic: 'home_connection_descriptor_startup_publication_failed',
                    detail: error instanceof Error ? error.message : String(error),
                },
                'Home connection descriptor publication at startup failed',
            );
        });
        type RepublicationTrigger = 'active' | 'failed' | 'publicAddressInferred';
        let republicationInFlight = false;
        let queuedTrigger: RepublicationTrigger | null = null;
        const scheduleRepublication = (trigger: RepublicationTrigger) => {
            if (republicationInFlight) {
                queuedTrigger = trigger;
                return;
            }
            republicationInFlight = true;
            log(
                {
                    module: 'iroh',
                    level: 'info',
                    diagnostic: 'home_connection_descriptor_republish_triggered',
                    ...(trigger === 'publicAddressInferred' ? { trigger } : { irohStatus: trigger }),
                },
                'Republishing Home connection descriptor',
            );
            void readHomeConnectionDescriptor({
                env,
                ...(params.resolveCurrentEnv ? { resolveEnv: params.resolveCurrentEnv } : {}),
                continuityStore,
                visibility: 'authenticated',
            }).catch((error: unknown) => {
                log(
                    {
                        module: 'iroh',
                        level: 'warn',
                        diagnostic: 'home_connection_descriptor_republish_failed',
                        detail: error instanceof Error ? error.message : String(error),
                    },
                    'Home connection descriptor republication failed',
                );
            }).finally(() => {
                republicationInFlight = false;
                if (queuedTrigger) {
                    const followUpTrigger = queuedTrigger;
                    queuedTrigger = null;
                    scheduleRepublication(followUpTrigger);
                }
            });
        };
        if (observeEndpoint) {
            unsubscribeEndpointStateChange = subscribeHomeIrohEndpointStateChange((nextState) => {
                if (nextState.status === 'active' || nextState.status === 'failed') {
                    scheduleRepublication(nextState.status);
                }
            });
        }
        void params.publicAddressInference?.then((inferred) => {
            if (inferred) scheduleRepublication('publicAddressInferred');
        });
    };
}
