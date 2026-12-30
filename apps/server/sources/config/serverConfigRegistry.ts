import { BILLING_SERVER_CONFIG } from '@/app/billing/billingServerConfig';
import { readServerConfig, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { SERVER_CONFIG_REGISTRY_BASE } from '@happier-dev/protocol/serverConfig/registry';
import { composeServerConfigRegistry, defineServerConfigRegistry, type ServerConfigEntry, type ServerConfigRegistry } from '@happier-dev/protocol/serverConfig/serverConfigEntry';
import { normalizePublicReleaseRingId, PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';

import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG, API_ROUTE_RATE_LIMIT_SERVER_CONFIG } from '@/app/api/utils/apiRateLimitDefaults';
import { FEATURE_SERVER_CONFIG } from '@/app/features/catalog/featureServerConfig';
import { RETENTION_DOMAIN_SERVER_CONFIG, RETENTION_SERVER_CONFIG } from '@/app/retention/config/retentionServerConfig';
import { readServerGuestCliChannel } from '@/app/runtime/serverRelease';
import { USAGE_PRICE_SERVER_CONFIG } from '@/app/usage/usagePriceServerConfig';

type ServerConfigFamily = ServerConfigRegistry | readonly ServerConfigEntry[];

const SOURCE_RUNNER_RELEASE_CHANNEL = 'stable';

function readInstalledPublicReleaseChannel() {
    const channel = readServerGuestCliChannel();
    return channel === 'publicdev' ? undefined : channel;
}

// Release-runtime owns both this closed domain and its historical spellings.
const RELEASE_SERVER_CONFIG = defineServerConfigRegistry({
    HAPPIER_PUBLIC_RELEASE_CHANNEL: {
        type: 'enum',
        default: readInstalledPublicReleaseChannel() ?? SOURCE_RUNNER_RELEASE_CHANNEL,
        bounds: { values: PUBLIC_RELEASE_RING_IDS },
        normalizeEnumValue: normalizePublicReleaseRingId,
        sensitivity: 'plain',
        apply: 'restart',
        editable: 'home',
        section: 'server',
        group: 'releases',
        description: 'Release channel for Runner artifacts and the public share catalog. Defaults to the channel of the installed release. Source builds use stable Runner artifacts and the app build\'s catalog by default.',
    },
});

export function readHomePublicReleaseChannels(env: ServerConfigEnv) {
    const channel = readServerConfig(env, {
        ...RELEASE_SERVER_CONFIG.HAPPIER_PUBLIC_RELEASE_CHANNEL,
        default: readInstalledPublicReleaseChannel(),
    });
    return { runner: channel ?? SOURCE_RUNNER_RELEASE_CHANNEL, catalog: channel };
}

/**
 * Joins the protocol's hand-written entries with the families declared by their server owners
 * (feature keys, API rate limits, retention) into the one server configuration registry.
 * A key declared by two owners throws here, at module load.
 */
export function registerServerConfigFamilies(families: Readonly<{
    features: ServerConfigFamily;
    rateLimits: readonly ServerConfigFamily[];
    retention: readonly ServerConfigFamily[];
    usage?: ServerConfigFamily;
}>): ServerConfigRegistry {
    return composeServerConfigRegistry(
        SERVER_CONFIG_REGISTRY_BASE,
        RELEASE_SERVER_CONFIG,
        BILLING_SERVER_CONFIG,
        families.features,
        ...families.rateLimits,
        ...families.retention,
        ...(families.usage ? [families.usage] : []),
    );
}

/** Every configuration key the server reads (plan §3.14, invariant I8). */
export const SERVER_CONFIG_REGISTRY: ServerConfigRegistry = registerServerConfigFamilies({
    features: FEATURE_SERVER_CONFIG,
    rateLimits: [API_RATE_LIMIT_GLOBAL_SERVER_CONFIG, API_ROUTE_RATE_LIMIT_SERVER_CONFIG],
    retention: [RETENTION_SERVER_CONFIG, RETENTION_DOMAIN_SERVER_CONFIG],
    usage: USAGE_PRICE_SERVER_CONFIG,
});
