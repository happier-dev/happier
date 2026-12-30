import type { ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { isPersonalHomeRuntimePurpose } from '@/app/runtime/personalHomeRuntimePurpose';
import {
    IROH_RELAY_POLICY_ENV_KEY,
    IROH_RELAY_URLS_ENV_KEY,
    readIrohRelayConfigFromEnv,
    type IrohRelayEnvConfig,
} from '@happier-dev/iroh-native/node';

/** Compatibility names retained for the Personal Home composition owner. */
export const HOME_IROH_RELAY_POLICY_ENV_KEY = IROH_RELAY_POLICY_ENV_KEY;
export const HOME_IROH_RELAY_URLS_ENV_KEY = IROH_RELAY_URLS_ENV_KEY;
export type HomeIrohEndpointEnvConfig = IrohRelayEnvConfig;

declare const __HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__: string;

export function readHomeIrohEndpointConfigFromEnv(env: ServerConfigEnv): HomeIrohEndpointEnvConfig {
    const configured = readIrohRelayConfigFromEnv(env);
    // This env already includes stored restart settings. Keep the default out of server.env so
    // an operator can still override it and an update can change or withdraw it.
    if (typeof __HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__ !== 'undefined'
        && __HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__
        && isPersonalHomeRuntimePurpose(env.HAPPIER_MANAGED_RELAY_PURPOSE)
        && configured.relayPolicy === 'automatic'
        && env[IROH_RELAY_URLS_ENV_KEY] === undefined) {
        return readIrohRelayConfigFromEnv({ [IROH_RELAY_URLS_ENV_KEY]: __HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__ });
    }
    return configured;
}
